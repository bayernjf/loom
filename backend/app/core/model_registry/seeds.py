"""Q82/Q83/Q84/Q85/Q86 底座种子：合成确定性模型 + CAT-RECOG/PWC-BUILDER/
TYPE-MATCH/DIM-MERGE/CONFLICT-PRECHECK 场景路由与 Prompt v0.1，以及 Q86
ATOM-AFFINITY embedding 场景（无 Prompt）与合成 embedding 模型。

供 Alembic 迁移与测试共用（同 0008 平台种子模式）。仓库不持任何真实供应商
凭证：synthetic 驱动仅用于本地/测试的确定性替身，真模型由部署环境经注册页登记。
"""

import uuid

SYNTHETIC_MODEL_CODE = "synthetic-deterministic"
SYNTHETIC_EMBEDDING_MODEL_CODE = "synthetic-embedding"
SYNTHETIC_PROVIDER = "synthetic"
SCENE_CAT_RECOG = "CAT-RECOG"
SCENE_PWC_BUILDER = "PWC-BUILDER"
SCENE_TYPE_MATCH = "TYPE-MATCH"
SCENE_DIM_MERGE = "DIM-MERGE"
SCENE_CONFLICT_PRECHECK = "CONFLICT-PRECHECK"
SCENE_ATOM_AFFINITY = "ATOM-AFFINITY"

# 固定主键，便于迁移/测试/路由解析引用同一行。
SYNTHETIC_MODEL_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:ai-model:synthetic-deterministic"))
SYNTHETIC_EMBEDDING_MODEL_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:ai-model:synthetic-embedding"))
CAT_RECOG_PROMPT_VERSION = "v0.1"
CAT_RECOG_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:CAT-RECOG:v0.1"))
PWC_BUILDER_PROMPT_VERSION = "v0.1"
PWC_BUILDER_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PWC-BUILDER:v0.1"))
TYPE_MATCH_PROMPT_VERSION = "v0.1"
TYPE_MATCH_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:TYPE-MATCH:v0.1"))
DIM_MERGE_PROMPT_VERSION = "v0.1"
DIM_MERGE_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:DIM-MERGE:v0.1"))
CONFLICT_PRECHECK_PROMPT_VERSION = "v0.1"
CONFLICT_PRECHECK_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:CONFLICT-PRECHECK:v0.1"))

CAT_RECOG_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台的类目识别 Skill（CAT-RECOG）。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待识别产品资料】
$product_profile

【启用信号键】只允许输出这些键的 0..1 分：
$signal_keys

【候选类目（category_id 必须取自下表，conf 为 0..1 置信度，按置信度降序）】
$category_options

输出格式（industry 可省略；没有可信候选时 candidates 给空数组）：
{"signals": {"<signal_key>": 0.0}, "candidates": [{"category_id": "...", "conf": 0.0}], "industry": "general"}
"""

CAT_RECOG_PROMPT_VARIABLES = [
    "product_profile",
    "signal_keys",
    "category_options",
]

PWC_BUILDER_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段5 的 PWC-BUILDER Skill，为一个产品空间生成跨字段条件组合候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【已 Gate 通过的可用原子】（atom_id 必须取自下表；每行格式 atom_id | 维度 | 内容）
$approved_atoms

【启用中的内容目的 goals】（goals 取值只能来自下表，可给空数组）
$active_goals

【库容与待用池现状】容量 $capacity（null=无上限），当前待用 ready 数 $ready_count
【目标平台】$target_platforms

硬性规则：
1. 每个 combo 的 atom_ids 至少 2 个且必须来自至少 2 个不同维度；禁止跨产品空间原子。
2. 整批最多 $batch_limit 条；combo 之间原子集合不得完全重复。
3. 只输出 {"combos": [{"atom_ids": ["..."], "goals": ["..."]}]}；不要输出任何评分（logic_score/fit_score/weight 由下游 COMBO-VALIDATE/PWC-SCORING 处理）。
4. 没有可信组合时 combos 给空数组。
"""

