"""段13 KUP 知识更新提案载体骨架（L-08，Q63/Q64）。

只搭「提案表 + 两级审批 + 对账回滚」的工程壳；KUP-PROPOSE 生成算法（效果数据 →
改哪个字段 / 调哪个权重）口径原文未给【待补，02 C1.70 / C1.88 禁臆造】，本骨架
不接生成、不写回业务表。approved 后的人工 Gate 裁决、对账、回滚点只做状态载体。
"""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Float, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, JSONType


def _uuid_pk() -> str:
    return str(uuid.uuid1())


# 提案类型（docs/04 §2.23）：add / promote / demote。
PROPOSAL_ADD = "add"
PROPOSAL_PROMOTE = "promote"
PROPOSAL_DEMOTE = "demote"
PROPOSAL_TYPES = (PROPOSAL_ADD, PROPOSAL_PROMOTE, PROPOSAL_DEMOTE)

# 目标类型（docs/04 §2.23）：G2 字段 / 原子权重 / 类目模板。
TARGET_G2_FIELD = "g2_field"
TARGET_ATOM_WEIGHT = "atom_weight"
TARGET_CATEGORY_TEMPLATE = "category_template"
TARGET_TYPES = (TARGET_G2_FIELD, TARGET_ATOM_WEIGHT, TARGET_CATEGORY_TEMPLATE)

# 状态：pending → approved / rejected（人工 Gate）。
STATUS_PENDING = "pending"
STATUS_APPROVED = "approved"
STATUS_REJECTED = "rejected"

# Q64 两级审批角色码（对齐 core/rbac）。
APPROVAL_OPERATIONS = "operations"
APPROVAL_PLATFORM_ADMIN = "platform_admin"

# Q64 两级审批映射：共享知识层（G2 字段 / 类目模板）→ platform_admin；
# 单产品权重 → operations。「原子权重」归属原文未明确（Q64 只列「单产品权重」与
# 「共享知识层（G2 字段/类目模板/通用底座）」），工程甲案：atom_weight 按单产品
# 权重 → operations【待业务确认，改值走配置中心热更、不改码】。
APPROVAL_LEVEL: dict[str, str] = {
    TARGET_G2_FIELD: APPROVAL_PLATFORM_ADMIN,
    TARGET_CATEGORY_TEMPLATE: APPROVAL_PLATFORM_ADMIN,
    TARGET_ATOM_WEIGHT: APPROVAL_OPERATIONS,
}

# 对账结果（Q63：批准记预期、2 周期对账）。
RECONCILED_FULFILLED = "fulfilled"
RECONCILED_NOT_FULFILLED = "not_fulfilled"


class KupCandidate(Base):
    """KUP 知识更新提案（Q63/Q64 载体骨架）。

    只承载提案结构与审批/对账/回滚状态；不内置生成算法、不写回业务表（见模块
    docstring）。target_id 不设 FK——target_type 对应不同业务表，骨架阶段不校验
    目标对象存在（写回规则原文未给【待补】）。
    """

    __tablename__ = "kup_candidates"

    candidate_id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=_uuid_pk
    )
    # 提案动作：add / promote / demote（docs/04 §2.23）。
    proposal_type: Mapped[str] = mapped_column(String(16), nullable=False)
    # 目标类型：g2_field / atom_weight / category_template（docs/04 §2.23）。
    target_type: Mapped[str] = mapped_column(String(32), nullable=False)
    # 目标对象 ID（字符串；骨架不校验存在性，写回规则待补）。
    target_id: Mapped[str] = mapped_column(String(36), nullable=False)
    # 提案归属：单产品权重带 tenant/PS；共享知识层可空（平台级）。
    tenant_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    product_space_id: Mapped[str | None] = mapped_column(
        String(36), nullable=True, index=True
    )
    # 提案变更内容（结构透传；add 加字段 / promote·demote 调权重 / 改模板）。
    proposed_change: Mapped[dict] = mapped_column(JSONType, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Q63 证据三关（样本数 / 增益差 / 连续周期），提案页明示「相关性非因果」。
    evidence: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default=STATUS_PENDING, index=True
    )
    # Q64 两级审批：由 target_type 分流（见 APPROVAL_LEVEL）。
    approval_level: Mapped[str] = mapped_column(String(32), nullable=False)
    # Q63 对账与回滚：批准时记预期效果 + 回滚点，2 周期后对账。
    expected_effect: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    rollback_point: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    reconciliation_due_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    reconciled_outcome: Mapped[str | None] = mapped_column(String(16), nullable=True)
    rejected_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    approved_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    approved_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    rejected_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    rejected_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    reconciled_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
