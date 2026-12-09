"""模型网关：注册表/路由/Key/Prompt 管理与进程内同步调用（Q67/Q82）。

调用形态（Q82-2）：业务侧在进程内同步 invoke，产出仍走 skill7 同一条投递
通道落 pending_review，AI 不静默生效；本模块不碰任何业务 Gate。
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from string import Template

from sqlalchemy import Date, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import append_audit
from app.core.metrics.business import (
    observe_llm_call,
    prime_budget_blocked,
    record_budget_blocked,
)
from app.core.model_registry import crypto, drivers, hub, seeds

logger = logging.getLogger(__name__)
from app.core.model_registry.models import (
    AIModel,
    AIModelKey,
    AISceneRoute,
    SkillPrompt,
    SkillPromptVersion,
)
from app.core.model_registry.schemas import (
    AIModelCreate,
    AIModelPatch,
    KeyCreate,
    PromptPublish,
    SceneRouteUpsert,
)
from app.core.rbac import OPERATIONS, PLATFORM_ADMIN, require_any_role
from app.core.skill7.models import SkillRun

PLATFORM_TENANT = "_platform"


class ModelNotFound(Exception):
    pass


class ModelConfigError(Exception):
    """场景路由/Prompt/Key 等配置缺失或非法。"""


class ModelUnavailable(Exception):
    """模型停用且无可用 fallback，或日预算耗尽（Q82 实现补登：硬停）。"""


class BudgetExhausted(ModelUnavailable):
    """日预算硬停（Q87：worker 侧判为瞬态，区别于停用无 fallback 的终态）。"""


class GenerationUpstreamError(Exception):
    pass


# Q193：按场景枚举的预算硬停序列在 import 时置 0，否则「某场景第一次被预算挡住」
# 这种正是需要人介入的事件对 increase() 永久不可见。
for _scene_code in seeds.all_scene_codes():
    prime_budget_blocked(_scene_code)

# ---------- 模型注册表 ----------------------------------------------------------

async def create_model(session: AsyncSession, body: AIModelCreate) -> AIModel:
    require_any_role(body.actor, PLATFORM_ADMIN)
    existing = (await session.scalars(
        select(AIModel).where(AIModel.model_code == body.model_code)
    )).first()
    if existing is not None:
        raise ModelConfigError(f"model_code {body.model_code!r} already exists")
    if body.fallback_model_id is not None:
        # 自引用 fallback 在创建时无法自洽；先建行后用 patch 挂。
        raise ModelConfigError("fallback_model_id cannot be set at creation")
    model = AIModel(
        model_code=body.model_code,
        provider=body.provider,
        capability=body.capability,
        input_price_per_1m=body.input_price_per_1m,
        output_price_per_1m=body.output_price_per_1m,
        currency_code=body.currency_code,
        daily_budget=body.daily_budget,
        created_by=body.actor.id,
        updated_by=body.actor.id,
    )
    session.add(model)
    await session.flush()
    await append_audit(
        session, tenant_id=PLATFORM_TENANT, actor_id=body.actor.id,
        actor_roles=body.actor.roles, action="ai_model.create",
        entity_type="ai_model", entity_id=model.model_id,
        detail={"model_code": body.model_code, "provider": body.provider},
    )
    return model


async def patch_model(session: AsyncSession, model_id: str, body: AIModelPatch) -> AIModel:
    require_any_role(body.actor, PLATFORM_ADMIN)
    model = await session.get(AIModel, model_id)
    if model is None:
        raise ModelNotFound(model_id)
    if body.fallback_model_id is not None:
        if body.fallback_model_id == model_id:
            raise ModelConfigError("fallback_model_id cannot point to the model itself")
        target = await session.get(AIModel, body.fallback_model_id)
        if target is None:
            raise ModelConfigError("fallback model does not exist")
    changes = body.model_dump(exclude={"actor"}, exclude_unset=True)
    for key, value in changes.items():
        setattr(model, key, value)
    model.updated_by = body.actor.id
    await append_audit(
        session, tenant_id=PLATFORM_TENANT, actor_id=body.actor.id,
        actor_roles=body.actor.roles, action="ai_model.update",
        entity_type="ai_model", entity_id=model_id, detail=changes,
    )
    return model


async def list_models(session: AsyncSession) -> list[tuple[AIModel, bool]]:
    rows = (await session.scalars(select(AIModel).order_by(AIModel.model_code))).all()
    active_key_models = {
        row[0]
        for row in (await session.execute(
            select(AIModelKey.model_id).where(AIModelKey.status == "active")
        )).all()
    }
    return [(m, m.model_id in active_key_models) for m in rows]


# ---------- API Key（outbound，Q82-3） -----------------------------------------

async def create_key(session: AsyncSession, model_id: str, body: KeyCreate) -> AIModelKey:
    require_any_role(body.actor, PLATFORM_ADMIN)
    model = await session.get(AIModel, model_id)
    if model is None:
        raise ModelNotFound(model_id)
    old = (await session.scalars(
        select(AIModelKey)
        .where(AIModelKey.model_id == model_id, AIModelKey.status == "active")
        .order_by(AIModelKey.created_at.desc())
    )).all()
    for row in old:
        row.status = "revoked"
        row.revoked_by = body.actor.id
        row.revoked_at = datetime.now(UTC)
    key = AIModelKey(
        model_id=model_id,
        ciphertext=crypto.encrypt(body.secret),
        fingerprint=crypto.fingerprint(body.secret),
        created_by=body.actor.id,
    )
    session.add(key)
    await session.flush()
    await append_audit(
        session, tenant_id=PLATFORM_TENANT, actor_id=body.actor.id,
        actor_roles=body.actor.roles, action="ai_model_key.rotate",
        entity_type="ai_model_key", entity_id=key.key_id,
        detail={"model_id": model_id, "fingerprint": key.fingerprint, "revoked": len(old)},
    )
    return key


async def revoke_key(session: AsyncSession, key_id: str, actor) -> AIModelKey:
    require_any_role(actor, PLATFORM_ADMIN)
    key = await session.get(AIModelKey, key_id)
    if key is None:
        raise ModelNotFound(key_id)
    if key.status == "active":
        key.status = "revoked"
        key.revoked_by = actor.id
        key.revoked_at = datetime.now(UTC)
    await append_audit(
        session, tenant_id=PLATFORM_TENANT, actor_id=actor.id,
        actor_roles=actor.roles, action="ai_model_key.revoke",
        entity_type="ai_model_key", entity_id=key_id,
        detail={"model_id": key.model_id},
    )
    return key


async def list_keys(session: AsyncSession, model_id: str) -> list[AIModelKey]:
    return list((await session.scalars(
        select(AIModelKey)
        .where(AIModelKey.model_id == model_id)
        .order_by(AIModelKey.created_at.desc())
    )).all())


async def _active_key_secret(session: AsyncSession, model_id: str) -> str:
    key = (await session.scalars(
        select(AIModelKey)
        .where(AIModelKey.model_id == model_id, AIModelKey.status == "active")
        .order_by(AIModelKey.created_at.desc())
    )).first()
    if key is None:
        raise ModelConfigError(f"no active API key for model {model_id}")
    return crypto.decrypt(key.ciphertext)


# ---------- 场景路由（运营可改，Q67） -------------------------------------------

async def upsert_route(session: AsyncSession, scene: str, body: SceneRouteUpsert) -> AISceneRoute:
    require_any_role(body.actor, OPERATIONS, PLATFORM_ADMIN)
    model = await session.get(AIModel, body.model_id)
    if model is None:
        raise ModelConfigError("routed model does not exist")
    route = await session.get(AISceneRoute, scene)
    if route is None:
        route = AISceneRoute(scene=scene, model_id=body.model_id, updated_by=body.actor.id)
        session.add(route)
    else:
        route.model_id = body.model_id
        route.updated_by = body.actor.id
    await append_audit(
        session, tenant_id=PLATFORM_TENANT, actor_id=body.actor.id,
        actor_roles=body.actor.roles, action="ai_scene_route.update",
        entity_type="ai_scene_route", entity_id=scene,
        detail={"model_id": body.model_id},
    )
    return route


async def list_routes(session: AsyncSession) -> list[AISceneRoute]:
    return list((await session.scalars(select(AISceneRoute).order_by(AISceneRoute.scene))).all())


# ---------- Prompt 版本化（07 §7.3，Q82-4） -------------------------------------

async def publish_prompt(session: AsyncSession, skill_id: str, body: PromptPublish) -> SkillPromptVersion:
    require_any_role(body.actor, PLATFORM_ADMIN)
    pointer = await session.get(SkillPrompt, skill_id)
    if pointer is None:
        version = "v0.1"
        pointer = SkillPrompt(skill_id=skill_id, current_version=version, updated_by=body.actor.id)
        session.add(pointer)
    else:
        minor = int(pointer.current_version.split(".", 1)[1]) + 1
        version = f"v0.{minor}"
        pointer.current_version = version
        pointer.updated_by = body.actor.id
    row = SkillPromptVersion(
        skill_id=skill_id,
        version=version,
        template=body.template,
        change_note=body.change_note,
        variables=body.variables,
        created_by=body.actor.id,
    )
    session.add(row)
    await session.flush()
    await append_audit(
        session, tenant_id=PLATFORM_TENANT, actor_id=body.actor.id,
        actor_roles=body.actor.roles, action="skill_prompt.publish",
        entity_type="skill_prompt", entity_id=skill_id,
        detail={"version": version, "change_note": body.change_note},
    )
    return row


async def list_prompt_versions(session: AsyncSession, skill_id: str) -> list[SkillPromptVersion]:
    return list((await session.scalars(
        select(SkillPromptVersion)
        .where(SkillPromptVersion.skill_id == skill_id)
        .order_by(SkillPromptVersion.created_at.desc(), SkillPromptVersion.version_id.desc())
    )).all())


async def _render_current_prompt(session: AsyncSession, scene: str, variables: dict) -> str:
    pointer = await session.get(SkillPrompt, scene)
    if pointer is None:
        raise ModelConfigError(f"no prompt published for scene {scene!r}")
    version = (await session.scalars(
        select(SkillPromptVersion).where(
            SkillPromptVersion.skill_id == scene,
            SkillPromptVersion.version == pointer.current_version,
        )
    )).first()
    if version is None:  # pragma: no cover - 指针必有版本行
        raise ModelConfigError(f"prompt version {pointer.current_version} missing")
    try:
        return Template(version.template).substitute(variables)
    except KeyError as exc:
        raise ModelConfigError(f"prompt template variable missing: {exc.args[0]}") from exc


# ---------- 调用 ----------------------------------------------------------------

@dataclass(frozen=True)
class Invocation:
    model_id: str
    model_code: str
    provider: str
    text: str
    input_tokens: int
    output_tokens: int
    input_cost: Decimal
    output_cost: Decimal
    currency_code: str | None


@dataclass(frozen=True)
class EmbeddingInvocation:
    model_id: str
    model_code: str
    provider: str
    vectors: list[list[float]]
    input_tokens: int
    input_cost: Decimal
    currency_code: str | None


def _cost(price_per_1m: Decimal, tokens: int) -> Decimal:
    return (Decimal(price_per_1m) * Decimal(tokens) / Decimal(1_000_000)).quantize(
        Decimal("0.000001"), rounding=ROUND_HALF_UP
    )


async def spend_today(session: AsyncSession, model_id: str) -> Decimal:
    today = datetime.now(UTC).date()
    total = await session.scalar(
        select(func.coalesce(func.sum(SkillRun.input_cost + SkillRun.output_cost), 0)).where(
            SkillRun.model_id == model_id,
            cast(SkillRun.created_at, Date) == today,
        )
    )
    return Decimal(total or 0)


# ---------- 统一运行时模型（hub 投影 / 旧注册表两源归一，W6-2） ---------------

_CAPABILITY_TO_MODALITY = {
    "chat": "text",
    "embedding": "embedding",
    "video": "video",
    "image": "image",
}


@dataclass(frozen=True)
class RuntimeModel:
    """调用点统一模型：hub 投影与旧 ai_models 都归一到这里。"""

    model_id: str
    model_code: str
    provider: str
    api_key: str | None
    base_url: str | None
    input_price: Decimal
    output_price: Decimal
    currency_code: str | None
    daily_budget: Decimal | None
    assignment_id: str | None = None


async def _resolve_runtime(
    session: AsyncSession, scene: str, *, capability: str = "chat"
) -> RuntimeModel:
    # hub 配置时优先投影（scene 即 alias 语义）。
    if hub.is_hub_configured():
        modality = _CAPABILITY_TO_MODALITY.get(capability, "text")
        resolved = hub.resolve_for_scene(scene, modality)
        if resolved is not None:
            return RuntimeModel(
                model_id=resolved.assignment_id,
                model_code=resolved.model,
                provider=resolved.provider,
                api_key=resolved.api_key,
                base_url=resolved.base_url,
                input_price=Decimal(str(resolved.input_price_per_1m)),
                output_price=Decimal(str(resolved.output_price_per_1m)),
                currency_code=resolved.currency_code,
                daily_budget=(
                    Decimal(str(resolved.daily_budget))
                    if resolved.daily_budget is not None
                    else None
                ),
                assignment_id=resolved.assignment_id,
            )
    # 回退：旧 ai_scene_routes → ai_models（迁移期/未配置 hub）。
    model = await _resolve_model(session, scene, capability=capability)
    api_key = None
    if model.provider != "synthetic":
        api_key = await _active_key_secret(session, model.model_id)
    return RuntimeModel(
        model_id=model.model_id,
        model_code=model.model_code,
        provider=model.provider,
        api_key=api_key,
        base_url=None,
        input_price=Decimal(model.input_price_per_1m),
        output_price=Decimal(model.output_price_per_1m),
        currency_code=model.currency_code,
        daily_budget=(
            Decimal(str(model.daily_budget)) if model.daily_budget is not None else None
        ),
    )


async def _resolve_model(session: AsyncSession, scene: str, *, capability: str = "chat") -> AIModel:
    route = await session.get(AISceneRoute, scene)
    if route is None:
        raise ModelConfigError(f"no model route for scene {scene!r}")
    model = await session.get(AIModel, route.model_id)
    if model is None:  # pragma: no cover - FK 存在性兜底
        raise ModelConfigError(f"routed model {route.model_id} missing")
    if model.status == "active":
        resolved = model
    elif model.fallback_model_id:
        fallback = await session.get(AIModel, model.fallback_model_id)
        if fallback is not None and fallback.status == "active":
            resolved = fallback
        else:
            raise ModelUnavailable(f"model for scene {scene!r} disabled without active fallback")
    else:
        raise ModelUnavailable(f"model for scene {scene!r} disabled without active fallback")
    if resolved.capability != capability:
        # 防止 embedding 场景错挂 chat 模型（或反之）。
        raise ModelConfigError(
            f"model routed to scene {scene!r} has capability {resolved.capability!r}, "
            f"expected {capability!r}"
        )
    return resolved


async def invoke(session: AsyncSession, scene: str, variables: dict) -> Invocation:
    runtime = await _resolve_runtime(session, scene)
    budget = runtime.daily_budget
    if budget is not None and await spend_today(session, runtime.model_id) >= budget:
        # Q188：预算硬停＝内容生产被停摆，必须可告警；只计数，异常语义一字不改
        # （worker 侧仍按 Q87 把 BudgetExhausted 判为瞬态）。
        record_budget_blocked(scene)
        raise BudgetExhausted(f"daily budget exhausted for model {runtime.model_code!r}")

    user_message = await _render_current_prompt(session, scene, variables)
    kwargs: dict = {
        "model_code": runtime.model_code,
        "provider": runtime.provider,
    }
    if runtime.api_key is not None:
        kwargs["api_key"] = runtime.api_key
    if runtime.base_url is not None:
        kwargs["base_url"] = runtime.base_url
    try:
        result = await observe_llm_call(
            scene,
            runtime.provider,
            drivers.driver_for(runtime.provider).generate(
                scene=scene, user_message=user_message, variables=variables, **kwargs
            ),
        )
    except drivers.DriverError as exc:
        raise GenerationUpstreamError(str(exc)) from exc

    invocation = Invocation(
        model_id=runtime.model_id,
        model_code=runtime.model_code,
        provider=runtime.provider,
        text=result.text,
        input_tokens=result.input_tokens,
        output_tokens=result.output_tokens,
        input_cost=_cost(runtime.input_price, result.input_tokens),
        output_cost=_cost(runtime.output_price, result.output_tokens),
        currency_code=runtime.currency_code,
    )
    _report_hub_usage(runtime, scene, result.input_tokens, result.output_tokens)
    return invocation


def _report_hub_usage(
    runtime: RuntimeModel,
    scene: str,
    input_tokens: int,
    output_tokens: int,
) -> None:
    """把一次调用回报给 hub（fire-and-forget，失败静默）。

    只有 hub 投影来的模型带 assignment_id；走旧 ai_scene_routes 的路径为空，
    不上报——那部分是用户自己的 key，记账归产品侧。
    """
    if not runtime.assignment_id:
        return
    try:
        hub.report_usage(
            feature=_hub_feature(scene),
            provider=runtime.provider,
            model=runtime.model_code,
            assignment_id=runtime.assignment_id,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
        )
    except Exception:  # noqa: BLE001
        logger.warning("hub usage report failed for scene=%s", scene, exc_info=True)


#: hub 的 `feature` 是低基数看板标签，contract 里是封闭枚举（未知标签直接
#: 400 拒绝，以免同名碎片化成本图）。本仓的 scene 是大写技能名，直接发会
#: 被拒，因此按模态归并到已登记的四个标签；scene 维度的细分留在本仓审计。
_HUB_FEATURE_BY_MODALITY = {
    "text": "text",
    "image": "image",
    "video": "video",
    "embedding": "embed",
}


def _hub_feature(scene: str) -> str:
    return _HUB_FEATURE_BY_MODALITY.get(hub.scene_modality(scene), "text")



async def embed(session: AsyncSession, scene: str, texts: list[str]) -> EmbeddingInvocation:
    """embedding 场景调用（Q86 ATOM-AFFINITY）：无 Prompt 渲染，仅按输入计费。"""
    if not texts or any(not isinstance(t, str) or not t.strip() for t in texts):
        raise ModelConfigError("embed requires a non-empty list of non-empty texts")
    runtime = await _resolve_runtime(session, scene, capability="embedding")
    budget = runtime.daily_budget
    if budget is not None and await spend_today(session, runtime.model_id) >= budget:
        # Q188：与 chat 侧同一计数口径（按场景），embedding 预算停摆同样可告警。
        record_budget_blocked(scene)
        raise BudgetExhausted(f"daily budget exhausted for model {runtime.model_code!r}")

    kwargs: dict = {
        "model_code": runtime.model_code,
        "provider": runtime.provider,
    }
    if runtime.api_key is not None:
        kwargs["api_key"] = runtime.api_key
    if runtime.base_url is not None:
        kwargs["base_url"] = runtime.base_url
    try:
        result = await observe_llm_call(
            scene,
            runtime.provider,
            drivers.driver_for(runtime.provider).embed(
                scene=scene, texts=texts, **kwargs
            ),
        )
    except drivers.DriverError as exc:
        raise GenerationUpstreamError(str(exc)) from exc

    invocation = EmbeddingInvocation(
        model_id=runtime.model_id,
        model_code=runtime.model_code,
        provider=runtime.provider,
        vectors=result.vectors,
        input_tokens=result.input_tokens,
        input_cost=_cost(runtime.input_price, result.input_tokens),
        currency_code=runtime.currency_code,
    )
    _report_hub_usage(runtime, scene, result.input_tokens, 0)
    return invocation


async def resolve_video_route(session: AsyncSession, scene: str) -> RuntimeModel:
    """Q354：真视频任务提交前解析"该打给谁"＝视频运行时模型（含明文 key/base_url）。

    与 chat/embedding 同一道解析口（hub 配置走投影，否则旧 ai_scene_routes）。
    若段12 场景仍路由在 chat 模型或 synthetic 替身上，这里直接 `ModelConfigError`，
    调用方映射 409，绝不会把"注册表没配好"悄悄退化成假数据或错打远程端点。
    预算硬停不适用于本路径：视频按秒计价，日上限是配置中心
    `content.video_real_daily_seconds_cap`（Q354），由 video_studio 在 approve 时校验。
    """
    runtime = await _resolve_runtime(session, scene, capability="video")
    if runtime.provider == "synthetic":
        # 替身没有真外部调用；走到这里说明有人把 video 能力挂到了 synthetic 上。
        raise ModelConfigError(
            f"scene {scene!r} is routed to synthetic provider; real video needs a vendor model"
        )
    return runtime


async def resolve_image_route(session: AsyncSession, scene: str) -> RuntimeModel:
    """文生图任务提交前解析"该打给谁"＝图像运行时模型（含明文 key/base_url）。

    hub 配置走 image 模态投影，否则旧 ai_scene_routes；synthetic 不允许。
    """
    runtime = await _resolve_runtime(session, scene, capability="image")
    if runtime.provider == "synthetic":
        raise ModelConfigError(
            f"scene {scene!r} is routed to synthetic provider; real image needs a vendor model"
        )
    return runtime
