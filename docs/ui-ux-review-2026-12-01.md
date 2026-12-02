# loom UI/UX 评审（2026-12-01）

> 范围：`frontend/app` 的 Next.js 管理台，重点为 `tokens.css`、`global-ui.css`、`(shell)/layout.tsx`、`(shell)/sidebar.tsx`、`(shell)/shell.module.css` 以及内容/视频工作室岛。
> 方法：`ui-ux-pro-max`（可访问性/响应式/排版）、`redesign-existing-projects`（现有产品视觉审计）、`design-system`（令牌架构）。
> 边界：静态源码审计，未启动 Next.js 做页面截图；`.next/static/css` 构建产物已排除。

## 结论

loom 的令牌体系与全局交互增强在 Tier 0 中属于第一梯队：primitive/semantic 两层、品牌靛蓝色阶、状态四态、4px 间距、字号/圆角/阴影/z-index 全量定义，`global-ui.css` 提供零特异性 `:focus-visible`、表格行 hover、disabled 去饱和，`tokens.css` 有全局 `prefers-reduced-motion` 降级。导航有 `aria-current` 与当前态。主要问题集中在**响应式完全缺位、三级文字对比度不足、密集表格与 787 行内容工作室岛的可维护性**。

## 发现

| 编号 | 优先级 | 问题 | 证据 | 影响 | 建议 | 验收 |
|---|---|---|---|---|---|---|
| LM-01 | P1 | 三级文字对比度不足 | `tokens.css` 定义 `--color-text-tertiary: rgba(0,0,0,0.45)`；在白色背景上约 3.4:1，低于 4.5:1 | 辅助说明、表格次要列、占位文本在正常视力下已偏淡，低视力用户不可读 | 将 tertiary 提升到 `rgba(0,0,0,0.60)` 左右（约 5.7:1）；或仅用于非文本装饰，正文辅助改用 secondary | 所有正常字号文本 ≥4.5:1；用对比度工具逐项验证 |
| LM-02 | P1 | 完全缺少响应式断点 | `app` 内仅 `tokens.css` 的 `prefers-reduced-motion` 一个 `@media`；`shell.module.css` `.frame` 为 `flex`，`.sidebar` 固定 `flex:0 0 240px`，`.content max-width:1280px` | 768px 以下侧栏占 240px，主内容被压缩；视频工作室/表格在移动端不可用 | 定义 1024/768/480 断点：≤1024 侧栏改抽屉，≤768 顶部导航 + 内容全宽，表格外包 `overflow-x:auto` | 768px 视口主内容全宽、侧栏可展开；无页面级横向滚动 |
| LM-03 | P1 | 内容工作室是 787 行单岛，交互状态与展示耦合 | `app/[locale]/admin/content/video-studio-island.tsx` 787 行；`platform-adaptation/page.tsx` 785 行；大量 `t("...Empty")` 纯文本空态 | 任何 UI 调整都需在大文件中定位；加载/空/错误态难以统一；回归风险高 | 拆为 `VideoStudio` 容器 + 任务列表/分段/目录/对象子组件；抽 `AsyncSection` 统一三态；先做无行为变化的拆分 | 单文件 <300 行；三态由统一组件渲染；现有测试通过 |
| LM-04 | P2 | 触控目标偏小 | `shell.module.css` 导航项 padding `8px 12px`，高度约 36；`tokens.css` 无最小触控变量；表单控件未统一 44 | 移动端导航/表单易误触 | 移动断点下导航项与按钮 `min-height:44px`；表格行操作按钮扩大命中区 | 768px 以下主要控件 ≥44 |
| LM-05 | P2 | 表格密集、缺少移动端列优先级 | `--font-size-sm:13px` 用于表格；大量管理页表格无 `overflow-x` 容器；无列隐藏策略 | 窄屏表格横向滚动或挤压；关键列被淹没 | 表格统一 wrapper；移动端隐藏低优先级列或改为卡片列表；数字列 `tabular-nums` | 320–768px 表格可读，关键列首屏可见 |
| LM-06 | P2 | 空态多为纯文本，缺少下一步 | 多个页面 `EmptyState` 只有标题/提示；部分 `p.notice` 仅一句“暂无” | 用户不知道是“还没有数据”还是“筛选无结果”，也不知道如何创建 | 空态区分“首次使用/筛选为空/加载失败”，提供主操作按钮或清除筛选 | 每个空态有原因 + 下一步动作 |
| LM-07 | P2 | 视觉语言偏 AntD 默认，品牌识别弱 | `tokens.css` 借 AntD 调色板；页面以白卡片 + 灰底为主；`LoomBrand` 是少数品牌元素 | 与 atlas/model-hub 等管理台同质化；品牌记忆点不足 | 在现有令牌上做少量品牌化：标题字重/字距、品牌色用于主 CTA 与选中态、空态插画；不换框架 | 主 CTA/选中态/品牌区使用统一靛蓝；不引入第二强调色 |

