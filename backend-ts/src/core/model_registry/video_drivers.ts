export class VideoDriverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoDriverError';
  }
}

export interface VideoSubmission {
  video_id: string;
  task_id: string | null;
  raw: Record<string, unknown>;
}

export interface VideoPollResult {
  done: boolean;
  succeeded: boolean;
  url: string | null;
  vendor_status: string;
  error: string | null;
  raw: Record<string, unknown>;
}

type FetchLike = typeof fetch;

function snippet(status: number, text: string): string {
  return `${status}: ${text.slice(0, 400)}`;
}

function baseUrl(provider: string, provided: string | null | undefined): string {
  const base = (provided || process.env[`LOOM_LLM_BASE_URL_${provider.toUpperCase()}`] || '').trim().replace(/\/+$/, '');
  if (!base) throw new VideoDriverError(`video provider base_url missing: set LOOM_LLM_BASE_URL_${provider.toUpperCase()}`);
  return base;
}

function originOf(base: string): string {
  const parsed = new URL(base);
  return parsed.origin;
}

function timeoutMs(): number {
  const value = Number(process.env.LOOM_LLM_HTTP_TIMEOUT_SECONDS ?? '60');
  return Number.isFinite(value) && value > 0 ? value * 1000 : 60_000;
}

async function readJsonObject(response: Response, where: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new VideoDriverError(`${where} returned a non-object body: ${text.slice(0, 400)}`);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new VideoDriverError(`${where} returned a non-object body: ${text.slice(0, 400)}`);
  }
  return body as Record<string, unknown>;
}

export async function submitVideoTask(options: {
  provider: string;
  model_code: string;
  api_key: string;
  prompt: string;
  mode: string;
  seconds: number;
  size: string;
  aspect_ratio: string;
  base_url?: string | null;
  fetchImpl?: FetchLike;
}): Promise<VideoSubmission> {
  const base = baseUrl(options.provider, options.base_url);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const payload = {
    model: options.model_code,
    prompt: options.prompt,
    mode: options.mode,
    seconds: String(options.seconds),
    size: options.size,
    aspect_ratio: options.aspect_ratio,
    n: 1,
  };
  let response: Response;
  try {
    response = await fetchImpl(`${base}/videos`, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.api_key}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs()),
    });
  } catch (error) {
    throw new VideoDriverError(`video submit transport failure: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Math.floor(response.status / 100) !== 2) {
    throw new VideoDriverError(`video submit rejected: ${snippet(response.status, await response.text())}`);
  }
  const data = await readJsonObject(response, 'video submit');
  const videoId = data.video_id;
  if (typeof videoId !== 'string' || !videoId) {
    throw new VideoDriverError(`video submit response has no usable video_id: ${JSON.stringify(data).slice(0, 400)}`);
  }
  const taskId = data.task_id || data.id;
  return { video_id: videoId, task_id: typeof taskId === 'string' ? taskId : null, raw: data };
}

export async function pollVideoTask(options: {
  provider: string;
  model_code: string;
  api_key: string;
  video_id: string;
  base_url?: string | null;
  fetchImpl?: FetchLike;
}): Promise<VideoPollResult> {
  const base = baseUrl(options.provider, options.base_url);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const url = new URL('/agnesapi', originOf(base));
  url.searchParams.set('video_id', options.video_id);
  url.searchParams.set('model_name', options.model_code);
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { authorization: `Bearer ${options.api_key}` },
      signal: AbortSignal.timeout(timeoutMs()),
    });
  } catch (error) {
    throw new VideoDriverError(`video poll transport failure: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Math.floor(response.status / 100) !== 2) {
    throw new VideoDriverError(`video poll rejected: ${snippet(response.status, await response.text())}`);
  }
  const data = await readJsonObject(response, 'video poll');
  const status = String(data.status ?? '');
  const lowered = status.toLowerCase();
  if (lowered === 'completed' || lowered === 'succeeded') {
    const urlValue = data.url;
    if (typeof urlValue !== 'string' || !urlValue) {
      throw new VideoDriverError(`video task completed without a url: ${JSON.stringify(data).slice(0, 400)}`);
    }
    return { done: true, succeeded: true, url: urlValue, vendor_status: status, error: null, raw: data };
  }
  if (lowered === 'failed' || lowered === 'error') {
    const reason = data.error || data.message || status || 'vendor reported failure';
    return { done: true, succeeded: false, url: null, vendor_status: status, error: String(reason).slice(0, 1000), raw: data };
  }
  return { done: false, succeeded: false, url: null, vendor_status: status, error: null, raw: data };
}
