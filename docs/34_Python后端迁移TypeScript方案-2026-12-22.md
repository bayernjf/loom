# Loom Python 后端迁移 TypeScript 方案（2026-12-22）

> 状态：**方案讨论稿 / 未立项、未开工**。本文只定义迁移设计与验收口径，不改代码、不改迁移、不触发排期。
> 范围：`loom/backend/` Python（FastAPI）→ TypeScript/Node；`frontend/`、`runtime/`、`eval/` 数据资产不重写。
> 关联：姊妹方案见 atlas 仓 `docs/145-Python后端迁移TypeScript方案-2026-12-22.md`。建议 **loom 作为第一个 TS 迁移样板**（常规业务后端、无 LangGraph/LiteLLM）；本迁移不阻塞 Tier 0 第三部分 MVP，也不与 `L-05` / `L-06` / `L-08` 的业务口径补齐合并。
> 决策原则：先兼容、后替换；冻结功能口径；一次一个垂直切片；共享数据库、单一写入方。

## 1. 结论先行

- **loom 比 atlas 更适合先迁**：依赖没有 LangGraph、LiteLLM、Playwright、MCP 运行时；核心是 FastAPI CRUD + 后台 worker + PG/Redis/S3。
- **建议目标栈**：Node 24 LTS + TypeScript strict + **Fastify + Zod**（与 zeus/atlas 方案对齐）+ `pg` + **Kysely**；Redis 用 `ioredis`；对象存储用 AWS SDK v3；Excel 用 ExcelJS；OTel 用 OpenTelemetry JS。
- **先冻结 Alembic 0072 为 SQL 基线**，后续由 TS 迁移运行器接管，不为 TypeScript 重写 73 个 Alembic revision 的 Python 逻辑。
- **迁移不改变业务口径**：`L-05` / `L-06` / `L-08` 的 blocked 项维持原状；迁移只保证现有行为一致，不顺手补功能。
- **切流前必须有**：OpenAPI 全路径清单、真 PG16 迁移基线对照、Fernet 跨语言夹具、worker 单写入开关、回滚演练。

## 2. 当前基线（2026-12-22 实测）

| 项 | 现状 |
| --- | --- |
| 语言/框架 | Python 3.12；FastAPI 0.115、uvicorn、Pydantic 2、pydantic-settings |
| 代码规模 | `backend/app` 271 个 `.py`、`backend/tests` 190 个 `.py`；app 约 42.1k 行、测试约 44.9k 行；约 276 处路由装饰器；OpenAPI 实测约 219 paths |
| 数据层 | SQLAlchemy 2 async + asyncpg；Alembic 版本目录 73 个文件、head `0072_kup_candidate_skeleton`；PostgreSQL 16 + pgvector；业务表 77／列 845（最新口径） |
| 缓存/对象/队列 | Redis（缓存、分布式锁 `loom:lock:*`、Streams、Pub/Sub 配置广播）；S3（boto3） |
| 后台 worker | `app/core/exports/worker.py`、`app/core/imports/worker.py`、`app/core/model_registry/c1_worker.py`、`app/core/restock/worker.py`、`app/core/sla/scheduler.py`、`app/final/fcw_worker/worker.py`；主进程 lifespan 内循环 + env 开关 |
| 模型接入 | `model-hub-client`（tag `python-client-v0.3.0`）；本地模型网关/场景预算/Prompt 版本化 |
| 安全/鉴权 | staff PAT、Agent Key（SHA-256 哈希 + 前缀）、客户 token、内部 Actor/RBAC；出站 AI Key 用 **Fernet** 加密存库 |
| 文件 | imports CSV/Excel `.xlsx` 上传、exports 异步任务 + 分页/行数上限（openpyxl 导出） |
| 可观测 | OpenTelemetry Python SDK/OTLP HTTP；`/healthz`；`/metrics`（monitoring overlay） |
| 外部协议/网关 | Caddy 网关（`/api/*`、顶层 `POST /mcp`、`/.well-known/*`）；A2A（plan 模式）、MCP；HTTP 面 219 paths |
| 前端 | Next.js 15 + React 19 + TypeScript；不用改；现有 tsc/checker/e2e 是回归门 |
| 测试/交付 | pytest（常规约 1661 passed + 11 skipped 的最近基线，以开工时实测为准）、ruff、mypy；Docker/compose/Caddy；CI 六 job |

## 3. 目标架构与选型

