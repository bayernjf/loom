"""KUP-PROPOSE synthetic 替身与 Q64 两级审批分流单测（L-08，段13 载体骨架）。

替身只透传调用方传入的候选结构，不内置「效果数据 → 改哪个字段/调哪个权重」
推断；规则缺失/空时给空候选（禁臆造）。审批级映射按 Q64：共享知识层 → platform_admin，
单产品权重 → operations（原子权重归属为工程甲案，待业务确认）。
"""

import pytest

from app.core.kup.models import (
    TARGET_ATOM_WEIGHT,
    TARGET_CATEGORY_TEMPLATE,
    TARGET_G2_FIELD,
)
from app.core.kup.service import approval_level_for
from app.core.model_registry.synthetic import BUILDERS, build_kup_propose


def test_no_rules_returns_empty():
    assert build_kup_propose({"rules": {}}) == {"candidates": [], "reason": "no_rules"}


def test_rules_transparently_passed_through():
    rules = {
        "candidates": [
            {
                "proposal_type": "add",
                "target_type": "g2_field",
                "target_id": "g2-1",
                "proposed_change": {"field": "new_field"},
            }
        ]
    }
    assert build_kup_propose({"rules": rules}) == {"candidates": rules["candidates"]}


def test_registered_in_builders():
    assert BUILDERS["KUP-PROPOSE"] is build_kup_propose


def test_shared_knowledge_layer_requires_platform_admin():
    assert approval_level_for(TARGET_G2_FIELD) == "platform_admin"
    assert approval_level_for(TARGET_CATEGORY_TEMPLATE) == "platform_admin"


def test_single_product_weight_requires_operations():
    assert approval_level_for(TARGET_ATOM_WEIGHT) == "operations"


def test_unknown_target_type_raises():
    with pytest.raises(ValueError):
        approval_level_for("nope")