PWC_BUILDER_PROMPT_VARIABLES = [
    "approved_atoms",
    "active_goals",
    "capacity",
    "ready_count",
    "target_platforms",
    "batch_limit",
]

TYPE_MATCH_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段2 的 TYPE-MATCH Skill，按 C7 四层兜底为已识别类目解析必填字段，仅在 G2 active 字段覆盖不足时提出 Layer4 新字段候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【目标类目】category_id 必须原样回传：
$category

【必填字段 fid 列表】required_fids 必须原样回传（同集合同顺序），禁止 fid:'-'：
$required_fids

【Layer1 本类目已 approved 模板】
$own_template

【Layer2 approved 兄弟模板计数】$sibling_summary
【Layer3 G2 active 覆盖现状】（floor=$coverage_floor）
$g2_coverage

硬性规则：
1. l4_proposals 只为 Layer3 未覆盖的必填 fid 提新字段，每条必须含非空 field_name，可附 definition。
2. 禁止输出任何 confidence/score/weight/fid/status/source_route 等字段；新字段不打置信分。
3. Layer3 覆盖已达 floor 或无可信新字段时 l4_proposals 给空数组。
4. 只输出 {"category_id": "...", "required_fids": ["..."], "l4_proposals": [{"field_name": "...", "definition": "..."}]}。
"""

TYPE_MATCH_PROMPT_VARIABLES = [
    "category",
    "required_fids",
    "own_template",
    "sibling_summary",
    "coverage_floor",
    "g2_coverage",
]

DIM_MERGE_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段3 的 DIM-MERGE Skill：综合 FIELDPOOL-PLAN 规划框架与 DIM-SOURCE 来源结果，为一个产品空间产出合并后的完整字段池方案。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（profile_snapshot 唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（敏感行业方案必含 risk_control 维度，Q11；行业标签：$industry_tag）

【启用中的来源路由】（source_route 只能取自下表，未知/停用路由一律拒绝，DIM-SOURCE failure_policy）
$enabled_routes

【G2 active 字段】（fid 只能复用下表内字段；提新字段时不要给 fid，改给 definition）
$active_g2_fields

【灵感库条目】（source_route 取 common_inspiration / product_inspiration 时，只能引用下列真实条目：
通用层对该租户所有产品共享，产品专属层仅本产品可用；source_ref 写 inspiration:<entry_id>；
列表为空时不得编造，改走 user_input 或 category_template 等其它来源）
$inspiration_entries

【硬性边界】维度数 $dim_range（PT-FP-PLAN/Q12）；目标原子数 $target_atom_range（Q15），target_atom_min/target_atom_max 必须原样回传。
每条维度必须含非空 field_name、role（product_attribute 或 risk_control，且 ≥1 条 product_attribute）、source_route、confidence（0..1 置信度，<0.85 仅转人工细看 Q9）、source_ref（依据红线 line 14081：只许引用上表资料中的真实来源，如 g2:<fid>、product_profile:<资料键>、industry_tag:<标签>；禁止编造）。
similarity/related_fid 可省略（疑似重复 ≥0.9 仅标记，Q10，人工终裁）。

只输出：
{"target_atom_min": 0, "target_atom_max": 0, "dimensions": [{"field_name": "...", "role": "product_attribute", "source_route": "...", "confidence": 0.0, "source_ref": "...", "fid": "...", "similarity": 0.0, "related_fid": "...", "definition": "..."}]}
"""

DIM_MERGE_PROMPT_VARIABLES = [
    "product_profile",
    "sensitive_industry",
    "industry_tag",
    "enabled_routes",
    "active_g2_fields",
    "inspiration_entries",
    "dim_range",
    "target_atom_range",
]

