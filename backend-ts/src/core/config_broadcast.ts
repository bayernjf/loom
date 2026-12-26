import { ConfigCache, type ConfigCacheSource } from './config_cache.js';

export const CONFIG_INVALIDATION_CHANNEL = 'loom:config:invalidate';
export const INVALIDATE_ALL = '*';

export interface ConfigPublisher {
  publish(channel: string, message: string): Promise<number>;
}

export interface ConfigSubscriberClient {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  off?(event: 'message', listener: (channel: string, message: string) => void): unknown;
  disconnect?(): void;
}

export async function publishInvalidation(
  client: ConfigPublisher,
  key?: string | null,
): Promise<number> {
  return client.publish(CONFIG_INVALIDATION_CHANNEL, key || INVALIDATE_ALL);
}

export async function publishInvalidationBestEffort(
  client: ConfigPublisher | null | undefined,
  key?: string | null,
  onError?: (error: unknown) => void,
): Promise<void> {
  if (!client) return;
  try {
    await publishInvalidation(client, key);
  } catch (error) {
    onError?.(error);
  }
}

export interface SubscriberOptions {
  ttlMs?: number;
  timerIntervalMs?: number;
  onError?: (error: unknown) => void;
  now?: () => number;
}

/**
 * Mirrors Python ConfigBroadcastSubscriber: listens for key or '*' invalidations,
 * reloads the local snapshot, and runs a TTL safety-net full reload.
 */
export class ConfigInvalidationSubscriber {
  private listening = false;
  private timer: NodeJS.Timeout | null = null;
  private lastReloadAt: number | null;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timerIntervalMs: number;
  reloads = 0;
  ttlReloads = 0;

  constructor(
    private readonly client: ConfigSubscriberClient,
    private readonly cache: ConfigCache,
    private readonly source: ConfigCacheSource,
    private readonly options: SubscriberOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 300_000;
    this.timerIntervalMs = options.timerIntervalMs ?? Math.min(this.ttlMs, 30_000);
    this.lastReloadAt = cache.loadedAt;
  }

  private readonly handleMessage = (channel: string, message: string): void => {
    if (channel !== CONFIG_INVALIDATION_CHANNEL) return;
    void this.handleInvalidation(message).catch((error) => this.options.onError?.(error));
  };

  async handleInvalidation(message: string): Promise<void> {
    if (message === INVALIDATE_ALL || message === '') {
      await this.cache.reload(this.source);
    } else {
      await this.cache.reloadKeys(this.source, [message]);
    }
    this.lastReloadAt = this.now();
    this.reloads += 1;
  }

  async start(): Promise<void> {
    if (this.listening) return;
    await this.client.subscribe(CONFIG_INVALIDATION_CHANNEL);
    this.client.on('message', this.handleMessage);
    this.listening = true;
    this.timer = setInterval(() => {
      void this.ttlCheck().catch((error) => this.options.onError?.(error));
    }, this.timerIntervalMs);
    this.timer.unref?.();
  }

  async ttlCheck(): Promise<boolean> {
    if (this.lastReloadAt === null) return false;
    if (this.now() - this.lastReloadAt < this.ttlMs) return false;
    await this.cache.reload(this.source);
    this.lastReloadAt = this.now();
    this.ttlReloads += 1;
    return true;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.listening) {
      this.client.off?.('message', this.handleMessage);
      try {
        await this.client.unsubscribe(CONFIG_INVALIDATION_CHANNEL);
      } catch (error) {
        this.options.onError?.(error);
      }
      this.listening = false;
    }
  }
}
