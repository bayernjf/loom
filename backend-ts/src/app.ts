import { randomBytes } from 'node:crypto';

import type { FastifyInstance, FastifyRequest } from 'fastify';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';

import { createDb } from './db.js';
import { loadConfig, type ModelHubSsoConfig } from './config.js';
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  STATE_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  authorizeUrl,
  createPkcePair,
  decodeSession,
  decodeState,
  encodeSession,
  encodeState,
  exchangeCode,
  hubSsoActor,
  ModelHubAuthError,
  parseCookies,
  ssoEnabled,
} from './core/model_hub_sso.js';
import { createObjectStorage, type ObjectStorage } from './core/object_storage.js';
import {
  createSegment,
  getObjectRow,
  getSegmentRow,
  registerObject,
  safeObjectFilename,
  updateSegment,
} from './core/video_studio.js';
import {
  issueAgentKey,
  listAgentKeys,
  revokeAgentKey,
  toAgentKeyView,
  verifyAgentKey,
} from './core/api_keys.js';
import {
  isClientToken,
  issueClientKey,
  listClientKeys,
  revokeClientKey,
  toClientKeyView,
  verifyClientKey,
} from './core/client_auth.js';
import { AppError } from './errors.js';
import {
  getConfigItem,
  listConfigHistory,
  listConfigItems,
  rollbackConfigItem,
  updateConfigItem,
  type Actor,
  type ConfigItemView,
} from './core/config_center.js';
import { publishInvalidationBestEffort, type ConfigPublisher } from './core/config_broadcast.js';
import {
  archiveContentLanguage,
  listContentLanguages,
  upsertContentLanguage,
} from './core/content_languages.js';
import { goalMixSummary, parseDateParam } from './core/goal_mix.js';
import {
  approveSlotCandidate,
  archivePublishSlot,
  computeSlotFitScore,
  createAiSlotCandidate,
  createPublishSlot,
  listPublishSlots,
  updatePublishSlot,
} from './core/publish_slots.js';
import {
  archivePlatformEvent,
  createPlatformEvent,
  listPlatformEvents,
  updatePlatformEvent,
} from './core/platform_events.js';
import {
  approveRecalcCandidate,
  createRecalcCandidate,
  listRecalcCandidates,
  rejectRecalcCandidate,
} from './core/pcp_recalc.js';
import {
  archiveCpLawDomain,
  createCpLawDomain,
  listCpLawDomains,
  updateCpLawDomain,
} from './core/cp_law_domains.js';
import {
  createC1Industry,
  deleteC1Industry,
  listC1Industries,
  patchC1Industry,
} from './core/c1_industries.js';
import {
  createInspiration,
  deleteInspiration,
  listInspiration,
  updateInspiration,
} from './core/inspiration.js';
import {
  archiveLayerItem,
  createLayerItem,
  getLayerItemImpact,
  listLayerSpaces,
  updateLayerItem,
} from './core/layer_spaces.js';
import {
  archiveDowngradeAction,
  listDowngradeActions,
  upsertDowngradeAction,
} from './core/downgrade_actions.js';
import {
  listSceneRoutes,
  upsertSceneRoute,
} from './core/ai_scene_routes.js';
import {
  aiModelsHubStatus,
  createAiModel,
  createAiModelKey,
  listAiModelKeys,
  listAiModels,
  patchAiModel,
  revokeAiModelKey,
  syncAiModelsHub,
} from './core/ai_models.js';
import {
  createCategory,
  listCategories,
  listSignalWeights,
  replaceSignalWeights,
  upsertCategoryTemplate,
} from './core/modeling_admin.js';
import {
  issueStaffKey,
  listStaffKeys,
  revokeStaffKey,
} from './core/staff_keys.js';
import {
  getPoolConfig,
  setPoolConfig,
  setTargetLanguages,
} from './core/product_space_config.js';
import {
  getPromptVersion,
  listPromptVersions,
  listPrompts,
  publishPrompt,
} from './core/skill_prompts.js';
import {
  claimOrphanEffect,
  claimOrphanEffectBatch,
  listContentEffects,
  listOrphanEffects,
  unclaimOrphanEffect,
} from './core/effects_admin.js';
import {
  getSkillRun,
  listChangeLedger,
  listSkillCandidates,
  listSkillRuns,
  listSlaTodos,
  reviewWorkloadDashboard,
  tokenCostDashboard,
} from './core/observability_read.js';
import {
  downloadExportJob,
  fetchExportPage,
  getExportJob,
  listExportJobs,
  pageHeaders,
  parseFcwQuery,
  renderCsv,
  renderJson,
  createExportJob,
  requireExportAgentKey,
} from './core/exports.js';
import {
  getCcrGate,
  getPws,
  listPwsCcrReports,
  listPwsLawReviews,
  listPwsVersions,
} from './core/pws_read.js';
import {
  createImportJob,
  failImportJob,
  getImportJob,
  listImportJobs,
  processImportJob,
} from './core/imports.js';
import {
  CsvValidationError,
  EffectValidationError,
  ingestCustomerBackfill,
  ingestCustomerBackfillExcel,
  ingestCustomerBackfillUpload,
  ingestEffects,
} from './core/effects_ingest.js';
import { sweepDueOpsTodos } from './core/ops_tasks.js';
import {
  acquireLeaderLease,
  LockBackendError,
  LockLost,
  LockUnavailable,
  RESTOCK_LOCK,
  SWEEP_LOCK,
  type LeaderLease,
  type LockRedisLike,
} from './core/leader_lock.js';
import { claimSweepTick, runSlaJobs, type SlaJobFlags } from './core/sla_runner.js';
import { PLATFORM_ADMIN, requireAnyRole } from './core/rbac.js';
import { buildAgentCard } from './core/a2a_card.js';
import { handleJsonRpc } from './core/a2a_rpc.js';
import { handleMcp } from './core/mcp.js';
import { appendAudit } from './core/audit.js';
import { eligibleLanguages, getContent, getLegacyContentCandidate, getVideoTask, listLanguages, listLegacyContentCandidates, listNeedsAttention, listReadyToPublish, listTenantContent, listVideoObjects, listVideoSegments, listVideoTasks, decideContent, requireContentMachineKey, reviewLegacyContentCandidate, scriptRecheck, discardContent, setContentPublishInfo, reviseContent, rejectVideoGenerationTask, attachVideoTaskToContent, createVideoGenerationTask, approveVideoGenerationTask, syncVideoGenerationTask, submitLegacyContentCandidate } from './core/content_read.js';
import { editContentBody } from './core/content_review.js';
import { generateContent, regenerateContent } from './core/content_generation.js';
import { invokeFieldPlan } from './core/field_plan_invoke.js';
import { invokeAtomExpand } from './core/atom_expand_invoke.js';
import { invokeC1Recognition, invokeC7Resolve } from './core/modeling_llm_invoke.js';
import { invokePwcBuild } from './core/pwc_build_invoke.js';
import { runRestock } from './core/restock_run.js';
import { allowedIntakeEvents, getIntake, getIntakeProductSpace, listIntakes, listOpsIntakes, overviewIntakes, parseIntQuery } from './core/intake_read.js';
import { buildFcwMaterialPack, fcwView, getAssemblyTask, getFcw, listFcwAdmin, listFcwByProductSpace, listTenantFcw } from './core/fcw_read.js';
import { assembleFcw, createFcwAssemblyTask, previewFcwAssembly } from './core/fcw_actions.js';
import { deliverSkillRun } from './core/skill7_delivery.js';
import { suggestAiSelect } from './core/ai_select.js';
import { batchApproveSkillCandidates, decideSkillCandidate } from './core/skill7_actions.js';
import { listAtomCandidates, listAtomClusterMembers, listAtoms, listG2Candidates, listPwcs } from './core/atom_condition.js';
import { applyIntakeEvent, createIntake, opsDecideIntake, patchIntakeProfile, setIntakeTargetLanguages } from './core/intake_write.js';
import { resolveC7, submitC1Recognition } from './core/modeling_c1_c7.js';
import { revokeFcw, revokePws } from './core/revoke_actions.js';
import {
  approveBatch, approveCandidate, archiveAtom, deprecateAtom, freezeAtom, overrideRisk, rejectAtom,
  rejectCandidate, restoreAtom,
  resolveCluster, resumeAtom, reviveCandidate, supplementEvidence, suspendAtom, unfreezeAtom,
  aiSupplementEvidence } from './core/atom_actions.js';
import { approveAdapterCandidate, rejectAdapterCandidate } from './core/adapter_actions.js';
import { createAdapterCandidate, previewPlatformAdapter } from './core/adapter_preview.js';
import { approveCcrDowngrades, decideLawReview, runCcr } from './core/law_actions.js';
import { archivePwc, gatePwc, markPwcHot } from './core/pwc_actions.js';
import { consumePwc } from './core/pwc_consume.js';
import { runPwcFunnel } from './core/pwc_funnel.js';
import { submitFieldPool } from './core/field_pool_submit.js';
import { submitAtomBatch } from './core/atom_batch_submit.js';
import { evaluatePwsReadiness, freezePws } from './core/pws_actions.js';
import { decideFieldPoolGate, getCurrentFieldPool, getPwsReadiness, listPlatformAdapterCandidates, promoteG2Candidate, restoreFieldPoolDimension } from './core/product_read.js';
import { listReviewWorkbenchCandidates } from './core/workbench_read.js';
import { getCustomerEffectAnalytics } from './core/effects_analytics.js';
import {
  archiveAdminWordlist,
  createAdminWordlist,
  getCcrDetail,
  getComplianceOverview,
  listAdminWordlist,
  updateAdminWordlist,
  listCcrHistory,
  listCustomerWordlist,
  listTenantLawReviews,
} from './core/compliance_read.js';
import {
  archivePackage,
  createPackage,
  listPackages,
  listReusePending,
  updatePackage,
} from './core/packages.js';
import {
  deleteFpRoute,
  listFpRoutes,
  upsertFpRoute,
} from './core/fieldpool_routes.js';
import {
  createPcp,
  listPcps,
  updatePcp,
} from './core/pcp.js';
import {
  archivePlatformRule,
  createPlatformRule,
  listPlatformRules,
  matchPlatformRules,
} from './core/platform_rules.js';
import {
  archivePoolOption,
  listFitWeights,
  listPcpTemplates,
  listPoolOptions,
  listSlotTypeDefaults,
  putFitWeights,
  putSlotTypeDefault,
  upsertPoolOption,
} from './core/platform_config.js';
import {
  changeTenantPlan,
  getCustomerTenant,
  getTenantDetail,
  listTenants,
  monthlyTokenUsage,
  provisionTenant,
  setTenantLifecycle,
} from './core/tenants.js';
import {
  archiveContentGoal,
  contentGoalsReadRoles,
  GOAL_CODES,
  listContentGoals,
  upsertContentGoal,
} from './core/content_goals.js';
import type { ConfigCache } from './core/config_cache.js';
import { createDefaultMetrics } from './core/metrics.js';
import {
  hasRole,
  isStaffToken,
  parseBearer,
  parseRolesParam,
  verifyStaffKey,
} from './core/staff_auth.js';

export interface RegisteredRoute {
  method: string;
  path: string;
}

export interface LoomFastifyApp extends FastifyInstance {
  registeredRoutes: RegisteredRoute[];
}

export interface BuildAppOptions {
  pool: Pool;
  staffAuthEnabled: boolean;
  redis?: { ping(): Promise<string> } | null;
  configCache?: ConfigCache;
  configPublisher?: ConfigPublisher | null;
  lockRedis?: LockRedisLike | null;
  slaJobs?: Partial<SlaJobFlags>;
  publicBaseUrl?: string;
  modelHub?: ModelHubSsoConfig;
  modelHubFetch?: typeof fetch;
  objectStorage?: ObjectStorage | null;
  videoUploadMaxBytes?: number;
  videoFetch?: typeof fetch;
  s3Bucket?: string;
  mcpEnabled?: boolean;
  backfillUploadMaxRows?: number;
  importWorkerEnabled?: boolean;
}

const actorSchema = z.object({
  id: z.string().min(1),
  roles: z.array(z.string()).default([]),
});

const aiSelectSuggestSchema = z.object({
  scene: z.enum(['PT-CONTENT-GOAL-PLAN', 'PT-STRUCT-MATCH', 'PT-TONE-STYLE', 'PT-CONTENT-GOAL-TAG']),
  product_space_id: z.string().min(1),
  slot_id: z.string().min(1).nullable().optional(),
  goal: z.string().min(1).nullable().optional(),
  body: z.string().min(1).nullable().optional(),
  actor: actorSchema,
});

const skillCandidateDecisionSchema = z.object({
  decision: z.enum(['confirmed', 'modified', 'rejected']),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  reason: z.string().nullable().optional(),
  actor: actorSchema,
});

const reviewWorkbenchBatchApproveSchema = z.object({
  candidate_ids: z.array(z.string().min(1)).min(1),
  reason: z.string().nullable().optional(),
  actor: actorSchema,
});

const skillRunDeliverSchema = z.object({
  skill_id: z.string().min(1),
  wf_id: z.string().nullable().optional(),
  product_space_id: z.string().min(1).nullable().optional(),
  intake_id: z.string().min(1).nullable().optional(),
  input: z.record(z.string(), z.unknown()).nullable().optional(),
  output: z.record(z.string(), z.unknown()).nullable().optional(),
  candidates: z.array(z.object({
    target_type: z.enum(['pwc_combo', 'field_plan', 'c1_recognition', 'atom_batch', 'c7_layer4', 'package_draft']),
    payload: z.record(z.string(), z.unknown()),
  })).default([]),
  confidence: z.number().min(0).max(1).nullable().optional(),
  input_tokens: z.number().int().min(0).nullable().optional(),
  output_tokens: z.number().int().min(0).nullable().optional(),
  actor: actorSchema,
});

const videoTaskCreateSchema = z.object({
  mode: z.string().default('text'),
  prompt: z.string(),
  seconds: z.number().int().default(5),
  size: z.string().default('720P'),
  aspect_ratio: z.string().default('16:9'),
});

const videoTaskRejectSchema = z.object({
  reason: z.string().min(1).max(2000),
});

const fcwAssemblyManualSchema = z.object({
  product_space_id: z.string().min(1),
  pws_id: z.string().nullable().optional(),
  platform: z.string().min(1),
  slot_id: z.string().min(1),
  goal: z.string().min(1),
  country: z.string().nullable().optional(),
  actor: actorSchema,
});

const fcwAssemblyTaskSchema = z.object({
  product_space_id: z.string().min(1),
  pws_id: z.string().nullable().optional(),
  platform: z.string().min(1),
  goal: z.string().min(1),
  country: z.string().nullable().optional(),
  count: z.number().int().min(1).max(200),
  slot_ids: z.array(z.string()).nullable().optional(),
  actor: actorSchema,
});

const contentDiscardSchema = z.object({
  reason: z.string().min(1).max(500),
  actor: actorSchema,
});

const contentPublishInfoSchema = z.object({
  url: z.string().min(1).max(1000),
  platform_post_id: z.string().max(128).nullable().optional(),
  actor: actorSchema,
});

const contentGenerateSchema = z.object({
  final_id: z.string().min(1),
  kind: z.string().default('article'),
  language: z.string().default('zh-CN'),
  actor: actorSchema,
});

const contentBodyPatchSchema = z.object({
  body: z.string(),
  actor: actorSchema,
});

const contentDecisionSchema = z.object({
  reason: z.string().nullable().optional(),
  actor: actorSchema,
});

const c1RecognitionSchema = z.object({
  signals: z.record(z.string(), z.number()),
  candidates: z
    .array(z.object({ category_id: z.string(), conf: z.number().min(0).max(1) }))
    .default([]),
  industry: z.string().nullable().optional(),
  category_pending_id: z.string().nullable().optional(),
  actor: actorSchema,
});

const c7ResolveSchema = z.object({
  category_id: z.string(),
  required_fids: z.array(z.string()).default([]),
  l4_proposals: z.array(z.record(z.string(), z.unknown())).default([]),
  actor: actorSchema,
});

const contentBaseConstraintsSchema = z.object({
  wordlist: z.array(z.string()).default([]),
  banned: z.array(z.string()).default([]),
  brand: z.array(z.string()).default([]),
  locale: z
    .string()
    .min(2)
    .max(16)
    .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/)
    .nullable()
    .optional(),
});

const effectRecordSchema = z.object({
  content_id: z.string().min(1),
  platform_post_id: z.string().min(1),
  captured_at: z.string().min(1),
  metrics: z.record(z.string(), z.unknown()).nullable().optional(),
});

const effectBatchSchema = z.object({
  source: z.string().min(1),
  records: z.array(effectRecordSchema).min(1),
});

const customerEffectBatchSchema = z.object({
  tenant_id: z.string().min(1),
  records: z.array(effectRecordSchema).min(1),
  actor: actorSchema,
});

const customerBackfillUploadSchema = z.object({
  tenant_id: z.string().min(1),
  content_id: z.string().min(1),
  csv: z.string().min(1),
  filename: z.string().nullable().optional(),
  actor: actorSchema,
});

const customerBackfillExcelSchema = z.object({
  tenant_id: z.string().min(1),
  content_id: z.string().min(1),
  content_base64: z.string().min(1),
  filename: z.string().nullable().optional(),
  actor: actorSchema,
});