# L-07 第一路 connector：DIM-MERGE v0.3 追加 G1 已审核类目模板变量。v0.1 保留
# 历史种子内容不动；存量库由 0068 迁移发布 v0.3 并切换 current_version。
DIM_MERGE_PROMPT_CATEGORY_VERSION = "v0.3"
DIM_MERGE_PROMPT_CATEGORY_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:DIM-MERGE:v0.3")
)
DIM_MERGE_PROMPT_CATEGORY_TEMPLATE = """你是 Loom 私域内容生产平台段3 的 DIM-MERGE Skill：综合 FIELDPOOL-PLAN 规划框架与 DIM-SOURCE 来源结果，为一个产品空间产出合并后的完整字段池方案。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（profile_snapshot 唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（敏感行业方案必含 risk_control 维度，Q11；行业标签：$industry_tag）

【启用中的来源路由】（source_route 只能取自下表，未知/停用路由一律拒绝，DIM-SOURCE failure_policy）
$enabled_routes

【G2 active 字段】（fid 只能复用下表内字段；提新字段时不要给 fid，改给 definition）
$active_g2_fields

【灵感库条目】（source_route 取 common_inspiration / product_inspiration 时，只能引用下列真实条目：
通用层对该租户所有产品共享，产品专属层仅本产品可用；source_ref 写 inspiration:<entry_id>；
列表为空时不得编造，改走 user_input 或 category_template 等其它来源）
$inspiration_entries

【G1 类目模板】（source_route 取 category_template 时，只能引用下列已审核模板字段；
source_ref 写 category_template:<fid>；列表为空时不得编造，改走 user_input 或其它来源）
$category_template_entries

【硬性边界】维度数 $dim_range（PT-FP-PLAN/Q12）；目标原子数 $target_atom_range（Q15），target_atom_min/target_atom_max 必须原样回传。
每条维度必须含非空 field_name、role（product_attribute 或 risk_control，且 ≥1 条 product_attribute）、source_route、confidence（0..1 置信度，<0.85 仅转人工细看 Q9）、source_ref（依据红线 line 14081：只许引用上表资料中的真实来源，如 g2:<fid>、product_profile:<资料键>、industry_tag:<标签>、category_template:<fid>；禁止编造）。
similarity/related_fid 可省略（疑似重复 ≥0.9 仅标记，Q10，人工终裁）。

只输出：
{"target_atom_min": 0, "target_atom_max": 0, "dimensions": [{"field_name": "...", "role": "product_attribute", "source_route": "...", "confidence": 0.0, "source_ref": "...", "fid": "...", "similarity": 0.0, "related_fid": "...", "definition": "..."}]}
"""

DIM_MERGE_PROMPT_CATEGORY_VARIABLES = [
    *DIM_MERGE_PROMPT_VARIABLES,
    "category_template_entries",
]

# L-07 第二路：DIM-MERGE v0.4 追加合规风险词条变量；v0.3 保留不动，存量库由
# 0069 迁移发布 v0.4 并切换 current_version。
DIM_MERGE_PROMPT_COMPLIANCE_VERSION = "v0.4"
DIM_MERGE_PROMPT_COMPLIANCE_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:DIM-MERGE:v0.4")
)
_DIM_MERGE_COMPLIANCE_SECTION = """【合规风险词条】（source_route 取 compliance_risk 时，只能引用下列当前生效词条；
source_ref 写 compliance_risk:<entry_id>；列表为空时不得编造，改走 user_input 或其它来源）
$compliance_risk_entries

"""
DIM_MERGE_PROMPT_COMPLIANCE_TEMPLATE = DIM_MERGE_PROMPT_CATEGORY_TEMPLATE.replace(
    "【硬性边界】", _DIM_MERGE_COMPLIANCE_SECTION + "【硬性边界】"
).replace(
    "category_template:<fid>；禁止编造",
    "category_template:<fid>、compliance_risk:<entry_id>；禁止编造",
)
DIM_MERGE_PROMPT_COMPLIANCE_VARIABLES = [
    *DIM_MERGE_PROMPT_CATEGORY_VARIABLES,
    "compliance_risk_entries",
]

