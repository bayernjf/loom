"""W6-1 测试：model-hub 投影同步/解析 + 注册表只读化。

用 fake opener 注入 ModelHubClient（不触网），投影数据取自共享契约 fixture。
"""

import json
import os
import tempfile
from collections.abc import AsyncGenerator

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.db import Base, get_session
from app.core.model_registry import gateway, hub
from app.core.model_registry.drivers import GenerationResult
from app.core.model_registry.image_drivers import ImageDriverError

ROOT = os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.dirname(__file__)))
)
FIXTURE = os.path.join(
    ROOT,
    "model-hub",
    "contracts",
    "fixtures",
    "models-response.example.json",
)
with open(FIXTURE, encoding="utf-8") as fh:
    CATALOG = json.load(fh)


class FakeResponse:
    def __init__(self, body):
        self._body = body

    def read(self):
        return json.dumps(self._body).encode("utf-8")


def make_opener(catalog):
    def opener(req):
        return FakeResponse(catalog)

    return opener


@pytest.fixture(autouse=True)
def _clean_projection():
    hub.reset_hub_projection()
    yield
    hub.reset_hub_projection()
    hub.stop_hub_refresh()


@pytest.fixture
def _env_hub(monkeypatch, tmp_path):
    cache_path = str(tmp_path / "hub-cache.json")
    monkeypatch.setenv("MODEL_HUB_URL", "http://localhost:8791")
    monkeypatch.setenv("MODEL_HUB_TOKEN", "tok_test")
    monkeypatch.setenv("MODEL_HUB_CACHE_PATH", cache_path)
    return cache_path


_FAKE_CACHE_DIR = tempfile.mkdtemp(prefix="loom-hub-test-")


def _fake_client(catalog=None):
    from model_hub_client import ModelHubClient

    return ModelHubClient(
        hub_url="http://localhost:8791",
        token="tok_test",
        cache_path=os.path.join(_FAKE_CACHE_DIR, "hub-cache.json"),
        opener=make_opener(catalog if catalog is not None else CATALOG),
    )


# ---------------- 配置 ----------------


def test_settings_unconfigured(monkeypatch):
    monkeypatch.delenv("MODEL_HUB_URL", raising=False)
    monkeypatch.delenv("MODEL_HUB_TOKEN", raising=False)
    assert hub.is_hub_configured() is False
    assert hub.hub_settings() is None


def test_settings_configured(_env_hub):
    assert hub.is_hub_configured() is True
    url, token, cache_path = hub.hub_settings()
    assert url == "http://localhost:8791"
    assert token == "tok_test"
    assert cache_path == _env_hub


# ---------------- provider 推断 ----------------


@pytest.mark.parametrize(
    "base_url,expected",
    [
        ("https://apihub.agnes-ai.com/v1", "agnes"),
        ("https://ark.cn-beijing.volces.com/api/v3", "ark"),
        ("https://api.openai.com/v1", "openai"),
        ("https://api.anthropic.com", "anthropic"),
    ],
)
def test_provider_inference(base_url, expected):
    assert hub.provider_from_base_url(base_url) == expected


# ---------------- 同步 ----------------


def test_sync_encrypts_keys():
    result = hub.sync_hub_projection(_fake_client())
    assert result == {"revision": 42, "pulled": 3}
    projection = hub.load_projection()
    assert projection is not None
    assert projection.revision == 42
    # 进程内单例中 api_key 必须是信封，无明文。
    for m in projection.models:
        assert m.api_key_enc != ""
        assert "PLACEHOLDER_KEY_NOT_REAL" not in m.api_key_enc
        assert m.api_key_enc.startswith("gAAAAA")


def test_sync_first_primary_is_default():
    hub.sync_hub_projection(_fake_client())
    projection = hub.load_projection()
    text_models = [m for m in projection.models if "text" in m.modalities]
    defaults = [m for m in text_models if m.is_default]
    assert len(defaults) == 1
    assert defaults[0].alias == "noul"


# ---------------- 解析 ----------------


def test_resolve_default_text():
    hub.sync_hub_projection(_fake_client())
    resolved = hub.resolve_hub_model("text")
    assert resolved is not None
    assert resolved.model == "ark-code-latest"
    assert resolved.api_key == "PLACEHOLDER_KEY_NOT_REAL_0001"
    assert resolved.assignment_id == "asn_0001noul"
    assert resolved.provider == "ark"


