import { randomUUID } from 'node:crypto';

type JsonObject = Record<string, unknown>;

const TERMINAL_STATES = ['completed', 'failed', 'canceled'];
const JSONRPC_ERRORS: Record<string, [number, string]> = {
  PARSE: [-32700, 'Parse error'],
  INVALID_REQUEST: [-32600, 'Invalid Request'],
  METHOD_NOT_FOUND: [-32601, 'Method not found'],
  INVALID_PARAMS: [-32602, 'Invalid params'],
  INTERNAL: [-32603, 'Internal error'],
  TASK_NOT_FOUND: [-32001, 'Task not found'],
  TASK_NOT_CANCELABLE: [-32002, 'Task not cancelable'],
};
const MAX_TASKS = 500;
const TASK_TTL_SECONDS = 30 * 60;

const SKILL_PLANS: Record<string, { required: string[]; steps: string[] }> = {
  'generate-content': {
    required: ['tenant_id', 'product_id'],
    steps: [
      '定位租户与产品的 ContentSpace 与目标语言（段 12 多语言口径）',
      '按三包（策略/结构/表达）规划候选生成批次',
      '列出将经过的人工 Gate（QC 阈值 0.85 / 语义检测均为 advisory）',
      '给出 final_id 组装前的完整前置条件清单',
    ],
  },
  'compliance-check': {
    required: ['tenant_id', 'content_id'],
    steps: [
      '定位成品与其发布位 PCP 约束',
      '规划合规清洗检查项（词表 + 平台规则）',
      '标注哪些结果为 advisory、哪些由人工 Gate 裁决',
    ],
  },
  'effect-backfill': {
    required: ['tenant_id', 'content_id'],
    steps: [
      '按 Q128 客户通道语义规划 records 批次（同租户、非 discarded 成品）',
      '列出幂等与整批 all-or-nothing 约束的核对点',
      '规划孤儿/认领路径（仅当 external_content_id 无法精确匹配时提示）',
    ],
  },
};

type StoredTask = JsonObject & { _expires_at: number };
const tasks = new Map<string, StoredTask>();

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function rpcError(key: string, detail?: string) {
  const [code, message] = JSONRPC_ERRORS[key]!;
  return { code, message: detail || message };
}

function sweep(nowSeconds: number): void {
  for (const [id, task] of tasks) {
    if (task._expires_at <= nowSeconds) tasks.delete(id);
  }
  while (tasks.size > MAX_TASKS) {
    const first = tasks.keys().next().value;
    if (first === undefined) break;
    tasks.delete(first);
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidRequest(value: unknown): value is JsonObject {
  return isObject(value) && value.jsonrpc === '2.0' && typeof value.method === 'string';
}

function parseSkillAndParams(message: JsonObject): [string, JsonObject] {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  for (const part of parts) {
    if (isObject(part) && part.kind === 'data' && isObject(part.data)) {
      const data = { ...part.data };
      const skill = data.skill;
      delete data.skill;
      if (typeof skill === 'string' && skill) return [skill, data];
    }
  }
  throw new Error('no skill found in message; include a data part with a skill field');
}

export function runPlanSkill(skillId: string, params: JsonObject) {
  const plan = SKILL_PLANS[skillId];
  if (!plan) {
    return {
      state: 'failed',
      message: `unknown skill: ${skillId}; available: ${Object.keys(SKILL_PLANS).join(', ')}`,
    } as JsonObject;
  }
  const missing = plan.required.filter((key) => !params[key]);
  if (missing.length) {
    return {
      state: 'input-required',
      message: `missing required parameters: ${missing.join(', ')}`,
    } as JsonObject;
  }
  return {
    state: 'completed',
    name: `${skillId}-plan`,
    params,
    steps: plan.steps,
    summary: `${skillId}: plan generated for tenant=${String(params.tenant_id)}.`,
  } as JsonObject;
}

export function executeTask(message: JsonObject, onEvent?: (event: JsonObject) => void): JsonObject {
  const [skill, params] = parseSkillAndParams(message);
  const metadata = isObject(message.metadata) ? message.metadata : {};
  const runId = metadata['x-zeus-runId'];
  const nowSeconds = Date.now() / 1000;
  sweep(nowSeconds);
  const taskId = randomUUID();
  const task: JsonObject = {
    kind: 'task',
    id: taskId,
    contextId: randomUUID(),
    status: { state: 'submitted', timestamp: nowIso() },
    artifacts: [],
    metadata: runId ? { 'x-zeus-runId': runId } : null,
  };
  const stored: StoredTask = { ...task, _expires_at: nowSeconds + TASK_TTL_SECONDS };
  tasks.set(taskId, stored);

  const emit = (event: JsonObject) => {
    if (onEvent) onEvent(event);
  };
  const statusEvent = (state: string, final: boolean) => {
    const event: JsonObject = {
      kind: 'status-update',
      taskId,
      contextId: task.contextId,
      status: { state, timestamp: nowIso() },
      final,
    };
    if (runId) event['x-zeus'] = { runId };
    return event;
  };

  emit(statusEvent('submitted', false));
  task.status = { state: 'working', timestamp: nowIso() };
  stored.status = task.status;
  emit(statusEvent('working', false));

  const started = Date.now();
  const result = runPlanSkill(skill, params);
  const wallSeconds = Math.round((Date.now() - started) * 100) / 1000;

  if (result.state === 'completed') {
    const steps = Array.isArray(result.steps) ? (result.steps as string[]) : [];
    const artifact: JsonObject = {
      artifactId: randomUUID(),
      name: result.name,
      parts: [
        { kind: 'data', data: { mode: 'plan', skill, params } },
        { kind: 'text', text: steps.map((step, i) => `${i + 1}. ${step}`).join('\n') },
      ],
      'x-zeus-report': {
        summary: result.summary,
        evidence: [
          `parameters validated: ${Object.keys(params).sort().join(', ')}`,
          'plan-only: no chain mutation, no token spend, no gate bypass',
        ],
        cost: { llmTokens: 0, wallSeconds },
        followUps: [],
      },
    };
    task.artifacts = [artifact];
    stored.artifacts = [artifact];
    const artifactEvent: JsonObject = {
      kind: 'artifact-update',
      taskId,
      contextId: task.contextId,
      artifact,
    };
    if (runId) artifactEvent['x-zeus'] = { runId };
    emit(artifactEvent);
    task.status = { state: 'completed', timestamp: nowIso() };
    emit(statusEvent('completed', true));
  } else if (result.state === 'input-required') {
    task.status = { state: 'input-required', timestamp: nowIso() };
    emit(statusEvent('input-required', true));
  } else {
    task.status = { state: 'failed', timestamp: nowIso() };
    emit(statusEvent('failed', true));
  }

  stored.status = task.status;
  stored._expires_at = Date.now() / 1000 + TASK_TTL_SECONDS;
  return task;
}

function publicTask(task: StoredTask): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(task)) {
    if (!key.startsWith('_')) out[key] = value;
  }
  return out;
}

