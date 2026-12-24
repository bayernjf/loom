# Loom Python 后端迁移 TypeScript 方案（2026-12-22）

> 状态：**迁移代码已收口（2026-12-24）；本稿保留为迁移设计与验收口径记录**。`backend-ts/` 已覆盖 275/275 operations，73 个测试文件 / 186 passed，`scripts/verify.sh` 通过（`e3b2b75`；进展证据见 `docs/36`）；Python 后端代码按 owner 2026-12-24 决策保留不删、仅作参考/对照 oracle/必要时回滚，不再承担后续产品需求与功能迭代；后续新功能、修复与验收只改 `backend-ts/`。运行切流/部署切换不在本轮收口范围。
> 范围：`loom/backend/` Python（FastAPI）→ TypeScript/Node；`frontend/`、`runtime/`、`eval/` 数据资产不重写。
> 关联：姊妹方案见 atlas 仓 `docs/145-Python后端迁移TypeScript方案-2026-12-22.md`；配套 spike 实施方案见本仓 `docs/35_L0技术验证spike实施方案-2026-12-22.md`；组合级待办 `T0-PY` 见 bayjf 仓 `docs/tier0/handoff.md`。
> 排序约束（owner 2026-12-22）：atlas / loom 完成去 Python 前**不得迭代其他任务**（含 Tier 0 第三部分 MVP 接入）；**Loom L0 → Atlas S0 是下一项工作**。本约束取代此前「排在第三部分 MVP 之后 / 不是第三部分前置条件 / 时机待拍板」的口径。
> 决策原则：先兼容、后替换；冻结功能口径；一次一个垂直切片；共享数据库、单一写入方；**验收终点是 `backend-ts` 独立承担运行与后续产品迭代，「只迁读面」不是合法终点**。
> owner 决策（2026-12-24）：**Python 后端代码（`backend/`）保留不删（后续也不计划删除），作为参考、对照 oracle 与必要时回滚路径；Python 不再承担后续产品需求与功能迭代，后续新功能/修复/验收只改 `backend-ts/`。** 因此 L5 只切运行与 CI，不再要求删除 Python 源码。

## 1. 结论先行

- **loom 比 atlas 更适合先迁**：依赖没有 LangGraph、LiteLLM、Playwright、MCP 运行时；核心是 FastAPI CRUD + 后台 worker + PG/Redis/S3。它是 `T0-PY` 顺序中的第一站，L0 产出的 TS 公共约定（Fastify/Zod、夹具、迁移模板）直接复用于 Atlas S0–S1。
- **建议目标栈**：Node 22 LTS + TypeScript strict + **Fastify + Zod**（与 zeus/atlas 方案对齐）+ `pg` + **Kysely**；Redis 用 `ioredis`；对象存储用 AWS SDK v3；Excel 用 ExcelJS；OTel 用 OpenTelemetry JS。Node 22 与 000mycodes 既有 TS 仓一致（zeus / model-hub `.nvmrc=22`、本仓 `frontend/Dockerfile` `node:22-slim`、`@bayjf/model-kit` engines `>=22.0.0`）；如需统一升 Node 24 由 owner 另行决策。
- **先冻结 Alembic 0072 为 SQL 基线**（`schema.sql` + `seed.sql`），后续由 TS 迁移运行器接管，不为 TypeScript 重写 73 个 Alembic revision 的 Python 逻辑。
- **迁移不改变业务口径**：`L-05` / `L-06` / `L-08` 的 blocked 项维持原状；迁移只保证现有行为一致，不顺手补功能。
- **切流前必须有**：OpenAPI 全路径清单、真 PG16 迁移基线对照、Fernet 跨语言夹具、worker 排空协议与单写入开关、回滚演练。

## 2. 当前基线（2026-12-22 实测）