# L-07 第三路：DIM-MERGE v0.5 追加案例证据变量。v0.3/v0.4 保留不动，
# 存量库由 0070 迁移发布 v0.5 并切换 current_version。
DIM_MERGE_PROMPT_CASE_EVIDENCE_VERSION = "v0.5"
DIM_MERGE_PROMPT_CASE_EVIDENCE_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:DIM-MERGE:v0.5")
)
_DIM_MERGE_CASE_EVIDENCE_SECTION = """【案例证据】（source_route 取 case_evidence 时，只能引用下列同类好内容/案例；
source_ref 写 case_evidence:<case_id>；列表为空时不得编造，改走 user_input 或其它来源）
$case_evidence_entries

"""
DIM_MERGE_PROMPT_CASE_EVIDENCE_TEMPLATE = (
    DIM_MERGE_PROMPT_COMPLIANCE_TEMPLATE.replace(
        "【硬性边界】",
        _DIM_MERGE_CASE_EVIDENCE_SECTION + "【硬性边界】",
    ).replace(
        "category_template:<fid>、compliance_risk:<entry_id>；禁止编造",
        "category_template:<fid>、compliance_risk:<entry_id>、case_evidence:<case_id>；禁止编造",
    )
)
DIM_MERGE_PROMPT_CASE_EVIDENCE_VARIABLES = [
    *DIM_MERGE_PROMPT_COMPLIANCE_VARIABLES,
    "case_evidence_entries",
]

CONFLICT_PRECHECK_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段4 WF-03 的 CONFLICT-PRECHECK Skill：为一个产品空间的字段池原子批量补池（ATOM-EXPAND 生产契约）。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（当批目标条数 $batch_size：敏感行业默认 20，否则默认 50，Q14）

【本空间已选中的维度】（dimension_id 必须取自下表；不得向未选中维度投原子）
$selected_dimensions

【各维度已 Gate 通过/冻结的原子】（禁止与其规范文本重复；事实类原子遵守全局唯一，line 11189）
$approved_atoms

【目标原子数区间】$target_range（已达 target_atom_max 时本次补池不应被触发，Q15）

硬性规则：
1. 整批不超过 $batch_size 条；batch_size 必须原样回传；每条必须含非空 content、dimension_id（必须在上表内）、ai_risk（low|medium|high 三档之一，Q17 双轨：词表命中由平台强制覆核，只升不降）。
2. 证据纪律：claim 类原子若资料中没有可引用证据，不要编造 evidence；缺证据的原子平台会转 pending_evidence（Q18，7 日补证窗口）。
3. fact 类原子（fact_type 仅可取 capacity|ingredient|concentration|wart_type|brand，line 11189）全局单一使用，拿不准就不要输出 fact_type。
4. 禁止输出 affinity、cluster_id、score、status 等字段；亲和度与成簇由平台依据向量本地计算（Q16/Q19），模型输出的任何此类字段都会被剥离。
5. 批内规范文本不得重复；没有可信原子时 items 给空数组。

只输出：
{"batch_size": 0, "items": [{"content": "...", "dimension_id": "...", "ai_risk": "low", "evidence": "...", "fact_type": "capacity"}]}
"""

CONFLICT_PRECHECK_PROMPT_VARIABLES = [
    "product_profile",
    "sensitive_industry",
    "batch_size",
    "selected_dimensions",
    "approved_atoms",
    "target_range",
]

# Q18：段4 缺证据候选的 AI 补证据一轮（operations 显式触发，真模型调用不自动）。
SCENE_ATOM_EVIDENCE = "ATOM-EVIDENCE"
ATOM_EVIDENCE_PROMPT_VERSION = "v0.1"
ATOM_EVIDENCE_PROMPT_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:ATOM-EVIDENCE:v0.1")
)

ATOM_EVIDENCE_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段4 的 ATOM-EVIDENCE Skill：为一个缺证据的原子候选补一轮证据。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待补证据的原子候选】
内容：$content
风险等级：$risk_level
事实类型：$fact_type（空字符串表示通用人类表达原子）

硬性规则（Q18 v0.1 工程口径，原文未给）：
1. 证据必须来自候选内容可直接支撑的事实来源/场景描述，禁止臆造文献、禁止伪造外部链接。
2. 证据为一段可读的中文说明（约 50–200 字），说明该表达成立的依据。
3. 只输出 {"evidence": "..."}；无法给出合规证据时 evidence 给空字符串。
4. 该证据仍需人工 Gate 复核，不因 AI 补证自动放行。
"""

