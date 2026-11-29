"""PCP-SCORE 场景 synthetic 构造器与场景注册单测（L-05，段8 每周重算候选）。

构造器只按调用方传入的「事件→17 权重映射」机械叠加 delta，不内置业务语义；
映射缺失/不命中/零变化时给空候选（禁臆造）。
"""

from app.core.model_registry.synthetic import BUILDERS, build_pcp_score


def test_no_mapping_returns_empty():
    assert build_pcp_score({"_current_weights": {"hook": 0.1}}) == {
        "proposed_weights": None,
        "change_list": [],
        "reason": "no_mapping",
    }


def test_mapping_not_hit_returns_empty():
    out = build_pcp_score({
        "_current_weights": {"hook": 0.1},
        "_mapping": {"algo": {"hook": 0.05}},
        "_events": [{"event_type": "other"}],
    })
    assert out == {
        "proposed_weights": None,
        "change_list": [],
        "reason": "no_mapping",
    }


def test_delta_applied():
    out = build_pcp_score({
        "_current_weights": {"hook": 0.03, "opening": 0.05, "goal": 0.2},
        "_mapping": {"algo": {"hook": 0.05, "opening": -0.03}},
        "_events": [{"event_type": "algo"}],
    })
    assert out["proposed_weights"] == {"hook": 0.08, "opening": 0.02, "goal": 0.2}
    assert out["change_list"] == [
        {
            "field": "hook",
            "old": 0.03,
            "new": 0.08,
            "reason": "synthetic PCP-SCORE mapping delta",
        },
        {
            "field": "opening",
            "old": 0.05,
            "new": 0.02,
            "reason": "synthetic PCP-SCORE mapping delta",
        },
    ]


def test_multi_event_accumulates_delta():
    out = build_pcp_score({
        "_current_weights": {"hook": 0.03},
        "_mapping": {"a": {"hook": 0.05}, "b": {"hook": 0.02}},
        "_events": [{"event_type": "a"}, {"event_type": "b"}],
    })
    assert out["proposed_weights"] == {"hook": 0.1}
    assert out["change_list"] == [
        {
            "field": "hook",
            "old": 0.03,
            "new": 0.1,
            "reason": "synthetic PCP-SCORE mapping delta",
        },
    ]


def test_zero_delta_returns_no_change():
    out = build_pcp_score({
        "_current_weights": {"hook": 0.1},
        "_mapping": {"a": {"hook": 0.0}},
        "_events": [{"event_type": "a"}],
    })
    assert out == {
        "proposed_weights": None,
        "change_list": [],
        "reason": "no_change",
    }


def test_non_dict_events_ignored():
    out = build_pcp_score({
        "_current_weights": {"hook": 0.1},
        "_mapping": {"a": {"hook": 0.05}},
        "_events": ["not-a-dict", {"event_type": "a"}],
    })
    assert out["proposed_weights"] == {"hook": 0.15}


def test_registered_in_builders():
    assert BUILDERS["PCP-SCORE"] is build_pcp_score


def test_in_scene_codes():
    from app.core.model_registry.seeds import all_scene_codes

    assert "PCP-SCORE" in all_scene_codes()