| 项 | 现状 |
| --- | --- |
| 语言/框架 | Python 3.12；FastAPI 0.115、uvicorn、Pydantic 2、pydantic-settings |
| 代码规模 | `backend/app` 271 个 `.py`、`backend/tests` 190 个 `.py`；app 约 42.1k 行、测试约 44.9k 行；约 276 处路由装饰器；OpenAPI 实测 232 paths / 275 operations（`backend-ts/fixtures/openapi-routes.json`） |
| 数据层 | SQLAlchemy 2 async + asyncpg；Alembic 版本目录 73 个文件、head `0072_kup_candidate_skeleton`；PostgreSQL 16 + pgvector；业务表 77／列 845（最新口径） |
| 缓存/对象/队列 | Redis（缓存、分布式锁 `loom:lock:*`、Streams、Pub/Sub 配置广播）；S3（boto3） |
| 后台 worker | `app/core/exports/worker.py`、`app/core/imports/worker.py`、`app/core/model_registry/c1_worker.py`、`app/core/restock/worker.py`、`app/core/sla/scheduler.py`、`app/final/fcw_worker/worker.py`；主进程 lifespan 内循环 + env 开关 |
| 模型接入 | `model-hub-client`（tag `python-client-v0.3.0`）；本地模型网关/场景预算/Prompt 版本化 |
| 安全/鉴权 | staff PAT、Agent Key（SHA-256 哈希 + 前缀）、客户 token、内部 Actor/RBAC；出站 AI Key 用 **Fernet** 加密存库 |
| 文件 | imports CSV/Excel `.xlsx` 上传（`openpyxl` 仅用于 effects 回填导入解析，无 xlsx 导出）、exports 异步任务 + 分页/行数上限 |
| 可观测 | OpenTelemetry Python SDK/OTLP HTTP；`/healthz`；`/metrics`（monitoring overlay） |
| 外部协议/网关 | Caddy 网关（`/api/*`、顶层 `POST /mcp`、`/.well-known/*`）；A2A（plan 模式）、MCP；HTTP 面 232 paths / 275 operations |
| 前端 | Next.js 15 + React 19 + TypeScript；不用改；现有 tsc/checker/e2e 是回归门 |
| 测试/交付 | pytest（常规约 1661 passed + 11 skipped 的最近基线，以开工时实测为准）、ruff、mypy；Docker/compose/Caddy；CI 六 job |

### 2.1 工作量粗估（立项参考，非承诺）

按 §2 实测代码规模给出的立项级粗估，**区间 ±50%，不是排期承诺**；实际以 L0 / L1 完成后的复测为准。

| 切片 | 内容 | 人周（粗估） |
| --- | --- | --- |
| L0 | spike（timebox，见 docs/35） | 0.5–1 |
| L1 | 基础横切层：鉴权 / 存储 / 迁移基线 / 配置中心 / 审计 / OTel / CI | 3–5 |
| L2 | 主数据与读面 | 2–4 |
| L3 | 核心业务写链（13 段） | 5–9 |
| L4 | 后台 worker 与异步运行时（6 个 worker/调度） | 4–7 |
| L5 | 切流与 Python 退场 | 1–2 |
| **合计** | | **约 16–28 人周** |

- 后台 worker（L4）约占 25–30%；SQLAlchemy 隐式行为盘点（metadata 78 表 / 854 列；本地 PG16 79 表 / 878 列，L0 产出）是工作量的真实分母，若盘点结果显著超出预期，本表需按复测重写。
- 估算依据：app 42.1k 行 + 测试 44.9k 行、约 276 处路由装饰器 / 232 paths / 275 operations、6 个 worker、73 个 Alembic revision（冻结为基线，不逐条翻译）。

## 3. 目标架构与选型

| 当前 | 迁移后 | 说明 |
| --- | --- | --- |
| FastAPI + Pydantic | Fastify 5 + Zod + `fastify-type-provider-zod` | 同 zeus；OpenAPI 由 Zod schema 生成并与 Python 快照对照（语义等价 + 归一化 diff，见 §6） |
| SQLAlchemy async + asyncpg | `pg` + Kysely（复杂 SQL/聚合直接 SQL） | 显式事务/行锁/条件更新；不引自动改 schema 的 ORM；`pgvector` 用 SQL 类型/操作符；模型默认值 / JSONB / 枚举 / 关联加载的隐式行为以 L0 盘点清单为准逐项显式化 |
| Alembic 0001–0072 | **冻结 0072 为基线 SQL** + TS 迁移运行器 | 见 §3.1「Alembic 基线策略」 |
| `model-hub-client` Python | model-hub 的 TS 包 `@bayjf/model-kit` + 直调 model-hub HTTP | 保持场景路由、预算、fallback、成本字段与错误语义；`@bayjf/model-kit`（npm 现版本 0.5.1）能力对照在 L0 完成 |
| Fernet（cryptography） | 兼容 Fernet 的 TS 实现（`node:crypto` 自实现或标定过的 npm 库）+ 跨语言夹具 + 安全审查 | 旧密文必须能读；默认先做 TS 兼容解密，**不在迁移中改密钥体系**；格式升级（如版本化信封 + 双读）另立决策，见 §9 |
| boto3 / openpyxl / redis | AWS SDK v3 / ExcelJS / ioredis | openpyxl 仅用于 effects `.xlsx` 读取导入；读取对比定义为「字节级不要求、值 + 结构级必须一致」（sheet / 列 / 表头 / 日期序列化 / 空值归一化） |
| OTel Python | OpenTelemetry JS（OTLP HTTP） | 保留 service name、metric 名、trace 关联与现有 dashboard 可用 |
| pytest/ruff/mypy | Vitest + Fastify inject + ESLint/TypeScript strict | API 契约测试 + 真 PG16 集成测试；保留原 pytest 作为对照 oracle 直到切流 |
| 单 FastAPI 进程 + 进程内循环 | 单 Node 服务 + 进程内 worker（V1 同构） | 不借迁移拆微服务、不改 Redis Streams 拓扑 |

