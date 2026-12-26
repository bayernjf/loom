import { runPlanSkill } from './a2a_rpc.js';

type JsonObject = Record<string, unknown>;

export const MCP_PROTOCOL_VERSION = '2026-07-28';
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [MCP_PROTOCOL_VERSION];
export const MCP_SERVER_INFO = { name: 'loom', version: '0.1' };

const ERROR_METHOD_NOT_FOUND = -32601;
const ERROR_INVALID_PARAMS = -32602;
const ERROR_VERSION_UNSUPPORTED = -32022;

const CACHE_TTL_MS = 300_000;
const CACHE_SCOPE = 'private';

const TOOLS = [
  {
    name: 'loom_plan_generate_content',
    title: '内容生成规划（plan only）',
    description:
      '为某租户的某产品规划段 12 内容生成批次与将经过的人工 Gate；只出计划，不生成正文、不发证。',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_id: { type: 'string', description: '租户 id' },
        product_id: { type: 'string', description: '产品/内容空间锚点 id' },
      },
      required: ['tenant_id', 'product_id'],
      additionalProperties: false,
    },
    skill: 'generate-content',
  },
  {
    name: 'loom_plan_compliance_check',
    title: '合规检查规划（plan only）',
    description:
      '为某成品列出将执行的合规清洗检查项，并标注哪些是 advisory、哪些须人工 Gate 裁决；不写库。',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_id: { type: 'string' },
        content_id: { type: 'string' },
      },
      required: ['tenant_id', 'content_id'],
      additionalProperties: false,
    },
    skill: 'compliance-check',
  },
  {
    name: 'loom_plan_effect_backfill',
    title: '效果回填规划（plan only）',
    description:
      '按 Q128 客户通道语义规划一批效果数据回填的核对点（幂等键、整批 all-or-nothing、孤儿路径）；不落库。',
    inputSchema: {
      type: 'object',
      properties: {
        tenant_id: { type: 'string' },
        content_id: { type: 'string' },
      },
      required: ['tenant_id', 'content_id'],
      additionalProperties: false,
    },
    skill: 'effect-backfill',
  },
] as const;

const SKILL_BY_TOOL = new Map<string, string>(TOOLS.map((tool) => [tool.name, tool.skill]));
const PUBLIC_TOOLS = TOOLS.map(({ skill: _skill, ...rest }) => rest);

export function mcpToolNames(): string[] {
  return [...SKILL_BY_TOOL.keys()];
}

export function discoverResult(): JsonObject {
  return {
    resultType: 'complete',
    supportedVersions: MCP_SUPPORTED_PROTOCOL_VERSIONS,
    capabilities: { tools: { listChanged: false } },
    instructions: 'Loom 只暴露 plan 模式工具：不生成正文、不发 final_id、不代替人工 Gate。',
    _meta: { 'io.modelcontextprotocol/serverInfo': MCP_SERVER_INFO },
    ttlMs: CACHE_TTL_MS,
    cacheScope: CACHE_SCOPE,
  };
}

export function toolsListResult(): JsonObject {
  return {
    resultType: 'complete',
    tools: PUBLIC_TOOLS,
    nextCursor: null,
    ttlMs: CACHE_TTL_MS,
    cacheScope: CACHE_SCOPE,
  };
}

function errorPayload(code: number, message: string): JsonObject {
  return { error: { code, message } };
}

function textContent(content: string): JsonObject[] {
  return [{ type: 'text', text: content }];
}

export function callTool(name: string, args: JsonObject): JsonObject {
  const skill = SKILL_BY_TOOL.get(name);
  if (!skill) {
    return {
      resultType: 'complete',
      content: textContent(`unknown tool: ${name}; available: ${mcpToolNames().join(', ')}`),
      isError: true,
    };
  }
  const plan = runPlanSkill(skill, { ...args });
  const state = plan.state;
  if (state === 'input-required') {
    const message = String(plan.message ?? '');
    const missing = message
      .split(':')
      .slice(1)
      .join(':')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    return {
      resultType: 'input_required',
      content: textContent(message),
      inputRequests: missing.map((key) => ({
        name: key,
        reason: 'required parameter missing',
        required: true,
      })),
      isError: false,
    };
  }
  if (state === 'failed') {
    return {
      resultType: 'complete',
      content: textContent(String(plan.message ?? '')),
      isError: true,
    };
  }
  const structured: JsonObject = {};
  for (const [key, value] of Object.entries(plan)) {
    if (key !== 'state') structured[key] = value;
  }
  return {
    resultType: 'complete',
    content: textContent(String(plan.summary ?? '')),
    structuredContent: structured,
    isError: false,
  };
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function handleMcp(payload: unknown): JsonObject {
  if (
    !isObject(payload) ||
    payload.jsonrpc !== '2.0' ||
    typeof payload.method !== 'string'
  ) {
    return errorPayload(ERROR_INVALID_PARAMS, 'invalid JSON-RPC 2.0 request');
  }
  const method = payload.method;
  const params = isObject(payload.params) ? payload.params : {};
  const meta = isObject(params._meta)
    ? params._meta
    : isObject(payload._meta)
      ? payload._meta
      : {};
  const asked = meta.protocolVersion;
  if (
    asked !== undefined &&
    asked !== null &&
    asked !== '' &&
    !MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(String(asked))
  ) {
    return errorPayload(
      ERROR_VERSION_UNSUPPORTED,
      `unsupported protocolVersion '${String(asked)}'; supported: ${MCP_SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`,
    );
  }
  if (method === 'server/discover' || method === 'initialize') {
    if (method === 'initialize') {
      return errorPayload(
        ERROR_METHOD_NOT_FOUND,
        'the initialize handshake was removed in 2026-07-28; call server/discover instead',
      );
    }
    return { result: discoverResult() };
  }
  if (method === 'tools/list') {
    return { result: toolsListResult() };
  }
  if (method === 'tools/call') {
    const name = params.name;
    if (typeof name !== 'string' || !name) {
      return errorPayload(ERROR_INVALID_PARAMS, 'tools/call requires params.name');
    }
    const rawArgs = params.arguments === undefined ? {} : params.arguments;
    if (!isObject(rawArgs)) {
      return errorPayload(ERROR_INVALID_PARAMS, 'tools/call params.arguments must be an object');
    }
    return { result: callTool(name, rawArgs) };
  }
  return errorPayload(ERROR_METHOD_NOT_FOUND, `method not found: ${method}`);
}
