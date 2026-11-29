"""L-05（段8 每周重算：AI 出候选）集成测试。

实现纪律（synthetic 起步，docs/32 §3）：
- 事件→17 权重映射是业务输入，生产默认空＝不产候选（禁臆造）；
- PCP-SCORE 只产 pending 候选（source=ai），人工 Gate 才写回；
- 窗口/门控/锚点同 Q294，只是产出从提醒升级为候选。
"""

from datetime import UTC, datetime

import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.config_center.cache import config_cache
from app.core.db import Base
from app.core.model_registry.models import (
    AIModel,
    AISceneRoute,
    SkillPrompt,
    SkillPromptVersion,
)
from app.core.model_registry.seeds import (
    PCP_SCORE_PROMPT_ID,
    PCP_SCORE_PROMPT_TEMPLATE,
    PCP_SCORE_PROMPT_VARIABLES,
    PCP_SCORE_PROMPT_VERSION,
    SCENE_PCP_SCORE,
    SYNTHETIC_MODEL_ID,
)
from app.core.models import AuditLog
from app.core.sla.jobs import job_pcp_ai_recalc_propose
from app.main import app  # noqa: F401  (注册全部模型元数据，供 create_all)
from app.platform.platform_adaptation.models import (
    PcpRecalcCandidate,
    PcpWeightTable,
    PlatformDynamicEvent,
)
from app.platform.platform_adaptation.service import propose_pcp_recalc_candidates

# 周一 11:00（Asia/Shanghai）⇒ 锚点 = 周一 02:00+08 = 2026-10-04 18:00Z。
NOW = datetime(2026, 10, 5, 3, 0, tzinfo=UTC)
IN_WINDOW = datetime(2026, 9, 30, 4, 0, tzinfo=UTC)

# 当前权重 Σ=1.0；映射净变化为 0（hook +0.04 / opening -0.04），proposed 仍 Σ=1.0。
_WEIGHTS = {"goal": 0.44, "hook": 0.30, "opening": 0.26}
_MAPPING = {"算法调整": {"hook": 0.04, "opening": -0.04}}


def _event(
    event_id: str,
    platform: str,
    effective_start: datetime,
    *,
    status: str = "active",
    event_type: str = "算法调整",
) -> PlatformDynamicEvent:
    return PlatformDynamicEvent(
        event_id=event_id,
        platform=platform,
        event_type=event_type,
        severity="high",
        effective_start=effective_start,
        status=status,
    )


def _pcp(pcp_id: str, platform: str = "douyin") -> PcpWeightTable:
    return PcpWeightTable(
        pcp_id=pcp_id,
        tenant_id="t1",
        product_space_id="ps-1",
        platform=platform,
        weights=dict(_WEIGHTS),
        status="active",
    )


@pytest_asyncio.fixture
async def session_factory():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    # create_all 不跑迁移种子：PCP-SCORE 路由与 prompt 手动登记（照 test_platform_adapter_preview）。
    async with factory() as session:
        session.add_all(
            [
                AIModel(
                    model_id=SYNTHETIC_MODEL_ID,
                    model_code="synthetic-deterministic",
                    provider="synthetic",
                    status="active",
                ),
                AISceneRoute(scene=SCENE_PCP_SCORE, model_id=SYNTHETIC_MODEL_ID),
                SkillPrompt(
                    skill_id=SCENE_PCP_SCORE,
                    current_version=PCP_SCORE_PROMPT_VERSION,
                ),
                SkillPromptVersion(
                    version_id=PCP_SCORE_PROMPT_ID,
                    skill_id=SCENE_PCP_SCORE,
                    version=PCP_SCORE_PROMPT_VERSION,
                    template=PCP_SCORE_PROMPT_TEMPLATE,
                    variables={"vars": PCP_SCORE_PROMPT_VARIABLES},
                ),
            ]
        )
        await session.commit()
    yield factory
    config_cache.invalidate()
    await engine.dispose()


async def _seed(session_factory, *rows) -> None:
    async with session_factory() as session:
        session.add_all(list(rows))
        await session.commit()


async def _run_job(session_factory, now: datetime = NOW) -> int:
    async with session_factory() as session:
        changed = await job_pcp_ai_recalc_propose(session, now)
        await session.commit()
    return changed


async def _propose(session_factory, mapping, now: datetime = NOW) -> int:
    async with session_factory() as session:
        changed = await propose_pcp_recalc_candidates(session, now, mapping)
        await session.commit()
    return changed


async def _candidates(session_factory) -> list[PcpRecalcCandidate]:
    async with session_factory() as session:
        return list((await session.scalars(select(PcpRecalcCandidate))).all())


async def _audits(session_factory) -> list[AuditLog]:
    async with session_factory() as session:
        return list(
            (
                await session.scalars(
                    select(AuditLog).where(
                        AuditLog.action == "pcp.recalc_candidate_created"
                    )
                )
            ).all()
        )


async def _weights(session_factory, pcp_id: str) -> dict:
    async with session_factory() as session:
        pcp = await session.get(PcpWeightTable, pcp_id)
        return pcp.weights