ATOM_EVIDENCE_PROMPT_VARIABLES = ["content", "risk_level", "fact_type"]

SCENE_ARTICLE_GEN = "ARTICLE-GEN"
ARTICLE_GEN_PROMPT_VERSION = "v0.1"
ARTICLE_GEN_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:ARTICLE-GEN:v0.1"))

ARTICLE_GEN_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段12 的 ARTICLE-GEN Skill：只读消费一个 final_id 的 FCW 原料，生成一篇内容正文。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【FCW 原料】
$materials

目标语言：$language

硬性规则：
1. 只使用上面原料，不重新决策上游、不重新打分、不加入 FCW 之外的原子（PT-ART-GEN-V1.5）。
2. 只输出 {"body": "..."}；body 为字符串（含标题与正文）。
3. 无可用原料时 body 给空字符串。
4. 正文必须使用「目标语言」撰写（Q58 每语言版为独立成品）；不得混入其他语言。
"""

ARTICLE_GEN_PROMPT_VARIABLES = ["materials", "language"]

SCENE_ARTICLE_QC = "ARTICLE-QC"
ARTICLE_QC_PROMPT_VERSION = "v0.1"
ARTICLE_QC_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:ARTICLE-QC:v0.1"))

ARTICLE_QC_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段12 的 ARTICLE-QC Skill：对一篇已生成正文做 AI 质量评估，只打分、不改写正文。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待评估正文】
$body

目标语言：$language

硬性规则：
1. 只依据上面正文评分，不臆造原料、不改写正文。
2. 只输出 {"score": 0..1 的数值, "issues": [{"code": "...", "message": "..."}]}；无问题时 issues 为空数组。
3. score 为综合质量分（可读性/相关性/完整度）；该分仅作人工审阅的辅助参考（Q57 降级口径），不是自动发证或自动驳回的硬门槛。
"""

ARTICLE_QC_PROMPT_VARIABLES = ["body", "language"]

SCENE_ARTICLE_SEMANTIC = "ARTICLE-SEMANTIC-CHECK"
ARTICLE_SEMANTIC_PROMPT_VERSION = "v0.1"
ARTICLE_SEMANTIC_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:ARTICLE-SEMANTIC-CHECK:v0.1"))

ARTICLE_SEMANTIC_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段12 的 ARTICLE-SEMANTIC-CHECK Skill：CONTENT-COMPLIANCE 二次复检（Q59）四项中的第②项「语义级检测」。词库扫描已查过字面违禁词，你只负责词库字面匹配抓不到的语义层面问题；只做检测、不改写正文。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待检测正文】
$body

目标语言：$language

检测维度（v0.1 工程口径，待业务方校准）：
1. unsubstantiated_claim：无法从产品事实推出的功效/承诺性语义（暗示疗效、保证收益等）。
2. absolute_guarantee：绝对化/保证性语义（「100%」「必」「根治」「永久」等同义表达，即使未命中词库字面）。
3. off_material_exaggeration：夸大、臆造白名单原料之外的事实或参数。
4. misleading_ambiguity：误导性省略、歧义、易使受众产生错误预期的表述。