| 当前 | 迁移后 | 说明 |
| --- | --- | --- |
| FastAPI + Pydantic | Fastify 5 + Zod + `fastify-type-provider-zod` | 同 zeus；OpenAPI 由 Zod schema 生成并与 Python 快照对照 |
| SQLAlchemy async + asyncpg | `pg` + Kysely（复杂 SQL/聚合直接 SQL） | 显式事务/行锁/条件更新；不引自动改 schema 的 ORM；`pgvector` 用 SQL 类型/操作符 |
| Alembic 0001–0072 | **冻结 0072 为基线 SQL** + TS 迁移运行器 | 见 §4「Alembic 基线策略」 |
| `model-hub-client` Python | model-hub 的 TS 包 `@bayjf/model-kit` + 直调 model-hub HTTP | 保持场景路由、预算、fallback、成本字段与错误语义 |
| Fernet（cryptography） | 兼容 Fernet 的 TS 实现（`node:crypto` 或标定过的 npm 库）+ 跨语言夹具 | 旧密文必须能读；需要决定双读/离线重加密，见 §9 |
| boto3 / openpyxl / redis | AWS SDK v3 / ExcelJS / ioredis | 导出文件结构与单元格内容需 golden 对比（字节级不要求） |
| OTel Python | OpenTelemetry JS（OTLP HTTP） | 保留 service name、metric 名、trace 关联与现有 dashboard 可用 |
| pytest/ruff/mypy | Vitest + Fastify inject + ESLint/TypeScript strict | API 契约测试 + 真 PG16 集成测试；保留原 pytest 作为对照 oracle 直到切流 |
| 单 FastAPI 进程 + 进程内循环 | 单 Node 服务 + 进程内 worker（V1 同构） | 不借迁移拆微服务、不改 Redis Streams 拓扑 |

**代码落位建议**：新建 `backend-ts/` 与 `backend/` 并存，模块镜像 `app/{content,decision,final,platform,product,core}`；`frontend/`、`infra/` 的 Caddy/compose 拓扑保持，只替换后端服务镜像与启动命令。

**关键设计：Alembic 基线策略**

- 现有 Alembic 迁移大量包含 Python 数据种子/回填与业务逻辑，逐条翻译成 TS 成本高且容易漏。
- 在迁移开工时于空 PG16 跑 `alembic upgrade head`（0072/实际 head），导出：
  1. `schema.sql`（`pg_dump --schema-only` 的结构，含索引/约束/pgvector 扩展）；
  2. `seed.sql`（空库迁移后应有的系统配置、字典、场景 Prompt 等种子数据，不含业务数据）。
- 既有数据库：新建 `ts_schema_migrations` 记录 `baseline=0072`，视为已应用；新库直接执行 `schema.sql` + `seed.sql`。
- 旧 Alembic 版本文件与 `alembic_version` 只读保留一个过渡窗口；切流完成后归档，不再从运行链调用 Python。
- 任何新 schema 变更在切流后只以 SQL migration 追加；迁移期不改 schema。

## 4. 兼容性硬约束

1. **数据库 schema 与数据不动**：表/列/枚举/索引名保持不变；新栈对现有 PG16 数据直接工作；迁移期零 schema 变更。
2. **API 契约不动**：全部路径、方法、query/body 字段、状态码、错误结构、角色/actor 语义、分页默认值保持一致；`/healthz`、`/metrics`、顶层 `POST /mcp`、`/.well-known/*` 保持可路由。
3. **认证/密钥兼容**：
   - staff PAT / agent key 的哈希、前缀、吊销、最后一次使用时间语义一致。
   - **Fernet 出站 Key 密文兼容**：Python 加密的旧值 TS 必须可解密并成功调用模型；做双向夹具。
   - 审计写入主体与字段不变。
4. **异步语义兼容**：worker 的认领/幂等/终态/重试/退避/锁（含 `loom:lock:*` 名称与 TTL/续约）、Redis Streams 消费组、配置广播 channel/消息格式保持一致。
5. **文件与模型调用兼容**：CSV 模板、Excel 导出 sheet/列/表头/排序/分页上限、S3 key 约定、模型计费/预算/fallback 行为与错误码一致。
6. **运行拓扑兼容**：Caddy 仅做反代；迁移期新旧服务同库并存时，**每个业务域/worker 只能有一个写入方**。

## 5. 分阶段迁移计划

### L0 — 技术验证 spike（1–2 天，不接流量）

