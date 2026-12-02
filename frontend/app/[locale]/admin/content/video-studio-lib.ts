import type { WhitelistMaterialResult } from "./actions";

// Q324：video-studio 四屏的静态取值域与只读分段派生，全部无 React 依赖。
export const MATERIAL_LAYERS = [
  "product",
  "platform",
  "strategy",
  "structure",
  "expression",
  "compliance",
] as const;

// Q354：真视频生成任务的取值域＝官方接入文档（Q353 取证）＋后端
// app/content/video_studio/models.py 的 VIDEO_MODES/VIDEO_SIZES/VIDEO_ASPECT_RATIOS
// 同源；越界后端当场 422，界面不静默改值。
export const VIDEO_MODES = ["text", "keyframe", "reference"] as const;
export const VIDEO_SIZES = ["720P", "1080P", "1K", "2K"] as const;
export const VIDEO_ASPECT_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export const VIDEO_SECONDS_MIN = 4;
export const VIDEO_SECONDS_MAX = 12;

// 状态文案键必须先证实存在再取：后端若新增一个态，t(`taskStatusName.新态`) 会在浏览器
// 控制台抛 MISSING_MESSAGE 而 tsc／SSR 全绿（Q344 那一族），所以未知状态原样显示。
export const VIDEO_TASK_STATUS_KEYS = new Set([
  "pending_approval",
  "submitted",
  "completed",
  "failed",
  "timed_out",
  "rejected",
]);

export function layerCount(layer: Record<string, unknown> | undefined): number {
  if (!layer) return 0;
  return Object.keys(layer).length;
}

// Q328（D1 甲）：递归收集 payload 叶子字符串，按句读标点切分为只读分段。
// 分段仅用于浏览（无时长/镜头/转场等编目字段），不臆造键名。
function leafStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.trim()) out.push(value.trim());
  } else if (Array.isArray(value)) {
    for (const child of value) leafStrings(child, out);
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) {
      leafStrings(child, out);
    }
  }
}

function splitSegments(text: string): string[] {
  return text
    .split(/[。！？；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function scriptSegments(
  pack: Extract<WhitelistMaterialResult, { ok: true }>["pack"],
): string[] {
  const raw: string[] = [];
  const structure = pack.layers.structure?.payload;
  const expression = pack.layers.expression?.payload;
  if (structure) leafStrings(structure, raw);
  if (expression) leafStrings(expression, raw);
  const out: string[] = [];
  for (const text of raw) out.push(...splitSegments(text));
  return out;
}