硬性规则：
1. 只依据上面正文判断，不臆造产品事实，不改写正文。
2. 只输出 {"findings": [{"code": "上述四个 code 之一", "message": "中文问题说明", "excerpt": "正文中对应的原文片段，没有则给空字符串"}]}；未发现语义问题时 findings 为空数组。
3. 该检测结果仅作客户审阅与运营清洗的辅助参考（Q121 定稿 advisory），不是自动发证或驳回的硬门槛；确定性词库 ban 的硬阻断不受影响。
"""

ARTICLE_SEMANTIC_PROMPT_VARIABLES = ["body", "language"]

SCENE_VIDEO_GEN = "VIDEO-GEN"
VIDEO_GEN_PROMPT_VERSION = "v0.1"
VIDEO_GEN_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:VIDEO-GEN:v0.1"))

VIDEO_GEN_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段12 的 VIDEO-GEN Skill：只读消费一个 final_id 的 FCW 原料，生成视频内容。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【FCW 原料】
$materials

目标语言：$language

硬性规则：
1. 只使用上面原料，不重新决策上游、不加入 FCW 之外的内容（PT-ART-GEN-V1.5 同族只读消费）。
2. 只输出 {"video_ref": "..."}；video_ref 为生成视频的存储引用字符串。
3. 无可用原料时 video_ref 给空字符串。
4. 视频的语音与字幕必须使用「目标语言」；不得混入其他语言。
"""

VIDEO_GEN_PROMPT_VARIABLES = ["materials", "language"]

SCENE_PLATFORM_ADAPTER = "PLATFORM-ADAPTER"
PLATFORM_ADAPTER_PROMPT_VERSION = "v0.1"
PLATFORM_ADAPTER_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PLATFORM-ADAPTER:v0.1"))

PLATFORM_ADAPTER_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段7 的 PLATFORM-ADAPTER Skill：只读消费 frozen PWS 快照、目标平台的 active 规则与近期动态信号，给出平台适配建议。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【Frozen PWS 快照】
$pws

【目标平台 active 规则命中（按 Q36 selector 语义已由调用方算好）】
$platform_rules

【active 动态信号（Q37 运营手工登记）】
$dynamic_events

硬性规则（PT-PLATFORM-ADAPTER-V1.0）：
1. 只读 frozen PWS；禁止消费 pending PWC/PWS；禁止输出成稿（正文/脚本/标题）；禁止生成 final_id。
2. 必须返回 JSON：{"missing": bool, "decision": "allow|downgrade|block|pending_review", "reason": "...", "refs": ["..."], "gate": "pending_review"}。
3. 无 frozen PWS 时返回 {"missing": true, "reason": "no_frozen_pws"}，不造假数据。
4. AI 输出一律 gate=pending_review，需 HumanGate（平台审核员）裁决。
5. decision=pending_review 表示存在动态信号等变化、无法机械判定，须人工复核。
6. 降级动作与四维权重按既有配置（Q38/Q34）口径，不自行发明。
"""

PLATFORM_ADAPTER_PROMPT_VARIABLES = ["pws", "platform_rules", "dynamic_events"]


SCENE_PCP_SCORE = "PCP-SCORE"
PCP_SCORE_PROMPT_VERSION = "v0.1"
PCP_SCORE_PROMPT_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PCP-SCORE:v0.1"))

PCP_SCORE_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段8 的 PCP-SCORE Skill：根据本周新生效的动态信号与配置中心提供的映射规则，为 active PCP 权重表生成重算候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【当前 PCP 权重（17 池，Σ≤1.0）】
$current_weights

【本周新生效动态信号】
$events

【事件→17 字段权重映射规则】（配置中心提供；缺失时禁止臆造，直接给空候选）
$mapping

硬性规则（L-05，段8 PT-PCP-V1.5 每周重算）：
1. 只按上面映射规则机械应用 delta；映射缺失或不命中任何事件时 proposed_weights 给 null、change_list 给空数组。
2. 权重键必须落在 17 池内：goal/action/struct/intensity/rhythm/tone/emotion/style/perspective/stage/title/hook/opening/mid1/mid2/mid3/ending；不得新增池外键。
3. change_list 只为有变化的字段给出 old/new 对照；无变化的字段不列。
4. 只输出 {"proposed_weights": {...}|null, "change_list": [{"field": "...", "old": 0.0, "new": 0.0, "reason": "..."}]}。
5. 结果仅供人工 Gate 裁决，不自动写回 pcp_weight_tables。
"""