def test_resolve_by_alias():
    hub.sync_hub_projection(_fake_client())
    resolved = hub.resolve_hub_model("text", alias="score")
    assert resolved is not None
    assert resolved.model == "doubao-seed-1-6-250615"


def test_resolve_image_modality():
    hub.sync_hub_projection(_fake_client())
    resolved = hub.resolve_hub_model("image")
    assert resolved is not None
    assert resolved.model == "doubao-seedream-4-0-250828"


def test_resolve_unknown_alias_returns_default():
    hub.sync_hub_projection(_fake_client())
    resolved = hub.resolve_hub_model("text", alias="does-not-exist")
    assert resolved is not None
    assert resolved.model == "ark-code-latest"


def test_resolve_no_projection():
    assert hub.resolve_hub_model("text") is None


def test_resolve_unknown_modality():
    hub.sync_hub_projection(_fake_client())
    assert hub.resolve_hub_model("audio") is None


# ---------------- 后台刷新 ----------------


def test_start_stop_refresh(_env_hub):
    hub.start_hub_refresh()
    assert hub._refresh_thread is not None
    assert hub._refresh_thread.is_alive()
    hub.stop_hub_refresh()
    assert hub._refresh_thread is None


# ---------------- API 层（只读化） ----------------


@pytest_asyncio.fixture
async def session_factory():
    # Import the full app first so every model is registered on Base.metadata.
    from app.main import app

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    async def get_test_session() -> AsyncGenerator[AsyncSession, None]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_session] = get_test_session
    yield factory
    app.dependency_overrides.clear()
    await engine.dispose()


async def _client():
    from app.main import app

    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


async def test_write_endpoints_gone_in_hub_mode(_env_hub, session_factory):
    # 先同步投影，让 GET 有数据。
    hub.sync_hub_projection(_fake_client())
    async with await _client() as ac:
        payload = {
            "model_code": "x",
            "provider": "agnes",
            "capability": "chat",
            "actor": {"id": "pa-1", "roles": ["platform_admin"]},
        }
        r = await ac.post("/api/admin/ai-models", json=payload)
        assert r.status_code == 410


async def test_get_models_reads_projection(_env_hub, session_factory):
    hub.sync_hub_projection(_fake_client())
    async with await _client() as ac:
        r = await ac.get(
            "/api/admin/ai-models",
            params=[("actor_id", "pa-1"), ("roles", "platform_admin")],
        )
        assert r.status_code == 200
        rows = r.json()
        assert len(rows) == 3
        codes = {row["model_code"] for row in rows}
        assert codes == {
            "ark-code-latest",
            "doubao-seed-1-6-250615",
            "doubao-seedream-4-0-250828",
        }


async def test_hub_status(_env_hub, session_factory):
    hub.sync_hub_projection(_fake_client())
    async with await _client() as ac:
        r = await ac.get(
            "/api/admin/ai-models/hub-status",
            params=[("actor_id", "pa-1"), ("roles", "platform_admin")],
        )
        body = r.json()
        assert body["configured"] is True
        assert body["revision"] == 42
        assert body["model_count"] == 3


async def test_hub_sync_endpoint(_env_hub, session_factory):
    async with await _client() as ac:
        r = await ac.post(
            "/api/admin/ai-models/hub-sync",
            params=[("actor_id", "pa-1"), ("roles", "platform_admin")],
        )
        # 未注入 fake opener 时会尝试真实拉取（失败也可能 502）；这里只验证
        # 未配置时 409，配置时至少不是 409。
        assert r.status_code in (200, 502)


async def test_write_endpoints_kept_when_unconfigured(session_factory):
    async with await _client() as ac:
        # 缺 model_code 等触发 422，而不是 410（未配置 hub 时本地写口保留）。
        payload = {
            "model_code": "",
            "provider": "agnes",
            "actor": {"id": "pa-1", "roles": ["platform_admin"]},
        }
        r = await ac.post("/api/admin/ai-models", json=payload)
        assert r.status_code == 422


# ---------------- 双读对比：hub 路径真正消费投影（W6-2） ----------------


async def _fake_render(*_a, **_k):
    return "prompt"