const customerBackfillJobSchema = z
  .object({
    tenant_id: z.string().min(1),
    content_id: z.string().min(1),
    format: z.enum(['csv', 'xlsx']).default('csv'),
    csv: z.string().nullable().optional(),
    content_base64: z.string().nullable().optional(),
    filename: z.string().nullable().optional(),
    actor: actorSchema,
  })
  .superRefine((value, ctx) => {
    if (value.format === 'csv' && !(value.csv ?? '').trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['csv'],
        message: 'csv is required when format is csv',
      });
    }
    if (value.format === 'xlsx' && !(value.content_base64 ?? '').trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['content_base64'],
        message: 'content_base64 is required when format is xlsx',
      });
    }
  });

function throwEffectValidation(error: EffectValidationError): never {
  throw new AppError(422, {
    index: error.index,
    field: error.field,
    message: error.message,
  });
}

const adapterPreviewSchema = z.object({
  pws_snapshot_id: z.string(),
  platform: z.string(),
  slot_type: z.string(),
  slot_id: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
});

const adapterCandidateCreateSchema = adapterPreviewSchema.extend({
  actor: actorSchema,
});

const contentBaseRequestSchema = z.object({
  product_id: z.string().min(1),
  channel: z.string().min(1),
  content_type: z.enum(['detail', 'post', 'short_video_script', 'qa']),
  inputs: z.record(z.string(), z.unknown()).default({}),
  constraints: contentBaseConstraintsSchema.default({ wordlist: [], banned: [], brand: [] }),
  idempotency_key: z.string().min(1).nullable().optional(),
  locale: z.string().min(1).nullable().optional(),
  actor: actorSchema,
});

const segmentCreateSchema = z.object({
  seq: z.number().int().nullable().optional(),
  start_ms: z.number().int().min(0).nullable().optional(),
  end_ms: z.number().int().min(0).nullable().optional(),
  type: z.string().default('body'),
  source_leaf: z.string().nullable().optional(),
  text: z.string(),
  actor: actorSchema,
});

const segmentUpdateSchema = z.object({
  seq: z.number().int().nullable().optional(),
  start_ms: z.number().int().min(0).nullable().optional(),
  end_ms: z.number().int().min(0).nullable().optional(),
  type: z.string().nullable().optional(),
  source_leaf: z.string().nullable().optional(),
  text: z.string().nullable().optional(),
  actor: actorSchema,
});

const reviewLegacyContentSchema = z.object({
  decision: z.enum(['confirmed', 'modified', 'rejected']),
  final_body: z.record(z.string(), z.unknown()).nullable().optional(),
  note: z.string().nullable().optional(),
  actor: actorSchema,
});

const agentKeyIssueSchema = z.object({
  name: z.string().min(1).max(128),
  actor: actorSchema,
});

const clientKeyIssueSchema = z.object({
  tenant_id: z.string().min(1).max(64),
  client_name: z.string().min(1).max(128),
  actor: actorSchema,
});

const exportJobCreateSchema = z.object({
  tenant_id: z.string().min(1),
  product_space_id: z.string().nullable().optional(),
  format: z.enum(['csv', 'json']).default('csv'),
  actor: actorSchema,
});

const revokeSchema = z.object({ actor: actorSchema });

const wordlistItemSchema = z.object({
  word: z.string().min(1),
  level: z.enum(['critical', 'high']),
  action: z.enum(['ban', 'downgrade']),
  downgrade_target: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  industry: z.string().nullable().optional(),
  layer: z.enum(['country', 'platform', 'base']).nullable().optional(),
  effective_from: z.string().nullable().optional(),
  effective_until: z.string().nullable().optional(),
});
const wordlistUpsertSchema = z.object({ item: wordlistItemSchema, actor: actorSchema });

const configUpdateSchema = z.object({
  value: z.unknown(),
  change_note: z.string().max(255).nullable().optional(),
  actor: actorSchema,
});

const configRollbackSchema = z.object({
  target_version: z.number().int(),
  change_note: z.string().max(255).nullable().optional(),
  actor: actorSchema,
});

const goalCodeSchema = z.enum(GOAL_CODES);

const goalUpsertSchema = z.object({
  code: goalCodeSchema,
  color: z.string().max(16).nullable().optional(),
  ratio_min: z.number().min(0).max(1).nullable().optional(),
  ratio_max: z.number().min(0).max(1).nullable().optional(),
  actor: actorSchema,
});

const goalArchiveSchema = z.object({ actor: actorSchema });

const tenantProvisionSchema = z.object({
  tenant_id: z.string(),
  name: z.string().max(128).nullable().optional(),
  plan: z.string().default('trial'),
  actor: actorSchema,
});

const contentLanguageSchema = z.object({
  code: z.string().min(2).max(16),
  name: z.string().min(1).max(64),
  markets: z.array(z.string()).default([]),
  actor: actorSchema,
});

const contentLanguageArchiveSchema = z.object({ actor: actorSchema });

const ruleItemSchema = z.object({
  selector_level: z.string().min(1),
  platform: z.string().nullable().optional().default(null),
  slot_type: z.string().nullable().optional().default(null),
  slot_id: z.string().nullable().optional().default(null),
  country: z.string().nullable().optional().default(null),
  effect: z.string().min(1),
  note: z.string().nullable().optional().default(null),
});

const ruleCreateSchema = z.object({
  item: ruleItemSchema,
  overwrite: z.boolean().default(false),
  actor: actorSchema,
});

const actorOnlySchema = z.object({ actor: actorSchema });

const slotItemSchema = z.object({
  platform: z.string().min(1),
  code: z.string().min(1),
  name: z.string().min(1),
  slot_type: z.string().min(1),
  chars_max: z.number().int().min(0).nullable().optional().default(null),
  dur_min: z.number().int().min(0).nullable().optional().default(null),
  dur_max: z.number().int().min(0).nullable().optional().default(null),
  traffic: z.number().min(0).max(100).default(0),
  safe: z.number().min(0).max(100).default(0),
  conv: z.number().min(0).max(100).default(0),
  load: z.number().min(0).max(100).default(0),
  risk: z.string().nullable().optional().default(null),
  gate: z.string().default('approved'),
  source_url: z.string().nullable().optional().default(null),
});

const slotUpsertSchema = z.object({ item: slotItemSchema, actor: actorSchema });

const slotAiCandidateItemSchema = z.object({
  platform: z.string().min(1),
  code: z.string().min(1),
  name: z.string().min(1),
  slot_type: z.string().min(1),
  chars_max: z.number().int().min(0).nullable().optional().default(null),
  dur_min: z.number().int().min(0).nullable().optional().default(null),
  dur_max: z.number().int().min(0).nullable().optional().default(null),
  risk: z.string().nullable().optional().default(null),
  source_url: z.string().nullable().optional().default(null),
}).strict();

const slotAiCandidateSchema = z.object({ item: slotAiCandidateItemSchema, actor: actorSchema });

const slotApproveSchema = z.object({
  traffic: z.number().min(0).max(100),
  safe: z.number().min(0).max(100),
  conv: z.number().min(0).max(100),
  load: z.number().min(0).max(100),
  actor: actorSchema,
});

const eventItemSchema = z.object({
  platform: z.string(),
  slot_id: z.string().nullable().optional().default(null),
  event_type: z.string(),
  severity: z.string(),
  effective_start: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'invalid datetime'),
  effective_end: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'invalid datetime').nullable().optional().default(null),
  note: z.string().max(512).nullable().optional().default(null),
});

const eventUpsertSchema = z.object({ item: eventItemSchema, actor: actorSchema });

const pcpCreateSchema = z.object({
  platform: z.string(),
  template_code: z.string().nullable().optional().default(null),
  weights: z.record(z.string(), z.unknown()).nullable().optional().default(null),
  actor: actorSchema,
});

const pcpUpdateSchema = z.object({
  weights: z.record(z.string(), z.unknown()),
  actor: actorSchema,
});

const recalcCandidateSchema = z.object({
  pcp_id: z.string(),
  proposed_weights: z.record(z.string(), z.unknown()),
  change_list: z.array(z.record(z.string(), z.unknown())).default([]),
  actor: actorSchema,
});

const candidateApproveSchema = z.object({ actor: actorSchema });

const candidateRejectSchema = z.object({
  reason: z.string().min(1).max(512),
  actor: actorSchema,
});

const fitWeightSchema = z.object({
  goal: z.string(),
  weights: z.record(z.string(), z.unknown()),
  actor: actorSchema,
});

const slotTypeDefaultSchema = z.object({
  slot_type: z.string(),
  daily_limit_min: z.number().int().min(0).nullable().optional(),
  daily_limit_max: z.number().int().min(0).nullable().optional(),
  defaults: z.record(z.string(), z.unknown()).default({}),
  actor: actorSchema,
});

const poolOptionSchema = z.object({
  pool: z.string(),
  options: z.array(z.unknown()).nullable().optional(),
});

const tenantChangePlanSchema = z.object({ plan: z.string(), actor: actorSchema });
const tenantLifecycleSchema = z.object({ actor: actorSchema });

const fpRouteItemSchema = z.object({
  route: z.string(),
  name: z.string(),
  enabled: z.boolean().default(true),
  sort_order: z.number().int().default(0),
});

const fpRouteUpsertSchema = z.object({ item: fpRouteItemSchema, actor: actorSchema });

const cpLawDomainItemSchema = z.object({
  code: z.string(),
  name: z.string(),
});

const cpLawDomainUpsertSchema = z.object({ item: cpLawDomainItemSchema, actor: actorSchema });

const c1IndustryItemSchema = z.object({
  industry: z.string(),
  keywords: z.array(z.string()).default([]),
  threshold: z.number().gt(0).lte(1),
  sensitive: z.boolean().default(false),
  enabled: z.boolean().default(true),
  is_default: z.boolean().default(false),
});

const c1IndustryWriteSchema = z.object({ item: c1IndustryItemSchema, actor: actorSchema });

const c1IndustryPatchSchema = z.object({
  keywords: z.array(z.string()).nullable().optional(),
  threshold: z.number().gt(0).lte(1).nullable().optional(),
  sensitive: z.boolean().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  actor: actorSchema,
});

const inspirationCreateSchema = z.object({
  tenant_id: z.string().min(1),
  layer: z.enum(['common', 'product']),
  product_space_id: z.string().nullable().optional(),
  content: z.string().min(1),
  tags: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  actor: actorSchema,
});

const inspirationUpdateSchema = z.object({
  content: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  actor: actorSchema,
});

const layerItemCreateSchema = z.object({
  layer_id: z.string(),
  dimension: z.string(),
  name: z.string(),
  status: z.string().nullable().optional(),
  actor: actorSchema,
});

const layerItemUpdateSchema = z.object({
  name: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  impact_confirmed: z.boolean().default(false),
  actor: actorSchema,
});

const layerItemArchiveSchema = z.object({
  impact_confirmed: z.boolean().default(false),
  actor: actorSchema,
});

function parseOptionalBoolQuery(value: unknown, name: string): boolean | null {
  if (value === undefined) return null;
  const raw = String(value).toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(raw)) return true;
  if (['false', '0', 'no', 'off'].includes(raw)) return false;
  throw new AppError(422, `invalid ${name}`);
}

const staffKeyIssueSchema = z.object({
  staff_id: z.string().min(1).max(64),
  staff_name: z.string().min(1).max(128),
  roles: z.array(z.string()).min(1),
  actor: actorSchema,
});

const staffKeyRevokeSchema = z.object({ actor: actorSchema });

const downgradeActionUpsertSchema = z.object({
  code: z.string(),
  name: z.string().nullable().optional(),
  why: z.string().nullable().optional(),
});

const aiModelCreateSchema = z.object({
  model_code: z.string().min(1).max(64),
  provider: z.string().min(1).max(32),
  capability: z.enum(['chat', 'embedding', 'video']).default('chat'),
  input_price_per_1m: z.number().min(0).default(0),
  output_price_per_1m: z.number().min(0).default(0),
  currency_code: z.string().length(3).nullable().optional(),
  daily_budget: z.number().min(0).nullable().optional(),
  fallback_model_id: z.string().nullable().optional(),
  actor: actorSchema,
});

const aiModelPatchSchema = z.object({
  input_price_per_1m: z.number().min(0).nullable().optional(),
  output_price_per_1m: z.number().min(0).nullable().optional(),
  currency_code: z.string().length(3).nullable().optional(),
  daily_budget: z.number().min(0).nullable().optional(),
  status: z.string().nullable().optional(),
  capability: z.enum(['chat', 'embedding', 'video']).nullable().optional(),
  fallback_model_id: z.string().nullable().optional(),
  actor: actorSchema,
});

const aiModelKeyCreateSchema = z.object({
  secret: z.string().min(8),
  actor: actorSchema,
});

const reasonRevokeSchema = z.object({ reason: z.string().min(1).max(2000), actor: actorSchema });

const intakeProfilePatchSchema = z.object({
  profile: z.record(z.string(), z.string()),
  actor: actorSchema,
});
const intakeTargetLanguagesPatchSchema = z.object({
  languages: z.array(z.string()).default([]),
  actor: actorSchema,
});

const atomRejectSchema = z.object({ reason: z.string().min(1), actor: actorSchema });
const atomEvidenceSchema = z.object({ evidence: z.string().min(1), actor: actorSchema });
const atomRiskOverrideSchema = z.object({
  level: z.enum(['critical', 'high', 'medium', 'low']),
  reason: z.string().min(1),
  actor: actorSchema,
});
const clusterResolveSchema = z.object({
  keeper_candidate_id: z.string().nullable().optional(),
  actor: actorSchema,
});

const fieldPoolGateSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().nullable().optional(),
  actor: actorSchema,
});

const g2PromoteSchema = z.object({
  fid: z.string().min(1),
  cat: z.string().default('extension'),
  actor: actorSchema,
});

const sceneRouteUpsertSchema = z.object({
  model_id: z.string().min(1),
  actor: actorSchema,
});

const signalWeightsSchema = z.object({
  rows: z.array(
    z.object({
      signal: z.string(),
      signal_name: z.string(),
      enabled: z.boolean().default(true),
      weight: z.number().min(0).max(1),
      scoring_method: z.string().nullable().optional(),
    }),
  ),
  actor: actorSchema,
});

const categoryCreateSchema = z.object({
  name: z.string(),
  parent_id: z.string().nullable().optional(),
  actor: actorSchema,
});

const templateUpsertSchema = z.object({
  field_list: z.array(z.string()),
  status: z.string().default('draft'),
  actor: actorSchema,
});

const pwcGoalSchema = z.enum(['ENGAGEMENT', 'CONVERSION', 'EDUCATION', 'TRUST', 'RETENTION']);

const pwcFunnelComboSchema = z.object({
  atom_ids: z.array(z.string().min(1)).min(2),
  goals: z.array(pwcGoalSchema).default([]),
  weight: z.number().min(0).max(1).nullable().optional(),
  logic_score: z.number().min(0).max(1).nullable().optional(),
  fit_score: z.number().min(0).max(1).nullable().optional(),
  strategy_refs: z.array(z.string()).default([]),
  structure_refs: z.array(z.string()).default([]),
  expression_refs: z.array(z.string()).default([]),
});

const pwcFunnelSchema = z.object({
  combos: z.array(pwcFunnelComboSchema).min(1),
  source: z.enum(['ai', 'manual', 'hybrid']).default('ai'),
  batch_size: z.number().int().min(1).nullable().optional(),
  actor: actorSchema,
});

const pwcConsumeSchema = z.object({
  platform: z.string().min(1),
  account: z.string().min(1),
  slot: z.string().min(1),
  goals: z.array(pwcGoalSchema).nullable().optional(),
  actor: actorSchema,
});

const poolConfigSchema = z.object({
  capacity: z.number().int().min(1).nullable().optional(),
  target_platforms: z.array(z.string()).default([]),
  high_reuse_n: z.number().int().min(1).nullable().optional(),
  actor: actorSchema,
});

const targetLanguagesSchema = z.object({
  languages: z.array(z.string()).default([]),
  actor: actorSchema,
});

const packageItemSchema = z.object({
  kind: z.string(),
  platform: z.string(),
  goal: z.string(),
  payload: z.record(z.string(), z.unknown()),
  conf: z.number().min(0).max(1).nullable().optional(),
});

const packageCreateSchema = z.object({
  item: packageItemSchema,
  actor: actorSchema,
});

const packageUpdateSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
  conf: z.number().min(0).max(1).nullable().optional(),
  actor: actorSchema,
});

const promptPublishSchema = z.object({
  template: z.string().min(1),
  change_note: z.string().nullable().optional(),
  variables: z.record(z.string(), z.unknown()).default({}),
  actor: actorSchema,
});

const effectClaimSchema = z.object({
  record_id: z.string().min(1),
  content_id: z.string().min(1),
  actor: actorSchema,
});

const effectClaimBatchSchema = z.object({
  items: z
    .array(z.object({ record_id: z.string().min(1), content_id: z.string().min(1) }))
    .min(1),
  actor: actorSchema,
});

const effectUnclaimSchema = z.object({
  external_content_id: z.string().min(1),
  actor: actorSchema,
});

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new AppError(422, `${path}${issue?.message ?? 'invalid request'}`);
  }
  return parsed.data;
}

async function staffActorFromRequest(
  request: FastifyRequest,
  pool: Pool,
  modelHub: ModelHubSsoConfig = loadConfig().modelHub,
): Promise<{ actor: Actor; via: 'staff_token' } | null> {
  const cookies = parseCookies(request.headers.cookie);
  const hubActor = hubSsoActor(cookies[SESSION_COOKIE], modelHub);
  if (hubActor) return { actor: hubActor, via: 'staff_token' };
  const token = parseBearer(request.headers.authorization);
  if (!isStaffToken(token)) return null;
  const staff = await verifyStaffKey(pool, token);
  if (!staff) throw new AppError(401, 'invalid or revoked staff access token');
  return { actor: { id: staff.staffId, roles: staff.roles }, via: 'staff_token' };
}