**代码落位建议**：新建 `backend-ts/` 与 `backend/` 并存，模块镜像 `app/{content,decision,final,platform,product,core}`；`frontend/`、`infra/` 的 Caddy/compose 拓扑保持，只替换后端服务镜像与启动命令。

**迁移顺序 = 依赖拓扑序**：L1 底层横切（鉴权 / 存储 / 迁移基线 / 安全）先就位，L2 读面、L3 写链、L4 worker 依次推进；不允许上层先迁而底层未就位。

### 3.1 Alembic 基线策略

- 现有 Alembic 迁移大量包含 Python 数据种子/回填与业务逻辑，逐条翻译成 TS 成本高且容易漏。
- 在迁移开工时于空 PG16 跑 `alembic upgrade head`（0072/实际 head），导出：
  1. `schema.sql`（`pg_dump --schema-only` 的结构，含索引/约束/pgvector 扩展）；
  2. `seed.sql`（空库迁移后应有的系统配置、字典、场景 Prompt 等种子数据，不含业务数据）。
- **seed.sql 必须是「`alembic upgrade head` 后对空库的 dump」，不得手写**：部分种子由运行时代码动态生成（不在 Alembic data migration 里），手写会漏。生成后跑「空库 dump vs 存量库关键字典」对比确认无缺。
- 既有数据库：新建 `ts_schema_migrations` 记录 `baseline=0072`，视为已应用；新库直接执行 `schema.sql` + `seed.sql`。
- 旧 Alembic 版本文件与 `alembic_version` 只读保留一个过渡窗口；切流完成后归档，不再从运行链调用 Python。
- 任何新 schema 变更在切流后只以 SQL migration 追加；迁移期不改 schema。
- **CI 化**：把「空库 dump vs Alembic 结果 NO DRIFT」做成持续门（`alembic upgrade head` → `pg_dump --schema-only` 对比），而非开工跑一次。

## 4. 兼容性硬约束

1. **数据库 schema 与数据不动**：表/列/枚举/索引名保持不变；新栈对现有 PG16 数据直接工作；迁移期零 schema 变更。
2. **API 契约不动**：全部路径、方法、query/body 字段、状态码、错误结构、角色/actor 语义、分页默认值保持一致；`/healthz`、`/metrics`、顶层 `POST /mcp`、`/.well-known/*` 保持可路由。对比口径为语义等价 + 归一化 diff（见 §6）。
3. **认证/密钥兼容**：
   - staff PAT / agent key 的哈希、前缀、吊销、最后一次使用时间语义一致。
   - **Fernet 出站 Key 密文兼容**：Python 加密的旧值 TS 必须可解密并成功调用模型；做双向夹具，并含独立安全审查（密钥处理 / 时序 / HMAC 校验）。
   - 审计写入主体与字段不变。
4. **异步语义兼容**：worker 的认领/幂等/终态/重试/退避/锁（含 `loom:lock:*` 名称与 TTL/续约）、Redis Streams 消费组、配置广播 channel/消息格式保持一致。
5. **文件与模型调用兼容**：CSV/Excel 导入模板（effects 回填）、导出任务分页/行数上限、S3 key 约定、模型计费/预算/fallback 行为与错误码一致。
6. **运行拓扑兼容**：Caddy 仅做反代；迁移期新旧服务同库并存时，**每个业务域/worker 只能有一个写入方**。

## 5. 分阶段迁移计划

### L0 — 技术验证 spike（**timebox：先打最硬的钉子**，不接流量）