## 正面证据

- `tokens.css` 是完整三层令牌，注释明确“组件只允许引用 semantic 层”；`global-ui.css` 用 `:where()` 零特异性，避免覆盖模块样式。
- `:focus-visible` 全局 2px 品牌色焦点环；`prefers-reduced-motion` 全局降级。
- `sidebar.tsx` 使用 `aria-current="page"`，`nav aria-label` 完整；当前项有背景/文字色双重表达。
- 多个 island 的提交结果使用 `role="status"`；`EmptyState` 组件已存在。

## 建议实施顺序

1. **LM-01 对比度**：全局令牌一处改动，收益最大。
2. **LM-02 响应式壳层**：先做侧栏折叠与内容全宽，再逐页处理表格。
3. **LM-03 视频工作室拆分**：在视觉改造前降低回归风险。
4. **LM-04–LM-07**：触控、表格、空态、品牌化。

## 待确认

- loom 管理台是否承诺移动端使用？若只支持桌面，LM-02 可降为 P2，但仍需处理 1024 笔记本宽度。
- 视频工作室的 787 行是否包含大量 i18n key 导致“虚高”？拆分前先按组件边界评估。

## 修复状态（2026-12-01）

| 编号 | 状态 | 落地 |
|---|---|---|
| LM-01 | 已修复 | `--color-text-tertiary` 从 `rgba(0,0,0,.45)` 提到 `.60`，`tokens.ts` 镜像同步（`check-tokens` 86 项一致）；工作台 V2 指标卡的 `opacity:.7` 改为 `surface-2` 底色，避免叠乘后文字降到 3.5:1。 |
| LM-02 | 已修复 | `shell.module.css` 增加 1024/768 断点：≤1024 侧栏 `position:fixed` 抽屉 + 遮罩 + 44px 汉堡键，`main/content` 全宽；内容 `overflow-x:auto`；全局 `box-sizing:border-box` 消除 `width:100%+padding` 的页面级横向溢出。 |
| LM-03 | 未修复（明确保留） | 787 行 `video-studio-island.tsx` 的组件拆分未做；本轮优先修可访问性与响应式壳层，避免在大文件里做高风险结构重排。后续按“容器 + 任务列表/分段/目录/对象”边界独立提交。 |
| LM-04 | 已修复 | ≤1024 导航项与抽屉开合按钮最小 44px；≤768 内容区按钮与 `role=button` 链接最小 44px。 |
| LM-05 | 已修复（通用兜底） | 窄屏内容区横向滚动，≤768 表格 `min-width:640px`，保留关键列可读；未逐页做列优先级/卡片化。 |
| LM-06 | 部分修复 | `EmptyState` 已有 `action` 插槽，本轮补 `aria-live="polite"`；未逐页为“首次使用/筛选为空/加载失败”补原因与下一步按钮。 |
| LM-07 | 已修复（轻量品牌化） | 沿用现有靛蓝 `--color-brand-*`；主色/选中态/焦点环统一，未引入第二强调色；未做插画级空态。 |

### 运行时补充修复

- 移动抽屉关闭时同时设 `visibility:hidden`，避免离屏导航仍进入可访问性树；路由变化自动收起。
- 工作台 1280×900 与 375×812 页面 `scrollWidth` 分别等于 1280/375，无页面级横向滚动；axe WCAG 2A/2AA 两档均为 0 violations；无 pageerror。

### 验证

- `npm run check-tokens`：86 tokens 一致。
- `npm run typecheck`：通过。
- `npm run lint`：0 warnings。
- `npm run check-nav`：8 个导航项一致。
- `npm run build`：通过。
- 截图：`/tmp/loom-1280.png`、`/tmp/loom-375.png`、`/tmp/loom-375-open.png`。
- 边界：本地后端未运行，`/zh-CN/workbench` 内容区显示既有 404 态；壳层、响应式与对比度验收不受影响。