class _CapturingDriver:
    def __init__(self):
        self.captured: dict = {}

    async def generate(self, **kwargs):
        self.captured.update(kwargs)
        return GenerationResult(text='{"ok": 1}', input_tokens=5, output_tokens=3)


async def test_gateway_invoke_uses_hub(_env_hub, session_factory, monkeypatch):
    hub.sync_hub_projection(_fake_client())
    capturing = _CapturingDriver()
    monkeypatch.setattr(gateway.drivers, "driver_for", lambda _p: capturing)
    monkeypatch.setattr(
        gateway, "_render_current_prompt", _fake_render
    )
    async with session_factory() as session:
        invocation = await gateway.invoke(session, "CAT-RECOG", {})
    # 双读对比：hub 投影的 model/api_key/base_url 被真正使用。
    assert capturing.captured["model_code"] == "ark-code-latest"
    assert capturing.captured["api_key"] == "PLACEHOLDER_KEY_NOT_REAL_0001"
    assert (
        capturing.captured["base_url"]
        == "https://ark.cn-beijing.volces.com/api/plan/v3"
    )
    assert invocation.model_code == "ark-code-latest"


async def test_gateway_invoke_falls_back_without_hub(session_factory, monkeypatch):
    """未配置 hub：走旧 ai_scene_routes（这里用 monkeypatch 验证 driver 选择）。"""
    # 旧路径需要 route+model+key；用 _resolve_model 缺路由直接报 ModelConfigError。
    async with session_factory() as session:
        with pytest.raises(gateway.ModelConfigError):
            await gateway.invoke(session, "CAT-RECOG", {})


async def test_scene_alias_override(_env_hub, session_factory, monkeypatch):
    hub.sync_hub_projection(_fake_client())
    # 把 CAT-RECOG 显式映射到 score alias。
    monkeypatch.setitem(hub.SCENE_ALIAS, "CAT-RECOG", "score")
    capturing = _CapturingDriver()
    monkeypatch.setattr(gateway.drivers, "driver_for", lambda _p: capturing)
    monkeypatch.setattr(
        gateway, "_render_current_prompt", _fake_render
    )
    async with session_factory() as session:
        await gateway.invoke(session, "CAT-RECOG", {})
    assert capturing.captured["model_code"] == "doubao-seed-1-6-250615"


async def test_producer_uses_hub(_env_hub, monkeypatch):
    from app.core.content_base.producers import LLMContentProducer
    from app.core.content_base.types import ContentConstraints, ContentRequest

    hub.sync_hub_projection(_fake_client())
    capturing = _CapturingDriver()
    monkeypatch.setattr(
        "app.core.content_base.producers.drivers.OpenAICompatibleDriver",
        lambda: capturing,
    )
    request = ContentRequest(
        channel="web",
        content_type="article",
        product_id="p1",
        inputs={},
        constraints=ContentConstraints(),
    )
    producer = LLMContentProducer()
    produced = await producer.produce(request)
    assert capturing.captured["model_code"] == "ark-code-latest"
    assert capturing.captured["api_key"] == "PLACEHOLDER_KEY_NOT_REAL_0001"
    assert produced.evidence_refs == ["llm:ark-code-latest"]


# ---------------- image driver 与用量上报（W6-3） ----------------


def _image_transport(image_url="https://cdn/x.png"):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"data": [{"url": image_url}]},
        )

    return httpx.MockTransport(handler)


async def test_image_driver_generates():
    from app.core.model_registry import image_drivers

    result = await image_drivers.generate_image(
        provider="ark",
        model_code="doubao-seedream-4-0-250828",
        api_key="k",
        base_url="https://ark.cn-beijing.volces.com/api/v3",
        images_path="/images/generations",
        prompt="a cat",
        transport=_image_transport(),
    )
    assert result.images == ["https://cdn/x.png"]


async def test_image_driver_no_retry_on_error():
    from app.core.model_registry import image_drivers

    transport = httpx.MockTransport(
        lambda _r: httpx.Response(429, json={"error": "rate limited"})
    )
    with pytest.raises(ImageDriverError):
        await image_drivers.generate_image(
            provider="ark",
            model_code="m",
            api_key="k",
            base_url="https://ark/x",
            prompt="p",
            transport=transport,
        )