- 不承诺「1–2 天做完全部」：采用 timebox，优先做两项最高风险验证——**T2 Fernet 兼容（选型 + 双向夹具 + 安全审查）**与**基础鉴权 / 一读一写夹具**；任一失败立即停工回报 owner。
- 其余任务（脚手架、Excel 对比、OpenAPI 快照、SQLAlchemy 隐式行为盘点、model-kit 对照、选型结论）按 docs/35 的 task list 排在后面。
- **退出标准**：兼容夹具全绿；Fernet 选型定案；确认 Kysely/ioredis/ExcelJS/OTel 方案与启动命令。图式缩小口径（只迁读面）不作为可验收状态。

### L1 — 基础横切层

- 配置与环境变量、日志、统一错误信封、请求校验、OpenAPI；CORS/网关头处理。
- 鉴权与身份：staff PAT、Agent Key、客户 token、内部 Actor、RBAC、租户过滤；SHA-256 哈希兼容。
- 存储：PG 连接池、事务/行锁、pgvector 查询、Kysely 基座、S3 客户端、Redis 客户端。
- 迁移运行器与 `schema.sql`/`seed.sql` 基线；真 PG16 `schema` 对比 NO DRIFT。
- 配置中心缓存/版本/广播的读取基座；审计写入；OTel 初始化；`/metrics`、`/healthz`。
- Dockerfile/compose 新增 TS 服务（暂不接流量）、CI 基础门（lint/typecheck/test/迁移对照）。
- 产出「可复用模板清单」（Fastify+Zod 脚手架、错误信封、迁移运行器、跨语言夹具框架、契约对照工具），供 Atlas S0–S1 直接消费；是否抽 `@bayjf/backend-kit` 包在 L1 后评估，现阶段不预抽。
- **退出标准**：基础契约与安全负向用例（401/403/404/422/409）与 Python 一致；迁移基线空库/存量库双向通过。

### L2 — 主数据与读面（低风险先切）

- tenants/onboarding、字典与配置中心、platform rules、publish slots、PCP、templates、packages 的 CRUD。
- 统一审核台读队列、dashboards 只读聚合、内容列表/详情、effects 读面、admin 治理页面所需所有读接口。
- 客户 templates/settings、SLA 占位读面等只读接口。
- 此阶段可先让 TS 以**只读旁路**（shadow read）接流量做响应对比；写接口仍由 Python 处理。
- **退出标准**：OpenAPI 读接口契约归一化对比 0 未解释 diff；前端现有 tsc/checker + 页面冒烟在 TS 只读旁路通过。

### L3 — 核心业务写链（同步 API）

按业务链自外向内切，每条链同步接口+审计+Gate 行为一次切齐：

- 段1/2/3/4：产品录入 → C1 识别 → 字段池规划 → 字段下原子（含候选/Gate/RBAC）。
- 段5/6/10/11：PWC 漏斗 → PWS 冻结/换版 → 合规清洗 → FCW 组装/发证/冻结管理。
- 段13：effects 回调/认领/解绑/回填（CSV/Excel/异步任务读口）、客户回填、导出任务创建。
- 外部协议：A2A、MCP、Agent Key/入站回调；保持方法/工具/错误码兼容。
- **退出标准**：每条链的 HTTP 契约、业务错误码、审计记录、幂等语义与 Python 一致；只要有一条链未对齐就不切该链写流量。

### L4 — 后台 worker 与异步运行时

- SLA sweep scheduler、C1 recognition worker、restock worker、FCW worker、export worker、import worker。
- 分布式锁/leader lease/Streams 消费组/重试与退避状态（`restock_retry_state` 等）/配置广播；保持 Redis 键与消息结构兼容。
- **先选「最无害」样板**：用 export worker 跑通「锁 / Streams / 重试 / 单写开关」全模式，再复制到 restock / FCW 等高危 worker。
- **排空协议（切换 runbook，每个 worker 必须遵循）**：停旧侧 → 在跑任务收敛 → 消费组 ack/claim 确认 → 启新侧；同一业务域不得双跑。
- 验证：真实 Redis/PG 集成（含多副本/易主、重启恢复、重复消息幂等）、预算硬停不静默切供应商。
- **退出标准**：每个 worker 的幂等/重试/终态/锁行为有对照测试；双跑窗口内无重复执行/重复扣费。

### L5 — 切流与 Python 退场