- 在 `backend-ts/` 起 Fastify + Zod + `pg`/Kysely 最小服务；连同一 PG16 与 Redis。
- 复刻 `/healthz`、`/metrics`、staff 鉴权、一个只读接口（如配置/字典列表）与一个 CRUD 写接口（含审计）。
- 用 Python 侧密文验证 TS Fernet 解密；验证 ExcelJS 生成一份现有模板并对比内容。
- 录制一份 OpenAPI 快照（Python 生成）与全部路径/方法清单，作为后续进度表。
- **退出标准**：兼容夹具全绿；确认 Kysely/ioredis/ExcelJS/OTel 方案与启动命令。

### L1 — 基础横切层

- 配置与环境变量、日志、统一错误信封、请求校验、OpenAPI；CORS/网关头处理。
- 鉴权与身份：staff PAT、Agent Key、客户 token、内部 Actor、RBAC、租户过滤；SHA-256 哈希兼容。
- 存储：PG 连接池、事务/行锁、pgvector 查询、Kysely 基座、S3 客户端、Redis 客户端。
- 迁移运行器与 `schema.sql`/`seed.sql` 基线；真 PG16 `schema` 对比 NO DRIFT。
- 配置中心缓存/版本/广播的读取基座；审计写入；OTel 初始化；`/metrics`、`/healthz`。
- Dockerfile/compose 新增 TS 服务（暂不接流量）、CI 基础门（lint/typecheck/test/迁移对照）。
- **退出标准**：基础契约与安全负向用例（401/403/404/422/409）与 Python 一致；迁移基线空库/存量库双向通过。

### L2 — 主数据与读面（低风险先切）

- tenants/onboarding、字典与配置中心、platform rules、publish slots、PCP、templates、packages 的 CRUD。
- 统一审核台读队列、dashboards 只读聚合、内容列表/详情、effects 读面、admin 治理页面所需所有读接口。
- 客户 templates/settings、SLA 占位读面等只读接口。
- 此阶段可先让 TS 以**只读旁路**（shadow read）接流量做响应对比；写接口仍由 Python 处理。
- **退出标准**：OpenAPI 读接口契约 0 diff；前端现有 tsc/checker + 页面冒烟在 TS 只读旁路通过。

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
- 单写方切换：打开 TS worker 前先通过现有 env 开关关闭 Python 对应 worker；同一业务域不得双跑。
- 验证：真实 Redis/PG 集成（含多副本/易主、重启恢复、重复消息幂等）、预算硬停不静默切供应商。
- **退出标准**：每个 worker 的幂等/重试/终态/锁行为有对照测试；双跑窗口内无重复执行/重复扣费。

### L5 — 切流与 Python 退场

- Caddy 后端 upstream 切到 TS（或按已验收路由组切，确保同一事务域只指向一侧）；保留环境变量一键回滚 Python。
- 全量回归：pytest oracle 对照（或冻结的 HTTP 契约套件）+ 前端 e2e + 真 PG16 迁移 + 真 Redis/worker 场景。
- 删除 Python 运行路径：`backend/`（或迁移后归档到 `archive/backend-python/`，不参与构建）、Python CI、`requirements.lock`/`pyproject.toml`、py 镜像；`infra` compose/entrypoint 改为 TS。
- 清理 Alembic 运行链，保留只读历史；后续 schema 变更只走 `backend-ts` 迁移运行器。
- **退出标准**：CI/构建/运行均无 Python（除迁移历史归档）；回滚演练通过；handoff/文档同步。

## 6. 验证与门禁

1. **路径清单**：从 Python 当前 `/openapi.json` 生成 `method path` 全量清单（约 219 paths），TS 每实现一条由测试断言覆盖；CI 禁止清单回退。
2. **契约对照**：同一请求 + 同一份 PG16 数据集，对比 Python 与 TS 的状态码/响应体/错误 detail/审计；用固定数据与忽略时间戳/随机 ID 的归一化比较。
3. **真 PG16 迁移门**：空库 `schema.sql` 对比 Alembic 0072 结果；存量库直接接 TS 不报错；`dba_schema_check` 语义保持 NO DRIFT。
4. **跨语言密钥夹具**：Fernet 密文双向解密、staff PAT/Agent Key 哈希、token 校验。
5. **异步门**：worker 行为测试使用真 PG16/Redis（或现有 real-infra 测试思路）；锁/Streams/重试/退避/单写方开关。
6. **前端与浏览器**：Next.js `tsc` + 全部 checker + `next build` + 现有真实浏览器 e2e；前端不改。
7. **契约门**：现有 `test_gateway_surface_contract`、OpenAPI drift 检查、写口鉴权守卫需在 TS 侧等价重建，不降级。

## 7. 切流与回滚

