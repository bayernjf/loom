#!/usr/bin/env node
/**
 * Q102：管理端首片（独立布局 + Q92 两驾驶舱只读页）一致性（零依赖）。
 * - admin.* / tokenCost.* / workload.* 消息键齐备；枚举码（model_id/skill_id/
 *   currency_code/target_type/todo_type/state）不进消息表，页面原样直出；
 * - 管理端为 [locale] 下与 (shell) 平级的独立路由组：五文件齐备、两页 force-dynamic、
 *   只经 getTokenCostDashboard/getReviewWorkloadDashboard 访问，禁止 NEXT_PUBLIC；
 * - 管理员身份 V1 env 自报（LOOM_ADMIN_ACTOR_ID / LOOM_ADMIN_ROLES），query 带 actor_id 与重复 roles；
 * - 回归守卫：客户 shell 不放入口（nav.ts 仍恰 8 项、不含 admin），admin 目录不得位于 (shell) 内；
 * - 样式只消费语义 token（禁硬编码颜色）；后端两驾驶舱路由必须存在。
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const frontendRoot = join(here, "..");
const repoRoot = join(frontendRoot, "..");
const adminDir = join(frontendRoot, "app", "[locale]", "admin");
const shellDir = join(frontendRoot, "app", "[locale]", "(shell)");

const messages = JSON.parse(
  readFileSync(join(frontendRoot, "messages", "zh-CN.json"), "utf8"),
);

const requiredKeys = [
  "admin.appName",
  "admin.navLabel",
  "admin.tokenCostNav",
  "admin.reviewWorkloadNav",
  "admin.reviewQueueNav",
  "admin.tenantsNav",
  "admin.opsIntakesNav",
  "admin.slaTodosNav",
  "admin.contentOpsNav",
  "admin.effectsNav",
  "admin.agentKeysNav",
  "admin.staffKeysNav",
  "admin.exportsNav",
  "admin.fcwNav",
  "admin.changeLedgerNav",
  "admin.platformAdaptationNav",
  "admin.inspirationEntriesNav",
  "admin.systemConfigNav",
  "admin.atomsNav",
  "admin.unconfigured",
  "admin.window",
  "admin.empty",
  "admin.back",
  ...[
    "title",
    "intro",
    "windowLine",
    "summary",
    "unmapped",
    "noData",
    "tenantUnconfigured",
    "loadFailed",
    "alertAbove",
    "alertBelow",
    "targetUnset",
    "targetMax",
    "targetMin",
    "targetRange",
    "colGoal",
    "colCount",
    "colActual",
    "colTarget",
    "colHealth",
    "healthAbove",
    "healthBelow",
    "healthWithin",
    "healthUnconfigured",
    "healthNoData",
  ].map((k) => `admin.goalMix.${k}`),
  ...[
    "title",
    "intro",
    "totals",
    "totalRuns",
    "inputTokens",
    "outputTokens",
    "failedRuns",
    "dailyTitle",
    "date",
    "model",
    "currency",
    "runs",
    "inputTokensCol",
    "outputTokensCol",
    "cost",
    "bySkillTitle",
    "skill",
    "failedTitle",
    "failedRunsCol",
    "noDaily",
  ].map((k) => `admin.tokenCost.${k}`),
  ...[
    "title",
    "intro",
    "snapshotAt",
    "candidateBacklog",
    "targetType",
    "pending",
    "oldestWait",
    "todoBacklog",
    "todoType",
    "open",
    "overdue",
    "escalated",
    "totals",
    "pendingCandidates",
    "openTodos",
    "overdueTodos",
    "escalatedTodos",
    "output",
    "candidatesDecided",
    "state",
    "count",
    "todosResolved",
    "empty",
  ].map((k) => `admin.workload.${k}`),
  ...[
    "title",
    "intro",
    "thresholdNote",
    "filters",
    "state",
    "targetType",
    "riskLevel",
    "wfId",
    "apply",
    "reset",
    "colBatch",
    "colType",
    "colRisk",
    "colConfidence",
    "colWait",
    "colWf",
    "colSkill",
    "colCandidate",
    "colCreated",
    "colTenant",
    "colPayload",
    "colDecision",
    "showPayload",
    "humanModified",
    "reviewedBy",
    "reviewedAt",
    "reviewNote",
    "decideConfirm",
    "decideModify",
    "decideReject",
    "submitDecision",
    "submitReject",
    "cancel",
    "reasonField",
    "payloadReplacement",
    "invalidJson",
    "criticalConfirm",
    "decideSuccess",
    "batchApprove",
    "batchReason",
    "batchSuccess",
    "selectFirst",
    "notEligible",
    "needsDetail",
    "prev",
    "next",
    "pageInfo",
    "empty",
  ].map((k) => `admin.reviewQueue.${k}`),
  ...[
    "title",
    "intro",
    "provisionTitle",
    "tenantId",
    "nameOptional",
    "plan",
    "provisionSubmit",
    "provisionSuccess",
    "changePlan",
    "pause",
    "resume",
    "actionSuccess",
    "colTenantId",
    "colName",
    "colPlan",
    "colStatus",
    "colQuota",
    "colCreated",
    "colActions",
    "empty",
    "detailTitle",
    "backToList",
    "onboardingTitle",
    "onboardingNote",
    "intakeCount",
    "spaceCount",
    "firstModelingStarted",
    "yes",
    "no",
  ].map((k) => `admin.tenants.${k}`),
  ...[
    "title",
    "intro",
    "filters",
    "filterStatus",
    "filterAll",
    "apply",
    "reset",
    "colIntake",
    "colTenant",
    "colStatus",
    "colCreated",
    "empty",
    "prev",
    "next",
    "pageInfo",
    "detailTitle",
    "detailSection",
    "fieldIntake",
    "fieldTenant",
    "fieldStatus",
    "fieldCategoryPending",
    "profileTitle",
    "profileEmpty",
    "actionsTitle",
    "noOpsActions",
    "actorUnconfigured",
    "actorMissingRole",
    "actionPending",
    "actionSuccess",
    "eventLabels.ops_confirm",
    "eventLabels.to_cold_start",
    "eventLabels.reject",
    "eventLabels.b2_approved",
    "eventLabels.b2_parent_fallback",
    "eventLabels.b2_rejected",
    "spaceTitle",
    "spaceFieldId",
    "spaceFieldLifecycle",
    "spaceSnapshot",
    "backToQueue",
  ].map((k) => `admin.opsIntakes.${k}`),
  ...[
    "title",
    "intro",
    "publishTitle",
    "publishIntro",
    "publishEmpty",
    "attentionTitle",
    "attentionIntro",
    "attentionEmpty",
    "colFinal",
    "colTenant",
    "colPlatform",
    "colLanguage",
    "colStatus",
    "colQuality",
    "colReview",
    "colCreated",
    "colPublish",
    "colDiscard",
    "publishFormLabel",
    "urlLabel",
    "urlPlaceholder",
    "postIdLabel",
    "postIdPlaceholder",
    "publishSubmit",
    "republishSubmit",
    "publishSuccess",
    "discardFormLabel",
    "reasonLabel",
    "reasonPlaceholder",
    "discardSubmit",
    "discardConfirm",
    "discardSuccess",
    "actorUnconfigured",
    "actorMissingRole",
    "colVideo",
    "videoStudioToggle",
    "whitelistTitle",
    "resultTitle",
    "videoRefLabel",
    "videoNoTextReview",
    "segmentTitle",
    "segmentIntro",
    "segmentEmpty",
    "scriptCheckTitle",
    "scriptCheckIntro",
    "scriptCheckButton",
    "scriptStatusLabel",
    "textLengthLabel",
    "blockRequired",
    "blockRequiredYes",
    "blockRequiredNo",
    "bansLabel",
    "downgradesLabel",
    "bansNone",
    "scriptNoText",
    "scriptLoadFailed",
    "layerName.product",
    "layerName.platform",
    "layerName.strategy",
    "layerName.structure",
    "layerName.expression",
    "layerName.compliance",
  ].map((k) => `admin.contentOps.${k}`),
  ...[
    "title",
    "intro",
    "yellowNote",
    "filters",
    "filterStatus",
    "filter_open",
    "filter_escalated",
    "filter_resolved",
    "filter_all",
    "apply",
    "reset",
    "colTodo",
    "colTenant",
    "colType",
    "colRole",
    "colEntity",
    "colStatus",
    "colSlaState",
    "colDue",
    "colEscalated",
    "empty",
  ].map((k) => `admin.slaTodos.${k}`),
  ...[
    "title",
    "intro",
    "orphanTitle",
    "orphanIntro",
    "orphanEmpty",
    "seriesTitle",
    "seriesIntro",
    "colSelect",
    "colExternal",
    "colSource",
    "colPost",
    "colCaptured",
    "colMetrics",
    "colTarget",
    "colAction",
    "colStatus",
    "colClaim",
    "targetPlaceholder",
    "claimSubmit",
    "claimSuccess",
    "batchSubmit",
    "seriesInputLabel",
    "seriesInputPlaceholder",
    "seriesQuery",
    "seriesEmpty",
    "claimedBy",
    "unclaimSubmit",
    "unclaimConfirm",
    "unclaimSuccess",
    "status.matched",
    "status.orphan",
    "metric.plays",
    "metric.likes",
    "metric.comments",
    "metric.shares",
    "metric.inquiries",
    "metric.conversions",
    "metric.read_rate",
    "actorUnconfigured",
    "actorMissingRole",
  ].map((k) => `admin.effects.${k}`),
  ...[
    "title",
    "intro",
    "issueTitle",
    "nameLabel",
    "namePlaceholder",
    "issueSubmit",
    "secretOnceWarning",
    "copySecret",
    "copied",
    "listTitle",
    "showRevoked",
    "hideRevoked",
    "empty",
    "loadFailed",
    "colName",
    "colPrefix",
    "colStatus",
    "colCreated",
    "colLastUsed",
    "colAction",
    "revokeSubmit",
    "revokeConfirm",
    "statusRevoked",
    "actorUnconfigured",
    "actorMissingRole",
  ].map((k) => `admin.agentKeys.${k}`),
  ...[
    "title",
    "intro",
    "tenantLabel",
    "tenantPlaceholder",
    "querySubmit",
    "needTenant",
    "layerLabel",
    "layerAll",
    "layerOptionCommon",
    "layerOptionProduct",
    "enabledLabel",
    "enabledAll",
    "stateEnabled",
    "stateDisabled",
    "productSpaceLabel",
    "productSpacePlaceholder",
    "productSpaceCreateLabel",
    "productSpaceCreatePlaceholder",
    "createTitle",
    "contentLabel",
    "contentPlaceholder",
    "tagsLabel",
    "tagsPlaceholder",
    "enabledCreateLabel",
    "createSubmit",
    "listTitle",
    "empty",
    "loadFailed",
    "colContent",
    "colLayer",
    "colProductSpace",
    "colTags",
    "colEnabled",
    "colUsage",
    "colUpdated",
    "colAction",
    "edit",
    "save",
    "cancel",
    "saved",
    "created",
    "deleteSubmit",
    "deleteConfirm",
    "deleted",
    "actorUnconfigured",
    "actorMissingRole",
  ].map((k) => `admin.inspirationEntries.${k}`),
  ...[
    "title",
    "intro",
    "productSpaceLabel",
    "productSpacePlaceholder",
    "needProductSpace",
    "statusLabel",
    "statusAll",
    "sortLabel",
    "sortCreatedAt",
    "sortAffinity",
    "querySubmit",
    "candidatesTitle",
    "empty",
    "loadFailed",
    "colContent",
    "colFactType",
    "colRisk",
    "colAffinity",
    "colEvidence",
    "colConflicts",
    "colStatus",
    "colAction",
    "clusterTag",
    "evidenceDue",
    "opApprove",
    "opReject",
    "opRevive",
    "opOverride",
    "opAiEvidence",
    "opCluster",
    "opResolve",
    "opConfirm",
    "opCancel",
    "rejectPlaceholder",
    "overridePlaceholder",
    "aiConfirm",
    "clusterTitle",
    "recommendedKeeper",
    "keeperLabel",
    "errAuth",
    "errForbidden",
    "errNotFound",
    "errConflict",
    "errInvalid",
    "errUpstream",
    "errUnknown",
    "errUnconfigured",
    "errMissingRole",
  ].map((k) => `admin.atoms.${k}`),
  ...[
    "title",
    "intro",
    "contentSectionTitle",
    "metaLine",
    "loadFailed",
    "regenLimitLabel",
    "regenLimitHint",
    "changeNoteLabel",
    "changeNotePlaceholder",
    "invalidLimit",
    "save",
    "saving",
    "saved",
    "actorUnconfigured",
    "actorMissingRole",
  ].map((k) => `admin.systemConfig.${k}`),
  ...[
    "title",
    "intro",
    "issueTitle",
    "staffIdLabel",
    "staffIdPlaceholder",
    "staffNameLabel",
    "staffNamePlaceholder",
    "rolesLabel",
    "issueSubmit",
    "secretOnceWarning",
    "copySecret",
    "copied",
    "listTitle",
    "showRevoked",
    "hideRevoked",
    "empty",
    "loadFailed",
    "colStaff",
    "colName",
    "colRoles",
    "colPrefix",
    "colStatus",
    "colCreated",
    "colLastUsed",
    "colAction",
    "revokeSubmit",
    "revokeConfirm",
    "statusRevoked",
    "actorUnconfigured",
    "actorMissingRole",
  ].map((k) => `admin.staffKeys.${k}`),
  ...[
    "title",
    "intro",
    "identityLabel",
    "logout",
    "tokenLabel",
    "tokenPlaceholder",
    "submit",
    "emptyToken",
    "disabledHint",
    "invalidHint",
  ].map((k) => `admin.staffAuth.${k}`),
  ...[
    "title",
    "intro",
    "tenantLabel",
    "tenantPlaceholder",
    "querySubmit",
    "needTenant",
    "createTitle",
    "formatLabel",
    "productSpaceLabel",
    "productSpacePlaceholder",
    "createSubmit",
    "listTitle",
    "empty",
    "loadFailed",
    "colJob",
    "colFormat",
    "colStatus",
    "colRows",
    "colFile",
    "colCreated",
    "colCompleted",
    "colAction",
    "downloadSubmit",
    "notReady",
    "actorUnconfigured",
  ].map((k) => `admin.exports.${k}`),
  ...[
    "title",
    "intro",
    "tenantLabel",
    "tenantPlaceholder",
    "querySubmit",
    "reset",
    "listTitle",
    "empty",
    "loadFailed",
    "actorUnconfigured",
    "actorMissingRole",
    "colFinal",
    "colTenant",
    "colPlatform",
    "colSlot",
    "colGoal",
    "colScore",
    "colStatus",
    "colCreated",
    "colAction",
    "pageInfo",
    "prev",
    "next",
    "materialShow",
    "materialHide",
    "materialLoading",
    "downloadMaterial",
    "copyId",
    "copied",
    "bulkCopy",
    "bulkCopyHint",
    "selectAll",
    "colFreeze",
    "snapshotFrozen",
    "snapshotRevoked",
    "revoke",
    "revokeConfirm",
    "revoking",
    "revokeReasonLabel",
    "revokeReasonPlaceholder",
    "revokeMissingRole",
    "revokedAt",
    "reassembleHint",
    "cancel",
    "warningsTitle",
    "guardsTitle",
    "layer.product",
    "layer.platform",
    "layer.strategy",
    "layer.structure",
    "layer.expression",
    "layer.compliance",
  ].map((k) => `admin.fcw.${k}`),
  ...["from", "to", "apply", "reset", "placeholderFrom", "placeholderTo", "invalidRange"].map(
    (k) => `admin.dateFilter.${k}`,
  ),
];

const requiredFiles = [
  "layout.tsx",
  "admin-sidebar.tsx",
  "admin.module.css",
  "page.tsx",
  join("token-cost", "page.tsx"),
  join("review-workload", "page.tsx"),
  join("review-queue", "page.tsx"),
  join("review-queue", "actions.ts"),
  join("review-queue", "batch-bar.tsx"),
  join("review-queue", "decision-cell.tsx"),
  join("tenants", "page.tsx"),
  join("tenants", "actions.ts"),
  join("tenants", "tenant-codes.ts"),
  join("tenants", "provision-form.tsx"),
  join("tenants", "tenant-row-actions.tsx"),
  join("tenants", "[tenantId]", "page.tsx"),
  join("intakes", "page.tsx"),
  join("intakes", "[intakeId]", "page.tsx"),
  join("intakes", "actions.ts"),
  join("intakes", "ops-intake-codes.ts"),
  join("intakes", "ops-intake-actions.tsx"),
  join("sla-todos", "page.tsx"),
  join("content", "page.tsx"),
  join("content", "actions.ts"),
  join("content", "publish-info-island.tsx"),
  join("content", "discard-island.tsx"),
  join("content", "video-studio-island.tsx"),
  join("content", "video-task-section.tsx"),
  join("effects", "page.tsx"),
  join("effects", "actions.ts"),
  join("effects", "orphan-table-island.tsx"),
  join("effects", "series-island.tsx"),
  join("effects", "effect-fields.ts"),
  join("agent-keys", "page.tsx"),
  join("agent-keys", "actions.ts"),
  join("agent-keys", "issue-island.tsx"),
  join("agent-keys", "revoke-island.tsx"),
  join("staff-keys", "page.tsx"),
  join("staff-keys", "actions.ts"),
  join("staff-keys", "issue-staff-island.tsx"),
  join("staff-keys", "revoke-staff-island.tsx"),
  join("login", "page.tsx"),
  join("login", "actions.ts"),
  join("login", "login-island.tsx"),
  join("exports", "page.tsx"),
  join("exports", "actions.ts"),
  join("exports", "create-island.tsx"),
  join("exports", "download-island.tsx"),
  join("fcw", "page.tsx"),
  join("fcw", "actions.ts"),
  join("fcw", "material-island.tsx"),
  join("fcw", "freeze-island.tsx"),
  join("fcw", "fcw-table.tsx"),
  join("fcw", "assemble", "page.tsx"),
  join("fcw", "assemble", "actions.ts"),
  join("fcw", "assemble", "assemble-island.tsx"),
  join("fcw", "review", "page.tsx"),
  join("change-ledger", "page.tsx"),
  join("platform-adaptation", "page.tsx"),
  join("inspiration-entries", "page.tsx"),
  join("inspiration-entries", "actions.ts"),
  join("inspiration-entries", "create-island.tsx"),
  join("inspiration-entries", "edit-island.tsx"),
  join("config", "page.tsx"),
  join("config", "actions.ts"),
  join("config", "config-island.tsx"),
  join("_components", "DateRangeFilter.tsx"),
];

const problems = [];

function getKey(messages, dotted) {
  return dotted.split(".").reduce((node, part) => node?.[part], messages);
}

for (const key of requiredKeys) {
  const value = getKey(messages, key);
  if (typeof value !== "string" || !value)
    problems.push(`missing message key: ${key}`);
}

// 枚举码不得被翻译进消息表（守 docs/18：系统标识原样展示）。
for (const banned of [
  "pwc_combo",
  "field_plan",
  "c1_recognition",
  "atom_batch",
  "c7_layer4",
  "critical",
  "high",
  "medium",
  "low",
  "pending_review",
  "applied",
  "archived",
  "trial",
  "basic",
  "pro",
  "enterprise",
  "active",
  "paused",
]) {
  const flat = JSON.stringify(messages.admin ?? {});
  if (flat.includes(`"${banned}"`) || flat.includes(`>${banned}<`))
    problems.push(`enum code must not be translated into admin messages: ${banned}`);
}

for (const rel of requiredFiles) {
  if (!existsSync(join(adminDir, rel))) problems.push(`missing file: app/[locale]/admin/${rel}`);
}

function readAdmin(rel) {
  return readFileSync(join(adminDir, rel), "utf8");
}

const tokenPage = readAdmin(join("token-cost", "page.tsx"));
const workloadPage = readAdmin(join("review-workload", "page.tsx"));
const sidebarText = readAdmin("admin-sidebar.tsx");
const layoutText = readAdmin("layout.tsx");
const cssText = readAdmin("admin.module.css");
const indexText = readAdmin("page.tsx");

for (const [name, text] of [
  ["token-cost/page.tsx", tokenPage],
  ["review-workload/page.tsx", workloadPage],
]) {
  if (!/export const dynamic = "force-dynamic"/.test(text))
    problems.push(`${name} must be force-dynamic (server-only env)`);
  if (/NEXT_PUBLIC/.test(text))
    problems.push(`${name} must not read NEXT_PUBLIC_* env (no browser direct API)`);
  if (/https?:\/\//.test(text))
    problems.push(`${name} must not hardcode backend URLs (go through lib/api)`);
}
if (!/\bgetTokenCostDashboard\b/.test(tokenPage))
  problems.push("token-cost page must fetch via getTokenCostDashboard");
if (!/\bgetReviewWorkloadDashboard\b/.test(workloadPage))
  problems.push("review-workload page must fetch via getReviewWorkloadDashboard");

for (const [name, text] of [
  ["token-cost/page.tsx", tokenPage],
  ["review-workload/page.tsx", workloadPage],
]) {
  for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
    if (text.includes(forbidden))
      problems.push(`${name} is read-only; must not contain ${forbidden}`);
  }
}

if (!sidebarText.includes("/admin/token-cost") || !sidebarText.includes("/admin/review-workload"))
  problems.push("admin sidebar must link both dashboards");
if (!sidebarText.includes("/admin/review-queue"))
  problems.push("admin sidebar must link the unified review queue");
if (!sidebarText.includes("/admin/tenants"))
  problems.push("admin sidebar must link tenant management");
if (!sidebarText.includes("/admin/intakes"))
  problems.push("admin sidebar must link the ops intake queue (Q107)");
if (!sidebarText.includes("/admin/sla-todos"))
  problems.push("admin sidebar must link the SLA todo board (Q108)");
if (!sidebarText.includes("/admin/content"))
  problems.push("admin sidebar must link the content ops page (Q124/Q125)");
if (!sidebarText.includes("/admin/effects"))
  problems.push("admin sidebar must link the effects ops page (Q130)");
if (!sidebarText.includes("/admin/agent-keys"))
  problems.push("admin sidebar must link the agent key admin page (Q167)");
if (!sidebarText.includes("/admin/staff-keys"))
  problems.push("admin sidebar must link the staff PAT admin page (Q178)");
if (!sidebarText.includes("/admin/exports"))
  problems.push("admin sidebar must link the export jobs admin page (Q168)");
if (!sidebarText.includes("/admin/fcw"))
  problems.push("admin sidebar must link the in-platform whitelist card page (Q177)");
if (!sidebarText.includes("/admin/fcw/assemble"))
  problems.push("admin sidebar must link the assembly workbench (Q249)");
if (!sidebarText.includes("/admin/fcw/review"))
  problems.push("admin sidebar must link the whitelist review queue (Q249)");
if (!sidebarText.includes("/admin/dictionaries"))
  problems.push("admin sidebar must link the dictionary surface (Q306/Q38)");
if (!sidebarText.includes("/admin/change-ledger"))
  problems.push("admin sidebar must link the rollback center (Q334 甲案界面片，Q344)");
if (!sidebarText.includes("/admin/platform-adaptation"))
  problems.push("admin sidebar must link the stage 7/8 platform adaptation console (Q345)");
if (!sidebarText.includes("/admin/inspiration-entries"))
  problems.push("admin sidebar must link the inspiration library console (Q359)");
if (!sidebarText.includes("/admin/config"))
  problems.push("admin sidebar must link the runtime config console (Q364/Q56)");
if (!sidebarText.includes("/admin/atoms"))
  problems.push("admin sidebar must link the atom management console (Q368)");
{
  const navCount = [...sidebarText.matchAll(/href:\s*"\/admin\/[^"]+"/g)].length;
  // 20＝Q368 加入原子管理台（此前 19＝Q364 加入运行配置台，18＝Q359 加入灵感库，17＝Q345 加入平台适配台，16＝Q344 加入回滚中心，15＝Q306 加入字典管理）。改这个数字必须对应一次真实的入口增删。
  if (navCount !== 20)
    problems.push(`admin sidebar must keep exactly 20 admin entries, got ${navCount}`);
}
if (!sidebarText.includes('"/workbench"'))
  problems.push("admin sidebar must provide back link to /workbench");
if (!layoutText.includes("AdminSidebar"))
  problems.push("admin layout must render AdminSidebar");
if (!/redirect\(/.test(indexText))
  problems.push("admin index must redirect to a dashboard");

if (/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(cssText))
  problems.push("admin.module.css must use semantic tokens only (no hardcoded colors)");

const apiText = readFileSync(join(frontendRoot, "lib", "api.ts"), "utf8");
for (const token of [
  "LOOM_ADMIN_ACTOR_ID",
  "LOOM_ADMIN_ROLES",
  "/api/admin/dashboards/token-cost",
  "/api/admin/dashboards/review-workload",
  "getTokenCostDashboard",
  "getReviewWorkloadDashboard",
  "getReviewQueue",
  "batchApprove",
  "decideCandidate",
  "listTenants",
  "getTenant",
  "provisionTenant",
  "changeTenantPlan",
  "pauseTenant",
  "resumeTenant",
  "/api/review-workbench/candidates",
  "/api/review-workbench/batch-approve",
  "/api/skill-candidates/",
  "/api/admin/tenants",
  "listAgentKeys",
  "issueAgentKey",
  "revokeAgentKey",
  "/api/admin/agent-keys",
  "listStaffKeys",
  "issueStaffKey",
  "revokeStaffKey",
  "getStaffMe",
  "/api/admin/staff-keys",
  "/api/auth/me",
  "getStaffToken",
  "Authorization",
  "Bearer ",
  "/admin/login",
  "listExportJobs",
  "createExportJob",
  "downloadExportJob",
  "/api/exports/jobs",
  "listAdminFcw",
  "getAdminFcwMaterial",
  "/api/admin/fcw",
  "listChangeLedger",
  "/api/admin/change-ledger",
  "getAdminFitScore",
  "listAdminPlatformRules",
  "matchAdminPlatformRules",
  "listAdminPcpTemplates",
  "/api/admin/publish-slots",
  "/api/admin/platform-rules",
  "/api/admin/platform-rules/match",
  "/api/admin/pcp-templates",
  "listInspirationEntries",
  "createInspirationEntry",
  "updateInspirationEntry",
  "deleteInspirationEntry",
  "/api/admin/inspiration-entries",
  "actor_id",
]) {
  if (!apiText.includes(token)) problems.push(`lib/api.ts must contain ${token}`);
}
if (!/append\("roles"/.test(apiText))
  problems.push("lib/api.ts must append repeated roles query params");
if (/NEXT_PUBLIC_ADMIN|NEXT_PUBLIC_LOOM/.test(apiText))
  problems.push("admin identity must not be exposed via NEXT_PUBLIC_*");

// 回归守卫：客户 shell 八菜单不含管理端入口。
const navText = readFileSync(
  join(frontendRoot, "app", "[locale]", "nav.ts"),
  "utf8",
);
const navHrefs = [...navText.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);
if (navHrefs.length !== 8)
  problems.push(`customer nav must keep exactly 8 entries, got ${navHrefs.length}`);
if (navHrefs.some((href) => href.startsWith("/admin")))
  problems.push("customer nav must not contain admin entries");
if (existsSync(join(shellDir, "admin")))
  problems.push("admin route group must be outside (shell)");

const routerText = readFileSync(
  join(repoRoot, "backend", "app", "core", "dashboards", "router.py"),
  "utf8",
);
if (!routerText.includes('prefix="/api/admin/dashboards"'))
  problems.push('backend dashboards router must mount at /api/admin/dashboards');
for (const path of ["/token-cost", "/review-workload"]) {
  if (!new RegExp(`@router\\.get\\("${path.replace("/", "\\/")}"\\)`).test(routerText))
    problems.push(`backend dashboards router must register GET ${path}`);
}
if (!/require_admin_view/.test(routerText))
  problems.push("dashboards router must depend on require_admin_view");

// Q103：统一审核工作台页（队列消费 + 批量通过 Server Action）。
const queuePage = readAdmin(join("review-queue", "page.tsx"));
const queueActions = readAdmin(join("review-queue", "actions.ts"));
const queueClient = readAdmin(join("review-queue", "batch-bar.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(queuePage))
  problems.push("review-queue/page.tsx must be force-dynamic (server-only env)");
if (!/\bgetReviewQueue\b/.test(queuePage))
  problems.push("review-queue page must fetch via getReviewQueue");
if (/NEXT_PUBLIC/.test(queuePage) || /https?:\/\//.test(queuePage))
  problems.push("review-queue page must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (queuePage.includes(forbidden))
    problems.push(`review-queue page is read-only; must not contain ${forbidden}`);
}
for (const code of [
  "pwc_combo",
  "field_plan",
  "c1_recognition",
  "atom_batch",
  "c7_layer4",
  "critical",
  "high",
  "medium",
  "low",
  "pending_review",
  "applied",
  "archived",
]) {
  if (!queuePage.includes(code))
    problems.push(`review-queue page must render enum code raw: ${code}`);
}
if (!queuePage.includes("data-batch-candidate"))
  problems.push("review-queue rows must expose data-batch-candidate checkboxes");

// Q344 回滚中心（/admin/change-ledger）：Q334 甲案是**只读聚合面**，界面三条红线。
const ledgerPage = readAdmin(join("change-ledger", "page.tsx"));
for (const code of ["config_center", "pws", "fcw", "wordlist", "skill_prompt"]) {
  if (!ledgerPage.includes(code))
    problems.push(`change-ledger page must list mechanism code raw: ${code}`);
}
// ops_surface 是带未替换占位符的提示串（真进程实测），做成链接会跳到不存在的地址。
if (/href=\{[^}]*ops_surface/.test(ledgerPage))
  problems.push("change-ledger must not turn ops_surface into a link (it carries unresolved placeholders)");
// 甲案不新增任何写口：这一屏不得调用回滚/作废/再编辑类接口。
for (const banned of ["/rollback", "revoke", "freeze", "upsert"]) {
  if (ledgerPage.includes(banned))
    problems.push(`change-ledger page must stay read-only, found write call: ${banned}`);
}

// Q345 建屏、Q346 裁甲后收齐的平台适配台（/admin/platform-adaptation）＝段7/8 只读面。
// 三条红线：① 只读（写面一律不接，含那个 POST 的 adapter 预览口）；
// ② 段7/8 族九张读口必须**全部带管理身份**——不带 `ADMIN_ROLE_LIST` 的口，Q307 契约门从
//   `lib/api.ts` 反解时根本看不见，等于让"默认身份读不动"重新变成静默退化；
// ③ 界面文案键与 error.* 状态码键必须真实存在（MISSING_MESSAGE 只在浏览器控制台现形，
//   tsc 与八道门全看不见，Q344 实测吃过一次）。
// Q346 的口径变化：这五张原本只认 operations，负责人「按你推荐的搞」裁甲＝与同组 publish-slots
// 统一到 require_ops_admin_view（02 C1.289），所以下面从"禁止消费"翻成"必须消费齐全"。
const adaptPage = readAdmin(join("platform-adaptation", "page.tsx"));
const STAGE78_READ_FUNCS = [
  "getAdminFitScore",
  "listAdminPlatformRules",
  "matchAdminPlatformRules",
  "listAdminPcpTemplates",
  "listAdminFitWeights",
  "listAdminSlotTypeDefaults",
  "listAdminDynamicEvents",
  "listAdminRecalcCandidates",
  "listAdminAdapterCandidates",
];
for (const fn of STAGE78_READ_FUNCS) {
  // 要"被调用"而不是"被提到"——只查函数名的话，一条 import 就能骗过这条门（种植实测过）。
  if (!adaptPage.includes(`${fn}(`))
    problems.push(`platform-adaptation page must call ${fn} (stage 7/8 read family is nine)`);
  const block = apiText.split("\nexport async function ").find((chunk) =>
    chunk.startsWith(`${fn}(`),
  );
  if (!block) problems.push(`lib/api.ts must define ${fn}`);
  else if (!block.includes("ADMIN_ROLE_LIST"))
    problems.push(`${fn} must append ADMIN_ROLE_LIST (else the Q307 read contract can't see it)`);
}
for (const banned of [
  'method: "POST"',
  'method: "PUT"',
  'method: "DELETE"',
  "router.refresh",
  "/api/admin/platform-adapter/preview",
]) {
  if (adaptPage.includes(banned))
    problems.push(`platform-adaptation page must stay read-only, found: ${banned}`);
}
{
  const adaptMessages = messages.admin?.platformAdaptation ?? {};
  for (const key of [...adaptPage.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((m) => m[1])) {
    const value = adaptMessages[key];
    if (typeof value !== "string" || !value)
      problems.push(`platform-adaptation message key missing: admin.platformAdaptation.${key}`);
  }
  const errorMessages = messages.error ?? {};
  for (const page of [adaptPage, ledgerPage]) {
    for (const code of [...page.matchAll(/"(4\d\d)"/g)].map((m) => m[1])) {
      if (typeof errorMessages[code] !== "string")
        problems.push(`error.${code} message key does not exist but a page maps it into tError`);
    }
  }
}
if (!queuePage.includes("<details>") || !queuePage.includes("JSON.stringify"))
  problems.push("review-queue payload must render as raw JSON in a details/pre fold");
if (!/"use server"/.test(queueActions))
  problems.push("review-queue actions must be a Server Action module");
if (!/\bbatchApproveAction\b/.test(queueActions))
  problems.push("review-queue actions must expose batchApproveAction");
for (const status of [403, 404, 409, 422]) {
  if (!queueActions.includes(String(status)))
    problems.push(`batchApproveAction must map failure status ${status}`);
}
if (!/CURRENT_ADMIN_ACTOR_ID/.test(queueActions))
  problems.push("batchApproveAction must derive actor from server env");
if (queueClient.includes("@/lib/api") || /https?:\/\//.test(queueClient))
  problems.push("batch bar client island must call only the Server Action, never the API directly");
if (!queueClient.includes("data-batch-candidate") || !queueClient.includes("router.refresh"))
  problems.push("batch bar must collect checked rows and refresh the RSC list");

const workbenchRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "workbench", "router.py"),
  "utf8",
);
if (!workbenchRouter.includes('prefix="/api/review-workbench"'))
  problems.push("backend workbench router must mount at /api/review-workbench");
if (!/@router\.get\("\/candidates"\)/.test(workbenchRouter))
  problems.push("workbench router must register GET /candidates");
if (!/@router\.post\("\/batch-approve"\)/.test(workbenchRouter))
  problems.push("workbench router must register POST /batch-approve");
if (!/require_workbench_view/.test(workbenchRouter))
  problems.push("workbench queue endpoint must depend on require_workbench_view");
const workbenchService = readFileSync(
  join(repoRoot, "backend", "app", "core", "workbench", "service.py"),
  "utf8",
);
if (!workbenchService.includes('"payload": cand.payload'))
  problems.push("workbench queue view must return raw candidate payload (Q103 additive)");
if (!workbenchService.includes('"review_note": cand.review_note'))
  problems.push("workbench queue view must return review_note (Q104 additive)");

// Q104：逐条裁决（confirmed/modified/rejected + payload 替换编辑器）。
const decisionCellPath = join("review-queue", "decision-cell.tsx");
const decisionCell = existsSync(join(adminDir, decisionCellPath))
  ? readAdmin(decisionCellPath)
  : "";

if (decisionCell) {
  if (!/^"use client"/m.test(decisionCell))
    problems.push("decision cell must be a client island");
  if (decisionCell.includes("@/lib/api") || /https?:\/\//.test(decisionCell))
    problems.push("decision cell must call only the Server Action, never the API directly");
  for (const token of [
    "decideCandidateAction",
    "router.refresh",
    "JSON.parse",
    "window.confirm",
    "modified",
    "rejected",
    "confirmed",
  ]) {
    if (!decisionCell.includes(token))
      problems.push(`decision cell must contain ${token}`);
  }
}
if (!/"use server"/.test(queueActions))
  problems.push("review-queue actions must be a Server Action module");
if (!/\bdecideCandidateAction\b/.test(queueActions))
  problems.push("review-queue actions must expose decideCandidateAction");
const decideActionBody = queueActions.split("decideCandidateAction")[1] ?? "";
for (const status of [403, 404, 409, 422]) {
  if (!decideActionBody.includes(String(status)))
    problems.push(`decideCandidateAction must map failure status ${status}`);
}
if (!/\/api\/skill-candidates\//.test(apiText))
  problems.push("per-candidate decision must POST to /api/skill-candidates/{id}/decision");
if (!apiText.includes("/decision`"))
  problems.push("decideCandidate must hit the /decision sub-path");
if (!queuePage.includes("<DecisionCell") || !queuePage.includes("colDecision"))
  problems.push("review-queue page must render the decision column and island");
if (!queuePage.includes('cand.state === "pending_review"'))
  problems.push("decision island must render only for pending_review rows");

// Q105：租户管理 + Onboarding（Q95 后端的前端消费；纯前端无迁移）。
const tenantsDir = join(adminDir, "tenants");
const tenantsPage = readFileSync(join(tenantsDir, "page.tsx"), "utf8");
const tenantDetailPage = readFileSync(
  join(tenantsDir, "[tenantId]", "page.tsx"),
  "utf8",
);
const tenantsActions = readFileSync(join(tenantsDir, "actions.ts"), "utf8");
const tenantCodes = readFileSync(join(tenantsDir, "tenant-codes.ts"), "utf8");
const provisionClient = readFileSync(join(tenantsDir, "provision-form.tsx"), "utf8");
const rowClient = readFileSync(join(tenantsDir, "tenant-row-actions.tsx"), "utf8");

for (const [name, text] of [
  ["tenants/page.tsx", tenantsPage],
  ["tenants/[tenantId]/page.tsx", tenantDetailPage],
]) {
  if (!/export const dynamic = "force-dynamic"/.test(text))
    problems.push(`${name} must be force-dynamic (server-only env)`);
  if (/NEXT_PUBLIC/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must not read NEXT_PUBLIC_* or hardcode URLs`);
  for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
    if (text.includes(forbidden))
      problems.push(`${name} is read-only; must not contain ${forbidden}`);
  }
}
if (!/\blistTenants\b/.test(tenantsPage))
  problems.push("tenants page must fetch via listTenants");
if (!/\bgetTenant\b/.test(tenantDetailPage))
  problems.push("tenant detail page must fetch via getTenant");
for (const field of ["intakes", "product_spaces", "first_modeling_started"]) {
  if (!tenantDetailPage.includes(field))
    problems.push(`tenant detail page must render derived onboarding field ${field}`);
}
if (!/"use server"/.test(tenantsActions))
  problems.push("tenants actions must be a Server Action module");
for (const name of [
  "provisionTenantAction",
  "changePlanAction",
  "pauseTenantAction",
  "resumeTenantAction",
]) {
  if (!tenantsActions.includes(name))
    problems.push(`tenants actions must expose ${name}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!tenantsActions.includes(String(status)))
    problems.push(`tenant actions must map failure status ${status}`);
}
if (!/CURRENT_ADMIN_ACTOR_ID/.test(tenantsActions))
  problems.push("tenant actions must derive actor from server env");
for (const [name, text] of [
  ["provision-form", provisionClient],
  ["tenant-row-actions", rowClient],
]) {
  if (!/^"use client"/m.test(text))
    problems.push(`${name} must be a client island`);
  if (text.includes("@/lib/api") || /https?:\/\//.test(text))
    problems.push(`${name} client island must call only Server Actions, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`${name} island must refresh the RSC view after success`);
}
for (const token of [
  "provisionTenantAction",
  "changePlanAction",
  "pauseTenantAction",
  "resumeTenantAction",
]) {
  if (!provisionClient.includes(token) && !rowClient.includes(token))
    problems.push(`no tenant island calls ${token}`);
}
for (const code of ["trial", "basic", "pro", "enterprise"]) {
  if (!tenantCodes.includes(`"${code}"`))
    problems.push(`tenant plan code must render raw: ${code}`);
}
for (const code of ["trial", "active", "paused"]) {
  if (!tenantCodes.includes(`"${code}"`) && !tenantsPage.includes(`"${code}"`) && !tenantDetailPage.includes(`"${code}"`))
    problems.push(`tenant status code must appear raw in codes or pages: ${code}`);
}
if (!/statusTrial/.test(tenantsPage) || !/statusActive/.test(tenantsPage) || !/statusPaused/.test(tenantsPage))
  problems.push("tenant status chips must map trial/active/paused to semantic styles");
if (!/\/change-plan/.test(apiText) || !/\/pause`/.test(apiText) || !/\/resume`/.test(apiText))
  problems.push("lib/api.ts must expose change-plan/pause/resume tenant endpoints");

const tenantsRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "tenants", "router.py"),
  "utf8",
);
if (!tenantsRouter.includes('prefix="/api/admin/tenants"'))
  problems.push("backend tenants router must mount at /api/admin/tenants");
if (!/require_admin_view/.test(tenantsRouter))
  problems.push("tenants read endpoints must depend on require_admin_view (platform_admin)");
for (const route of ['@router.post("",', '@router.get("",', '@router.get("/{tenant_id}"', 'change-plan",', 'pause",', 'resume",']) {
  if (!tenantsRouter.includes(route))
    problems.push(`backend tenants router must register route ${route}`);
}

// Q107：录入单运营跨租户队列与操作岛（后端一只读端点，写复用 transitions）。
const intakesDir = join(adminDir, "intakes");
const opsListPage = readFileSync(join(intakesDir, "page.tsx"), "utf8");
const opsDetailPage = readFileSync(join(intakesDir, "[intakeId]", "page.tsx"), "utf8");
const opsActions = readFileSync(join(intakesDir, "actions.ts"), "utf8");
const opsCodes = readFileSync(join(intakesDir, "ops-intake-codes.ts"), "utf8");
const opsIsland = readFileSync(join(intakesDir, "ops-intake-actions.tsx"), "utf8");

for (const [name, text] of [
  ["intakes/page.tsx", opsListPage],
  ["intakes/[intakeId]/page.tsx", opsDetailPage],
]) {
  if (!/export const dynamic = "force-dynamic"/.test(text))
    problems.push(`${name} must be force-dynamic (server-only env)`);
  if (/NEXT_PUBLIC/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must not read NEXT_PUBLIC_* or hardcode URLs`);
  for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
    if (text.includes(forbidden))
      problems.push(`${name} is read-only; must not contain ${forbidden}`);
  }
}
if (!/\bgetOpsIntakeQueue\b/.test(opsListPage))
  problems.push("ops intake list page must fetch via getOpsIntakeQueue");
for (const token of ["getIntake", "getAllowedEvents", "getProductSpace", "OpsIntakeActions"]) {
  if (!opsDetailPage.includes(token))
    problems.push(`ops intake detail page must use ${token}`);
}
if (!/notFound\(/.test(opsDetailPage))
  problems.push("ops intake detail page must map 404 to notFound()");

// 白名单恰为 6 个 requires_role=operations 事件；系统/客户事件一律不得外放。
const opsEventKeys = [
  "ops_confirm",
  "to_cold_start",
  "reject",
  "b2_approved",
  "b2_parent_fallback",
  "b2_rejected",
];
{
  const listMatch = opsCodes.match(/OPS_INTAKE_EVENTS\s*=\s*\[([\s\S]*?)\]/);
  const listed = listMatch ? [...listMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]) : [];
  if (JSON.stringify(listed) !== JSON.stringify(opsEventKeys))
    problems.push(`OPS_INTAKE_EVENTS must be exactly ${opsEventKeys.join(",")}, got ${listed.join(",")}`);
  // 注释行只做排除说明（白名单设计依据），禁词扫描只看代码本体。
  const opsCode = opsCodes.replace(/^\s*\/\/.*$/gm, "");
  const opsActionCode = opsActions.replace(/^\s*\/\/.*$/gm, "");
  for (const banned of [
    "auto_confirm",
    "wf01_",
    "send_review",
    "review_approve",
    "review_reject",
    "start_modeling",
    "params_completed",
    "quota_confirmed",
    "resubmit",
  ]) {
    if (opsCode.includes(banned) || opsIsland.includes(banned) || opsActionCode.includes(banned))
      problems.push(`ops intake whitelist must not expose non-ops event: ${banned}`);
  }
  const statusMatch = opsCodes.match(/INTAKE_STATUS_FILTERS\s*=\s*\[([\s\S]*?)\]/);
  const statuses = statusMatch
    ? [...statusMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1])
    : [];
  if (statuses.length !== 15)
    problems.push(`INTAKE_STATUS_FILTERS must list all 15 productIntake states, got ${statuses.length}`);
}
{
  const labels = messages.admin?.opsIntakes?.eventLabels ?? {};
  if (JSON.stringify(Object.keys(labels).sort()) !== JSON.stringify([...opsEventKeys].sort()))
    problems.push("admin.opsIntakes.eventLabels must cover exactly the 6 ops event codes");
}

if (!/^"use server"/m.test(opsActions))
  problems.push("ops intake actions must be a Server Action module");
if (!/\bopsTransitionIntakeAction\b/.test(opsActions))
  problems.push("ops intake actions must expose opsTransitionIntakeAction");
for (const status of [403, 404, 409, 422]) {
  if (!opsActions.includes(String(status)))
    problems.push(`opsTransitionIntakeAction must map failure status ${status}`);
}
for (const token of ["unconfigured", "missing_role", "CURRENT_ADMIN_ACTOR_ID", "isOpsIntakeEvent"]) {
  if (!opsActions.includes(token))
    problems.push(`ops intake actions must contain ${token}`);
}
if (!/^"use client"/m.test(opsIsland))
  problems.push("ops intake action island must be a client island");
if (opsIsland.includes("@/lib/api") || /https?:\/\//.test(opsIsland))
  problems.push("ops intake island must call only the Server Action, never the API directly");
if (!opsIsland.includes("router.refresh"))
  problems.push("ops intake island must refresh the RSC view after success");
if (!opsIsland.includes("OPS_INTAKE_EVENTS") || !opsIsland.includes("isOpsIntakeEvent"))
  problems.push("ops intake island must render buttons in whitelist order intersect allowed-events");

for (const token of [
  "getOpsIntakeQueue",
  "adminTransitionIntake",
  "/api/intakes/ops-queue",
  "ADMIN_ROLE_LIST",
]) {
  if (!apiText.includes(token)) problems.push(`lib/api.ts must contain ${token}`);
}

const intakeRouter = readFileSync(
  join(repoRoot, "backend", "app", "product", "product_intake", "router.py"),
  "utf8",
);
if (!intakeRouter.includes('@router.get("/ops-queue"'))
  problems.push("intake router must register GET /api/intakes/ops-queue");
if (!/require_ops_view/.test(intakeRouter))
  problems.push("ops queue endpoint must depend on require_ops_view");
if (!/require_any_role\(actor, OPERATIONS, PLATFORM_ADMIN\)/.test(intakeRouter))
  problems.push("require_ops_view must allow OPERATIONS and PLATFORM_ADMIN only");
if (!/STATE_LABELS/.test(intakeRouter) || !/status_code=422/.test(intakeRouter))
  problems.push("ops queue must reject unknown status filters with 422 against STATE_LABELS");
if (
  intakeRouter.indexOf('@router.get("/ops-queue"') === -1 ||
  intakeRouter.indexOf('@router.get("/ops-queue"') >
    intakeRouter.indexOf('@router.get("/{intake_id}"')
)
  problems.push("/ops-queue must be registered before /{intake_id} to avoid path capture");
{
  const opsService = readFileSync(
    join(repoRoot, "backend", "app", "product", "product_intake", "service.py"),
    "utf8",
  );
  if (!/async def list_ops_intakes/.test(opsService))
    problems.push("intake service must define list_ops_intakes (cross-tenant)");
}

// Q108：待办 SLA 看板（纯只读 RSC；枚举码原样，POST /sla/run 不上页面）。
const slaPage = readFileSync(join(adminDir, "sla-todos", "page.tsx"), "utf8");
if (!/export const dynamic = "force-dynamic"/.test(slaPage))
  problems.push("sla-todos/page.tsx must be force-dynamic (server-only env)");
if (/"use server"/.test(slaPage))
  problems.push("sla-todos/page.tsx must stay read-only (no Server Actions)");
const slaPageCode = slaPage.replace(/^\s*\/\/.*$/gm, "");
if (/NEXT_PUBLIC/.test(slaPageCode) || /https?:\/\//.test(slaPageCode))
  problems.push("sla-todos/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
if (/\/zh-CN\//.test(slaPageCode))
  problems.push("sla-todos/page.tsx must use i18n Link, no hardcoded locale paths");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE", "/sla/run"]) {
  if (slaPageCode.includes(forbidden))
    problems.push(`sla-todos/page.tsx is read-only; must not contain ${forbidden}`);
}
for (const token of [
  "getSlaTodos",
  "CURRENT_ADMIN_ACTOR_ID",
  '"open"',
  '"escalated"',
  '"resolved"',
  '"all"',
  "yellowNote",
  "shortId",
  "riskCritical",
  "riskMedium",
  "riskLow",
  "stateArchived",
  "sla_state",
]) {
  if (!slaPage.includes(token))
    problems.push(`sla-todos/page.tsx must contain ${token}`);
}

for (const token of [
  "getSlaTodos",
  "SlaTodoView",
  "/api/admin/sla/todos",
]) {
  if (!apiText.includes(token)) problems.push(`lib/api.ts must contain ${token}`);
}

const slaRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "sla", "router.py"),
  "utf8",
);
if (!/def require_sla_view/.test(slaRouter))
  problems.push("SLA board must gate via require_sla_view");
if (!/require_any_role\(actor, PLATFORM_ADMIN\)/.test(slaRouter))
  problems.push("require_sla_view must allow PLATFORM_ADMIN only");
if (!/Depends\(require_sla_view\)/.test(slaRouter))
  problems.push("GET /todos must depend on require_sla_view");
if (!/@router\.get\("\/todos"\)/.test(slaRouter))
  problems.push("SLA router must register GET /todos");
for (const token of ["TODO_STATUS_FILTERS", "unknown todo status:"]) {
  if (!slaRouter.includes(token))
    problems.push(`SLA router must contain ${token} (422 whitelist)`);
}

// Q124/Q125：管理端内容运营台（发布回填 + 作废回池；读双角色、写 operations）。
const contentOpsPage = readAdmin(join("content", "page.tsx"));
const contentOpsActions = readAdmin(join("content", "actions.ts"));
const publishIsland = readAdmin(join("content", "publish-info-island.tsx"));
const discardIsland = readAdmin(join("content", "discard-island.tsx"));
const videoStudioIsland = readAdmin(join("content", "video-studio-island.tsx"));
const videoTaskSection = readAdmin(join("content", "video-task-section.tsx"));
// 任务面已拆成 island + task section 两个 client 文件；判据仍按整个可
// 达面校验，避免拆分后动作调用移出扫描范围而静默退化。
const videoStudioSurface = `${videoStudioIsland}\n${videoTaskSection}`;

if (!/export const dynamic = "force-dynamic"/.test(contentOpsPage))
  problems.push("admin/content/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(contentOpsPage) || /https?:\/\//.test(contentOpsPage))
  problems.push("admin/content/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (contentOpsPage.includes(forbidden))
    problems.push(`admin/content/page.tsx is read-only; must not contain ${forbidden}`);
}
for (const token of ["getReadyToPublishQueue", "getNeedsAttentionQueue", "PublishInfoIsland", "DiscardIsland", "VideoStudioIsland"]) {
  if (!contentOpsPage.includes(token))
    problems.push(`admin/content/page.tsx must use ${token}`);
}
if (!/^"use server"/m.test(contentOpsActions))
  problems.push("admin/content/actions.ts must be a Server Action module");
for (const token of [
  "setPublishInfoAction",
  "discardContentAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "missing_role",
  "unconfigured",
  "setPublishInfo",
  "adminDiscardContent",
  "getContentDetailAction",
  "getVideoWhitelistMaterialAction",
  "getAdminFcwMaterial",
]) {
  if (!contentOpsActions.includes(token))
    problems.push(`admin/content/actions.ts must contain ${token}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!contentOpsActions.includes(String(status)))
    problems.push(`content ops actions must map failure status ${status}`);
}
for (const [name, text] of [
  ["publish-info-island", publishIsland],
  ["discard-island", discardIsland],
]) {
  if (!/^"use client"/m.test(text))
    problems.push(`${name} must be a client island`);
  if (text.includes("@/lib/api") || /\bfetch\s*\(/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must call only the Server Action, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`${name} must refresh the RSC view after success`);
}
if (!discardIsland.includes("window.confirm"))
  problems.push("discard island must confirm the terminal discard action");
for (const token of [
  "getReadyToPublishQueue",
  "getNeedsAttentionQueue",
  "setPublishInfo",
  "adminDiscardContent",
  "/api/admin/content/ready-to-publish",
  "/api/admin/content/needs-attention",
  "/publish-info",
  "/discard",
]) {
  if (!apiText.includes(token)) problems.push(`lib/api.ts must contain ${token}`);
}

// Q354：段12 真视频生成任务面（登记≠花钱，approve 才是花钱那一步，失败不自动重投）。
// 五条判据，逐条种植判红过：
// ① 岛必须真调用五个口（漏一个＝能力存在但可达面没有，docs/23 §11.20 孤儿那一族）；
// ② 花钱动作必须过界面内的二次确认，且调用点恰一处；
// ③ 浏览器侧禁定时器轮询——刷新由运营点按或第 7 个 sweep 作业承担，不许自己打；
// ④ lib/api.ts 的读函数必须自带 ADMIN_ROLE_LIST，否则 Q307 可读性契约门从 api.ts
//    反解时看不见它＝判据静默退化（Q345 同纪律）；
// ⑤ 后端四个写口必须仍挂 require_internal_actor(OPERATIONS)；
// ⑥ 界面用到的文案键（含六个状态名）必须真实存在（MISSING_MESSAGE 只在浏览器现形）。
const VIDEO_TASK_ACTIONS = [
  "listVideoTasksAction",
  "createVideoTaskAction",
  "approveVideoTaskAction",
  "rejectVideoTaskAction",
  "syncVideoTaskAction",
];
for (const fn of VIDEO_TASK_ACTIONS) {
  if (!videoStudioSurface.includes(`${fn}(`))
    problems.push(`video-studio island must call ${fn} (video task surface)`);
  if (!contentOpsActions.includes(`export async function ${fn}`))
    problems.push(`admin/content/actions.ts must export ${fn}`);
}
if (!videoStudioSurface.includes("confirmApproveId === task.task_id"))
  problems.push("video task approve must sit behind an explicit confirm (it spends money)");
const approveCallSites = (videoStudioSurface.match(/approveVideoTaskAction\(/g) ?? []).length;
if (approveCallSites !== 1)
  problems.push(`approve must have exactly one call site, found ${approveCallSites}`);
for (const banned of ["setInterval", "setTimeout"]) {
  if (videoStudioSurface.includes(banned))
    problems.push(`video-studio island must not poll from the browser (${banned})`);
}
{
  const listBlock = apiText.split("\nexport async function ").find((chunk) =>
    chunk.startsWith("listVideoGenerationTasks("),
  );
  if (!listBlock) problems.push("lib/api.ts must define listVideoGenerationTasks");
  else if (!listBlock.includes("ADMIN_ROLE_LIST"))
    problems.push(
      "listVideoGenerationTasks must append ADMIN_ROLE_LIST (else the Q307 read contract can't see it)",
    );
}
{
  const videoRouter = readFileSync(
    join(repoRoot, "backend", "app", "content", "video_studio", "router.py"),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const taskPosts = videoRouter
    .split("\n@router.post(")
    .slice(1)
    // 只看装饰器首行：块体会一直延伸到下一个装饰器，用整块匹配会把相邻路由
    // （如 Q351 的 video-objects 上传口）误算进来（实测 5≠4）。
    .filter((block) => block.split("\n")[0].includes("video-generation-tasks"));
  // 5 个 video-generation-tasks 写口：create/approve/reject/sync + Q368 新增
  // attach-to-content（段12 成片入库）。Q368 前端验证漏更此断言＝CI 门抓到（Q370 修）。
  if (taskPosts.length !== 5)
    problems.push(`video task write routes must be 5 (create/approve/reject/sync/attach-to-content), found ${taskPosts.length}`);
  for (const block of taskPosts) {
    if (!block.includes("require_internal_actor(OPERATIONS)"))
      problems.push(
        `video task write route must keep the operations credential gate: ${block.split("\n")[0].trim()}`,
      );
  }
}
{
  const contentOpsMessages = messages.admin?.contentOps ?? {};
  for (const key of [...videoStudioSurface.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((m) => m[1])) {
    const value = contentOpsMessages[key];
    if (typeof value !== "string" || !value)
      problems.push(`video-studio message key missing: admin.contentOps.${key}`);
  }
  const statusMessages = contentOpsMessages.taskStatusName ?? {};
  for (const status of [
    "pending_approval",
    "submitted",
    "completed",
    "failed",
    "timed_out",
    "rejected",
  ]) {
    if (typeof statusMessages[status] !== "string" || !statusMessages[status])
      problems.push(`video task status message missing: taskStatusName.${status}`);
  }
}

// Windows 检出（core.autocrlf=true）下后端源码可能为 CRLF，统一归一为 LF，
// 使下方跨行字面量匹配与平台无关（LF 检出时此 replace 为空操作）。
const contentRouter = readFileSync(
  join(repoRoot, "backend", "app", "content", "router.py"),
  "utf8",
).replace(/\r\n/g, "\n");
for (const route of [
  '@router.get(\n    "/api/admin/content/ready-to-publish"',
  '@router.get(\n    "/api/admin/content/needs-attention"',
  '@router.put(\n    "/api/admin/content/{content_id}/publish-info"',
  '@router.post(\n    "/api/content/{content_id}/discard"',
]) {
  if (!contentRouter.includes(route))
    problems.push(`backend content router must register ${route.replace(/\s+/g, " ")}`);
}
// 两个静态 GET 队列必须先于参数路径 PUT/POST 注册，避免被 {content_id} 吞掉。
const needsAttentionAt = contentRouter.indexOf("/api/admin/content/needs-attention");
const publishInfoAt = contentRouter.indexOf("/api/admin/content/{content_id}/publish-info");
if (needsAttentionAt === -1 || publishInfoAt === -1 || needsAttentionAt > publishInfoAt)
  problems.push("GET needs-attention must be registered before the publish-info parameter route");

// Q129/Q130：管理端效果回流运营台（孤儿认领/批量/解绑 + 成品时序查询）。
const effectsPage = readAdmin(join("effects", "page.tsx"));
const effectsActions = readAdmin(join("effects", "actions.ts"));
const orphanIsland = readAdmin(join("effects", "orphan-table-island.tsx"));
const seriesIsland = readAdmin(join("effects", "series-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(effectsPage))
  problems.push("admin/effects/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(effectsPage) || /https?:\/\//.test(effectsPage))
  problems.push("admin/effects/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (effectsPage.includes(forbidden))
    problems.push(`admin/effects/page.tsx is read-only; must not contain ${forbidden}`);
}
for (const token of ["getEffectOrphans", "OrphanTableIsland", "SeriesQueryIsland", "getContentGoalMix", "GoalMixPanel"]) {
  if (!effectsPage.includes(token))
    problems.push(`admin/effects/page.tsx must use ${token}`);
}
if (!/^"use server"/m.test(effectsActions))
  problems.push("admin/effects/actions.ts must be a Server Action module");
for (const token of [
  "claimEffectAction",
  "batchClaimEffectsAction",
  "unclaimEffectAction",
  "queryEffectSeriesAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "missing_role",
  "unconfigured",
  "claimEffect",
  "batchClaimEffects",
  "unclaimEffect",
  "getEffectSeries",
]) {
  if (!effectsActions.includes(token))
    problems.push(`admin/effects/actions.ts must contain ${token}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!effectsActions.includes(String(status)))
    problems.push(`effects actions must map failure status ${status}`);
}
for (const [name, text] of [
  ["orphan-table-island", orphanIsland],
  ["series-island", seriesIsland],
]) {
  if (!/^"use client"/m.test(text)) problems.push(`${name} must be a client island`);
  if (text.includes("@/lib/api") || /\bfetch\s*\(/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must call only the Server Action, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`${name} must refresh the RSC view after success`);
}
if (!orphanIsland.includes("batchClaimEffectsAction"))
  problems.push("orphan island must expose batch claim via batchClaimEffectsAction");
if (!seriesIsland.includes("window.confirm"))
  problems.push("series island must confirm the unclaim (revoke) action");
for (const token of [
  "getEffectOrphans",
  "getEffectSeries",
  "claimEffect",
  "batchClaimEffects",
  "unclaimEffect",
  "customerBackfillEffects",
  "/api/admin/effects/orphans",
  "/api/admin/effects/claims/batch",
  "/api/admin/effects/claims/unclaim",
  "/api/effects/backfill",
]) {
  if (!apiText.includes(token)) problems.push(`lib/api.ts must contain ${token}`);
}

const effectsRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "effects", "router.py"),
  "utf8",
);
for (const route of [
  '"/api/effect-callback"',
  '"/api/effects/backfill"',
  '"/api/admin/effects/claims"',
  '"/api/admin/effects/claims/batch"',
  '"/api/admin/effects/claims/unclaim"',
  '"/api/admin/effects/orphans"',
]) {
  if (!effectsRouter.includes(route))
    problems.push(`backend effects router must register ${route}`);
}

// Q164：两驾驶舱日期范围筛选器（共享 RSC 组件 + URL searchParams 透传）。
const dateFilterComp = readAdmin(join("_components", "DateRangeFilter.tsx"));
for (const token of [
  "data-date-range-filter",
  'name="date_from"',
  'name="date_to"',
  'type="date"',
  'getTranslations("admin.dateFilter")',
  'defaultFromIso',
  'defaultToIso',
]) {
  if (!dateFilterComp.includes(token))
    problems.push(`_components/DateRangeFilter.tsx must contain ${token}`);
}
if (/^"use client"/m.test(dateFilterComp))
  problems.push("DateRangeFilter must stay a server component (no client state)");
for (const [name, text] of [
  ["token-cost/page.tsx", tokenPage],
  ["review-workload/page.tsx", workloadPage],
]) {
  if (!text.includes("<DateRangeFilter"))
    problems.push(`${name} must render the shared <DateRangeFilter>`);
  if (!/searchParams/.test(text))
    problems.push(`${name} must read URL searchParams for date_from/date_to`);
  if (!/sp\.date_from/.test(text) || !/sp\.date_to/.test(text))
    problems.push(`${name} must read sp.date_from / sp.date_to`);
}
for (const token of ["date_from", "date_to", "DashboardWindowOpts"]) {
  if (!apiText.includes(token))
    problems.push(`lib/api.ts must pass dashboard date window param: ${token}`);
}

// Q167：入站 Agent Key 治理页（消费 Q88 三端点；platform_admin 写闸）。
const akPage = readAdmin(join("agent-keys", "page.tsx"));
const akActions = readAdmin(join("agent-keys", "actions.ts"));
const akIssue = readAdmin(join("agent-keys", "issue-island.tsx"));
const akRevoke = readAdmin(join("agent-keys", "revoke-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(akPage))
  problems.push("agent-keys/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(akPage) || /https?:\/\//.test(akPage))
  problems.push("agent-keys/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (akPage.includes(forbidden))
    problems.push(`agent-keys/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of ["listAgentKeys", "IssueKeyIsland", "RevokeKeyButton", "agent-keys"]) {
  if (!akPage.includes(token))
    problems.push(`agent-keys page must use ${token}`);
}
if (!/^"use server"/m.test(akActions))
  problems.push("agent-keys/actions.ts must be a Server Action module");
for (const token of [
  "issueAgentKeyAction",
  "revokeAgentKeyAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "platform_admin",
  "unconfigured",
  "missing_role",
  "issueAgentKey",
  "revokeAgentKey",
]) {
  if (!akActions.includes(token))
    problems.push(`agent-keys actions must contain ${token}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!akActions.includes(String(status)))
    problems.push(`agent-keys actions must map failure status ${status}`);
}
for (const [name, text] of [["issue-island", akIssue], ["revoke-island", akRevoke]]) {
  if (!/^"use client"/m.test(text))
    problems.push(`${name} must be a client island`);
  if (text.includes("@/lib/api") || /\bfetch\s*\(/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must call only the Server Action, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`${name} must refresh the RSC view after success`);
}
if (!akIssue.includes('data-testid="issued-secret"'))
  problems.push("issue island must show the one-time secret in a marked region");
if (!akRevoke.includes("window.confirm"))
  problems.push("revoke island must confirm the terminal revoke action");
if (!getKey(messages, "admin.agentKeys.revokeConfirm")?.includes("{name}"))
  problems.push("admin.agentKeys.revokeConfirm must contain the {name} placeholder");
const apiKeysRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "api_keys", "router.py"), "utf8",
);
for (const route of [
  '"/api/admin/agent-keys"',
  '"/api/admin/agent-keys/{key_id}/revoke"',
]) {
  if (!apiKeysRouter.includes(route))
    problems.push(`backend api_keys router must register ${route}`);
}
const apiKeysService = readFileSync(
  join(repoRoot, "backend", "app", "core", "api_keys", "service.py"), "utf8",
);
for (const token of ["issue_key", "revoke_key", "PLATFORM_ADMIN"]) {
  if (!apiKeysService.includes(token))
    problems.push(`api_keys service must keep platform_admin gate on ${token}`);
}

// Q178：内部运营个人访问令牌（PAT）治理页（甲案第一切片；platform_admin 写闸）。
const skPage = readAdmin(join("staff-keys", "page.tsx"));
const skActions = readAdmin(join("staff-keys", "actions.ts"));
const skIssue = readAdmin(join("staff-keys", "issue-staff-island.tsx"));
const skRevoke = readAdmin(join("staff-keys", "revoke-staff-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(skPage))
  problems.push("staff-keys/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(skPage) || /https?:\/\//.test(skPage))
  problems.push("staff-keys/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (skPage.includes(forbidden))
    problems.push(`staff-keys/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of ["listStaffKeys", "IssueStaffKeyIsland", "RevokeStaffKeyButton", "staff-keys"]) {
  if (!skPage.includes(token))
    problems.push(`staff-keys page must use ${token}`);
}
if (!/^"use server"/m.test(skActions))
  problems.push("staff-keys/actions.ts must be a Server Action module");
for (const token of [
  "issueStaffKeyAction",
  "revokeStaffKeyAction",
  "STAFF_ROLE_CODES",
  "CURRENT_ADMIN_ACTOR_ID",
  "platform_admin",
  "unconfigured",
  "missing_role",
  "issueStaffKey",
  "revokeStaffKey",
]) {
  if (!skActions.includes(token))
    problems.push(`staff-keys actions must contain ${token}`);
}
for (const status of [400, 401, 403, 404, 409, 422]) {
  if (!skActions.includes(String(status)))
    problems.push(`staff-keys actions must map failure status ${status}`);
}
for (const [name, text] of [["issue-staff-island", skIssue], ["revoke-staff-island", skRevoke]]) {
  if (!/^"use client"/m.test(text))
    problems.push(`${name} must be a client island`);
  if (text.includes("@/lib/api") || /\bfetch\s*\(/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must call only the Server Action, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`${name} must refresh the RSC view after success`);
}
if (!skIssue.includes('data-testid="issued-staff-secret"'))
  problems.push("staff issue island must show the one-time secret in a marked region");
if (!skRevoke.includes("window.confirm"))
  problems.push("staff revoke island must confirm the terminal revoke action");
if (!getKey(messages, "admin.staffKeys.revokeConfirm")?.includes("{name}"))
  problems.push("admin.staffKeys.revokeConfirm must contain the {name} placeholder");
// 角色码为系统标识，必须在 actions 以常量原样提供、不得翻译进消息表。
// Q248 修复（75f5da7）把 STAFF_ROLE_CODES 抽到 role-codes.ts 以跨 "use server"
// 边界共享，断言随之指向该常量文件（actions.ts 只 import 引用）。
const skRoleCodes = readAdmin(join("staff-keys", "role-codes.ts"));
if (!/operations[\s\S]*platform_admin[\s\S]*product_reviewer[\s\S]*dictionary_admin[\s\S]*internal_compliance/.test(skRoleCodes))
  problems.push("staff-keys role-codes must list the five internal role codes raw");
const staffRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "staff_auth", "router.py"), "utf8",
);
for (const route of ['"/api/admin/staff-keys"', "/revoke", '"/api/auth/me"']) {
  if (!staffRouter.includes(route))
    problems.push(`backend staff_auth router must register ${route}`);
}
const staffService = readFileSync(
  join(repoRoot, "backend", "app", "core", "staff_auth", "service.py"), "utf8",
);
for (const token of ["loom_staff_", "INTERNAL_STAFF_ROLES", "PLATFORM_ADMIN"]) {
  if (!staffService.includes(token))
    problems.push(`staff_auth service must keep ${token} (staff token prefix / internal roles / admin gate)`);
}

// Q178：内部运营登录录入页（粘贴 PAT → /api/auth/me 自检 → httpOnly cookie）。
const loginPage = readAdmin(join("login", "page.tsx"));
const loginActions = readAdmin(join("login", "actions.ts"));
const loginIsland = readAdmin(join("login", "login-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(loginPage))
  problems.push("login/page.tsx must be force-dynamic (reads the auth cookie)");
if (/NEXT_PUBLIC/.test(loginPage) || /https?:\/\//.test(loginPage))
  problems.push("login/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const token of ["LoginIsland", "getStaffMe", "getStaffToken"]) {
  if (!loginPage.includes(token))
    problems.push(`login page must use ${token}`);
}
if (!/^"use server"/m.test(loginActions))
  problems.push("login/actions.ts must be a Server Action module");
for (const token of [
  "loginStaffAction",
  "logoutStaffAction",
  "getStaffMe",
  "setStaffToken",
  "clearStaffToken",
]) {
  if (!loginActions.includes(token))
    problems.push(`login actions must contain ${token}`);
}
if (!/^"use client"/m.test(loginIsland))
  problems.push("login-island must be a client island");
if (loginIsland.includes("@/lib/api") || /\bfetch\s*\(/.test(loginIsland) || /https?:\/\//.test(loginIsland))
  problems.push("login island must call only the Server Action, never the API directly");
for (const token of ["loginStaffAction", "logoutStaffAction"]) {
  if (!loginIsland.includes(token))
    problems.push(`login island must expose ${token}`);
}
if (!/loom_staff_/.test(getKey(messages, "admin.staffAuth.tokenPlaceholder") ?? ""))
  problems.push("admin.staffAuth.tokenPlaceholder must hint the loom_staff_ prefix");

// Q168：中台导出任务管理页（消费 Q132/Q137 jobs；创建/下载经 Server Action）。
const exPage = readAdmin(join("exports", "page.tsx"));
const exActions = readAdmin(join("exports", "actions.ts"));
const exCreate = readAdmin(join("exports", "create-island.tsx"));
const exDownload = readAdmin(join("exports", "download-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(exPage))
  problems.push("exports/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(exPage) || /https?:\/\//.test(exPage))
  problems.push("exports/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (exPage.includes(forbidden))
    problems.push(`exports/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of [
  "listExportJobs",
  "CreateExportIsland",
  "DownloadExportButton",
  'name="tenant_id"',
  'data-testid="exports-tenant-filter"',
]) {
  if (!exPage.includes(token))
    problems.push(`exports page must contain ${token}`);
}
if (!/^"use server"/m.test(exActions))
  problems.push("exports/actions.ts must be a Server Action module");
for (const token of [
  "createExportJobAction",
  "downloadExportJobAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "unconfigured",
  "createExportJob",
  "downloadExportJob",
]) {
  if (!exActions.includes(token))
    problems.push(`exports actions must contain ${token}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!exActions.includes(String(status)))
    problems.push(`exports actions must map failure status ${status}`);
}
for (const [name, text] of [["create-island", exCreate], ["download-island", exDownload]]) {
  if (!/^"use client"/m.test(text))
    problems.push(`${name} must be a client island`);
  if (text.includes("@/lib/api") || /\bfetch\s*\(/.test(text) || /https?:\/\//.test(text))
    problems.push(`${name} must call only the Server Action, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`${name} must refresh the RSC view after success`);
}
if (!exDownload.includes("Blob") || !exDownload.includes("createObjectURL"))
  problems.push("download island must save the text payload via a Blob object URL (no bare API URL)");
const exportsRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "exports", "router.py"), "utf8",
);
if (!exportsRouter.includes('prefix="/api/exports"'))
  problems.push("backend exports router must mount at /api/exports");
for (const route of ['"/jobs"', '"/jobs/{job_id}"', '"/jobs/{job_id}/download"']) {
  if (!exportsRouter.includes(route))
    problems.push(`backend exports router must register ${route}`);
}

// Q177：D3.5 白名单组装引擎运营只读首片（跨租户 FCW 列表 + 六层原料包按需展开）。
const fcwPage = readAdmin(join("fcw", "page.tsx"));
const fcwActions = readAdmin(join("fcw", "actions.ts"));
const fcwIsland = readAdmin(join("fcw", "material-island.tsx"));
const fcwTable = readAdmin(join("fcw", "fcw-table.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(fcwPage))
  problems.push("fcw/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(fcwPage) || /https?:\/\//.test(fcwPage))
  problems.push("fcw/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (fcwPage.includes(forbidden))
    problems.push(`fcw/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of ["listAdminFcw", "FcwTable", 'name="tenant_id"', "data-testid"]) {
  if (!fcwPage.includes(token))
    problems.push(`fcw/page.tsx must contain ${token}`);
}
if (!/^"use server"/m.test(fcwActions))
  problems.push("fcw/actions.ts must be a Server Action module");
for (const token of [
  "getFcwMaterialAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "unconfigured",
  "missing_role",
  "getAdminFcwMaterial",
]) {
  if (!fcwActions.includes(token))
    problems.push(`fcw/actions.ts must contain ${token}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!fcwActions.includes(String(status)))
    problems.push(`getFcwMaterialAction must map failure status ${status}`);
}
if (!/^"use client"/m.test(fcwIsland))
  problems.push("fcw material island must be a client island");
if (
  fcwIsland.includes("@/lib/api") ||
  /\bfetch\s*\(/.test(fcwIsland) ||
  /https?:\/\//.test(fcwIsland)
)
  problems.push("fcw material island must call only the Server Action, never the API directly");
if (fcwIsland.includes("router.refresh"))
  problems.push("fcw material island is read-only and must not refresh the router");
for (const token of ["getFcwMaterialAction", "data-testid", "JSON.stringify"]) {
  if (!fcwIsland.includes(token))
    problems.push(`fcw material island must contain ${token}`);
}
// Q186：六层原料包一键存盘（与 Q168 导出下载同范式，Blob + object URL，不经裸 URL）。
if (!fcwIsland.includes("Blob") || !fcwIsland.includes("createObjectURL"))
  problems.push("fcw material island must save the pack via a Blob object URL");
for (const token of ["downloadMaterial", "revokeObjectURL"]) {
  if (!fcwIsland.includes(token))
    problems.push(`fcw material island download must contain ${token}`);
}
// Q249 / D3.5 §3.2 乙＋§3.3 甲：六层调动链回放式视图 + 冲突检测结果标签映射。
for (const token of [
  "fcw-layer-chain",
  "chainAssembled",
  "mapConflictChecks",
  "conflictsTitle",
]) {
  if (!fcwIsland.includes(token))
    problems.push(`fcw material island must contain ${token} (Q249 chain view + conflict map)`);
}

// Q249 / D3.5 §3.1 甲：组装工作台（预检只读口 + 手动单条发证）。
const fcwAssembleDir = join("fcw", "assemble");
const assemblePage = readAdmin(join(fcwAssembleDir, "page.tsx"));
const assembleActions = readAdmin(join(fcwAssembleDir, "actions.ts"));
const assembleIsland = readAdmin(join(fcwAssembleDir, "assemble-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(assemblePage))
  problems.push("fcw/assemble/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(assemblePage) || /https?:\/\//.test(assemblePage))
  problems.push("fcw/assemble/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
if (!/^"use server"/m.test(assembleActions))
  problems.push("fcw/assemble/actions.ts must be a Server Action module");
for (const token of [
  "previewAssembleAction",
  "assembleManualAction",
  "getAssembleFormDataAction",
  "previewAssemble",
  "assembleManual",
  "getAdminPublishSlots",
  "getAdminContentGoals",
  "getContentGoalMix",
  "mapConflictChecks",
]) {
  if (!assembleActions.includes(token))
    problems.push(`fcw/assemble/actions.ts must contain ${token}`);
}
for (const status of [401, 403, 404, 409, 422]) {
  if (!assembleActions.includes(String(status)))
    problems.push(`fcw/assemble actions must map failure status ${status}`);
}
if (!/^"use client"/m.test(assembleIsland))
  problems.push("fcw/assemble island must be a client island");
if (
  assembleIsland.includes("@/lib/api") ||
  /\bfetch\s*\(/.test(assembleIsland) ||
  /https?:\/\//.test(assembleIsland)
)
  problems.push("fcw/assemble island must call only the Server Actions, never the API directly");
for (const token of [
  "previewAssembleAction",
  "assembleManualAction",
  "guards_passed",
  "conflicts",
  "GoalMixPanel",
  "data-testid",
]) {
  if (!assembleIsland.includes(token))
    problems.push(`fcw/assemble island must contain ${token}`);
}

// Q249 / D3.5 §3.4 甲：白名单只读审核队列（发证前审候选，复用统一审核台数据口）。
const fcwReviewPage = readAdmin(join("fcw", "review", "page.tsx"));
if (!/export const dynamic = "force-dynamic"/.test(fcwReviewPage))
  problems.push("fcw/review/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(fcwReviewPage) || /https?:\/\//.test(fcwReviewPage))
  problems.push("fcw/review/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (fcwReviewPage.includes(forbidden))
    problems.push(`fcw/review/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of [
  "getReviewQueue",
  '"pwc_combo"',
  "pending_review",
  "review-queue",
]) {
  if (!fcwReviewPage.includes(token))
    problems.push(`fcw/review/page.tsx must contain ${token}`);
}
// Q186：D3.5 余项 final_id 单条/多选复制。表格下沉 client 岛只为承载本页选中态，
// 仍不得直连后端、不得写数据、不得刷新路由。
if (!/^"use client"/m.test(fcwTable))
  problems.push("fcw-table.tsx must be a client island");
if (
  /\bfetch\s*\(/.test(fcwTable) ||
  /https?:\/\//.test(fcwTable) ||
  /^import\s+(?!type\b).*"@\/lib\/api"/m.test(fcwTable)
)
  problems.push("fcw-table.tsx must not call the API directly (type-only import allowed)");
if (fcwTable.includes("router.refresh"))
  problems.push("fcw-table.tsx is read-only and must not refresh the router");
for (const token of [
  "navigator.clipboard.writeText",
  'data-testid="fcw-copy-id"',
  'data-testid="fcw-bulk-copy"',
  'data-testid="fcw-select-all"',
  "MaterialIsland",
  'import type { FcwListItem }',
]) {
  if (!fcwTable.includes(token))
    problems.push(`fcw-table.tsx must contain ${token}`);
}
const fcwRouter = readFileSync(
  join(repoRoot, "backend", "app", "final", "final_whitelist", "router.py"),
  "utf8",
);
for (const route of ['"/api/admin/fcw"', '"/api/admin/fcw/{final_id}/material"']) {
  if (!fcwRouter.includes(route))
    problems.push(`backend fcw router must register ${route}`);
}
for (const token of ["require_fcw_admin_view", "OPERATIONS", "PLATFORM_ADMIN"]) {
  if (!fcwRouter.includes(token))
    problems.push(`backend fcw admin endpoints must gate via ${token}`);
}

// Q359：灵感库运营配置台（/admin/inspiration-entries）＝Q358 后端 CRUD 的前端切片。
// 口径：列表只读 RSC（tenant_id 必填查询，Q307 读契约带 ADMIN_ROLE_LIST）；
// 新建/编辑/启停/删除走 Server Action（operations 或 platform_admin 预检），
// 删除为终态动作必须 confirm；文案键回查防 MISSING_MESSAGE（Q344 教训）。
const iePage = readAdmin(join("inspiration-entries", "page.tsx"));
const ieActions = readAdmin(join("inspiration-entries", "actions.ts"));
const ieCreate = readAdmin(join("inspiration-entries", "create-island.tsx"));
const ieEdit = readAdmin(join("inspiration-entries", "edit-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(iePage))
  problems.push("inspiration-entries/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(iePage) || /https?:\/\//.test(iePage))
  problems.push("inspiration-entries/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (iePage.includes(forbidden))
    problems.push(`inspiration-entries/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of [
  "listInspirationEntries(",
  "CreateEntryIsland",
  "EntryRowActions",
  'name="tenant_id"',
  'data-testid="inspiration-entries-admin"',
]) {
  if (!iePage.includes(token))
    problems.push(`inspiration-entries page must use ${token}`);
}
if (!/^"use server"/m.test(ieActions))
  problems.push("inspiration-entries/actions.ts must be a Server Action module");
for (const token of [
  "createInspirationEntryAction",
  "updateInspirationEntryAction",
  "deleteInspirationEntryAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "unconfigured",
  "missing_role",
  "createInspirationEntry",
  "updateInspirationEntry",
  "deleteInspirationEntry",
]) {
  if (!ieActions.includes(token))
    problems.push(`inspiration-entries actions must contain ${token}`);
}
for (const status of [403, 404, 409, 422]) {
  if (!ieActions.includes(String(status)))
    problems.push(`inspiration-entries actions must map failure status ${status}`);
}
for (const [name, text] of [["create-island", ieCreate], ["edit-island", ieEdit]]) {
  if (!/^"use client"/m.test(text))
    problems.push(`inspiration-entries ${name} must be a client island`);
  if (text.includes("@/lib/api") || /\bfetch\s*\(/.test(text) || /https?:\/\//.test(text))
    problems.push(`inspiration-entries ${name} must call only the Server Action, never the API directly`);
  if (!text.includes("router.refresh"))
    problems.push(`inspiration-entries ${name} must refresh the RSC view after success`);
}
if (!ieEdit.includes("window.confirm"))
  problems.push("inspiration-entries edit island must confirm the terminal delete action");
if (!getKey(messages, "admin.inspirationEntries.deleteConfirm")?.includes("{id}"))
  problems.push("admin.inspirationEntries.deleteConfirm must contain the {id} placeholder");
{
  // Q307 读契约：list 函数块内必须带 ADMIN_ROLE_LIST（反解按 export 切块，种植可测）。
  const block = apiText.split("\nexport async function ").find((chunk) =>
    chunk.startsWith("listInspirationEntries("),
  );
  if (!block) problems.push("lib/api.ts must define listInspirationEntries");
  else if (!block.includes("ADMIN_ROLE_LIST"))
    problems.push("listInspirationEntries must append ADMIN_ROLE_LIST (else the Q307 read contract can't see it)");
}
{
  // 文案键回查：页面＋两岛的 t("...") 必须真实存在于 admin.inspirationEntries。
  const ieMessages = messages.admin?.inspirationEntries ?? {};
  for (const [name, text] of [["page", iePage], ["create-island", ieCreate], ["edit-island", ieEdit]]) {
    for (const key of [...text.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((m) => m[1])) {
      const value = ieMessages[key];
      if (typeof value !== "string" || !value)
        problems.push(`inspiration-entries message key missing: admin.inspirationEntries.${key} (${name})`);
    }
  }
  const errorMessages = messages.error ?? {};
  for (const text of [iePage, ieActions, ieCreate, ieEdit]) {
    for (const code of [...text.matchAll(/"(4\d\d)"/g)].map((m) => m[1])) {
      if (typeof errorMessages[code] !== "string")
        problems.push(`error.${code} message key does not exist but inspiration-entries maps it into tError`);
    }
  }
}
const inspRouter = readFileSync(
  join(repoRoot, "backend", "app", "product", "inspiration", "router.py"), "utf8",
);
for (const route of ['"/admin/inspiration-entries"', '"/admin/inspiration-entries/{entry_id}"']) {
  if (!inspRouter.includes(route))
    problems.push(`backend inspiration router must register ${route}`);
}
for (const token of ["require_inspiration_view", "OPERATIONS", "PLATFORM_ADMIN"]) {
  if (!inspRouter.includes(token))
    problems.push(`backend inspiration admin endpoints must gate via ${token}`);
}

// Q364：运行配置台（/admin/config）＝Q56 配置功能页的前端切片。配置中心读写均仅
// platform_admin（Q113，未随 Q345 统一读闸放宽 operations）；页面只读 RSC 直读当前值
// 与版本元信息，修改走 client 岛 → Server Action（本地 guard 两态预检零请求，同 Q167）；
// 文案键回查防 MISSING_MESSAGE（Q344 教训）。
const cfgPage = readAdmin(join("config", "page.tsx"));
const cfgActions = readAdmin(join("config", "actions.ts"));
const cfgIsland = readAdmin(join("config", "config-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(cfgPage))
  problems.push("config/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(cfgPage) || /https?:\/\//.test(cfgPage))
  problems.push("config/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (cfgPage.includes(forbidden))
    problems.push(`config/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of [
  "getConfigItem(",
  "RegenLimitConfigIsland",
  "content.regen_limit",
  'data-testid="system-config-admin"',
]) {
  if (!cfgPage.includes(token))
    problems.push(`config page must use ${token}`);
}
if (!/^"use server"/m.test(cfgActions))
  problems.push("config/actions.ts must be a Server Action module");
for (const token of [
  "updateRegenLimitAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "unconfigured",
  "missing_role",
  "updateConfigItem",
]) {
  if (!cfgActions.includes(token))
    problems.push(`config actions must contain ${token}`);
}
for (const status of [403, 404, 422]) {
  if (!cfgActions.includes(String(status)))
    problems.push(`config actions must map failure status ${status}`);
}
if (!/^"use client"/m.test(cfgIsland))
  problems.push("config/config-island.tsx must be a client island");
if (cfgIsland.includes("@/lib/api") || /\bfetch\s*\(/.test(cfgIsland) || /https?:\/\//.test(cfgIsland))
  problems.push("config island must call only the Server Action, never the API directly");
if (!cfgIsland.includes("router.refresh"))
  problems.push("config island must refresh the RSC view after success");
{
  // Q113 读契约：getConfigItem 函数块内必须带 ADMIN_ROLE_LIST（反解按 export 切块）。
  const block = apiText.split("\nexport async function ").find((chunk) =>
    chunk.startsWith("getConfigItem("),
  );
  if (!block) problems.push("lib/api.ts must define getConfigItem");
  else if (!block.includes("ADMIN_ROLE_LIST"))
    problems.push("getConfigItem must append ADMIN_ROLE_LIST (platform_admin read gate)");
}
{
  // 文案键回查：页面＋岛的 t("...") 必须真实存在于 admin.systemConfig。
  const cfgMessages = messages.admin?.systemConfig ?? {};
  for (const [name, text] of [["page", cfgPage], ["island", cfgIsland]]) {
    for (const key of [...text.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((m) => m[1])) {
      const value = cfgMessages[key];
      if (typeof value !== "string" || !value)
        problems.push(`config message key missing: admin.systemConfig.${key} (${name})`);
    }
  }
}
const cfgRouter = readFileSync(
  join(repoRoot, "backend", "app", "core", "config_center", "router.py"), "utf8",
);
for (const token of ['prefix="/api/admin/config"', "PLATFORM_ADMIN"]) {
  if (!cfgRouter.includes(token))
    problems.push(`backend config_center router must contain ${token}`);
}


// Q368：段4 原子管理台（/admin/atoms）＝Q360 留的前端切片（后端 Q16/18/19/20 已就绪）。
// 口径：候选列表只读 RSC（product_space_id 必填查询，读函数带 actor+ADMIN_ROLE_LIST）；
// 裁决/复活/风险覆盖/AI 补证/簇合并走 Server Action（Q242 写口只认已验真内部令牌，
// 本地 guard 预检缺身份/缺角色零请求），island 禁直连 lib/api/裸 fetch，成功 refresh。
const atPage = readAdmin(join("atoms", "page.tsx"));
const atActions = readAdmin(join("atoms", "actions.ts"));
const atIsland = readAdmin(join("atoms", "atoms-island.tsx"));

if (!/export const dynamic = "force-dynamic"/.test(atPage))
  problems.push("atoms/page.tsx must be force-dynamic (server-only env)");
if (/NEXT_PUBLIC/.test(atPage) || /https?:\/\//.test(atPage))
  problems.push("atoms/page.tsx must not read NEXT_PUBLIC_* or hardcode URLs");
for (const forbidden of ["method:", "POST", "PATCH", "DELETE"]) {
  if (atPage.includes(forbidden))
    problems.push(`atoms/page.tsx is read-only RSC; must not contain ${forbidden}`);
}
for (const token of [
  "listAtomCandidates(",
  "AtomRowActions",
  'name="product_space_id"',
  'data-testid="atoms-admin"',
]) {
  if (!atPage.includes(token))
    problems.push(`atoms page must use ${token}`);
}
if (!/^"use server"/m.test(atActions))
  problems.push("atoms/actions.ts must be a Server Action module");
for (const token of [
  "approveAtomCandidateAction",
  "rejectAtomCandidateAction",
  "reviveAtomCandidateAction",
  "overrideAtomRiskAction",
  "aiSupplementAtomEvidenceAction",
  "resolveAtomClusterAction",
  "getAtomClusterMembersAction",
  "CURRENT_ADMIN_ACTOR_ID",
  "unconfigured",
  "missing_role",
]) {
  if (!atActions.includes(token))
    problems.push(`atoms actions must contain ${token}`);
}
for (const status of [401, 403, 404, 409, 422, 502]) {
  if (!atActions.includes(String(status)))
    problems.push(`atoms actions must map failure status ${status}`);
}
if (!/^"use client"/m.test(atIsland))
  problems.push("atoms/atoms-island.tsx must be a client island");
for (const token of [
  "approveAtomCandidateAction",
  "rejectAtomCandidateAction",
  "overrideAtomRiskAction",
  "aiSupplementAtomEvidenceAction",
  "resolveAtomClusterAction",
  "router.refresh",
  "window.confirm",
]) {
  if (!atIsland.includes(token))
    problems.push(`atoms island must use ${token}`);
}
if (atIsland.includes("@/lib/api") || /\bfetch\s*\(/.test(atIsland) || /https?:\/\//.test(atIsland))
  problems.push("atoms island must call only the Server Action, never the API directly");
{
  // 读契约：候选列表函数块内必须带 ADMIN_ROLE_LIST（同 Q307 判据）。
  const block = apiText.split("\nexport async function ").find((chunk) =>
    chunk.startsWith("listAtomCandidates("),
  );
  if (!block) problems.push("lib/api.ts must define listAtomCandidates");
  else if (!block.includes("ADMIN_ROLE_LIST"))
    problems.push("listAtomCandidates must append ADMIN_ROLE_LIST (else the Q307 read contract can't see it)");
}
{
  // 文案键回查：页面＋岛/actions 的 t("...") 必须真实存在于 admin.atoms。
  const atMessages = messages.admin?.atoms ?? {};
  for (const [name, text] of [["page", atPage], ["actions", atActions], ["island", atIsland]]) {
    for (const key of [...text.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((m) => m[1])) {
      const value = atMessages[key];
      if (typeof value !== "string" || !value)
        problems.push(`atoms message key missing: admin.atoms.${key} (${name})`);
    }
  }
}

{
  // Q372：前端本地角色闸存量清理——8 个 actions 文件一律不得再引用 ADMIN_ROLE_LIST。
  // 口径：角色以后端 Bearer 令牌身份为唯一权威（后端 403 透出 detail），本地仅保留
  // 缺身份零请求；lib/api.ts 读口 roles 过滤属 Q307/Q113 读契约，由上方读函数判据
  // 单独守护（在 api.ts 中合法保留），不在此列。
  const q372ActionFiles = [
    "staff-keys/actions.ts",
    "atoms/actions.ts",
    "intakes/actions.ts",
    "agent-keys/actions.ts",
    "config/actions.ts",
    "inspiration-entries/actions.ts",
    "content/actions.ts",
    "effects/actions.ts",
  ];
  for (const rel of q372ActionFiles) {
    const full = join(adminDir, rel);
    const text = readFileSync(full, "utf8");
    if (text.includes("ADMIN_ROLE_LIST"))
      problems.push(
        `${full} must not reference ADMIN_ROLE_LIST (Q372: roles are Bearer-token authoritative; read-gate roles live only in api.ts)`,
      );
  }
}

if (problems.length > 0) {
  console.error(`check-admin: ${problems.length} problem(s)\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("check-admin: admin layout, dashboards, env identity and shell isolation consistent");