async def test_job_gate_off_by_default(session_factory):
    """门控默认关：作业空转返回 0，不产候选。"""
    assert get_settings().pcp_ai_recalc_enabled is False
    await _seed(session_factory, _event("e-1", "douyin", IN_WINDOW), _pcp("pcp-1"))

    assert await _run_job(session_factory) == 0
    assert await _candidates(session_factory) == []


async def test_empty_mapping_produces_nothing(session_factory):
    """映射为空＝不产候选（禁臆造），红线：权重原样不动。"""
    await _seed(session_factory, _event("e-1", "douyin", IN_WINDOW), _pcp("pcp-1"))
    before = await _weights(session_factory, "pcp-1")

    assert await _propose(session_factory, mapping=None) == 0
    assert await _candidates(session_factory) == []
    assert await _weights(session_factory, "pcp-1") == before


async def test_window_event_generates_ai_candidate_with_audit(session_factory):
    """窗口内事件 + 映射命中 ⇒ 一条 source=ai pending 候选，留审计，不写回权重。"""
    await _seed(session_factory, _event("e-1", "douyin", IN_WINDOW), _pcp("pcp-1"))
    before = await _weights(session_factory, "pcp-1")

    assert await _propose(session_factory, mapping=_MAPPING) == 1

    cands = await _candidates(session_factory)
    assert len(cands) == 1
    cand = cands[0]
    assert cand.pcp_id == "pcp-1"
    assert cand.source == "ai"
    assert cand.status == "pending"
    assert cand.proposed_weights == {"goal": 0.44, "hook": 0.34, "opening": 0.22}
    assert cand.change_list == [
        {
            "field": "hook",
            "old": 0.30,
            "new": 0.34,
            "reason": "ai PCP-SCORE recalc candidate",
        },
        {
            "field": "opening",
            "old": 0.26,
            "new": 0.22,
            "reason": "ai PCP-SCORE recalc candidate",
        },
    ]

    logs = await _audits(session_factory)
    assert len(logs) == 1
    assert logs[0].actor_id is None and logs[0].actor_roles is None
    assert logs[0].entity_id == cand.candidate_id

    # 红线：只产候选，不写回 pcp_weight_tables。
    assert await _weights(session_factory, "pcp-1") == before


async def test_pending_candidate_is_not_duplicated(session_factory):
    """同 PCP 已有 pending ⇒ 跳过（partial unique 语义，人工 Gate 未裁决前不叠加）。"""
    await _seed(
        session_factory,
        _event("e-1", "douyin", IN_WINDOW),
        _pcp("pcp-1"),
        PcpRecalcCandidate(
            candidate_id="cand-old",
            pcp_id="pcp-1",
            tenant_id="t1",
            product_space_id="ps-1",
            platform="douyin",
            source="manual",
            proposed_weights=dict(_WEIGHTS),
            change_list=[],
            status="pending",
        ),
    )

    assert await _propose(session_factory, mapping=_MAPPING) == 0
    assert [c.candidate_id for c in await _candidates(session_factory)] == ["cand-old"]


async def test_no_new_events_in_window_is_skipped(session_factory):
    """窗口外事件不触发：上一锚点前 / 本锚点后都不产候选。"""
    await _seed(
        session_factory,
        _event("e-old", "douyin", datetime(2026, 9, 20, 4, 0, tzinfo=UTC)),
        _event("e-late", "douyin", datetime(2026, 10, 10, 4, 0, tzinfo=UTC)),
        _pcp("pcp-1"),
    )

    assert await _propose(session_factory, mapping=_MAPPING) == 0
    assert await _candidates(session_factory) == []


async def test_delta_exceeding_recalc_step_is_rejected(session_factory):
    """单项变化超 platform.recalc_step 上限 ⇒ 整条候选跳过（对齐 manual 直编语义）。"""
    await _seed(session_factory, _event("e-1", "douyin", IN_WINDOW), _pcp("pcp-1"))

    mapping = {"算法调整": {"hook": 0.06}}  # 0.06 > step 0.05
    assert await _propose(session_factory, mapping=mapping) == 0
    assert await _candidates(session_factory) == []


async def test_all_deltas_below_suppress_threshold_are_skipped(session_factory):
    """全字段变化低于抑制阈值 ⇒ 视为噪声，不产候选。"""
    await _seed(session_factory, _event("e-1", "douyin", IN_WINDOW), _pcp("pcp-1"))

    mapping = {"算法调整": {"hook": 0.0005}}  # 0.0005 < suppress 0.001
    assert await _propose(session_factory, mapping=mapping) == 0
    assert await _candidates(session_factory) == []


async def test_proposed_sum_over_one_is_rejected(session_factory):
    """proposed Σ>1.0 被 validate_weights_17 拒绝（synthetic 只叠加、不归一化）。"""
    await _seed(
        session_factory,
        _event("e-1", "douyin", IN_WINDOW),
        PcpWeightTable(
            pcp_id="pcp-1",
            tenant_id="t1",
            product_space_id="ps-1",
            platform="douyin",
            weights={"goal": 1.0},
            status="active",
        ),
    )

    mapping = {"算法调整": {"hook": 0.2}}  # proposed = goal 1.0 + hook 0.2 ⇒ Σ=1.2
    assert await _propose(session_factory, mapping=mapping) == 0
    assert await _candidates(session_factory) == []