PCP_SCORE_PROMPT_VARIABLES = ["current_weights", "events", "mapping"]


SCENE_KUP_PROPOSE = "KUP-PROPOSE"
KUP_PROPOSE_PROMPT_VERSION = "v0.1"
KUP_PROPOSE_PROMPT_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:KUP-PROPOSE:v0.1")
)

KUP_PROPOSE_PROMPT_TEMPLATE = """你是 Loom 私域内容生产平台段13 的 KUP-PROPOSE Skill：根据调用方提供的生成规则，为知识数据资产生成更新提案（KUP）。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【生成规则】（调用方提供；缺失时禁止臆造，直接给空候选）
$rules

硬性规则（L-08，段13 Q63/Q64）：
1. 只按上面规则透传候选结构；规则缺失或空时 candidates 给空数组。
2. 每条候选必须含 proposal_type（add/promote/demote）、target_type（g2_field/atom_weight/category_template）、target_id、proposed_change。
3. 证据三关（样本≥30、增益差≥0.5%、连续 2 周期）与两级审批由 service 层校验，生成时不臆造。
4. 只输出 {"candidates": [{"proposal_type": "...", "target_type": "...", "target_id": "...", "proposed_change": {...}}]}。
5. 结果仅供人工 Gate 裁决（Q64 两级审批），不自动改数据资产。
"""

KUP_PROPOSE_PROMPT_VARIABLES = ["rules"]


# ===========================================================================
# WF-07 AI 选包四 Skill（段9；规格定稿 docs/12 §3.2，Q326 模型网关场景注册）
# 四 Skill 只产字典值候选＋置信度，AI 不自动裁决；输出全部从已落字典取值，
# 字典缺失不产出（禁臆造）。本批只注册场景（synthetic 路由），触发/候选/采用
# 操作面随 design 候选档裁决后另点工。
# ===========================================================================

SCENE_PT_CONTENT_GOAL_PLAN = "PT-CONTENT-GOAL-PLAN"
PT_CONTENT_GOAL_PLAN_VERSION = "v0.1"
PT_CONTENT_GOAL_PLAN_PROMPT_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PT-CONTENT-GOAL-PLAN:v0.1")
)
PT_CONTENT_GOAL_PLAN_TEMPLATE = """你是 Loom 私域内容生产平台段9 WF-07 的 PT-CONTENT-GOAL-PLAN Skill：根据产品资料与目标平台/发布位，规划内容目的候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料】
$profile_snapshot

目标平台：$platform
发布位：$slot
行业标签：$industry_tag
敏感行业标记：$sensitive

硬性规则（PT-CONTENT-GOAL-PLAN-v0.1）：
1. 只输出 {"goals": [{"goal": "<目的码>", "confidence": <0..1>}]}；最多 3 个候选，按置信度降序。
2. goal 必须取自 ContentGoal 活跃字典；不得编造字典外目的码。
3. 无活跃目的字典时输出 {"goals": []}，不造假。
4. confidence 为 0..1 的数值，须给出真实判断。
5. 候选仅供人工裁决，不自动决定内容目的。
"""
PT_CONTENT_GOAL_PLAN_VARIABLES = [
    "profile_snapshot", "platform", "slot", "industry_tag", "sensitive",
]