const NO_DUAL_CREDENTIAL = 'valid client or staff access token required (self-declared actor is not identity)';

async function resolveClientOrStaffCaller(
  request: FastifyRequest,
  pool: Pool,
): Promise<{ actor: Actor; tenantId: string | null; via: 'client_key' | 'staff_token' }> {
  const token = parseBearer(request.headers.authorization);
  const query = request.query as Record<string, unknown>;
  if (isClientToken(token)) {
    const tenantParam = typeof query.tenant_id === 'string' ? query.tenant_id : undefined;
    const row = await verifyClientKey(pool, token, tenantParam);
    if (!row) throw new AppError(401, NO_DUAL_CREDENTIAL);
    return { actor: row.actor as Actor, tenantId: row.tenantId, via: 'client_key' };
  }
  if (isStaffToken(token)) {
    const staff = await verifyStaffKey(pool, token);
    if (!staff) throw new AppError(401, NO_DUAL_CREDENTIAL);
    const actor = { id: staff.staffId, roles: staff.roles };
    if (!actor.roles.includes('operations') && !actor.roles.includes('platform_admin')) {
      throw new AppError(403, 'requires one of roles: operations, platform_admin');
    }
    return { actor, tenantId: null, via: 'staff_token' };
  }
  throw new AppError(401, NO_DUAL_CREDENTIAL);
}

const NO_CLIENT_CREDENTIAL = 'valid client access token required (self-declared actor is not identity)';
const NO_CLIENT_CREDENTIAL_TENANT = 'valid client access token for this tenant required (self-declared actor is not identity)';

async function resolveClientIdentity(request: FastifyRequest, pool: Pool): Promise<Actor> {
  const token = parseBearer(request.headers.authorization);
  const row = await verifyClientKey(pool, token, null);
  if (!row) throw new AppError(401, NO_CLIENT_CREDENTIAL);
  return row.actor as Actor;
}

async function resolveClientTenant(request: FastifyRequest, pool: Pool): Promise<Actor> {
  const query = request.query as Record<string, unknown>;
  const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id : '';
  if (!tenantId) throw new AppError(422, 'tenant_id is required');
  const token = parseBearer(request.headers.authorization);
  const row = await verifyClientKey(pool, token, tenantId);
  if (!row) throw new AppError(401, NO_CLIENT_CREDENTIAL_TENANT);
  return row.actor as Actor;
}

async function resolveReadActor(
  request: FastifyRequest,
  pool: Pool,
  staffAuthEnabled: boolean,
  modelHub: ModelHubSsoConfig = loadConfig().modelHub,
): Promise<Actor> {
  const query = request.query as Record<string, unknown>;
  const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
  if (!declaredId) throw new AppError(422, 'actor_id is required');
  const declaredRoles = parseRolesParam(query.roles);
  const declared: Actor = { id: declaredId, roles: declaredRoles };

  if (staffAuthEnabled) {
    const verified = await staffActorFromRequest(request, pool, modelHub);
    if (!verified) {
      throw new AppError(401, 'staff access token required for internal operations');
    }
    if (!hasRole(verified.actor, 'platform_admin')) {
      throw new AppError(403, 'requires one of roles: platform_admin');
    }
    return verified.actor;
  }

  if (!hasRole(declared, 'platform_admin')) {
    throw new AppError(403, 'requires one of roles: platform_admin');
  }
  return declared;
}

async function resolveWriteActor(
  request: FastifyRequest,
  pool: Pool,
  staffAuthEnabled: boolean,
  declared: Actor,
  modelHub: ModelHubSsoConfig = loadConfig().modelHub,
): Promise<{ actor: Actor; via: 'staff_token' | 'declared' }> {
  if (staffAuthEnabled) {
    const verified = await staffActorFromRequest(request, pool, modelHub);
    if (!verified) {
      throw new AppError(401, 'staff access token required for internal operations');
    }
    if (!hasRole(verified.actor, 'platform_admin')) {
      throw new AppError(403, 'requires one of roles: platform_admin');
    }
    return verified;
  }
  if (!hasRole(declared, 'platform_admin')) {
    throw new AppError(403, 'requires platform_admin role');
  }
  return { actor: declared, via: 'declared' };
}

async function resolveClientActor(
  request: FastifyRequest,
  pool: Pool,
  staffAuthEnabled: boolean,
  modelHub: ModelHubSsoConfig = loadConfig().modelHub,
): Promise<Actor> {
  const query = request.query as Record<string, unknown>;
  const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
  if (!declaredId) throw new AppError(422, 'actor_id is required');
  const declared: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
  if (staffAuthEnabled) {
    const verified = await staffActorFromRequest(request, pool, modelHub);
    if (!verified) throw new AppError(401, 'staff access token required for internal operations');
    if (!hasRole(verified.actor, 'platform_admin') && !hasRole(verified.actor, 'operations')) {
      throw new AppError(403, 'requires one of roles: platform_admin, operations');
    }
    return verified.actor;
  }
  if (!hasRole(declared, 'platform_admin') && !hasRole(declared, 'operations')) {
    throw new AppError(403, 'requires one of roles: platform_admin, operations');
  }
  return declared;
}

async function resolveClientWriteActor(
  request: FastifyRequest,
  pool: Pool,
  staffAuthEnabled: boolean,
  declared: Actor,
  modelHub: ModelHubSsoConfig = loadConfig().modelHub,
): Promise<{ actor: Actor; via: 'staff_token' | 'declared' }> {
  if (staffAuthEnabled) {
    const verified = await staffActorFromRequest(request, pool, modelHub);
    if (!verified) throw new AppError(401, 'staff access token required for internal operations');
    if (!hasRole(verified.actor, 'platform_admin') && !hasRole(verified.actor, 'operations')) {
      throw new AppError(403, 'requires one of roles: platform_admin, operations');
    }
    return verified;
  }
  if (!hasRole(declared, 'platform_admin') && !hasRole(declared, 'operations')) {
    throw new AppError(403, 'requires one of roles: platform_admin, operations');
  }
  return { actor: declared, via: 'declared' };
}