- **切流单位**：按业务链/worker 切，同一事务域必须整体切；不在同一请求链上跨 Python/TS 写同一表。
- **拓扑**：迁移期 `backend-python` 与 `backend-ts` 可同时运行；Caddy 只把已验收路由组指向 TS。数据库只一套 PG，Redis 键空间保持兼容。
- **单写约束**：写路由与 worker 通过路由表/env 开关二选一；切换 worker 先停旧侧、确认队列无在跑任务。
- **回滚**：Caddy/env 切回 Python 服务 + 关闭 TS worker；schema 未变，无需数据回滚；TS 写入必须保持 Python 可读（同 schema/同加密格式）。
- **本地自用口径**：允许在验收通过后做一次短停切流，减少长期双跑复杂度；是否双跑灰度由 owner 在开工时定。

## 8. 风险清单

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 276 路由/多处业务规则遗漏 | 高 | OpenAPI 全量清单逐条打勾；按业务链切，不按文件切；Python oracle 持续对照 |
| SQLAlchemy 隐式行为（事件/hybrid/默认值/JSONB）遗漏 | 高 | 以 SQL/显式写入替代；真 PG16 契约测试；避免 ORM 自动映射 |
| Fernet 旧密文无法解密 | 高 | 先做双向夹具；必要时提供离线重加密命令和双读过渡 |
| Redis 锁/Streams/广播语义差异 | 中高 | 保留 key/channel/消息结构；真 Redis 多副本/重复消息测试；env 开关保证单写方 |
| Alembic 种子/回填转换漏 | 中高 | 不逐条翻译：冻结 0072 `schema.sql` + `seed.sql`；空库对照 NO DRIFT |
| Excel 导出/导入兼容差异 | 中 | ExcelJS golden 对比（sheet/列/公式值/排序）；保留 CSV 模板测试 |
| 后台 worker 双跑重复扣费/重复发证 | 高 | 单写开关 + 锁/幂等对照；切 worker 前先停旧侧并观察队列 |
| 前端/管理员页面因响应细节差异回归 | 中 | 前端不改；现有 tsc/checker/e2e + 真浏览器验收；统一错误信封 |
| 迁移范围蔓延到 L-05/L-06/L-08 | 中 | 明确非目标；新业务口径不进迁移分支；开工时锁定 Python 行为快照 |

## 9. 待拍板事项

1. **时机**：是否排在 Tier 0 第三部分 MVP 之后？推荐：先做 L0 spike（1–2 天）验证可行性，不阻塞第三部分；正式迁移后置。
2. **Fernet 策略**：TS 实现 Fernet 兼容解密长期沿用，还是切流时用旧 Python 一次性离线重加密为新格式（如 AES-GCM）？推荐：先兼容解密，后续另立格式升级，不在迁移里改密钥体系。
3. **Alembic 基线**：确认接受“冻结 0072 为 `schema.sql` + `seed.sql`”而不是逐条翻译 73 个 revision？推荐：接受。
4. **双跑程度**：本地自用是否允许验收后短停单锥切换？推荐：允许短停，减少双写复杂度；读面可先旁路对照。
5. **Python 退场后的归档**：`backend/` 删除还是移到 `archive/backend-python/` 只读保留？推荐：归档一个 tag/分支即可，主干只留 TS。

## 10. 验收定义（总）

- [ ] 约 219 个 path（276 个路由操作）全部由 TS 服务覆盖，OpenAPI 契约对照 0 未解释 diff。
- [ ] 13 段核心业务链、Gate/RBAC/审计/幂等行为通过对照测试；`L-05`/`L-06`/`L-08` 状态不变。
- [ ] 6 个 worker/调度循环 + Redis Streams/锁/配置广播在 TS 侧通过真 PG/Redis 测试，无双跑重复写入。
- [ ] 真 PG16 迁移基线 NO DRIFT；存量库直接可切；跨语言 Fernet/鉴权夹具通过。
- [ ] 前端 tsc/checker/build 与真实浏览器 e2e 全绿。
- [ ] 回滚演练通过；Python 从构建/运行/CI 退场；文档与 handoff 同步。

## 附：与 Tier 0 其他仓库的关系

- 目标栈复用 `zeus`（Fastify + Zod）、`model-hub`（`@bayjf/model-kit`）及其他 TS 仓的 Node/TypeScript 约定。
- 本迁移不是第三部分 MVP 的前置条件；若 owner 决定先迁移 Loom，L0 产出的 Fastify/Zod/测试/迁移模板可直接复用于 Atlas 的 S0–S1。