SCENE_PT_STRUCT_MATCH = "PT-STRUCT-MATCH"
PT_STRUCT_MATCH_VERSION = "v0.1"
PT_STRUCT_MATCH_PROMPT_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PT-STRUCT-MATCH:v0.1")
)
PT_STRUCT_MATCH_TEMPLATE = """你是 Loom 私域内容生产平台段9 WF-07 的 PT-STRUCT-MATCH Skill：根据产品资料与发布位约束，匹配内容结构候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料】
$profile_snapshot

【发布位约束（字数上限/时长区间）】
$slot

硬性规则（PT-STRUCT-MATCH-v0.1）：
1. 只输出 {"structures": [{"structure": "<结构值>", "confidence": <0..1>, "partial": <bool>}]}；最多 2 个候选。
2. structure 必须取自 17 池 struct 池活跃字典；不得编造字典外取值。
3. 发布位约束不满足时该候选 "partial": true（不直接剔除，交下游判断）；满足为 false。
4. 无活跃 struct 池字典时输出 {"structures": []}。
5. 候选仅供人工裁决，不自动决定内容结构。
"""
PT_STRUCT_MATCH_VARIABLES = ["profile_snapshot", "slot"]

SCENE_PT_TONE_STYLE = "PT-TONE-STYLE"
PT_TONE_STYLE_VERSION = "v0.1"
PT_TONE_STYLE_PROMPT_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PT-TONE-STYLE:v0.1")
)
PT_TONE_STYLE_TEMPLATE = """你是 Loom 私域内容生产平台段9 WF-07 的 PT-TONE-STYLE Skill：根据内容目的、目标平台与行业标签，确定语气与风格。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

内容目的：$goal
目标平台：$platform
行业标签：$industry_tag

硬性规则（PT-TONE-STYLE-v0.1）：
1. 只输出 {"tone": "<语气值>", "style": "<风格值>"}；两个维度各 1 个取值。
2. tone 必须取自 17 池 tone 池活跃字典，style 必须取自 style 池活跃字典；不得编造字典外取值。
3. 缺内容目的时不得自行默认填充，返回错误。
4. 组合合法性由 WF-07 确定性三元组调度侧兜底。
5. 结果仅供人工裁决，不自动生效。
"""
PT_TONE_STYLE_VARIABLES = ["goal", "platform", "industry_tag"]

SCENE_PT_CONTENT_GOAL_TAG = "PT-CONTENT-GOAL-TAG"
PT_CONTENT_GOAL_TAG_VERSION = "v0.1"
PT_CONTENT_GOAL_TAG_PROMPT_ID = str(
    uuid.uuid5(uuid.NAMESPACE_URL, "loom:skill-prompt:PT-CONTENT-GOAL-TAG:v0.1")
)
PT_CONTENT_GOAL_TAG_TEMPLATE = """你是 Loom 私域内容生产平台段9 WF-07 的 PT-CONTENT-GOAL-TAG Skill：对已生成内容确认其内容目的标签。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【已生成内容（正文文本/视频描述）】
$body

声明目的：$goal

硬性规则（PT-CONTENT-GOAL-TAG-v0.1）：
1. 只输出 {"goal": "<目的码>", "confirmed": <bool>, "confidence": <0..1>}。
2. 仅对已生成内容操作；内容缺失时返回错误，不臆造标签。
3. goal 必须取自 ContentGoal 活跃字典；不得编造字典外目的码。
4. confidence 不足阈值时仍可给出 goal，但须如实反映置信度。
5. 结果仅供人工裁决，不自动改写目的。
"""
PT_CONTENT_GOAL_TAG_VARIABLES = ["body", "goal"]


def all_scene_codes() -> tuple[str, ...]:
    """本模块声明的全部 SCENE_* 场景码（Q193：供指标预置零序列用）。

    走 vars() 扫描而非再抄一份清单，是为了让"新增场景忘了登记"只能以一种方式发生：
    常量名不以 SCENE_ 开头——而 tests/unit/test_business_metrics.py 有守卫比对两者。
    """
    return tuple(sorted(
        value
        for name, value in globals().items()
        if name.startswith("SCENE_") and isinstance(value, str)
    ))