export function buildApp(options: BuildAppOptions): LoomFastifyApp {
  const app = Fastify({ logger: false }) as unknown as LoomFastifyApp;
  const baseConfig = loadConfig();
  const modelHub = options.modelHub ?? baseConfig.modelHub;
  const modelHubFetch = options.modelHubFetch ?? fetch;
  const objectStorage =
    options.objectStorage !== undefined ? options.objectStorage : createObjectStorage(baseConfig);
  const videoUploadMaxBytes = options.videoUploadMaxBytes ?? baseConfig.videoUploadMaxBytes;
  const s3Bucket = options.s3Bucket ?? baseConfig.s3Bucket;
  const mcpEnabled = options.mcpEnabled ?? baseConfig.mcpEnabled;
  const backfillUploadMaxRows =
    options.backfillUploadMaxRows ?? baseConfig.backfillUploadMaxRows;
  const importWorkerEnabled = options.importWorkerEnabled ?? baseConfig.importWorkerEnabled;
  const slaFlags: SlaJobFlags = {
    discardPurgeEnabled:
      options.slaJobs?.discardPurgeEnabled ?? baseConfig.discardPurgeEnabled,
    discardPurgeBatch: options.slaJobs?.discardPurgeBatch ?? baseConfig.discardPurgeBatch,
    pcpWeeklyScanEnabled:
      options.slaJobs?.pcpWeeklyScanEnabled ?? baseConfig.pcpWeeklyScanEnabled,
    pcpAiRecalcEnabled:
      options.slaJobs?.pcpAiRecalcEnabled ?? baseConfig.pcpAiRecalcEnabled,
    videoRealEnabled: options.slaJobs?.videoRealEnabled ?? baseConfig.videoRealEnabled,
  };
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });
  const registeredRoutes: RegisteredRoute[] = [];
  app.addHook('onRoute', (routeOptions) => {
    const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
    for (const method of methods) {
      const upper = method.toUpperCase();
      // Fastify registers implicit HEAD routes; they are not part of the Python OpenAPI contract.
      if (upper !== 'HEAD') registeredRoutes.push({ method: upper, path: routeOptions.url });
    }
  });
  const db = createDb(options.pool);
  const { registry, httpRequests, httpLatency } = createDefaultMetrics();
  const requestStartedAt = new WeakMap<FastifyRequest, bigint>();

  app.addHook('onRequest', async (request) => {
    requestStartedAt.set(request, process.hrtime.bigint());
  });

  app.addHook('onResponse', async (request, reply) => {
    const started = requestStartedAt.get(request);
    const seconds = started ? Number(process.hrtime.bigint() - started) / 1e9 : 0;
    const routeTemplate = request.routeOptions?.url ?? 'unmatched';
    const labels = { method: request.method, path: routeTemplate || 'unmatched' };
    httpRequests.inc(1, { ...labels, status: String(reply.statusCode) });
    httpLatency.observe(seconds, labels);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ detail: error.detail });
    }
    const maybeStatus = (error as { statusCode?: unknown }).statusCode;
    if (typeof maybeStatus === 'number' && maybeStatus >= 400 && maybeStatus < 500) {
      return reply.code(maybeStatus).send({ detail: (error as Error).message });
    }
    console.error(`unhandled error on ${request.method} ${request.url}`, error);
    return reply.code(500).send({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'internal error',
      instance: request.url,
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send({ detail: 'Not Found' });
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/metrics', async (_request, reply) => {
    reply.header('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    return registry.render();
  });

  app.get('/api/auth/me', async (request) => {
    if (!options.staffAuthEnabled) {
      throw new AppError(400, 'staff authentication is disabled');
    }
    const token = parseBearer(request.headers.authorization);
    if (!token || !isStaffToken(token)) {
      throw new AppError(401, 'staff access token required');
    }
    const staff = await verifyStaffKey(options.pool, token);
    if (!staff) {
      throw new AppError(401, 'invalid or revoked staff token');
    }
    return { staff_id: staff.staffId, staff_name: staff.staffName, roles: staff.roles };
  });

  function hubSessionSecret(): string {
    if (!modelHub.sessionSecret) {
      throw new AppError(503, 'LOOM_MODEL_HUB_SESSION_SECRET is not configured');
    }
    return modelHub.sessionSecret;
  }

  function stateCookie(payload: string): string {
    return `${STATE_COOKIE}=${payload}; Path=/api/auth/model-hub; Max-Age=${STATE_TTL_SECONDS}; HttpOnly; SameSite=lax`;
  }

  function clearStateCookie(): string {
    return `${STATE_COOKIE}=; Path=/api/auth/model-hub; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=lax`;
  }

  function sessionCookie(token: string): string {
    return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; SameSite=lax`;
  }

  function clearSessionCookie(): string {
    return `${SESSION_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=lax`;
  }

  app.get('/api/auth/model-hub/login', async (request, reply) => {
    if (!ssoEnabled(modelHub)) {
      throw new AppError(404, 'model-hub SSO is not configured');
    }
    const pkce = createPkcePair();
    const state = randomBytes(16).toString('base64url');
    const payload = encodeState({
      state,
      verifier: pkce.verifier,
      exp: Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS,
    });
    const url = authorizeUrl(modelHub, state, pkce.challenge, true);
    return reply
      .code(302)
      .header('Location', url)
      .header('Set-Cookie', stateCookie(payload))
      .send();
  });

  app.get('/api/auth/model-hub/callback', async (request, reply) => {
    if (!ssoEnabled(modelHub)) {
      throw new AppError(404, 'model-hub SSO is not configured');
    }
    const query = request.query as Record<string, unknown>;
    const code = typeof query.code === 'string' ? query.code : '';
    const state = typeof query.state === 'string' ? query.state : '';
    const cookies = parseCookies(request.headers.cookie);
    const stored = decodeState(cookies[STATE_COOKIE]);
    const now = Math.floor(Date.now() / 1000);
    if (!code || !state || !stored || stored.state !== state || stored.exp <= now) {
      return reply
        .code(400)
        .header('Set-Cookie', clearStateCookie())
        .send({ detail: 'invalid SSO state; start the sign-in again' });
    }
    let tokens: { user: Record<string, unknown>; org: Record<string, unknown> };
    try {
      tokens = await exchangeCode(modelHub, code, stored.verifier, modelHubFetch);
    } catch (error) {
      if (error instanceof ModelHubAuthError) {
        return reply.code(502).send({ detail: 'model-hub sign-in failed', code: error.code });
      }
      throw error;
    }
    const secret = hubSessionSecret();
    const claims = {
      sub: typeof tokens.user.id === 'string' ? tokens.user.id : '',
      email: typeof tokens.user.email === 'string' ? tokens.user.email : '',
      org: typeof tokens.org.id === 'string' ? tokens.org.id : '',
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    };
    const session = encodeSession(claims, secret);
    return reply
      .code(302)
      .header('Location', '/')
      .header('Set-Cookie', [clearStateCookie(), sessionCookie(session)])
      .send();
  });

  app.get('/api/auth/model-hub/me', async (request) => {
    if (!ssoEnabled(modelHub)) {
      throw new AppError(404, 'model-hub SSO is not configured');
    }
    const secret = hubSessionSecret();
    const cookies = parseCookies(request.headers.cookie);
    const claims = decodeSession(cookies[SESSION_COOKIE], secret);
    if (!claims) {
      throw new AppError(401, 'not signed in');
    }
    return { user: { id: claims.sub, email: claims.email }, org: { id: claims.org } };
  });

  app.post('/api/auth/model-hub/logout', async (_request, reply) => {
    return reply.header('Set-Cookie', clearSessionCookie()).send({ ok: true });
  });

  app.get('/api/admin/config', async (request) => {
    const actor = await resolveReadActor(request, options.pool, options.staffAuthEnabled, modelHub);
    void actor;
    const query = request.query as Record<string, unknown>;
    const category = typeof query.category === 'string' ? query.category : null;
    return listConfigItems(db, category);
  });

  app.get('/api/admin/config/:key', async (request) => {
    const actor = await resolveReadActor(request, options.pool, options.staffAuthEnabled, modelHub);
    void actor;
    const { key } = request.params as { key: string };
    return getConfigItem(db, key);
  });

  app.get('/api/admin/config/:key/history', async (request) => {
    const actor = await resolveReadActor(request, options.pool, options.staffAuthEnabled, modelHub);
    void actor;
    const { key } = request.params as { key: string };
    return listConfigHistory(db, key);
  });

  async function publishConfigSideEffects(view: ConfigItemView): Promise<void> {
    options.configCache?.apply({ [view.key]: view.value }, { [view.key]: view.version });
    await publishInvalidationBestEffort(options.configPublisher, view.key, (error) => {
      console.error('publish config invalidation failed; peer replicas may serve stale cache', error);
    });
  }

  app.put('/api/admin/config/:key', async (request) => {
    const body = parseInput(configUpdateSchema, request.body);
    const { actor, via } = await resolveWriteActor(
      request,
      options.pool,
      options.staffAuthEnabled,
      body.actor,
      modelHub,
    );
    const { key } = request.params as { key: string };
    const input: {
      value: unknown;
      change_note?: string | null;
      actor: Actor;
    } = { value: body.value, actor };
    if (body.change_note !== undefined) input.change_note = body.change_note;
    const view = await updateConfigItem(options.pool, key, input, via);
    await publishConfigSideEffects(view);
    return view;
  });

  app.post('/api/admin/config/:key/rollback', async (request) => {
    const body = parseInput(configRollbackSchema, request.body);
    const { actor, via } = await resolveWriteActor(
      request,
      options.pool,
      options.staffAuthEnabled,
      body.actor,
      modelHub,
    );
    const { key } = request.params as { key: string };
    const input: {
      target_version: number;
      change_note?: string | null;
      actor: Actor;
    } = { target_version: body.target_version, actor };
    if (body.change_note !== undefined) input.change_note = body.change_note;
    const view = await rollbackConfigItem(options.pool, key, input, via);
    await publishConfigSideEffects(view);
    return view;
  });

  async function resolveContentGoalsReadActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.some((role) => (contentGoalsReadRoles as readonly string[]).includes(role))) {
      throw new AppError(403, `requires one of roles: ${contentGoalsReadRoles.join(', ')}`);
    }
    return actor;
  }

  app.get('/api/admin/content-goals', async (request) => {
    await resolveContentGoalsReadActor(request);
    const query = request.query as Record<string, unknown>;
    const includeArchived = query.include_archived === 'true' || query.include_archived === '1';
    return listContentGoals(db, includeArchived);
  });

  async function resolveContentGoalsWriteActor(
    request: FastifyRequest,
    declared: Actor,
  ): Promise<{ actor: Actor; via: 'staff_token' | 'declared' }> {
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      return { actor: verified.actor, via: 'staff_token' };
    }
    return { actor: declared, via: 'declared' };
  }

  app.put('/api/admin/content-goals', async (request) => {
    const body = parseInput(goalUpsertSchema, request.body);
    const { actor, via } = await resolveContentGoalsWriteActor(request, body.actor);
    return upsertContentGoal(
      options.pool,
      {
        code: body.code,
        color: body.color ?? null,
        ratio_min: body.ratio_min ?? null,
        ratio_max: body.ratio_max ?? null,
        actor,
      },
      via,
    );
  });

  app.post('/api/admin/content-goals/:code/archive', async (request) => {
    const body = parseInput(goalArchiveSchema, request.body);
    const { actor, via } = await resolveContentGoalsWriteActor(request, body.actor);
    const { code } = request.params as { code: string };
    await archiveContentGoal(options.pool, code, actor, via);
    return { code, status: 'archived' };
  });

  async function resolveTenantAdminViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.includes('platform_admin')) {
      throw new AppError(403, 'requires one of roles: platform_admin');
    }
    return actor;
  }

  async function resolveTenantWriteActor(
    request: FastifyRequest,
    declared: Actor,
  ): Promise<{ actor: Actor; via: 'staff_token' | 'declared' }> {
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      return { actor: verified.actor, via: 'staff_token' };
    }
    return { actor: declared, via: 'declared' };
  }

  app.get('/api/admin/tenants', async (request) => {
    await resolveTenantAdminViewActor(request);
    return listTenants(options.pool);
  });

  app.post('/api/admin/tenants', async (request, reply) => {
    const body = parseInput(tenantProvisionSchema, request.body);
    const { actor, via } = await resolveTenantWriteActor(request, body.actor);
    const view = await provisionTenant(
      options.pool,
      { tenant_id: body.tenant_id, name: body.name ?? null, plan: body.plan, actor },
      via,
    );
    reply.status(201);
    return view;
  });

  app.get('/api/admin/tenants/:tenant_id', async (request) => {
    await resolveTenantAdminViewActor(request);
    const { tenant_id } = request.params as { tenant_id: string };
    return getTenantDetail(options.pool, tenant_id);
  });

  app.get('/api/tenants/:tenant_id', async (request) => {
    const { tenant_id } = request.params as { tenant_id: string };
    return getCustomerTenant(options.pool, tenant_id);
  });

  app.post('/api/admin/tenants/:tenant_id/change-plan', async (request) => {
    const body = parseInput(tenantChangePlanSchema, request.body);
    const { actor, via } = await resolveTenantWriteActor(request, body.actor);
    const { tenant_id } = request.params as { tenant_id: string };
    return changeTenantPlan(options.pool, tenant_id, body.plan, actor, via);
  });

  app.post('/api/admin/tenants/:tenant_id/pause', async (request) => {
    const body = parseInput(tenantLifecycleSchema, request.body);
    const { actor, via } = await resolveTenantWriteActor(request, body.actor);
    const { tenant_id } = request.params as { tenant_id: string };
    return setTenantLifecycle(options.pool, tenant_id, 'pause', actor, via);
  });

  app.post('/api/admin/tenants/:tenant_id/resume', async (request) => {
    const body = parseInput(tenantLifecycleSchema, request.body);
    const { actor, via } = await resolveTenantWriteActor(request, body.actor);
    const { tenant_id } = request.params as { tenant_id: string };
    return setTenantLifecycle(options.pool, tenant_id, 'resume', actor, via);
  });

  app.get('/api/admin/tenants/:tenant_id/token-usage', async (request) => {
    await resolveTenantAdminViewActor(request);
    const { tenant_id } = request.params as { tenant_id: string };
    return monthlyTokenUsage(options.pool, tenant_id);
  });

  async function resolvePlatformAdminViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.includes('platform_admin')) {
      throw new AppError(403, 'requires one of roles: platform_admin');
    }
    return actor;
  }

  async function resolveDowngradeActionsViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (
      !actor.roles.includes('dictionary_admin') &&
      !actor.roles.includes('operations') &&
      !actor.roles.includes('platform_admin')
    ) {
      throw new AppError(
        403,
        'requires one of roles: dictionary_admin, operations, platform_admin',
      );
    }
    return actor;
  }

  async function resolveWordlistViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (
      !actor.roles.includes('operations') &&
      !actor.roles.includes('internal_compliance')
    ) {
      throw new AppError(403, 'requires one of roles: operations, internal_compliance');
    }
    return actor;
  }

  async function resolveOpsAdminViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.includes('operations') && !actor.roles.includes('platform_admin')) {
      throw new AppError(403, 'requires one of roles: operations, platform_admin');
    }
    return actor;
  }

  async function resolvePoolOptionsViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!['dictionary_admin', 'operations', 'platform_admin'].some((role) => actor.roles.includes(role))) {
      throw new AppError(403, 'requires one of roles: dictionary_admin, operations, platform_admin');
    }
    return actor;
  }

  async function requireVerifiedStaffActor(
    request: FastifyRequest,
    allowedRoles?: readonly string[],
  ): Promise<{ actor: Actor; via: 'staff_token' }> {
    let actor: Actor | null = null;
    if (options.staffAuthEnabled) {
      const cookies = parseCookies(request.headers.cookie);
      actor = hubSsoActor(cookies[SESSION_COOKIE], modelHub);
    }
    if (!actor) {
      const token = parseBearer(request.headers.authorization);
      if (!isStaffToken(token)) {
        throw new AppError(401, 'verified staff access token required (self-declared role is not identity)');
      }
      const staff = await verifyStaffKey(options.pool, token);
      if (!staff) throw new AppError(401, 'invalid or revoked staff access token');
      actor = { id: staff.staffId, roles: staff.roles };
    }
    if (allowedRoles && !allowedRoles.some((role) => actor.roles.includes(role))) {
      throw new AppError(403, `requires one of roles: ${allowedRoles.join(', ')}`);
    }
    return { actor, via: 'staff_token' };
  }

  async function resolveDictViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.includes('dictionary_admin')) {
      throw new AppError(403, 'requires one of roles: dictionary_admin');
    }
    return actor;
  }

  async function resolveOperationsOnlyViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.includes('operations')) {
      throw new AppError(403, 'requires one of roles: operations');
    }
    return actor;
  }

  async function resolveComplianceOnlyViewActor(request: FastifyRequest): Promise<Actor> {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    let actor: Actor = { id: declaredId, roles: parseRolesParam(query.roles) };
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      actor = verified.actor;
    }
    if (!actor.roles.includes('internal_compliance')) {
      throw new AppError(403, 'requires one of roles: internal_compliance');
    }
    return actor;
  }

  async function resolveDeclaredWriteActor(
    request: FastifyRequest,
    declared: Actor,
  ): Promise<{ actor: Actor; via: 'staff_token' | 'declared' }> {
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      return verified;
    }
    return { actor: declared, via: 'declared' };
  }

  app.get('/api/admin/content-languages', async (request) => {
    await resolveDictViewActor(request);
    const query = request.query as Record<string, unknown>;
    const includeArchived = query.include_archived === 'true' || query.include_archived === '1';
    return listContentLanguages(options.pool, includeArchived);
  });

  app.put('/api/admin/content-languages', async (request) => {
    const body = parseInput(contentLanguageSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['dictionary_admin']);
    return upsertContentLanguage(
      options.pool,
      { code: body.code, name: body.name, markets: body.markets, actor },
      via,
    );
  });

  app.post('/api/admin/content-languages/:code/archive', async (request) => {
    parseInput(contentLanguageArchiveSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['dictionary_admin']);
    const { code } = request.params as { code: string };
    await archiveContentLanguage(options.pool, code, actor, via);
    return { code, status: 'archived' };
  });

  app.get('/api/admin/content-goal-mix', async (request) => {
    await resolveContentGoalsReadActor(request);
    const query = request.query as Record<string, unknown>;
    const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id.trim() : '';
    if (!tenantId) throw new AppError(422, 'tenant_id is required');
    const productSpaceId = typeof query.product_space_id === 'string' && query.product_space_id ? query.product_space_id : null;
    return goalMixSummary(options.pool, {
      tenant_id: tenantId,
      product_space_id: productSpaceId,
      date_from: parseDateParam(query.date_from, 'date_from'),
      date_to: parseDateParam(query.date_to, 'date_to'),
    });
  });

  app.get('/api/admin/pcp-recalc/candidates', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const status = query.status === undefined ? null : String(query.status);
    return listRecalcCandidates(options.pool, status);
  });

  app.post('/api/admin/pcp-recalc/candidates', async (request, reply) => {
    const body = parseInput(recalcCandidateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const candidate = await createRecalcCandidate(
      options.pool,
      { pcp_id: body.pcp_id, proposed_weights: body.proposed_weights },
      actor,
      via,
    );
    return reply.status(201).send(candidate);
  });

  app.post('/api/admin/pcp-recalc/candidates/:candidate_id/approve', async (request) => {
    parseInput(candidateApproveSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return approveRecalcCandidate(options.pool, candidateId, actor, via);
  });

  app.post('/api/admin/pcp-recalc/candidates/:candidate_id/reject', async (request) => {
    const body = parseInput(candidateRejectSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return rejectRecalcCandidate(options.pool, candidateId, body.reason, actor, via);
  });

  app.get('/api/admin/platform-dynamic-events', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const platform = query.platform === undefined ? null : String(query.platform);
    const status = query.status === undefined ? 'active' : (typeof query.status === 'string' && query.status ? query.status : null);
    return listPlatformEvents(options.pool, { platform, status });
  });

  app.post('/api/admin/platform-dynamic-events', async (request, reply) => {
    const body = parseInput(eventUpsertSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const event = await createPlatformEvent(
      options.pool,
      {
        platform: body.item.platform,
        slot_id: body.item.slot_id ?? null,
        event_type: body.item.event_type,
        severity: body.item.severity,
        effective_start: body.item.effective_start,
        effective_end: body.item.effective_end ?? null,
        note: body.item.note ?? null,
      },
      actor,
      via,
    );
    return reply.status(201).send(event);
  });

  app.put('/api/admin/platform-dynamic-events/:event_id', async (request) => {
    const body = parseInput(eventUpsertSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { event_id: eventId } = request.params as { event_id: string };
    return updatePlatformEvent(
      options.pool,
      eventId,
      {
        platform: body.item.platform,
        slot_id: body.item.slot_id ?? null,
        event_type: body.item.event_type,
        severity: body.item.severity,
        effective_start: body.item.effective_start,
        effective_end: body.item.effective_end ?? null,
        note: body.item.note ?? null,
      },
      actor,
      via,
    );
  });

  app.delete('/api/admin/platform-dynamic-events/:event_id', async (request, reply) => {
    parseInput(actorOnlySchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { event_id: eventId } = request.params as { event_id: string };
    await archivePlatformEvent(options.pool, eventId, actor, via);
    return reply.status(204).send();
  });

  app.get('/api/product-spaces/:product_space_id/pcp', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return listPcps(options.pool, productSpaceId);
  });

  app.post('/api/product-spaces/:product_space_id/pcp', async (request, reply) => {
    const body = parseInput(pcpCreateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const pcp = await createPcp(
      options.pool,
      productSpaceId,
      {
        platform: body.platform,
        template_code: body.template_code ?? null,
        weights: body.weights === undefined ? null : body.weights,
      },
      actor,
      via,
    );
    return reply.status(201).send(pcp);
  });

  app.put('/api/pcp/:pcp_id', async (request) => {
    const body = parseInput(pcpUpdateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { pcp_id: pcpId } = request.params as { pcp_id: string };
    return updatePcp(options.pool, pcpId, body.weights, actor, via);
  });

  app.get('/api/admin/publish-slots', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const platform = typeof query.platform === 'string' && query.platform ? query.platform : null;
    const status = query.status === undefined ? 'active' : (typeof query.status === 'string' && query.status ? query.status : null);
    const gate = typeof query.gate === 'string' && query.gate ? query.gate : null;
    return listPublishSlots(options.pool, { platform, status, gate });
  });

  app.post('/api/admin/publish-slots/ai-candidate', async (request, reply) => {
    const body = parseInput(slotAiCandidateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const slot = await createAiSlotCandidate(
      options.pool,
      {
        platform: body.item.platform,
        code: body.item.code,
        name: body.item.name,
        slot_type: body.item.slot_type,
        chars_max: body.item.chars_max ?? null,
        dur_min: body.item.dur_min ?? null,
        dur_max: body.item.dur_max ?? null,
        risk: body.item.risk ?? null,
        source_url: body.item.source_url ?? null,
      },
      actor,
      via,
    );
    return reply.status(201).send(slot);
  });

  app.post('/api/admin/publish-slots/:slot_id/approve', async (request) => {
    const body = parseInput(slotApproveSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { slot_id: slotId } = request.params as { slot_id: string };
    return approveSlotCandidate(
      options.pool,
      slotId,
      { traffic: body.traffic, safe: body.safe, conv: body.conv, load: body.load },
      actor,
      via,
    );
  });

  app.post('/api/admin/publish-slots', async (request, reply) => {
    const body = parseInput(slotUpsertSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const slot = await createPublishSlot(
      options.pool,
      {
        platform: body.item.platform,
        code: body.item.code,
        name: body.item.name,
        slot_type: body.item.slot_type,
        chars_max: body.item.chars_max ?? null,
        dur_min: body.item.dur_min ?? null,
        dur_max: body.item.dur_max ?? null,
        traffic: body.item.traffic,
        safe: body.item.safe,
        conv: body.item.conv,
        load: body.item.load,
        risk: body.item.risk ?? null,
        gate: body.item.gate,
        source_url: body.item.source_url ?? null,
      },
      actor,
      via,
    );
    return reply.status(201).send(slot);
  });

  app.put('/api/admin/publish-slots/:slot_id', async (request) => {
    const body = parseInput(slotUpsertSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { slot_id: slotId } = request.params as { slot_id: string };
    return updatePublishSlot(
      options.pool,
      slotId,
      {
        platform: body.item.platform,
        code: body.item.code,
        name: body.item.name,
        slot_type: body.item.slot_type,
        chars_max: body.item.chars_max ?? null,
        dur_min: body.item.dur_min ?? null,
        dur_max: body.item.dur_max ?? null,
        traffic: body.item.traffic,
        safe: body.item.safe,
        conv: body.item.conv,
        load: body.item.load,
        risk: body.item.risk ?? null,
        gate: body.item.gate,
        source_url: body.item.source_url ?? null,
      },
      actor,
      via,
    );
  });

  app.delete('/api/admin/publish-slots/:slot_id', async (request, reply) => {
    parseInput(actorOnlySchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { slot_id: slotId } = request.params as { slot_id: string };
    await archivePublishSlot(options.pool, slotId, actor, via);
    return reply.status(204).send();
  });

  app.get('/api/admin/publish-slots/:slot_id/fit-score', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const goal = typeof query.goal === 'string' ? query.goal : '';
    if (!goal) throw new AppError(422, 'goal is required');
    const { slot_id: slotId } = request.params as { slot_id: string };
    return computeSlotFitScore(options.pool, slotId, goal);
  });

  app.get('/api/admin/platform-rules', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const platform = typeof query.platform === 'string' && query.platform ? query.platform : null;
    const slotType = typeof query.slot_type === 'string' && query.slot_type ? query.slot_type : null;
    const status = query.status === undefined ? 'active' : (typeof query.status === 'string' && query.status ? query.status : null);
    return listPlatformRules(options.pool, { platform, slot_type: slotType, status });
  });

  app.post('/api/admin/platform-rules', async (request, reply) => {
    const body = parseInput(ruleCreateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const rule = await createPlatformRule(
      options.pool,
      {
        selector_level: body.item.selector_level,
        platform: body.item.platform ?? null,
        slot_type: body.item.slot_type ?? null,
        slot_id: body.item.slot_id ?? null,
        country: body.item.country ?? null,
        effect: body.item.effect,
        note: body.item.note ?? null,
      },
      body.overwrite,
      actor,
      via,
    );
    return reply.status(201).send(rule);
  });

  app.delete('/api/admin/platform-rules/:rule_id', async (request, reply) => {
    parseInput(actorOnlySchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { rule_id: ruleId } = request.params as { rule_id: string };
    await archivePlatformRule(options.pool, ruleId, actor, via);
    return reply.status(204).send();
  });

  app.get('/api/admin/platform-rules/match', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const platform = typeof query.platform === 'string' ? query.platform : '';
    const slotType = typeof query.slot_type === 'string' ? query.slot_type : '';
    if (!platform) throw new AppError(422, 'platform is required');
    if (!slotType) throw new AppError(422, 'slot_type is required');
    return matchPlatformRules(options.pool, {
      platform,
      slot_type: slotType,
      slot_id: typeof query.slot_id === 'string' && query.slot_id ? query.slot_id : null,
      country: typeof query.country === 'string' && query.country ? query.country : null,
    });
  });

  app.get('/api/admin/fit-weights', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listFitWeights(options.pool);
  });

  app.put('/api/admin/fit-weights', async (request) => {
    const body = parseInput(fitWeightSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return putFitWeights(options.pool, body.goal, body.weights, actor, via);
  });

  app.get('/api/admin/slot-type-defaults', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listSlotTypeDefaults(options.pool);
  });

  app.put('/api/admin/slot-type-defaults', async (request) => {
    const body = parseInput(slotTypeDefaultSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return putSlotTypeDefault(
      options.pool,
      {
        slot_type: body.slot_type,
        daily_limit_min: body.daily_limit_min ?? null,
        daily_limit_max: body.daily_limit_max ?? null,
        defaults: body.defaults,
        actor,
      },
      via,
    );
  });

  app.get('/api/admin/pcp-templates', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listPcpTemplates(options.pool);
  });

  app.get('/api/admin/pool-options', async (request) => {
    await resolvePoolOptionsViewActor(request);
    const query = request.query as Record<string, unknown>;
    const includeArchived = query.include_archived === 'true' || query.include_archived === '1';
    return listPoolOptions(options.pool, includeArchived);
  });

  app.put('/api/admin/pool-options', async (request) => {
    const body = parseInput(poolOptionSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['dictionary_admin']);
    return upsertPoolOption(options.pool, body.pool, body.options ?? null, actor, via);
  });

  app.post('/api/admin/pool-options/:pool/archive', async (request) => {
    const { actor, via } = await requireVerifiedStaffActor(request, ['dictionary_admin']);
    const { pool } = request.params as { pool: string };
    return archivePoolOption(options.pool, pool, actor, via);
  });

  app.get('/api/admin/fp-source-routes', async (request) => {
    await resolveOperationsOnlyViewActor(request);
    return listFpRoutes(options.pool);
  });

  app.put('/api/admin/fp-source-routes/:route', async (request) => {
    const body = parseInput(fpRouteUpsertSchema, request.body);
    const { route } = request.params as { route: string };
    if (body.item.route !== route) {
      throw new AppError(422, 'route in path and body must match');
    }
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return upsertFpRoute(options.pool, body.item, actor, via);
  });

  app.delete('/api/admin/fp-source-routes/:route', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { route } = request.params as { route: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return deleteFpRoute(options.pool, route, actor, via);
  });

  app.get('/api/admin/cp-law-domains', async (request) => {
    await resolveComplianceOnlyViewActor(request);
    const query = request.query as Record<string, unknown>;
    const status = query.status === undefined ? 'active' : String(query.status);
    return listCpLawDomains(options.pool, status);
  });

  app.post('/api/admin/cp-law-domains', async (request) => {
    const body = parseInput(cpLawDomainUpsertSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return createCpLawDomain(options.pool, body.item, actor, via);
  });

  app.put('/api/admin/cp-law-domains/:domain_id', async (request) => {
    const body = parseInput(cpLawDomainUpsertSchema, request.body);
    const { domain_id: domainId } = request.params as { domain_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return updateCpLawDomain(options.pool, domainId, body.item, actor, via);
  });

  app.delete('/api/admin/cp-law-domains/:domain_id', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { domain_id: domainId } = request.params as { domain_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return archiveCpLawDomain(options.pool, domainId, actor, via);
  });

  app.get('/api/admin/c1/industries', async (request) => {
    await resolveOperationsOnlyViewActor(request);
    return listC1Industries(options.pool);
  });

  app.post('/api/admin/c1/industries', async (request, reply) => {
    const body = parseInput(c1IndustryWriteSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const created = await createC1Industry(options.pool, body.item, actor, via);
    return reply.code(201).send(created);
  });

  app.patch('/api/admin/c1/industries/:industry', async (request) => {
    const body = parseInput(c1IndustryPatchSchema, request.body);
    const { industry } = request.params as { industry: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return patchC1Industry(
      options.pool,
      industry,
      {
        keywords: body.keywords,
        threshold: body.threshold,
        sensitive: body.sensitive,
        enabled: body.enabled,
      },
      actor,
      via,
    );
  });

  app.delete('/api/admin/c1/industries/:industry', async (request, reply) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { industry } = request.params as { industry: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    await deleteC1Industry(options.pool, industry, actor, via);
    return reply.code(204).send();
  });

  app.get('/api/admin/inspiration-entries', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const tenantId = query.tenant_id === undefined ? null : String(query.tenant_id);
    if (tenantId === null) throw new AppError(422, 'tenant_id is required');
    const layer = query.layer === undefined ? null : String(query.layer);
    const productSpaceId =
      query.product_space_id === undefined ? null : String(query.product_space_id);
    const enabled = parseOptionalBoolQuery(query.enabled, 'enabled');
    return listInspiration(options.pool, {
      tenant_id: tenantId,
      layer,
      product_space_id: productSpaceId,
      enabled,
    });
  });

  app.post('/api/admin/inspiration-entries', async (request, reply) => {
    const body = parseInput(inspirationCreateSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const view = await createInspiration(
      options.pool,
      {
        tenant_id: body.tenant_id,
        layer: body.layer,
        product_space_id: body.product_space_id ?? null,
        content: body.content,
        tags: body.tags,
        enabled: body.enabled,
        actor,
      },
      via,
    );
    return reply.code(201).send(view);
  });

  app.put('/api/admin/inspiration-entries/:entry_id', async (request) => {
    const body = parseInput(inspirationUpdateSchema, request.body);
    const { entry_id: entryId } = request.params as { entry_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return updateInspiration(
      options.pool,
      entryId,
      { content: body.content, tags: body.tags, enabled: body.enabled },
      actor,
      via,
    );
  });

  app.delete('/api/admin/inspiration-entries/:entry_id', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { entry_id: entryId } = request.params as { entry_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return deleteInspiration(options.pool, entryId, actor, via);
  });

  app.get('/api/admin/layer-spaces', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listLayerSpaces(options.pool);
  });

  app.get('/api/admin/layer-spaces/items/:item_id/impact', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { item_id: itemId } = request.params as { item_id: string };
    return getLayerItemImpact(options.pool, itemId);
  });

  app.post('/api/admin/layer-spaces/items', async (request, reply) => {
    const body = parseInput(layerItemCreateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['platform_admin']);
    const item = await createLayerItem(
      options.pool,
      {
        layer_id: body.layer_id,
        dimension: body.dimension,
        name: body.name,
        status: body.status ?? null,
        actor,
      },
      actor,
      via,
    );
    return reply.code(201).send(item);
  });

  app.put('/api/admin/layer-spaces/items/:item_id', async (request) => {
    const body = parseInput(layerItemUpdateSchema, request.body);
    const { item_id: itemId } = request.params as { item_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['platform_admin']);
    return updateLayerItem(
      options.pool,
      itemId,
      {
        name: body.name,
        status: body.status,
        impact_confirmed: body.impact_confirmed,
      },
      actor,
      via,
    );
  });

  app.delete('/api/admin/layer-spaces/items/:item_id', async (request, reply) => {
    const body = parseInput(layerItemArchiveSchema, request.body);
    const { item_id: itemId } = request.params as { item_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['platform_admin']);
    await archiveLayerItem(options.pool, itemId, body.impact_confirmed, actor, via);
    return reply.code(204).send();
  });

  app.get('/api/admin/staff-keys', async (request) => {
    await resolvePlatformAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const includeRevoked = parseOptionalBoolQuery(query.include_revoked, 'include_revoked') ?? false;
    return listStaffKeys(options.pool, includeRevoked);
  });

  app.post('/api/admin/staff-keys', async (request, reply) => {
    const body = parseInput(staffKeyIssueSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const issued = await issueStaffKey(
      options.pool,
      { staff_id: body.staff_id, staff_name: body.staff_name, roles: body.roles },
      actor,
      via,
    );
    return reply.code(201).send(issued);
  });

  app.post('/api/admin/staff-keys/:key_id/revoke', async (request) => {
    const body = parseInput(staffKeyRevokeSchema, request.body);
    const { key_id: keyId } = request.params as { key_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return revokeStaffKey(options.pool, keyId, actor, via);
  });

  app.get('/api/admin/downgrade-actions', async (request) => {
    await resolveDowngradeActionsViewActor(request);
    const query = request.query as Record<string, unknown>;
    const includeArchived =
      parseOptionalBoolQuery(query.include_archived, 'include_archived') ?? false;
    return listDowngradeActions(options.pool, includeArchived);
  });

  app.put('/api/admin/downgrade-actions', async (request) => {
    const body = parseInput(downgradeActionUpsertSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['dictionary_admin']);
    return upsertDowngradeAction(
      options.pool,
      { code: body.code, name: body.name, why: body.why },
      actor,
      via,
    );
  });

  app.post('/api/admin/downgrade-actions/:code/archive', async (request) => {
    const { code } = request.params as { code: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['dictionary_admin']);
    return archiveDowngradeAction(options.pool, code, actor, via);
  });

  app.get('/api/admin/ai-models', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return listAiModels(options.pool);
  });

  app.post('/api/admin/ai-models', async (request, reply) => {
    const body = parseInput(aiModelCreateSchema, request.body);
    const { actor } = await resolveDeclaredWriteActor(request, body.actor);
    const created = await createAiModel(options.pool, body, actor);
    return reply.code(201).send(created);
  });

  app.get('/api/admin/ai-models/hub-status', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return aiModelsHubStatus();
  });

  app.post('/api/admin/ai-models/hub-sync', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return syncAiModelsHub();
  });

  app.patch('/api/admin/ai-models/:model_id', async (request) => {
    const body = parseInput(aiModelPatchSchema, request.body);
    const { actor } = await resolveDeclaredWriteActor(request, body.actor);
    const { model_id: modelId } = request.params as { model_id: string };
    return patchAiModel(options.pool, modelId, body, actor);
  });

  app.get('/api/admin/ai-models/:model_id/keys', async (request) => {
    const { model_id: modelId } = request.params as { model_id: string };
    return listAiModelKeys(options.pool, modelId);
  });

  app.post('/api/admin/ai-models/:model_id/keys', async (request, reply) => {
    const body = parseInput(aiModelKeyCreateSchema, request.body);
    const { actor } = await resolveDeclaredWriteActor(request, body.actor);
    const { model_id: modelId } = request.params as { model_id: string };
    const created = await createAiModelKey(options.pool, modelId, body.secret, actor);
    return reply.code(201).send(created);
  });

  app.post('/api/admin/ai-model-keys/:key_id/revoke', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { actor } = await resolveDeclaredWriteActor(request, body.actor);
    const { key_id: keyId } = request.params as { key_id: string };
    return revokeAiModelKey(options.pool, keyId, actor);
  });

  app.get('/api/admin/ai-scene-routes', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listSceneRoutes(options.pool);
  });

  app.put('/api/admin/ai-scene-routes/:scene', async (request) => {
    const body = parseInput(sceneRouteUpsertSchema, request.body);
    const { scene } = request.params as { scene: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return upsertSceneRoute(options.pool, scene, body.model_id, actor, via);
  });

  app.get('/api/admin/c1/signal-weights', async (request) => {
    await resolveOperationsOnlyViewActor(request);
    return listSignalWeights(options.pool);
  });

  app.put('/api/admin/c1/signal-weights', async (request) => {
    const body = parseInput(signalWeightsSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return replaceSignalWeights(options.pool, body.rows, actor, via);
  });

  app.get('/api/categories', async (request) => {
    await resolveDictViewActor(request);
    return listCategories(options.pool);
  });

  app.post('/api/categories', async (request, reply) => {
    const body = parseInput(categoryCreateSchema, request.body);
    const { actor } = await resolveDeclaredWriteActor(request, body.actor);
    const created = await createCategory(
      options.pool,
      { name: body.name, parent_id: body.parent_id },
      actor,
    );
    return reply.code(201).send(created);
  });

  app.put('/api/categories/:category_id/template', async (request) => {
    const body = parseInput(templateUpsertSchema, request.body);
    const { category_id: categoryId } = request.params as { category_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return upsertCategoryTemplate(
      options.pool,
      categoryId,
      { field_list: body.field_list, status: body.status },
      actor,
      via,
    );
  });

  app.get('/api/product-spaces/:product_space_id/pwc-pool-config', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return getPoolConfig(options.pool, productSpaceId);
  });

  app.put('/api/product-spaces/:product_space_id/pwc-pool-config', async (request) => {
    const body = parseInput(poolConfigSchema, request.body);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return setPoolConfig(
      options.pool,
      productSpaceId,
      {
        capacity: body.capacity,
        target_platforms: body.target_platforms,
        high_reuse_n: body.high_reuse_n,
      },
      actor,
      via,
    );
  });

  app.put('/api/product-spaces/:product_space_id/target-languages', async (request) => {
    const body = parseInput(targetLanguagesSchema, request.body);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return setTargetLanguages(options.pool, productSpaceId, body.languages, actor, via);
  });

  app.get('/api/product-spaces/:product_space_id/packages', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const query = request.query as Record<string, unknown>;
    const platform = typeof query.platform === 'string' && query.platform ? query.platform : null;
    const goal = typeof query.goal === 'string' && query.goal ? query.goal : null;
    const status =
      query.status === undefined
        ? 'active'
        : typeof query.status === 'string' && query.status
          ? query.status
          : null;
    return listPackages(options.pool, productSpaceId, { platform, goal, status });
  });

  app.post('/api/product-spaces/:product_space_id/packages', async (request, reply) => {
    const body = parseInput(packageCreateSchema, request.body);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const created = await createPackage(
      options.pool,
      productSpaceId,
      {
        kind: body.item.kind,
        platform: body.item.platform,
        goal: body.item.goal,
        payload: body.item.payload,
        conf: body.item.conf,
      },
      actor,
      via,
    );
    return reply.code(201).send(created);
  });

  app.put('/api/packages/:package_id', async (request) => {
    const body = parseInput(packageUpdateSchema, request.body);
    const { package_id: packageId } = request.params as { package_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return updatePackage(
      options.pool,
      packageId,
      { payload: body.payload, conf: body.conf },
      actor,
      via,
    );
  });

  app.delete('/api/packages/:package_id', async (request, reply) => {
    parseInput(actorOnlySchema, request.body);
    const { package_id: packageId } = request.params as { package_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    await archivePackage(options.pool, packageId, actor, via);
    return reply.code(204).send();
  });

  app.get('/api/admin/packages/reuse-pending', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listReusePending(options.pool);
  });

  app.get('/api/admin/skill-prompts', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return listPrompts(options.pool);
  });

  app.post('/api/admin/skill-prompts/:skill_id/versions', async (request, reply) => {
    const body = parseInput(promptPublishSchema, request.body);
    const { skill_id: skillId } = request.params as { skill_id: string };
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    if (!actor.roles.includes('platform_admin')) {
      throw new AppError(403, 'requires one of roles: platform_admin');
    }
    const created = await publishPrompt(
      options.pool,
      skillId,
      {
        template: body.template,
        change_note: body.change_note,
        variables: body.variables,
      },
      actor,
      via,
    );
    return reply.code(201).send(created);
  });

  app.get('/api/admin/skill-prompts/:skill_id/versions', async (request) => {
    await resolvePlatformAdminViewActor(request);
    const { skill_id: skillId } = request.params as { skill_id: string };
    return listPromptVersions(options.pool, skillId);
  });

  app.get('/api/admin/skill-prompts/:skill_id/versions/:version', async (request) => {
    await resolvePlatformAdminViewActor(request);
    const { skill_id: skillId, version } = request.params as { skill_id: string; version: string };
    return getPromptVersion(options.pool, skillId, version);
  });

  function parseEffectPaging(query: Record<string, unknown>): { limit: number; offset: number } {
    const parseBounded = (raw: unknown, fallback: number, min: number, max: number, name: string) => {
      if (raw === undefined) return fallback;
      const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
      if (!Number.isInteger(value) || value < min || value > max) {
        throw new AppError(422, `${name}: invalid integer bound`);
      }
      return value;
    };
    return {
      limit: parseBounded(query.limit, 20, 1, 100, 'limit'),
      offset: parseBounded(query.offset, 0, 0, 500, 'offset'),
    };
  }

  app.get('/api/admin/effects/orphans', async (request) => {
    await resolveOpsAdminViewActor(request);
    const paging = parseEffectPaging(request.query as Record<string, unknown>);
    return listOrphanEffects(options.pool, paging);
  });

  app.get('/api/admin/effects', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const contentId = typeof query.content_id === 'string' ? query.content_id : '';
    if (!contentId) throw new AppError(422, 'content_id: required');
    const paging = parseEffectPaging(query);
    return listContentEffects(options.pool, contentId, paging);
  });

  app.post('/api/admin/effects/claims', async (request) => {
    const body = parseInput(effectClaimSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return claimOrphanEffect(
      options.pool,
      { record_id: body.record_id, content_id: body.content_id },
      actor,
      via,
    );
  });

  app.post('/api/admin/effects/claims/batch', async (request) => {
    const body = parseInput(effectClaimBatchSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return claimOrphanEffectBatch(options.pool, body.items, actor, via);
  });

  app.post('/api/admin/effects/claims/unclaim', async (request) => {
    const body = parseInput(effectUnclaimSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return unclaimOrphanEffect(options.pool, body.external_content_id, actor, via);
  });

  app.get('/api/admin/change-ledger', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listChangeLedger(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/admin/dashboards/token-cost', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return tokenCostDashboard(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/admin/dashboards/review-workload', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return reviewWorkloadDashboard(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/admin/sla/todos', async (request) => {
    await resolvePlatformAdminViewActor(request);
    return listSlaTodos(options.pool, request.query as Record<string, unknown>);
  });

  app.post('/api/admin/sla/run', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    requireAnyRole(body.actor, PLATFORM_ADMIN);
    let lease: LeaderLease | null = null;
    if (baseConfig.distributedLockEnabled) {
      try {
        lease = await acquireLeaderLease(options.lockRedis, SWEEP_LOCK);
      } catch (error) {
        if (error instanceof LockUnavailable) throw new AppError(409, 'sweep already running');
        if (error instanceof LockBackendError) {
          throw new AppError(503, 'lock backend unavailable');
        }
        throw error;
      }
    }
    try {
      if (lease?.fence !== null && lease?.fence !== undefined) {
        const outcome = await claimSweepTick(
          options.pool,
          SWEEP_LOCK,
          lease.fence,
          lease.ownerToken,
        );
        if (outcome === 'lost') {
          throw new AppError(409, 'sweep aborted: tick claim held by a newer leader');
        }
      }
      const fence = lease?.fence ?? null;
      const commitGuard =
        fence !== null
          ? async (client: import('pg').PoolClient) => {
              const result = await client.query(
                `UPDATE sweep_tick_claims SET updated_at = now()
                  WHERE lock_name = $1 AND fence = $2`,
                [SWEEP_LOCK, fence],
              );
              return result.rowCount === 1;
            }
          : undefined;
      const checkpoint = lease ? () => lease!.raiseIfLost() : undefined;
      return await runSlaJobs(options.pool, slaFlags, {
        ...(commitGuard ? { commitGuard } : {}),
        ...(checkpoint ? { checkpoint } : {}),
      });
    } catch (error) {
      if (error instanceof LockLost) {
        throw new AppError(409, 'sweep aborted: leader lock lost mid-run');
      }
      throw error;
    } finally {
      await lease?.release();
    }
  });

  app.post('/api/skill-runs', async (request) => {
    const body = parseInput(skillRunDeliverSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return deliverSkillRun(options.pool, body, actor, via);
  });

  app.get('/api/skill-runs', async (request) => {
    return listSkillRuns(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/skill-runs/:run_id', async (request) => {
    const { run_id: runId } = request.params as { run_id: string };
    return getSkillRun(options.pool, runId);
  });

  app.post('/api/review-workbench/batch-approve', async (request) => {
    const body = parseInput(reviewWorkbenchBatchApproveSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return batchApproveSkillCandidates(options.pool, body.candidate_ids, body.reason, actor, via);
  });

  app.post('/api/ai-select/suggest', async (request, reply) => {
    const body = parseInput(aiSelectSuggestSchema, request.body);
    const result = await suggestAiSelect(options.pool, body);
    reply.code(201);
    return result;
  });

  app.post('/api/skill-candidates/:candidate_id/decision', async (request) => {
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    const body = parseInput(skillCandidateDecisionSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return decideSkillCandidate(options.pool, candidateId, body, actor, via);
  });

  app.get('/api/review-workbench/candidates', async (request) => {
    const query = request.query as Record<string, unknown>;
    const actorId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!actorId) throw new AppError(422, 'actor_id is required');
    const roles = parseRolesParam(query.roles);
    if (!['platform_admin', 'operations', 'product_reviewer'].some((role) => roles.includes(role))) {
      throw new AppError(403, 'requires one of roles: operations, product_reviewer');
    }
    return listReviewWorkbenchCandidates(options.pool, query);
  });

  app.get('/api/skill-candidates', async (request) => {
    return listSkillCandidates(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/compliance/overview', async (request) => {
    return getComplianceOverview(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/compliance/ccr-history', async (request) => {
    return listCcrHistory(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/compliance/ccr/:ccr_id', async (request) => {
    const { ccr_id: ccrId } = request.params as { ccr_id: string };
    return getCcrDetail(options.pool, ccrId, request.query as Record<string, unknown>);
  });

  app.get('/api/compliance/law-reviews', async (request) => {
    return listTenantLawReviews(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/compliance/wordlist', async (request) => {
    return listCustomerWordlist(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/exports/fcw.csv', async (request, reply) => {
    await requireExportAgentKey(options.pool, request.headers.authorization);
    const parsed = parseFcwQuery(request.query as Record<string, unknown>);
    const page = await fetchExportPage(options.pool, parsed);
    reply
      .code(200)
      .headers(pageHeaders(page, `fcw-${parsed.tenantId}.csv`))
      .type('text/csv; charset=utf-8')
      .send(renderCsv(page.final_ids));
  });

  app.get('/api/exports/fcw.json', async (request, reply) => {
    await requireExportAgentKey(options.pool, request.headers.authorization);
    const parsed = parseFcwQuery(request.query as Record<string, unknown>);
    const page = await fetchExportPage(options.pool, parsed);
    reply
      .code(200)
      .headers(pageHeaders(page, `fcw-${parsed.tenantId}.json`))
      .type('application/json; charset=utf-8')
      .send(renderJson(parsed.tenantId, parsed.productSpaceId, page));
  });

  app.post('/api/exports/jobs', async (request, reply) => {
    await requireExportAgentKey(options.pool, request.headers.authorization);
    const body = parseInput(exportJobCreateSchema, request.body);
    reply.status(201);
    return createExportJob(options.pool, body, 'agent_key');
  });

  app.get('/api/exports/jobs', async (request) => {
    await requireExportAgentKey(options.pool, request.headers.authorization);
    return listExportJobs(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/exports/jobs/:job_id', async (request) => {
    await requireExportAgentKey(options.pool, request.headers.authorization);
    const { job_id: jobId } = request.params as { job_id: string };
    return getExportJob(options.pool, jobId, request.query as Record<string, unknown>);
  });

  app.get('/api/exports/jobs/:job_id/download', async (request, reply) => {
    await requireExportAgentKey(options.pool, request.headers.authorization);
    const { job_id: jobId } = request.params as { job_id: string };
    const result = await downloadExportJob(
      options.pool,
      jobId,
      request.query as Record<string, unknown>,
    );
    reply.code(200).headers(result.headers).type(result.contentType).send(result.body);
  });

  app.post('/api/fcw/assemble/preview', async (request) => {
    const { actor } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(fcwAssemblyManualSchema, request.body);
    return previewFcwAssembly(options.pool, body);
  });

  app.post('/api/fcw/assemble', async (request) => {
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(fcwAssemblyManualSchema, request.body);
    return assembleFcw(options.pool, body, actor, via);
  });

  app.post('/api/fcw/assembly-tasks', async (request, reply) => {
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(fcwAssemblyTaskSchema, request.body);
    reply.status(201);
    return createFcwAssemblyTask(options.pool, body, actor, via);
  });

  app.get('/api/fcw', async (request) => {
    const query = request.query as Record<string, unknown>;
    const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id : '';
    if (!tenantId) throw new AppError(422, 'tenant_id is required');
    return listTenantFcw(options.pool, tenantId);
  });

  app.get('/api/fcw/assembly-tasks/:task_id', async (request) => {
    const { task_id: taskId } = request.params as { task_id: string };
    const task = await getAssemblyTask(options.pool, taskId);
    if (!task) throw new AppError(404, `task not found: ${taskId}`);
    return task;
  });

  app.get('/api/fcw/:final_id', async (request) => {
    const { final_id: finalId } = request.params as { final_id: string };
    const fcw = await getFcw(options.pool, finalId);
    if (!fcw) throw new AppError(404, `FCW not found: ${finalId}`);
    return fcwView(fcw);
  });

  app.get('/api/fcw/:final_id/material.json', async (request, reply) => {
    const { final_id: finalId } = request.params as { final_id: string };
    const fcw = await getFcw(options.pool, finalId);
    if (!fcw) throw new AppError(404, `FCW not found: ${finalId}`);
    const pack = await buildFcwMaterialPack(options.pool, fcw);
    reply.header('Content-Disposition', `attachment; filename="fcw-material-${finalId}.json"`);
    return pack;
  });

  app.get('/api/product-spaces/:product_space_id/fcw', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return listFcwByProductSpace(options.pool, productSpaceId);
  });

  app.get('/api/admin/fcw', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const tenantId = query.tenant_id === undefined ? null : typeof query.tenant_id === 'string' ? query.tenant_id : '';
    if (tenantId === '') throw new AppError(422, 'tenant_id: must not be empty');
    let limit = 50;
    if (query.limit !== undefined) {
      const text = String(query.limit);
      if (!/^-?\d+$/.test(text)) throw new AppError(422, 'limit: must be an integer');
      limit = Number(text);
      if (limit < 1) throw new AppError(422, 'limit: must be >= 1');
      if (limit > 200) throw new AppError(422, 'limit: must be <= 200');
    }
    let offset = 0;
    if (query.offset !== undefined) {
      const text = String(query.offset);
      if (!/^-?\d+$/.test(text)) throw new AppError(422, 'offset: must be an integer');
      offset = Number(text);
      if (offset < 0) throw new AppError(422, 'offset: must be >= 0');
    }
    return listFcwAdmin(options.pool, { tenant_id: tenantId, limit, offset });
  });

  app.get('/api/admin/fcw/:final_id/material', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { final_id: finalId } = request.params as { final_id: string };
    const fcw = await getFcw(options.pool, finalId);
    if (!fcw) throw new AppError(404, `FCW not found: ${finalId}`);
    return buildFcwMaterialPack(options.pool, fcw);
  });

  const fieldPoolDimensionSchema = z.object({
    field_name: z.string().min(1),
    role: z.string(),
    source_route: z.string(),
    confidence: z.number().min(0).max(1),
    source_ref: z.string().nullable().optional(),
    fid: z.string().nullable().optional(),
    similarity: z.number().min(0).max(1).nullable().optional(),
    related_fid: z.string().nullable().optional(),
    definition: z.string().nullable().optional(),
  });

  const fieldPoolSubmitSchema = z.object({
    dimensions: z.array(fieldPoolDimensionSchema).min(1),
    target_atom_min: z.number().int().nullable().optional(),
    target_atom_max: z.number().int().nullable().optional(),
    actor: actorSchema,
  });

  const atomBatchItemSchema = z.object({
    content: z.string().min(1),
    dimension_id: z.string(),
    ai_risk: z.enum(['critical', 'high', 'medium', 'low']).default('low'),
    affinity: z.number().min(0).max(1).nullable().optional(),
    evidence: z.string().nullable().optional(),
    fact_type: z
      .enum(['capacity', 'ingredient', 'concentration', 'wart_type', 'brand'])
      .nullable()
      .optional(),
    cluster_id: z.string().nullable().optional(),
  });

  const atomBatchSubmitSchema = z.object({
    items: z.array(atomBatchItemSchema).min(1),
    source: z.enum(['ai', 'manual']).default('ai'),
    batch_size: z.number().int().min(1).nullable().optional(),
    actor: actorSchema,
  });

  app.post('/api/product-spaces/:product_space_id/atom-batches', async (request) => {
    const body = parseInput(atomBatchSubmitSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return submitAtomBatch(
      options.pool,
      productSpaceId,
      {
        items: body.items,
        source: body.source,
        batch_size: body.batch_size,
      },
      actor,
      via,
    );
  });

  const fieldPlanInvokeSchema = z.object({
    target_atom_min: z.number().int().min(1).nullable().optional(),
    target_atom_max: z.number().int().min(1).nullable().optional(),
    actor: actorSchema,
  });
  app.post('/api/product-spaces/:product_space_id/field-pools/llm-plan', async (request, reply) => {
    const body = parseInput(fieldPlanInvokeSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const result = await invokeFieldPlan(options.pool, productSpaceId, body, actor, via);
    reply.code(201);
    return result;
  });

  const atomExpandInvokeSchema = z.object({
    batch_size: z.number().int().min(1).nullable().optional(),
    actor: actorSchema,
  });
  app.post('/api/product-spaces/:product_space_id/atom-batches/llm-expand', async (request, reply) => {
    const body = parseInput(atomExpandInvokeSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const result = await invokeAtomExpand(options.pool, productSpaceId, body, actor, via);
    reply.code(201);
    return result;
  });

  app.post('/api/intakes/:intake_id/c1-recognition/llm-invoke', async (request, reply) => {
    parseInput(actorOnlySchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    const result = await invokeC1Recognition(options.pool, intakeId, actor, via);
    reply.code(201);
    return result;
  });

  const c7ResolveInvokeSchema = z.object({
    category_id: z.string().min(1),
    required_fids: z.array(z.string()).default([]),
    actor: actorSchema,
  });
  app.post('/api/intakes/:intake_id/c7/llm-resolve', async (request, reply) => {
    const body = parseInput(c7ResolveInvokeSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    const result = await invokeC7Resolve(
      options.pool, intakeId, { category_id: body.category_id, required_fids: body.required_fids }, actor, via,
    );
    reply.code(201);
    return result;
  });

  app.post('/api/product-spaces/:product_space_id/pwc/llm-build', async (request, reply) => {
    parseInput(actorOnlySchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const result = await invokePwcBuild(options.pool, productSpaceId, actor, via);
    reply.code(201);
    return result;
  });

  app.post('/api/admin/restock/run', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    requireAnyRole(body.actor, PLATFORM_ADMIN);
    let lease: LeaderLease | null = null;
    if (baseConfig.distributedLockEnabled) {
      try {
        lease = await acquireLeaderLease(options.lockRedis, RESTOCK_LOCK);
      } catch (error) {
        if (error instanceof LockUnavailable) throw new AppError(409, 'restock sweep already running');
        if (error instanceof LockBackendError) {
          throw new AppError(503, 'lock backend unavailable');
        }
        throw error;
      }
    }
    try {
      const optionsForRun: { honorBackoff: boolean; fence?: number | null } = { honorBackoff: false };
      if (lease?.fence !== null && lease?.fence !== undefined) optionsForRun.fence = lease.fence;
      return await runRestock(options.pool, optionsForRun);
    } catch (error) {
      if (error instanceof LockLost) throw new AppError(409, 'restock aborted: leader lock lost mid-run');
      throw error;
    } finally {
      if (lease) await lease.release();
    }
  });

  app.post('/api/product-spaces/:product_space_id/field-pools', async (request) => {
    const body = parseInput(fieldPoolSubmitSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return submitFieldPool(
      options.pool,
      productSpaceId,
      {
        dimensions: body.dimensions,
        target_atom_min: body.target_atom_min,
        target_atom_max: body.target_atom_max,
      },
      actor,
      via,
    );
  });

  app.get('/api/product-spaces/:product_space_id/field-pools/current', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return getCurrentFieldPool(options.pool, productSpaceId);
  });

  app.post('/api/field-pools/:pool_id/gate', async (request) => {
    const body = parseInput(fieldPoolGateSchema, request.body);
    const { pool_id: poolId } = request.params as { pool_id: string };
    return decideFieldPoolGate(options.pool, poolId, body, body.actor);
  });

  app.post('/api/field-pools/:pool_id/dimensions/:dimension_id/restore', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { pool_id: poolId, dimension_id: dimensionId } = request.params as {
      pool_id: string; dimension_id: string;
    };
    return restoreFieldPoolDimension(options.pool, poolId, dimensionId, body.actor);
  });

  app.post('/api/pws/:pws_id/revoke', async (request) => {
    const body = parseInput(reasonRevokeSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { pws_id: pwsId } = request.params as { pws_id: string };
    return revokePws(options.pool, pwsId, body.reason, { ...actor, via });
  });

  app.post('/api/product-spaces/:product_space_id/pws/freeze', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    const body = parseInput(
      z.object({
        reason_code: z
          .enum([
            'atom_compliance_suspend',
            'atom_deprecated',
            'wordlist_hit',
            'product_fact_change',
            'asset_increment',
            'unrelated_change',
          ])
          .nullable()
          .optional(),
        note: z.string().max(500).nullable().optional(),
        actor: actorSchema,
      }),
      request.body,
    );
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    requireAnyRole(actor, 'operations');
    return freezePws(options.pool, productSpaceId, body, actor, via);
  });

  app.post('/api/product-spaces/:product_space_id/pws/evaluate', async (request) => {
    const body = parseInput(z.object({ actor: actorSchema }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return evaluatePwsReadiness(options.pool, productSpaceId, actor, via);
  });

  app.get('/api/product-spaces/:product_space_id/pws/readiness', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return getPwsReadiness(options.pool, productSpaceId);
  });

  app.post('/api/admin/platform-adapter/preview', async (request) => {
    const { actor } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(adapterPreviewSchema, request.body);
    return previewPlatformAdapter(options.pool, {
      pws_snapshot_id: body.pws_snapshot_id,
      platform: body.platform,
      slot_type: body.slot_type,
      slot_id: body.slot_id ?? null,
      country: body.country ?? null,
      previewed_by: actor.id,
    });
  });

  app.post('/api/admin/platform-adapter/candidates', async (request, reply) => {
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(adapterCandidateCreateSchema, request.body);
    const created = await createAdapterCandidate(options.pool, body, actor, via);
    reply.code(201);
    return created;
  });

  app.post('/api/admin/platform-adapter/candidates/:candidate_id/approve', async (request) => {
    const body = parseInput(z.object({ actor: actorSchema }), request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return approveAdapterCandidate(options.pool, candidateId, actor, via);
  });

  app.post('/api/admin/platform-adapter/candidates/:candidate_id/reject', async (request) => {
    const body = parseInput(z.object({ reason: z.string().min(1).max(512), actor: actorSchema }), request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return rejectAdapterCandidate(options.pool, candidateId, body.reason, actor, via);
  });

  app.get('/api/admin/platform-adapter/candidates', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listPlatformAdapterCandidates(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/atom-clusters/:cluster_id/members', async (request) => {
    const { cluster_id: clusterId } = request.params as { cluster_id: string };
    return listAtomClusterMembers(options.pool, clusterId);
  });

  app.get('/api/effects/analytics', async (request) => {
    await resolveClientTenant(request, options.pool);
    return getCustomerEffectAnalytics(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/v1/content', async (request) => {
    await requireContentMachineKey(options.pool, request.headers.authorization);
    return listLegacyContentCandidates(options.pool, request.query as Record<string, unknown>);
  });

  app.post('/api/v1/content/:candidate_id/review', async (request) => {
    await requireContentMachineKey(options.pool, request.headers.authorization);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    const body = parseInput(reviewLegacyContentSchema, request.body);
    return reviewLegacyContentCandidate(options.pool, candidateId, body);
  });

  app.post('/api/v1/content/requests', async (request, reply) => {
    await requireContentMachineKey(options.pool, request.headers.authorization);
    const body = parseInput(contentBaseRequestSchema, request.body);
    const created = await submitLegacyContentCandidate(options.pool, body);
    reply.code(201);
    return created;
  });

  app.get('/api/v1/content/:candidate_id', async (request) => {
    await requireContentMachineKey(options.pool, request.headers.authorization);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return getLegacyContentCandidate(options.pool, candidateId);
  });

  app.get('/api/product-spaces/:product_space_id/pws', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return listPwsVersions(options.pool, productSpaceId);
  });

  app.get('/api/pws/:pws_id', async (request) => {
    const { pws_id: pwsId } = request.params as { pws_id: string };
    return getPws(options.pool, pwsId);
  });

  app.get('/api/pws/:pws_id/ccr', async (request) => {
    const { pws_id: pwsId } = request.params as { pws_id: string };
    return listPwsCcrReports(options.pool, pwsId);
  });

  app.get('/api/pws/:pws_id/ccr/gate', async (request) => {
    const { pws_id: pwsId } = request.params as { pws_id: string };
    return getCcrGate(options.pool, pwsId, request.query as Record<string, unknown>);
  });

  app.post('/api/pws/:pws_id/ccr/run', async (request) => {
    const body = parseInput(
      z.object({
        country: z.string().nullable().optional(),
        actor: actorSchema,
      }),
      request.body,
    );
    const { pws_id: pwsId } = request.params as { pws_id: string };
    return runCcr(options.pool, pwsId, body);
  });

  app.post('/api/ccr/:ccr_id/approve-downgrades', async (request) => {
    const body = parseInput(z.object({ actor: actorSchema }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { ccr_id: ccrId } = request.params as { ccr_id: string };
    return approveCcrDowngrades(options.pool, ccrId, actor, via);
  });

  app.post('/api/law-reviews/:law_review_id/decision', async (request) => {
    const body = parseInput(z.object({
      approved: z.boolean(), conclusion: z.string().nullable().optional(), actor: actorSchema,
    }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { law_review_id: lawReviewId } = request.params as { law_review_id: string };
    return decideLawReview(options.pool, lawReviewId, {
      approved: body.approved, conclusion: body.conclusion, actor,
    }, via);
  });

  app.post('/api/pwcs/:pwc_id/gate', async (request) => {
    const body = parseInput(z.object({
      decision: z.enum(['approve', 'reject']),
      reason: z.string().nullable().optional(),
      actor: actorSchema,
    }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { pwc_id: pwcId } = request.params as { pwc_id: string };
    return gatePwc(options.pool, pwcId, body.decision, body.reason, actor, via);
  });

  app.post('/api/pwcs/:pwc_id/hot', async (request) => {
    const body = parseInput(z.object({ is_hot: z.boolean(), actor: actorSchema }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { pwc_id: pwcId } = request.params as { pwc_id: string };
    return markPwcHot(options.pool, pwcId, body.is_hot, actor, via);
  });

  app.post('/api/pwcs/:pwc_id/archive', async (request) => {
    const body = parseInput(z.object({ actor: actorSchema }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { pwc_id: pwcId } = request.params as { pwc_id: string };
    return archivePwc(options.pool, pwcId, actor, via);
  });

  app.get('/api/pws/:pws_id/law-reviews', async (request) => {
    const { pws_id: pwsId } = request.params as { pws_id: string };
    return listPwsLawReviews(options.pool, pwsId);
  });

  app.get('/api/admin/compliance-wordlist', async (request) => {
    await resolveWordlistViewActor(request);
    return listAdminWordlist(options.pool, request.query as Record<string, unknown>);
  });

  app.post('/api/admin/compliance-wordlist', async (request) => {
    const body = parseInput(wordlistUpsertSchema, request.body);
    return createAdminWordlist(options.pool, body.item, body.actor);
  });

  app.put('/api/admin/compliance-wordlist/:entry_id', async (request) => {
    const body = parseInput(wordlistUpsertSchema, request.body);
    const { entry_id: entryId } = request.params as { entry_id: string };
    return updateAdminWordlist(options.pool, entryId, body.item, body.actor);
  });

  app.delete('/api/admin/compliance-wordlist/:entry_id', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { entry_id: entryId } = request.params as { entry_id: string };
    return archiveAdminWordlist(options.pool, entryId, body.actor);
  });

  app.post('/api/effect-callback', async (request) => {
    const token = parseBearer(request.headers.authorization ?? null);
    const key = token ? await verifyAgentKey(options.pool, token) : null;
    if (!key) throw new AppError(401, 'invalid or revoked agent API key');
    const body = parseInput(effectBatchSchema, request.body);
    try {
      return await ingestEffects(options.pool, {
        source: body.source,
        records: body.records,
        keyId: key.keyId,
        receivedBy: key.keyId,
        actorId: key.keyId,
        via: 'agent_key',
      });
    } catch (error) {
      if (error instanceof EffectValidationError) throwEffectValidation(error);
      throw error;
    }
  });

  app.post('/api/effects/backfill', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const body = parseInput(customerEffectBatchSchema, request.body);
    if (caller.tenantId !== null && body.tenant_id !== caller.tenantId) {
      throw new AppError(401, NO_CLIENT_CREDENTIAL_TENANT);
    }
    try {
      return await ingestCustomerBackfill(options.pool, body, {
        actor: caller.actor,
        via: caller.via,
      });
    } catch (error) {
      if (error instanceof EffectValidationError) throwEffectValidation(error);
      throw error;
    }
  });

  app.post('/api/effects/backfill/upload', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const body = parseInput(customerBackfillUploadSchema, request.body);
    if (caller.tenantId !== null && body.tenant_id !== caller.tenantId) {
      throw new AppError(401, NO_CLIENT_CREDENTIAL_TENANT);
    }
    try {
      return await ingestCustomerBackfillUpload(
        options.pool,
        body,
        backfillUploadMaxRows,
        { actor: caller.actor, via: caller.via },
      );
    } catch (error) {
      if (error instanceof CsvValidationError) {
        throw new AppError(422, { message: 'CSV validation failed', errors: error.errors });
      }
      if (error instanceof EffectValidationError) throwEffectValidation(error);
      throw error;
    }
  });

  app.post('/api/effects/backfill/upload-excel', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const body = parseInput(customerBackfillExcelSchema, request.body);
    if (caller.tenantId !== null && body.tenant_id !== caller.tenantId) {
      throw new AppError(401, NO_CLIENT_CREDENTIAL_TENANT);
    }
    try {
      return await ingestCustomerBackfillExcel(
        options.pool,
        body,
        backfillUploadMaxRows,
        { actor: caller.actor, via: caller.via },
      );
    } catch (error) {
      if (error instanceof CsvValidationError) {
        throw new AppError(422, { message: 'Excel validation failed', errors: error.errors });
      }
      if (error instanceof EffectValidationError) throwEffectValidation(error);
      throw error;
    }
  });

  app.post('/api/effects/backfill/jobs', async (request, reply) => {
    const body = parseInput(customerBackfillJobSchema, request.body);
    const job = await createImportJob(options.pool, body, {
      actor: body.actor,
      via: 'declared',
    });
    if (importWorkerEnabled) {
      await failImportJob(options.pool, job.job_id, 'enqueue failed: stream backend unavailable');
      throw new AppError(503, 'import queue unavailable; job marked failed');
    }
    const processed = await processImportJob(options.pool, job.job_id, backfillUploadMaxRows);
    reply.code(201);
    return processed;
  });

  app.get('/api/effects/backfill/jobs', async (request) => {
    return listImportJobs(options.pool, request.query as Record<string, unknown>);
  });

  app.get('/api/effects/backfill/jobs/:job_id', async (request) => {
    const { job_id: jobId } = request.params as { job_id: string };
    return getImportJob(options.pool, jobId, request.query as Record<string, unknown>);
  });

  app.get('/api/product-spaces/:product_space_id/atom-candidates', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return listAtomCandidates(
      options.pool,
      productSpaceId,
      request.query as Record<string, unknown>,
    );
  });

  app.get('/api/product-spaces/:product_space_id/atoms', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return listAtoms(options.pool, productSpaceId, request.query as Record<string, unknown>);
  });

  for (const [action, handler] of [
    ['freeze', freezeAtom], ['unfreeze', unfreezeAtom],
    ['compliance-suspend', suspendAtom], ['compliance-resume', resumeAtom],
    ['deprecate', deprecateAtom], ['archive', archiveAtom],
  ] as const) {
    app.post(`/api/atoms/:atom_id/${action}`, async (request) => {
      const body = parseInput(actorOnlySchema, request.body);
      const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
      const { atom_id: atomId } = request.params as { atom_id: string };
      return handler(options.pool, atomId, { ...actor, via });
    });
  }

  app.post('/api/atoms/:atom_id/reject', async (request) => {
    const body = parseInput(atomRejectSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { atom_id: atomId } = request.params as { atom_id: string };
    return rejectAtom(options.pool, atomId, body.reason, { ...actor, via });
  });

  app.post('/api/atoms/:atom_id/restore', async (request) => {
    const body = parseInput(z.object({ actor: actorSchema }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { atom_id: atomId } = request.params as { atom_id: string };
    return restoreAtom(options.pool, atomId, { ...actor, via });
  });

  app.post('/api/atom-candidates/batch-approve', async (request) => {
    const body = parseInput(z.object({
      candidate_ids: z.array(z.string()).min(1), actor: actorSchema,
    }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    return approveBatch(options.pool, body.candidate_ids, { ...actor, via });
  });

  app.post('/api/atom-candidates/:candidate_id/approve', async (request) => {
    const body = parseInput(z.object({ actor: actorSchema }), request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return approveCandidate(options.pool, candidateId, { ...actor, via });
  });

  app.post('/api/atom-candidates/:candidate_id/reject', async (request) => {
    const body = parseInput(atomRejectSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return rejectCandidate(options.pool, candidateId, body.reason, { ...actor, via });
  });

  app.post('/api/atom-candidates/:candidate_id/evidence/ai-supplement', async (request) => {
    parseInput(actorOnlySchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return aiSupplementEvidence(options.pool, candidateId, { ...actor, via });
  });

  app.post('/api/atom-candidates/:candidate_id/evidence', async (request) => {
    const body = parseInput(atomEvidenceSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return supplementEvidence(options.pool, candidateId, body.evidence, { ...actor, via });
  });

  app.post('/api/atom-candidates/:candidate_id/revive', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return reviveCandidate(options.pool, candidateId, { ...actor, via });
  });

  app.post('/api/atom-candidates/:candidate_id/risk-override', async (request) => {
    const body = parseInput(atomRiskOverrideSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return overrideRisk(options.pool, candidateId, body.level, body.reason, { ...actor, via });
  });

  app.post('/api/atom-clusters/:cluster_id/resolve', async (request) => {
    const body = parseInput(clusterResolveSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { cluster_id: clusterId } = request.params as { cluster_id: string };
    return resolveCluster(options.pool, clusterId, body.keeper_candidate_id, { ...actor, via });
  });

  app.get('/api/product-spaces/:product_space_id/pwcs', async (request) => {
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return listPwcs(options.pool, productSpaceId, request.query as Record<string, unknown>);
  });

  app.post('/api/product-spaces/:product_space_id/pwc/funnel', async (request) => {
    const body = parseInput(pwcFunnelSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return runPwcFunnel(
      options.pool,
      productSpaceId,
      {
        combos: body.combos,
        source: body.source,
        batch_size: body.batch_size,
      },
      actor,
      via,
    );
  });

  app.post('/api/product-spaces/:product_space_id/pwc/consume', async (request) => {
    const body = parseInput(pwcConsumeSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const { product_space_id: productSpaceId } = request.params as { product_space_id: string };
    return consumePwc(
      options.pool,
      productSpaceId,
      {
        platform: body.platform,
        account: body.account,
        slot: body.slot,
        goals: body.goals,
      },
      actor,
      via,
    );
  });

  app.post('/api/admin/ops-todos/sweep', async (request) => {
    const body = parseInput(actorOnlySchema, request.body);
    const escalated = await sweepDueOpsTodos(options.pool, body.actor);
    return { escalated };
  });

  app.get('/api/admin/g2-candidates', async (request) => {
    await resolveDictViewActor(request);
    return listG2Candidates(options.pool, request.query as Record<string, unknown>);
  });

  app.post('/api/admin/g2-candidates/:candidate_id/promote', async (request) => {
    const body = parseInput(g2PromoteSchema, request.body);
    const { candidate_id: candidateId } = request.params as { candidate_id: string };
    return promoteG2Candidate(options.pool, candidateId, body, body.actor);
  });

  for (const cardPath of ['/api/a2a/agent-card', '/.well-known/agent-card.json', '/.well-known/agent.json']) {
    app.get(cardPath, async (_request, reply) => {
      reply.header('Cache-Control', 'public, max-age=300');
      return buildAgentCard(options.publicBaseUrl ?? loadConfig().publicBaseUrl);
    });
  }

  app.post('/api/a2a/tasks', async (request, reply) => {
    const token = parseBearer(request.headers.authorization ?? null);
    const key = token ? await verifyAgentKey(options.pool, token) : null;
    if (!key) throw new AppError(401, 'invalid or revoked agent API key');
    const payload = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {};
    const auditTask = async (response: Record<string, unknown>) => {
      const result = response.result as Record<string, unknown> | undefined;
      if (!result || result.kind !== 'task') return;
      const artifacts = Array.isArray(result.artifacts) ? result.artifacts : [];
      const firstArtifact = artifacts[0] as Record<string, unknown> | undefined;
      const parts = firstArtifact && Array.isArray(firstArtifact.parts) ? firstArtifact.parts : [];
      const firstPart = parts[0] as Record<string, unknown> | undefined;
      const data = firstPart && firstPart.data && typeof firstPart.data === 'object' ? firstPart.data as Record<string, unknown> : {};
      const status = result.status as Record<string, unknown> | undefined;
      const metadata = result.metadata as Record<string, unknown> | null | undefined;
      const client = await options.pool.connect();
      try {
        await client.query('BEGIN');
        await appendAudit(client, {
          tenantId: '_platform',
          actorId: key.keyId,
          actorRoles: null,
          via: 'agent_key',
          action: 'a2a.task',
          entityType: 'a2a_task',
          entityId: String(result.id),
          detail: {
            agent_key: key.name,
            skill: data.skill ?? null,
            state: status?.state ?? null,
            run_id: metadata?.['x-zeus-runId'] ?? null,
          },
        });
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    };
    if (payload.method === 'tasks/sendSubscribe') {
      const events: Record<string, unknown>[] = [];
      const response = handleJsonRpc(payload, (event) => { events.push(event); });
      let body = '';
      for (const event of events) {
        body += `data: ${JSON.stringify({ jsonrpc: '2.0', id: payload.id ?? null, result: event })}\n\n`;
      }
      body += `data: ${JSON.stringify(response)}\n\n`;
      await auditTask(response);
      reply.header('Content-Type', 'text/event-stream');
      reply.header('Cache-Control', 'no-store');
      reply.header('X-Accel-Buffering', 'no');
      return body;
    }
    const response = handleJsonRpc(payload);
    await auditTask(response);
    return response;
  });

  app.post('/mcp', async (request, reply) => {
    const token = parseBearer(request.headers.authorization ?? null);
    const key = token ? await verifyAgentKey(options.pool, token) : null;
    if (!key) throw new AppError(401, 'invalid or revoked agent API key');
    const payload =
      request.body && typeof request.body === 'object' && !Array.isArray(request.body)
        ? (request.body as Record<string, unknown>)
        : {};
    if (!mcpEnabled) {
      return reply.code(404).send({
        jsonrpc: '2.0',
        id: payload.id ?? null,
        error: { code: -32601, message: 'MCP endpoint disabled' },
      });
    }
    const response = handleMcp(payload);
    const body = { jsonrpc: '2.0', id: payload.id ?? null, ...response };
    const params =
      payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params)
        ? (payload.params as Record<string, unknown>)
        : {};
    const result =
      response.result && typeof response.result === 'object' && !Array.isArray(response.result)
        ? (response.result as Record<string, unknown>)
        : {};
    const error =
      response.error && typeof response.error === 'object' && !Array.isArray(response.error)
        ? (response.error as Record<string, unknown>)
        : {};
    const client = await options.pool.connect();
    try {
      await client.query('BEGIN');
      await appendAudit(client, {
        tenantId: '_platform',
        actorId: key.keyId,
        actorRoles: null,
        via: 'agent_key',
        action: 'mcp.request',
        entityType: 'mcp_request',
        entityId: String(payload.id || ''),
        detail: {
          agent_key: key.name,
          method: payload.method ?? null,
          tool: payload.method === 'tools/call' ? (params.name ?? null) : null,
          result_type: result.resultType ?? null,
          error_code: error.code ?? null,
        },
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return body;
  });

  app.post('/api/intakes', async (request, reply) => {
    const body = parseInput(z.object({
      tenant_id: z.string().min(1),
      profile: z.record(z.string(), z.string()).default({}),
    }), request.body);
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    reply.status(201);
    return createIntake(options.pool, body, caller, caller.via);
  });

  app.get('/api/intakes', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id : '';
    if (!tenantId) throw new AppError(422, 'tenant_id is required');
    const limit = parseIntQuery(query.limit, 'limit', 20, 1, 100);
    const offset = parseIntQuery(query.offset, 'offset', 0, 0);
    return listIntakes(options.pool, tenantId, limit, offset);
  });

  app.get('/api/intakes/overview', async (request) => {
    await resolveClientOrStaffCaller(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id : '';
    if (!tenantId) throw new AppError(422, 'tenant_id is required');
    return overviewIntakes(options.pool, tenantId);
  });

  app.get('/api/intakes/ops-queue', async (request) => {
    const query = request.query as Record<string, unknown>;
    const declaredId = typeof query.actor_id === 'string' ? query.actor_id : '';
    if (!declaredId) throw new AppError(422, 'actor_id is required');
    const roles = parseRolesParam(query.roles);
    if (!roles.includes('operations') && !roles.includes('platform_admin')) {
      throw new AppError(403, 'requires one of roles: operations, platform_admin');
    }
    const status = typeof query.status === 'string' && query.status ? query.status : null;
    const limit = parseIntQuery(query.limit, 'limit', 20, 1, 100);
    const offset = parseIntQuery(query.offset, 'offset', 0, 0);
    return listOpsIntakes(options.pool, status, limit, offset);
  });

  app.get('/api/intakes/:intake_id', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    const row = await getIntake(options.pool, intakeId);
    if (!row) throw new AppError(404, 'intake not found');
    if (caller.tenantId !== null && row.tenant_id !== caller.tenantId) {
      throw new AppError(404, 'intake not found');
    }
    return { intake_id: row.intake_id, tenant_id: row.tenant_id, status: row.status, profile: row.profile, category_pending_id: row.category_pending_id };
  });

  app.get('/api/intakes/:intake_id/allowed-events', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    const row = await getIntake(options.pool, intakeId);
    if (!row) throw new AppError(404, 'intake not found');
    if (caller.tenantId !== null && row.tenant_id !== caller.tenantId) {
      throw new AppError(404, 'intake not found');
    }
    return { status: row.status, allowed_events: allowedIntakeEvents(row.status) };
  });

  app.get('/api/intakes/:intake_id/product-space', async (request) => {
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    const space = await getIntakeProductSpace(options.pool, intakeId);
    if (!space) throw new AppError(404, 'product space not created yet');
    if (caller.tenantId !== null && space.tenant_id !== caller.tenantId) {
      throw new AppError(404, 'intake not found');
    }
    return space;
  });

  app.post('/api/intakes/:intake_id/transitions', async (request) => {
    const body = parseInput(
      z.object({
        event: z.string(),
        actor: actorSchema,
        category_pending_id: z.string().nullable().optional(),
      }),
      request.body,
    );
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    const row = await getIntake(options.pool, intakeId);
    if (!row) throw new AppError(404, 'intake not found');
    if (caller.tenantId !== null && row.tenant_id !== caller.tenantId) {
      throw new AppError(404, 'intake not found');
    }
    return applyIntakeEvent(options.pool, intakeId, {
      event: body.event,
      category_pending_id: body.category_pending_id ?? null,
      actor: caller.actor,
      via: caller.via,
    });
  });

  app.post('/api/intakes/:intake_id/c1-recognition', async (request) => {
    const body = parseInput(c1RecognitionSchema, request.body);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    return submitC1Recognition(options.pool, intakeId, body);
  });

  app.post('/api/intakes/:intake_id/c7-runs', async (request) => {
    const body = parseInput(c7ResolveSchema, request.body);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    return resolveC7(options.pool, intakeId, body);
  });

  app.post('/api/intakes/:intake_id/ops-decision', async (request) => {
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(
      z.object({
        decision: z.string(),
        category_id: z.string().nullable().optional(),
        category_pending_id: z.string().nullable().optional(),
        actor: actorSchema,
      }),
      request.body,
    );
    const { intake_id: intakeId } = request.params as { intake_id: string };
    return opsDecideIntake(options.pool, intakeId, body, actor, via);
  });

  app.patch('/api/intakes/:intake_id/profile', async (request) => {
    const body = parseInput(intakeProfilePatchSchema, request.body);
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const { intake_id: intakeId } = request.params as { intake_id: string };
    return patchIntakeProfile(options.pool, intakeId, caller, body.profile, caller.tenantId === null ? 'staff_token' : 'client_key');
  });

  app.patch('/api/intakes/:intake_id/target-languages', async (request) => {
    const body = parseInput(intakeTargetLanguagesPatchSchema, request.body);
    const caller = await resolveClientOrStaffCaller(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id : '';
    if (!tenantId) throw new AppError(422, 'tenant_id is required');
    const { intake_id: intakeId } = request.params as { intake_id: string };
    return setIntakeTargetLanguages(options.pool, intakeId, tenantId, body.languages, caller.actor, caller.tenantId === null ? 'staff_token' : 'client_key');
  });

  app.post('/api/admin/fcw/:final_id/revoke', async (request) => {
    const body = parseInput(reasonRevokeSchema, request.body);
    const { actor, via } = await resolveDeclaredWriteActor(request, body.actor);
    const { final_id: finalId } = request.params as { final_id: string };
    return revokeFcw(options.pool, finalId, body.reason, { ...actor, via });
  });

  app.get('/api/admin/content/ready-to-publish', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listReadyToPublish(options.pool);
  });

  app.get('/api/admin/content/needs-attention', async (request) => {
    await resolveOpsAdminViewActor(request);
    return listNeedsAttention(options.pool);
  });

  app.get('/api/admin/content/:content_id', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { content_id: contentId } = request.params as { content_id: string };
    const found = await getContent(options.pool, contentId);
    if (!found) throw new AppError(404, `content not found: ${contentId}`);
    return found.view;
  });

  app.get('/api/admin/content/:content_id/script-recheck', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { content_id: contentId } = request.params as { content_id: string };
    return scriptRecheck(options.pool, contentId);
  });

  app.get('/api/admin/content/:content_id/video-segments', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { content_id: contentId } = request.params as { content_id: string };
    const found = await getContent(options.pool, contentId);
    if (!found) throw new AppError(404, `content not found: ${contentId}`);
    return listVideoSegments(options.pool, contentId);
  });

  app.get('/api/admin/content/:content_id/video-objects', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { content_id: contentId } = request.params as { content_id: string };
    const found = await getContent(options.pool, contentId);
    if (!found) throw new AppError(404, `content not found: ${contentId}`);
    return listVideoObjects(options.pool, contentId);
  });

  app.get('/api/admin/video-generation-tasks', async (request) => {
    await resolveOpsAdminViewActor(request);
    const query = request.query as Record<string, unknown>;
    const contentId = typeof query.content_id === 'string' && query.content_id ? query.content_id : null;
    const status = typeof query.status === 'string' && query.status ? query.status : null;
    const limit = parseIntQuery(query.limit, 'limit', 100, 1, 500);
    return listVideoTasks(options.pool, { content_id: contentId, status, limit });
  });

  app.get('/api/admin/video-generation-tasks/:task_id', async (request) => {
    await resolveOpsAdminViewActor(request);
    const { task_id: taskId } = request.params as { task_id: string };
    const task = await getVideoTask(options.pool, taskId);
    if (!task) throw new AppError(404, `video task not found: ${taskId}`);
    return task;
  });

  app.post('/api/admin/content/:content_id/video-generation-tasks', async (request, reply) => {
    const { content_id: contentId } = request.params as { content_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(videoTaskCreateSchema, request.body);
    const created = await createVideoGenerationTask(options.pool, contentId, body, actor, via, {
      videoRealEnabled: slaFlags.videoRealEnabled,
    });
    reply.code(201);
    return created;
  });

  app.get('/api/content/eligible-languages', async (request) => {
    await resolveOperationsOnlyViewActor(request);
    const query = request.query as Record<string, unknown>;
    const finalId = typeof query.final_id === 'string' ? query.final_id : '';
    if (!finalId) throw new AppError(422, 'final_id is required');
    return eligibleLanguages(options.pool, finalId);
  });

  app.get('/api/content/languages', async (request) => {
    await resolveClientIdentity(request, options.pool);
    return listLanguages(options.pool, false);
  });

  app.get('/api/content', async (request) => {
    await resolveClientTenant(request, options.pool);
    const query = request.query as Record<string, unknown>;
    return listTenantContent(options.pool, String(query.tenant_id));
  });

  app.post('/api/content/generate', async (request, reply) => {
    const body = parseInput(contentGenerateSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const created = await generateContent(options.pool, body, actor, via);
    reply.code(201);
    return created;
  });

  app.post('/api/content/:content_id/regenerate', async (request) => {
    const { content_id: contentId } = request.params as { content_id: string };
    parseInput(contentDecisionSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return regenerateContent(options.pool, contentId, actor, via);
  });

  app.post('/api/content/:content_id/approve', async (request) => {
    await resolveClientTenant(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const { content_id: contentId } = request.params as { content_id: string };
    parseInput(contentDecisionSchema, request.body);
    return decideContent(options.pool, contentId, String(query.tenant_id), 'approve', null);
  });

  app.post('/api/content/:content_id/reject', async (request) => {
    await resolveClientTenant(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const { content_id: contentId } = request.params as { content_id: string };
    const body = parseInput(contentDecisionSchema, request.body);
    return decideContent(options.pool, contentId, String(query.tenant_id), 'reject', body.reason);
  });

  app.patch('/api/content/:content_id/body', async (request) => {
    await resolveClientTenant(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const { content_id: contentId } = request.params as { content_id: string };
    const body = parseInput(contentBodyPatchSchema, request.body);
    return editContentBody(options.pool, contentId, String(query.tenant_id), body.body, body.actor, 'declared');
  });

  app.post('/api/content/:content_id/revise', async (request) => {
    await resolveClientTenant(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const { content_id: contentId } = request.params as { content_id: string };
    parseInput(contentDecisionSchema, request.body);
    return reviseContent(options.pool, contentId, String(query.tenant_id));
  });

  app.post('/api/content/:content_id/discard', async (request) => {
    const query = request.query as Record<string, unknown>;
    const { content_id: contentId } = request.params as { content_id: string };
    const body = parseInput(contentDiscardSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return discardContent(options.pool, contentId, body.reason, actor, via);
  });

  app.put('/api/admin/content/:content_id/publish-info', async (request) => {
    const { content_id: contentId } = request.params as { content_id: string };
    const body = parseInput(contentPublishInfoSchema, request.body);
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return setContentPublishInfo(options.pool, contentId, body, actor, via);
  });

  app.post('/api/admin/content/:content_id/video-segments', async (request, reply) => {
    const { content_id: contentId } = request.params as { content_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(segmentCreateSchema, request.body);
    const content = await getContent(options.pool, contentId);
    if (!content) throw new AppError(404, contentId);
    const created = await createSegment(options.pool, {
      contentId,
      tenantId: content.row.tenant_id,
      seq: body.seq ?? null,
      start_ms: body.start_ms ?? null,
      end_ms: body.end_ms ?? null,
      type: body.type,
      source_leaf: body.source_leaf ?? null,
      text: body.text,
      actor,
      via,
    });
    reply.code(201);
    return created;
  });

  app.put('/api/admin/video-segments/:segment_id', async (request) => {
    const { segment_id: segmentId } = request.params as { segment_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(segmentUpdateSchema, request.body);
    const existing = await getSegmentRow(options.pool, segmentId);
    if (!existing) throw new AppError(404, segmentId);
    const content = await getContent(options.pool, existing.content_id);
    if (!content) throw new AppError(404, existing.content_id);
    const result = await updateSegment(options.pool, {
      segmentId,
      tenantId: content.row.tenant_id,
      seq: body.seq ?? null,
      start_ms: body.start_ms ?? null,
      end_ms: body.end_ms ?? null,
      type: body.type ?? null,
      source_leaf: body.source_leaf ?? null,
      text: body.text ?? null,
      actor,
      via,
    });
    const recheck = await scriptRecheck(options.pool, result.contentId);
    return { ...result.segment, needs_regen: result.needs_regen, script_recheck: recheck };
  });

  app.post('/api/admin/video-generation-tasks/:task_id/approve', async (request) => {
    const { task_id: taskId } = request.params as { task_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return approveVideoGenerationTask(options.pool, taskId, actor, via, {
      videoRealEnabled: slaFlags.videoRealEnabled,
      ...(options.videoFetch ? { videoFetch: options.videoFetch } : {}),
    });
  });

  app.post('/api/admin/video-generation-tasks/:task_id/sync', async (request) => {
    const { task_id: taskId } = request.params as { task_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return syncVideoGenerationTask(options.pool, taskId, actor, via, {
      videoRealEnabled: slaFlags.videoRealEnabled,
      ...(options.videoFetch ? { videoFetch: options.videoFetch } : {}),
    });
  });

  app.post('/api/admin/video-generation-tasks/:task_id/reject', async (request) => {
    const { task_id: taskId } = request.params as { task_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const body = parseInput(videoTaskRejectSchema, request.body);
    return rejectVideoGenerationTask(options.pool, taskId, body.reason, actor, via);
  });

  app.post('/api/admin/video-generation-tasks/:task_id/attach-to-content', async (request) => {
    const { task_id: taskId } = request.params as { task_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    return attachVideoTaskToContent(options.pool, taskId, actor, via);
  });

  app.post('/api/admin/content/:content_id/video-objects', async (request, reply) => {
    const { content_id: contentId } = request.params as { content_id: string };
    const { actor, via } = await requireVerifiedStaffActor(request, ['operations']);
    const content = await getContent(options.pool, contentId);
    if (!content) throw new AppError(404, contentId);
    const query = request.query as Record<string, unknown>;
    const filename = safeObjectFilename(
      typeof query.filename === 'string' && query.filename ? query.filename : 'video.bin',
    );
    const declaredLength = request.headers['content-length'];
    if (
      declaredLength !== undefined &&
      Number(declaredLength) > videoUploadMaxBytes
    ) {
      throw new AppError(413, 'upload body too large');
    }
    if (!objectStorage) throw new AppError(503, 'object storage not configured');
    const rawBody = request.body;
    const data = Buffer.isBuffer(rawBody)
      ? rawBody
      : typeof rawBody === 'string'
        ? Buffer.from(rawBody, 'utf8')
        : Buffer.alloc(0);
    if (data.length === 0) throw new AppError(422, 'empty upload body');
    if (data.length > videoUploadMaxBytes) {
      throw new AppError(413, 'upload body too large');
    }
    const contentType =
      typeof request.headers['content-type'] === 'string'
        ? request.headers['content-type']
        : 'application/octet-stream';
    const objectKey = `originals/${contentId}/${filename}`;
    await objectStorage.putObject(objectKey, data, contentType);
    const registered = await registerObject(options.pool, {
      contentId,
      tenantId: content.row.tenant_id,
      bucket: s3Bucket,
      objectKey,
      sizeBytes: data.length,
      contentType,
      source: 'upload',
      actor,
      via,
    });
    reply.code(201);
    return registered;
  });

  app.get('/api/admin/video-objects/:object_id/stream', async (request, reply) => {
    await resolveOpsAdminViewActor(request);
    const { object_id: objectId } = request.params as { object_id: string };
    const obj = await getObjectRow(options.pool, objectId);
    if (!obj) throw new AppError(404, objectId);
    if (!objectStorage) throw new AppError(503, 'object storage not configured');
    const stored = await objectStorage.getObject(obj.object_key);
    const filename = obj.object_key.slice(obj.object_key.lastIndexOf('/') + 1);
    reply.header('content-type', obj.content_type || 'application/octet-stream');
    reply.header('content-disposition', `inline; filename="${filename}"`);
    return reply.send(stored.body);
  });

  app.get('/api/content/:content_id', async (request) => {
    await resolveClientTenant(request, options.pool);
    const query = request.query as Record<string, unknown>;
    const { content_id: contentId } = request.params as { content_id: string };
    const found = await getContent(options.pool, contentId, String(query.tenant_id));
    if (!found) throw new AppError(404, 'content not found');
    return found.view;
  });

  app.get('/api/admin/agent-keys', async (request) => {
    if (options.staffAuthEnabled) {
      const verified = await staffActorFromRequest(request, options.pool, modelHub);
      if (!verified) throw new AppError(401, 'staff access token required for internal operations');
      if (!hasRole(verified.actor, 'platform_admin')) {
        throw new AppError(403, 'requires one of roles: platform_admin');
      }
    }
    const query = request.query as Record<string, unknown>;
    const includeRevoked = query.include_revoked === 'true' || query.include_revoked === '1';
    const rows = await listAgentKeys(options.pool, includeRevoked);
    return rows.map((row) => toAgentKeyView(row));
  });

  app.post('/api/admin/agent-keys', async (request, reply) => {
    const body = parseInput(agentKeyIssueSchema, request.body);
    const { actor, via } = await resolveWriteActor(
      request,
      options.pool,
      options.staffAuthEnabled,
      body.actor,
      modelHub,
    );
    const { row, secret } = await issueAgentKey(options.pool, body.name, actor, via);
    return reply.code(201).send({ ...toAgentKeyView(row), secret });
  });

  app.post('/api/admin/agent-keys/:key_id/revoke', async (request) => {
    const body = parseInput(revokeSchema, request.body);
    const { actor, via } = await resolveWriteActor(
      request,
      options.pool,
      options.staffAuthEnabled,
      body.actor,
      modelHub,
    );
    const { key_id } = request.params as { key_id: string };
    const row = await revokeAgentKey(options.pool, key_id, actor, via);
    return toAgentKeyView(row);
  });

  app.get('/api/admin/client-keys', async (request) => {
    await resolveClientActor(request, options.pool, options.staffAuthEnabled, modelHub);
    const query = request.query as Record<string, unknown>;
    const tenantId = typeof query.tenant_id === 'string' ? query.tenant_id : null;
    const includeRevoked = query.include_revoked === 'true' || query.include_revoked === '1';
    const rows = await listClientKeys(options.pool, {
      tenantId,
      includeRevoked,
    });
    return rows.map((row) => toClientKeyView(row));
  });

  app.post('/api/admin/client-keys', async (request, reply) => {
    const body = parseInput(clientKeyIssueSchema, request.body);
    const { actor, via } = await resolveClientWriteActor(
      request,
      options.pool,
      options.staffAuthEnabled,
      body.actor,
      modelHub,
    );
    const { row, secret } = await issueClientKey(
      options.pool,
      { tenantId: body.tenant_id, clientName: body.client_name },
      actor,
      via,
    );
    return reply.code(201).send({ ...toClientKeyView(row), secret });
  });

  app.post('/api/admin/client-keys/:token_id/revoke', async (request) => {
    const body = parseInput(revokeSchema, request.body);
    const { actor, via } = await resolveClientWriteActor(
      request,
      options.pool,
      options.staffAuthEnabled,
      body.actor,
      modelHub,
    );
    const { token_id } = request.params as { token_id: string };
    const row = await revokeClientKey(options.pool, token_id, actor, via);
    return toClientKeyView(row);
  });

  app.decorate('registeredRoutes', registeredRoutes);
  return app;
}