- Caddy 后端 upstream 切到 TS（或按已验收路由组切，确保同一事务域只指向一侧）；保留环境变量一键回滚 Python。
- 全量回归：pytest oracle 对照（或冻结的 HTTP 契约套件）+ 前端 e2e + 真 PG16 迁移 + 真 Redis/worker 场景。
- 删除 Python 运行路径：`backend/` 归档到一个 tag/分支（主干只留 TS）、Python CI、`requirements.lock`/`pyproject.toml`、py 镜像；`infra` compose/entrypoint 改为 TS。
- 清理 Alembic 运行链，保留只读历史；后续 schema 变更只走 `backend-ts` 迁移运行器。
- **退出标准**：CI/构建/运行均无 Python（除迁移历史归档）；回滚演练通过；handoff/文档同步。

## 6. 验证与门禁

1. **路径清单**：从 Python 当前 `/openapi.json` 生成 `method path` 全量清单（实测 232 paths / 275 operations），两套口径分别标注，进度表以操作数为准；TS 每实现一条由测试断言覆盖；CI 禁止清单回退。
2. **契约对照**：同一请求 + 同一份 PG16 数据集，对比 Python 与 TS 的状态码/响应体/错误 detail/审计。**对比口径为语义等价 + 归一化 diff**：忽略字段顺序、示例值、格式注解等非语义差异；只要求路径/方法/状态码/字段名/必填性/类型/枚举/错误码等语义项 0 未解释 diff。
3. **真 PG16 迁移门**：空库 `schema.sql` 对比 Alembic 0072 结果；存量库直接接 TS 不报错；`dba_schema_check` 语义保持 NO DRIFT；该门 CI 化（见 §3.1）。
4. **跨语言密钥夹具**：Fernet 密文双向解密（含安全审查）、staff PAT/Agent Key 哈希、token 校验。
5. **异步门**：worker 行为测试使用真 PG16/Redis（或现有 real-infra 测试思路）；锁/Streams/重试/退避/单写方开关/排空协议。
6. **前端与浏览器**：Next.js `tsc` + 全部 checker + `next build` + 现有真实浏览器 e2e；前端不改。
7. **契约门**：现有 `test_gateway_surface_contract`、OpenAPI drift 检查、写口鉴权守卫需在 TS 侧等价重建，不降级。

## 7. 切流与回滚

- **切流单位**：按业务链/worker 切，同一事务域必须整体切；不在同一请求链上跨 Python/TS 写同一表。
- **拓扑**：迁移期 `backend-python` 与 `backend-ts` 可同时运行；Caddy 只把已验收路由组指向 TS。数据库只一套 PG，Redis 键空间保持兼容。
- **单写约束**：写路由与 worker 通过路由表/env 开关二选一；切换 worker 按 §5 L4 排空协议执行，先停旧侧、确认队列无在跑任务。
- **切流方式（默认口径）**：本地自用允许验收通过后单侧短停 + 冻结窗口切换；读面可先旁路对照，写路径不双跑。长期双跑灰度不是默认选项。
- **回滚**：Caddy/env 切回 Python 服务 + 关闭 TS worker；schema 未变，无需数据回滚；TS 写入必须保持 Python 可读（同 schema/同加密格式）。

## 8. 风险清单

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 约 276 路由操作/多处业务规则遗漏 | 高 | OpenAPI 全量清单逐条打勾；按业务链切，不按文件切；Python oracle 持续对照 |
| SQLAlchemy 隐式行为（事件/hybrid/默认值/JSONB）遗漏 | 高 | L0 先做 metadata 78 表/854 列（本地 PG16 79 表/878 列）全量盘点清单（作为工作量真实分母）；以 SQL/显式写入替代；真 PG16 契约测试 |
| Fernet 旧密文无法解密 | 高 | L0 把「选定 Fernet TS 实现 + 双向夹具 + 安全审查」设为独立退出项；失败则停工回报；必要时离线重加密 + 双读过渡另立决策（默认不在迁移里改密钥体系） |
| Redis 锁/Streams/广播语义差异 | 中高 | 保留 key/channel/消息结构；真 Redis 多副本/重复消息测试；env 开关保证单写方 |
| Alembic 种子/回填转换漏 | 中高 | 不逐条翻译：冻结 0072 `schema.sql` + `seed.sql`（dump 生成，非手写）；空库对照 NO DRIFT 且 CI 化 |
| Excel 导入兼容差异（effects 回填 `.xlsx`） | 中 | ExcelJS 读取对比定义为「字节级不要求、值 + 结构级必须一致」；保留 CSV 模板测试 |
| 后台 worker 双跑重复扣费/重复发证 | 高 | 单写开关 + 排空协议 + 锁/幂等对照；切 worker 前先停旧侧并观察队列 |
| 前端/管理员页面因响应细节差异回归 | 中 | 前端不改；现有 tsc/checker/e2e + 真浏览器验收；统一错误信封 |
| 迁移范围苂延到 L-05/L-06/L-08 | 中 | 明确非目标；新业务口径不进迁移分支；开工时锁定 Python 行为快照 |