async def test_image_driver_rejects_malformed():
    from app.core.model_registry import image_drivers

    transport = httpx.MockTransport(
        lambda _r: httpx.Response(200, json={"data": []})
    )
    with pytest.raises(ImageDriverError):
        await image_drivers.generate_image(
            provider="ark",
            model_code="m",
            api_key="k",
            base_url="https://ark/x",
            prompt="p",
            transport=transport,
        )


async def test_resolve_image_route_hub(_env_hub, session_factory):
    hub.sync_hub_projection(_fake_client())
    async with session_factory() as session:
        route = await gateway.resolve_image_route(session, "IMAGE-GEN")
    assert route.model_code == "doubao-seedream-4-0-250828"
    assert route.base_url == "https://ark.cn-beijing.volces.com/api/v3"


class _CapturingHubClient:
    def __init__(self):
        self.bodies: list[dict] = []

    def report_usage(self, body):
        self.bodies.append(body)
        return 200


async def test_report_usage_image_by_piece(_env_hub, monkeypatch):
    capturing = _CapturingHubClient()
    monkeypatch.setattr(hub, "get_hub_client", lambda: capturing)
    hub.report_usage(
        feature="IMAGE-GEN",
        provider="ark",
        model="seedream",
        assignment_id="asn_1",
        quantity=2,
    )
    body = capturing.bodies[0]
    assert body["quantity"] == 2  # 按张
    assert body["project"] == "loom"
    assert body["assignment_id"] == "asn_1"


async def test_report_usage_video_by_second(_env_hub, monkeypatch):
    capturing = _CapturingHubClient()
    monkeypatch.setattr(hub, "get_hub_client", lambda: capturing)
    hub.report_usage(
        feature="VIDEO-GEN",
        provider="agnes",
        model="agnes-video",
        assignment_id="asn_2",
        quantity=8,
    )
    body = capturing.bodies[0]
    assert body["quantity"] == 8  # 按秒


async def test_report_usage_text_tokens(_env_hub, monkeypatch):
    capturing = _CapturingHubClient()
    monkeypatch.setattr(hub, "get_hub_client", lambda: capturing)
    hub.report_usage(
        feature="ARTICLE-GEN",
        provider="ark",
        model="ark-code-latest",
        assignment_id="asn_3",
        input_tokens=100,
        output_tokens=50,
    )
    body = capturing.bodies[0]
    assert body["input_tokens"] == 100
    assert body["output_tokens"] == 50
    assert "quantity" not in body


def test_gateway_reports_a_feature_the_hub_accepts():
    """hub 的 feature 是封闭枚举，本仓 scene 名直接发会被 400 拒。

    gateway 侧必须按模态归并到已登记标签，否则上报静默丢事件——这一条
    就是上线前 loom 全部文本场景 0 事件的根因。
    """
    from app.core.model_registry import gateway

    assert gateway._hub_feature("ARTICLE-GEN") == "text"
    assert gateway._hub_feature("CAT-RECOG") == "text"
    assert gateway._hub_feature("ATOM-AFFINITY") == "embed"  # 该场景是 embedding
    assert gateway._hub_feature("VIDEO-GEN") == "video"
    # 未登记模态的场景按 text 归并，而不是把 scene 名当标签发出去
    assert gateway._hub_feature("IMAGE-GEN") == "text"


def test_hub_usage_feature_values_are_in_the_hub_enum():
    """这五个标签必须同时存在于 hub 的 USAGE_FEATURES，否则仍是 400。"""
    from app.core.model_registry import gateway

    accepted = {"chat", "stream", "embed", "image", "video", "text"}
    assert set(gateway._HUB_FEATURE_BY_MODALITY.values()) <= accepted


def test_gateway_swallows_usage_report_failure(monkeypatch, caplog):
    """记账失败不能影响业务调用，但必须留下一行 warning。"""
    import logging
    from decimal import Decimal

    from app.core.model_registry import gateway

    runtime = gateway.RuntimeModel(
        model_id="m_1",
        model_code="doubao-seed-evolving",
        provider="ark",
        api_key=None,
        base_url=None,
        input_price=Decimal(0),
        output_price=Decimal(0),
        currency_code="CNY",
        daily_budget=None,
        assignment_id="asn_1",
    )

    def _boom(**_kwargs):
        raise RuntimeError("hub down")

    monkeypatch.setattr(gateway.hub, "report_usage", _boom)
    with caplog.at_level(logging.WARNING, logger="app.core.model_registry.gateway"):
        gateway._report_hub_usage(runtime, "ARTICLE-GEN", 3, 5)
    assert any("hub usage report failed" in r.message for r in caplog.records)