export function handleJsonRpc(payload: unknown, onEvent?: (event: JsonObject) => void): JsonObject {
  const request = isObject(payload) ? payload : {};
  const requestId = request.id ?? null;
  if (!isValidRequest(payload)) {
    return { jsonrpc: '2.0', id: requestId, error: rpcError('INVALID_REQUEST') };
  }
  const method = payload.method as string;
  const params = isObject(payload.params) ? payload.params : {};

  if (method === 'tasks/send' || method === 'tasks/sendSubscribe') {
    const message = params.message;
    if (!isObject(message) || message.role !== 'user' || !Array.isArray(message.parts)) {
      return {
        jsonrpc: '2.0', id: requestId,
        error: rpcError('INVALID_PARAMS', 'params.message must be a user message with parts'),
      };
    }
    try {
      const task = executeTask(message, onEvent);
      return { jsonrpc: '2.0', id: requestId, result: task };
    } catch (err) {
      if (err instanceof Error) {
        return { jsonrpc: '2.0', id: requestId, error: rpcError('INVALID_PARAMS', err.message) };
      }
      throw err;
    }
  }

  if (method === 'tasks/get') {
    const taskId = params.id;
    const found = typeof taskId === 'string' ? tasks.get(taskId) : undefined;
    if (!found) return { jsonrpc: '2.0', id: requestId, error: rpcError('TASK_NOT_FOUND') };
    return { jsonrpc: '2.0', id: requestId, result: publicTask(found) };
  }

  if (method === 'tasks/cancel') {
    const taskId = params.id;
    const found = typeof taskId === 'string' ? tasks.get(taskId) : undefined;
    if (!found) return { jsonrpc: '2.0', id: requestId, error: rpcError('TASK_NOT_FOUND') };
    const status = found.status as { state: string };
    if (TERMINAL_STATES.includes(status.state)) {
      return { jsonrpc: '2.0', id: requestId, error: rpcError('TASK_NOT_CANCELABLE') };
    }
    found.status = { state: 'canceled', timestamp: nowIso() };
    return { jsonrpc: '2.0', id: requestId, result: publicTask(found) };
  }

  return { jsonrpc: '2.0', id: requestId, error: rpcError('METHOD_NOT_FOUND') };
}

export function resetA2ATasksForTests(): void {
  tasks.clear();
}
