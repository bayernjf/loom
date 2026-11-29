"""L-08（段13 KUP 证据三关/两级审批/对账）载体骨架集成测试。

载体纪律（docs/33 §3）：只搭「提案 → 两级审批 → 对账」状态机；不接生成算法、
不写回业务表。approve/reject 按 Q64 分流角色，approve 记 Q63 预期效果 + 回滚点，
reconcile 只标 outcome（未兑现回滚待写回规则后补）。
"""

from datetime import UTC, datetime

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.actor import Actor
from app.core.db import Base
from app.core.kup.models import (
    STATUS_APPROVED,
    STATUS_PENDING,
    STATUS_REJECTED,
    KupCandidate,
)
from app.core.kup.service import (
    KupNotFound,
    approve_kup_candidate,
    list_kup_candidates,
    propose_kup_candidates,
    reconcile_kup_candidate,
    reject_kup_candidate,
)
from app.core.model_registry.models import (
    AIModel,
    AISceneRoute,
    SkillPrompt,
    SkillPromptVersion,
)
from app.core.model_registry.seeds import (
    KUP_PROPOSE_PROMPT_ID,
    KUP_PROPOSE_PROMPT_TEMPLATE,
    KUP_PROPOSE_PROMPT_VARIABLES,
    KUP_PROPOSE_PROMPT_VERSION,
    SCENE_KUP_PROPOSE,
    SYNTHETIC_MODEL_ID,
)
from app.core.models import AuditLog
from app.core.rbac import PermissionDenied
from app.main import app  # noqa: F401  (注册全部模型元数据，供 create_all)

_RULES_G2 = {
    "candidates": [
        {
            "proposal_type": "add",
            "target_type": "g2_field",
            "target_id": "g2-1",
            "proposed_change": {"field": "new_field"},
        }
    ]
}
_RULES_ATOM = {
    "candidates": [
        {
            "proposal_type": "promote",
            "target_type": "atom_weight",
            "target_id": "atom-1",
            "proposed_change": {"weight": 0.15},
        }
    ]
}

_OPS = Actor(id="ops-1", roles=["operations"])
_PLATFORM_ADMIN = Actor(id="admin-1", roles=["platform_admin"])


@pytest_asyncio.fixture
async def session_factory():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    # create_all 不跑迁移种子：KUP-PROPOSE 路由与 prompt 手动登记（照 test_pcp_ai_recalc_propose）。
    async with factory() as session:
        session.add_all(
            [
                AIModel(
                    model_id=SYNTHETIC_MODEL_ID,
                    model_code="synthetic-deterministic",
                    provider="synthetic",
                    status="active",
                ),
                AISceneRoute(scene=SCENE_KUP_PROPOSE, model_id=SYNTHETIC_MODEL_ID),
                SkillPrompt(
                    skill_id=SCENE_KUP_PROPOSE,
                    current_version=KUP_PROPOSE_PROMPT_VERSION,
                ),
                SkillPromptVersion(
                    version_id=KUP_PROPOSE_PROMPT_ID,
                    skill_id=SCENE_KUP_PROPOSE,
                    version=KUP_PROPOSE_PROMPT_VERSION,
                    template=KUP_PROPOSE_PROMPT_TEMPLATE,
                    variables={"vars": KUP_PROPOSE_PROMPT_VARIABLES},
                ),
            ]
        )
        await session.commit()
    yield factory
    await engine.dispose()


async def _propose(session_factory, rules) -> int:
    async with session_factory() as session:
        n = await propose_kup_candidates(session, rules)
        await session.commit()
    return n


async def _candidates(session_factory) -> list[KupCandidate]:
    async with session_factory() as session:
        return await list_kup_candidates(session)


async def _audits(session_factory, action: str) -> list[AuditLog]:
    async with session_factory() as session:
        from sqlalchemy import select

        return list(
            (
                await session.scalars(select(AuditLog).where(AuditLog.action == action))
            ).all()
        )


async def test_empty_rules_produces_nothing(session_factory):
    assert await _propose(session_factory, rules=None) == 0
    assert await _candidates(session_factory) == []


