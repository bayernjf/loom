"""KUP 提案载体骨架 service（L-08，Q63/Q64）。

只搭「提案 → 两级审批 → 对账」的状态机与审计；不接生成算法、不写回业务表：
- propose：KUP-PROPOSE synthetic 透传，生成规则默认空＝不产提案（禁臆造）。
- approve：Q64 两级审批校验 + Q63 记预期效果 + 记回滚点（写回规则原文未给【待补】，
  骨架只落状态与快照，不实际改写 G2 字段 / 原子 / 类目模板）。
- reject：记 reason。
- reconcile：对账标记（fulfilled / not_fulfilled）；「未兑现回滚」待写回规则后补。
"""

import json
from datetime import UTC, datetime

from sqlalchemy import select

from app.core.actor import Actor
from app.core.audit import append_audit
from app.core.kup.models import (
    APPROVAL_LEVEL,
    RECONCILED_FULFILLED,
    RECONCILED_NOT_FULFILLED,
    STATUS_APPROVED,
    STATUS_PENDING,
    STATUS_REJECTED,
    KupCandidate,
)
from app.core.model_registry import gateway
from app.core.model_registry.seeds import SCENE_KUP_PROPOSE
from app.core.rbac import require_any_role

AUDIT_ACTION_APPROVED = "kup.approved"
AUDIT_ACTION_REJECTED = "kup.rejected"
AUDIT_ACTION_RECONCILED = "kup.reconciled"

# 共享知识层（G2 字段/类目模板）是平台级对象，无租户归属；审计按项目惯例落到
# 平台租户标识，单产品权重仍用候选自身 tenant_id。
PLATFORM_TENANT = "_platform"


class KupNotFound(Exception):
    """提案不存在或状态不允许该操作。"""


def _now() -> datetime:
    return datetime.now(tz=UTC)


def approval_level_for(target_type: str) -> str:
    """Q64 两级审批分流：共享知识层 → platform_admin，单产品权重 → operations。"""
    level = APPROVAL_LEVEL.get(target_type)
    if level is None:
        raise ValueError(f"unknown kup target_type: {target_type}")
    return level


async def propose_kup_candidates(
    session, rules: dict | None
) -> int:
    """KUP-PROPOSE synthetic 透传：生成规则默认空＝不产提案（禁臆造）。

    rules 是调用方传入的候选结构（业务口径原文未给【待补】）；synthetic 替身
    只做结构透传、不内置「效果数据 → 改哪个字段/调哪个权重」的推断。
    """
    if not rules:
        return 0
    invocation = await gateway.invoke(session, SCENE_KUP_PROPOSE, {"rules": rules})
    result = json.loads(invocation.text)
    candidates = result.get("candidates") or []
    created = 0
    for item in candidates:
        if not isinstance(item, dict):
            continue
        target_type = item.get("target_type")
        if target_type not in APPROVAL_LEVEL:
            continue
        cand = KupCandidate(
            proposal_type=item["proposal_type"],
            target_type=target_type,
            target_id=item["target_id"],
            tenant_id=item.get("tenant_id"),
            product_space_id=item.get("product_space_id"),
            proposed_change=item.get("proposed_change") or {},
            reason=item.get("reason"),
            evidence=item.get("evidence"),
            confidence=item.get("confidence"),
            approval_level=approval_level_for(target_type),
            created_by="_kup_propose",
        )
        session.add(cand)
        created += 1
    if created:
        await session.flush()
    return created


async def approve_kup_candidate(
    session,
    candidate_id: str,
    actor: Actor,
    *,
    expected_effect: dict | None = None,
    rollback_point: dict | None = None,
    reconciliation_due_at: datetime | None = None,
) -> KupCandidate:
    """Q64 两级审批：按候选 approval_level 校验角色；Q63 记预期效果 + 回滚点。

    「2 周期对账」的周期口径原文未给【待补】，故 reconciliation_due_at 由调用方
    传入；写回业务表待业务规则后补（骨架不实际改目标对象）。
    """
    cand = await session.get(KupCandidate, candidate_id)
    if cand is None or cand.status != STATUS_PENDING:
        raise KupNotFound(candidate_id)
    require_any_role(actor, cand.approval_level)
    cand.status = STATUS_APPROVED
    cand.approved_by = actor.id
    cand.approved_at = _now()
    cand.expected_effect = expected_effect
    cand.rollback_point = rollback_point
    cand.reconciliation_due_at = reconciliation_due_at
    await append_audit(
        session,
        tenant_id=cand.tenant_id or PLATFORM_TENANT,
        actor_id=actor.id,
        actor_roles=actor.roles,
        action=AUDIT_ACTION_APPROVED,
        entity_type="kup_candidate",
        entity_id=candidate_id,
        detail={
            "target_type": cand.target_type,
            "target_id": cand.target_id,
            "approval_level": cand.approval_level,
        },
    )
    return cand


async def reject_kup_candidate(
    session, candidate_id: str, reason: str, actor: Actor
) -> KupCandidate:
    cand = await session.get(KupCandidate, candidate_id)
    if cand is None or cand.status != STATUS_PENDING:
        raise KupNotFound(candidate_id)
    require_any_role(actor, cand.approval_level)
    cand.status = STATUS_REJECTED
    cand.rejected_reason = reason
    cand.rejected_by = actor.id
    cand.rejected_at = _now()
    await append_audit(
        session,
        tenant_id=cand.tenant_id or PLATFORM_TENANT,
        actor_id=actor.id,
        actor_roles=actor.roles,
        action=AUDIT_ACTION_REJECTED,
        entity_type="kup_candidate",
        entity_id=candidate_id,
        detail={"reason": reason},
    )
    return cand


async def reconcile_kup_candidate(
    session, candidate_id: str, outcome: str, actor: Actor
) -> KupCandidate:
    """Q63 对账：fulfilled / not_fulfilled。未兑现的回滚待写回规则后补。"""
    if outcome not in (RECONCILED_FULFILLED, RECONCILED_NOT_FULFILLED):
        raise ValueError(f"invalid reconcile outcome: {outcome}")
    cand = await session.get(KupCandidate, candidate_id)
    if cand is None or cand.status != STATUS_APPROVED:
        raise KupNotFound(candidate_id)
    cand.reconciled_outcome = outcome
    cand.reconciled_at = _now()
    await append_audit(
        session,
        tenant_id=cand.tenant_id or PLATFORM_TENANT,
        actor_id=actor.id,
        actor_roles=actor.roles,
        action=AUDIT_ACTION_RECONCILED,
        entity_type="kup_candidate",
        entity_id=candidate_id,
        detail={"outcome": outcome},
    )
    return cand


async def list_kup_candidates(session, *, status: str | None = None) -> list[KupCandidate]:
    stmt = select(KupCandidate).order_by(KupCandidate.created_at.desc())
    if status:
        stmt = stmt.where(KupCandidate.status == status)
    return list((await session.scalars(stmt)).all())