## 9. 决策状态（收敛后）

### 9.1 已有默认口径、无需另行拍板（按默认走）

| 事项 | 默认口径 |
| --- | --- |
| Fernet 策略 | 先做 TS 兼容解密，**不在迁移中改密钥体系**；格式升级（版本化信封 + 双读）另立决策 |
| Alembic 基线 | 冻结 0072 为 `schema.sql` + `seed.sql`（dump 生成，非手写），不逐条翻译 73 个 revision |
| 切流方式 | 单侧短停 + 冻结窗口；读面可先旁路对照，写路径不双跑 |
| worker 切换 | 按 §5 L4 排空协议执行；先用 export worker 跑通全模式再复制到高危 worker |
| Python 退场后的归档 | 归档到一个 tag/分支，主干只留 TS |
| 共享基座包 | 等 Loom L1 后再评估抽 `@bayjf/backend-kit`；现阶段不预抽 |

### 9.2 真正需要 owner 拍板的

1. **是否接受 Loom 先行、Atlas 后迁**（当前 handoff 与两方案的默认建议均为此顺序；本方案即建立在该默认上）。
2. **是否接受「不接受只迁读面的半迁移作为终点」**（本方案建议的默认口径：worker / 写链验证不通过即停工回 owner，不接受「写面保持 Python、只算迁完」的验收完成态）。

## 10. 验收定义（总）

- [ ] 232 个 path（275 个路由操作）全部由 TS 服务覆盖，OpenAPI 契约对比 0 未解释 diff（按 §6 语义等价 + 归一化口径）。
- [ ] 13 段核心业务链、Gate/RBAC/审计/幂等行为通过对照测试；`L-05`/`L-06`/`L-08` 状态不变。
- [ ] 6 个 worker/调度循环 + Redis Streams/锁/配置广播在 TS 侧通过真 PG/Redis 测试，无双跑重复写入。
- [ ] 真 PG16 迁移基线 NO DRIFT；存量库直接可切；跨语言 Fernet/鉴权夹具（含安全审查）通过。
- [ ] 前端 tsc/checker/build 与真实浏览器 e2e 全绿。
- [ ] 回滚演练通过；Python 从构建/运行/CI 退场；文档与 handoff 同步。
- [ ] **无「半迁移」遗留**：不存在「写面 / worker 仍在 Python 运行链中」的收口状态。

## 整体 Go/No-Go 门

- L0 的 Fernet 夹具或基础鉴权夹具红 → **停工回报 owner**，不进入 L1；不以「只迁读面、写面保持 Python」等缩小口径强行通过。
- L0 图式盘点（SQLAlchemy 隐式行为清单）如显示工作量远超 §2.1 粗估 → 回报 owner 重评，不带病进入 L1。
- L1–L4 任一阶段退出标准未达成 → 停在当前阶段，不进入下游。

---

## 附录：未采纳项与理由

> 收敛说明：此前追加的「评审意见」「优化建议」中已采纳项均已并入对应章节（Fernet 独立退出项 + 安全审查、SQLAlchemy 盘点、seed.sql dump 口径 + CI 化、worker 排空协议、Excel 值+结构级对比、OpenAPI 归一化 diff、路由两套口径、依赖拓扑序、最无害 worker 样板、Fernet 双读作为另立决策）。以下为**未采纳**项及理由，保留备查。

1. **「只迁读面、写面保持 Python」作为合法终点——未采纳。** 半迁移后 Loom 仍有 Python 在运行链中，不满足「去 Python」完成定义，也不满足 owner 2026-12-22 前置门约束。Python 侧仅作迁移期对照 oracle 与回滚路径。
2. **「启动判据：第三部分 MVP 验收通过」——已废弃。** 被 owner 2026-12-22 排序约束取代：atlas / loom 完成去 Python 前不得迭代其他任务；Loom L0 → Atlas S0 是下一项工作（见 `docs/tier0/handoff.md` 的 `T0-PY`）。
3. **Node 24——未采纳，统一为 Node 22。** 与既有 TS 仓保持一致；如需专门升级 Node 由 owner 另行立项。
4. **`@bayjf/backend-kit` 预抽包——未采纳为当前动作。** 等 L1 产出稳定后再评估；避免迁移期背着一个未验证的共享包。