async def test_rules_create_candidate_with_approval_level(session_factory):
    """共享知识层（G2 字段）候选落库，approval_level 分流到 platform_admin。"""
    assert await _propose(session_factory, rules=_RULES_G2) == 1

    cands = await _candidates(session_factory)
    assert len(cands) == 1
    assert cands[0].status == STATUS_PENDING
    assert cands[0].approval_level == "platform_admin"
    assert cands[0].proposal_type == "add"
    assert cands[0].target_type == "g2_field"


async def test_atom_weight_candidate_requires_operations(session_factory):
    """单产品权重（原子）候选审批级 = operations（工程甲案）。"""
    assert await _propose(session_factory, rules=_RULES_ATOM) == 1
    assert (await _candidates(session_factory))[0].approval_level == "operations"


async def test_approve_shared_layer_denies_operations(session_factory):
    await _propose(session_factory, rules=_RULES_G2)
    candidate_id = (await _candidates(session_factory))[0].candidate_id

    async with session_factory() as session:
        with pytest.raises(PermissionDenied):
            await approve_kup_candidate(session, candidate_id, _OPS)


async def test_approve_records_expected_effect_and_rollback(session_factory):
    """Q63：批准记预期效果 + 回滚点；Q64：platform_admin 通过共享层。"""
    await _propose(session_factory, rules=_RULES_G2)
    candidate_id = (await _candidates(session_factory))[0].candidate_id

    due = datetime(2026, 12, 13, 0, 0, tzinfo=UTC)
    async with session_factory() as session:
        cand = await approve_kup_candidate(
            session,
            candidate_id,
            _PLATFORM_ADMIN,
            expected_effect={"gain": "+0.6%"},
            rollback_point={"field": "g2-1", "before": None},
            reconciliation_due_at=due,
        )
        await session.commit()

    assert cand.status == STATUS_APPROVED
    assert cand.approved_by == "admin-1"
    assert cand.expected_effect == {"gain": "+0.6%"}
    assert cand.rollback_point == {"field": "g2-1", "before": None}
    assert cand.reconciliation_due_at == due
    assert len(await _audits(session_factory, "kup.approved")) == 1


async def test_reject_records_reason(session_factory):
    await _propose(session_factory, rules=_RULES_ATOM)
    candidate_id = (await _candidates(session_factory))[0].candidate_id

    async with session_factory() as session:
        cand = await reject_kup_candidate(session, candidate_id, "证据不足", _OPS)
        await session.commit()

    assert cand.status == STATUS_REJECTED
    assert cand.rejected_reason == "证据不足"
    assert cand.rejected_by == "ops-1"
    assert len(await _audits(session_factory, "kup.rejected")) == 1


async def test_reconcile_marks_outcome(session_factory):
    await _propose(session_factory, rules=_RULES_ATOM)
    candidate_id = (await _candidates(session_factory))[0].candidate_id

    async with session_factory() as session:
        await approve_kup_candidate(session, candidate_id, _OPS)
        await session.commit()
    async with session_factory() as session:
        cand = await reconcile_kup_candidate(session, candidate_id, "fulfilled", _OPS)
        await session.commit()

    assert cand.reconciled_outcome == "fulfilled"
    assert cand.reconciled_at is not None
    assert len(await _audits(session_factory, "kup.reconciled")) == 1


async def test_reconcile_pending_candidate_raises(session_factory):
    await _propose(session_factory, rules=_RULES_ATOM)
    candidate_id = (await _candidates(session_factory))[0].candidate_id

    async with session_factory() as session:
        with pytest.raises(KupNotFound):
            await reconcile_kup_candidate(session, candidate_id, "fulfilled", _OPS)


async def test_invalid_reconcile_outcome_raises(session_factory):
    await _propose(session_factory, rules=_RULES_ATOM)
    candidate_id = (await _candidates(session_factory))[0].candidate_id

    async with session_factory() as session:
        await approve_kup_candidate(session, candidate_id, _OPS)
        await session.commit()
    async with session_factory() as session:
        with pytest.raises(ValueError):
            await reconcile_kup_candidate(session, candidate_id, "maybe", _OPS)