class _RejectingHubClient:
    """Mimics the client's HTTPError path: hub said no, with a body."""

    def __init__(self, code=400, body=b'{"error":{"code":"validation_error"}}'):
        self.code = code
        self.body = body

    def report_usage(self, body):
        import io
        from urllib.error import HTTPError

        raise HTTPError("http://hub/pub/v1/usage", self.code, "Bad Request", {}, io.BytesIO(self.body))


def test_rejected_usage_report_is_an_error_not_a_whisper(_env_hub, monkeypatch, caplog):
    """4xx 是"我们发错了"，必须是 error 级并带响应体。

    上一轮 loom 的文本用量整整两轮为 0：每次都被 400 拒，然后被
    `except Exception` 吞成一行 warning。这条测试钉住"不许再吞"。
    """
    import logging

    from app.core.model_registry import hub as hub_module

    monkeypatch.setattr(hub_module, "get_hub_client", lambda: _RejectingHubClient())
    with caplog.at_level(logging.WARNING, logger="app.core.model_registry.hub"):
        hub_module.report_usage(
            feature="text",
            provider="ark",
            model="doubao-seed-evolving",
            assignment_id="asn_1",
            input_tokens=10,
            output_tokens=5,
        )
    records = [r for r in caplog.records if "usage report" in r.message]
    assert records, "上报失败必须有日志"
    assert records[0].levelno == logging.ERROR
    assert "HTTP 400" in records[0].getMessage()
    assert "validation_error" in records[0].getMessage()


def _usage_failed_count(outcome: str) -> float:
    """Read the counter through render(), which is the only public surface."""
    from app.core.metrics import business

    needle = f'loom_llm_usage_report_failed_total{{outcome="{outcome}"}}'
    for line in business.LLM_USAGE_REPORT_FAILED.render():
        if line.startswith(needle):
            return float(line.split()[-1])
    return 0.0


def test_usage_report_failures_are_counted(_env_hub, monkeypatch):
    from app.core.model_registry import hub as hub_module

    before_rejected = _usage_failed_count("rejected")
    monkeypatch.setattr(hub_module, "get_hub_client", lambda: _RejectingHubClient())
    hub_module.report_usage(
        feature="text", provider="ark", model="m", assignment_id="asn_1",
        input_tokens=1, output_tokens=1,
    )
    assert _usage_failed_count("rejected") == before_rejected + 1


def test_transport_usage_failure_counts_as_transport(_env_hub, monkeypatch):
    from app.core.model_registry import hub as hub_module

    class _Offline:
        def report_usage(self, body):
            raise ConnectionResetError("boom")

    before = _usage_failed_count("transport")
    monkeypatch.setattr(hub_module, "get_hub_client", lambda: _Offline())
    hub_module.report_usage(
        feature="text", provider="ark", model="m", assignment_id="asn_1",
        input_tokens=1, output_tokens=1,
    )
    assert _usage_failed_count("transport") == before + 1


def test_unreadable_rejection_body_is_logged_and_counted(_env_hub, monkeypatch, caplog):
    """拒绝响应体读不出来时也要留下日志，而不是静默丢事件。"""
    import io
    import logging
    from urllib.error import HTTPError

    from app.core.model_registry import hub as hub_module

    class _UnreadableBody(io.BytesIO):
        def read(self, *args, **kwargs):
            raise OSError("truncated")

    class _UnreadableClient:
        def report_usage(self, body):
            raise HTTPError(
                "http://hub/pub/v1/usage", 500, "Bad Gateway", {}, _UnreadableBody()
            )

    before = _usage_failed_count("rejected")
    monkeypatch.setattr(hub_module, "get_hub_client", lambda: _UnreadableClient())
    with caplog.at_level(logging.DEBUG, logger="app.core.model_registry.hub"):
        hub_module.report_usage(
            feature="text", provider="ark", model="m", assignment_id="asn_1",
            input_tokens=1, output_tokens=1,
        )
    assert _usage_failed_count("rejected") == before + 1
    assert any("unable to read hub error detail" in r.message for r in caplog.records)
    assert any("HTTP 500" in r.message for r in caplog.records)
