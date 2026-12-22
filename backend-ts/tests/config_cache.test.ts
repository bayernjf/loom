import { EventEmitter } from 'node:events';

import { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';

import {
  CONFIG_INVALIDATION_CHANNEL,
  ConfigInvalidationSubscriber,
  INVALIDATE_ALL,
  publishInvalidation,
  publishInvalidationBestEffort,
  type ConfigSubscriberClient,
} from '../src/core/config_broadcast.js';
import { ConfigCache, type ConfigCacheRow, type ConfigCacheSource } from '../src/core/config_cache.js';

function source(rows: ConfigCacheRow[]): ConfigCacheSource & { rows: ConfigCacheRow[] } {
  return {
    rows,
    async query() {
      return { rows: this.rows };
    },
  };
}

class FakeSubscriber extends EventEmitter implements ConfigSubscriberClient {
  subscribed: string[] = [];
  async subscribe(channel: string) {
    this.subscribed.push(channel);
  }
  async unsubscribe(_channel: string) {
    return 0;
  }
  disconnect() {}
}

describe('ConfigCache', () => {
  it('reloads snapshot and serves typed getters', async () => {
    const cache = new ConfigCache();
    await cache.reload(source([
      { key: 'a', value: 5, version: 2 },
      { key: 'b', value: true, version: 1 },
    ]));
    expect(cache.loaded).toBe(true);
    expect(cache.getInt('a', 0)).toBe(5);
    expect(cache.getBool('b', false)).toBe(true);
    expect(cache.getStr('missing', 'fallback')).toBe('fallback');
    expect(cache.versionOf('a')).toBe(2);
  });

  it('reloadKeys applies version gating, accepts newer versions, and removes missing keys', async () => {
    const cache = new ConfigCache();
    cache.apply({ a: 1, b: 2, c: 3 }, { a: 5, b: 2, c: 1 });
    const result = await cache.reloadKeys(
      source([
        { key: 'a', value: 99, version: 4 }, // stale -> skip
        { key: 'b', value: 20, version: 3 }, // newer -> accept
      ]),
      ['a', 'b', 'c'],
    );
    expect(result).toEqual({ accepted: 1, skipped: 1, removed: 1 });
    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBe(20);
    expect(cache.get('c')).toBeUndefined();
    expect(cache.versionOf('b')).toBe(3);
    expect(cache.versionOf('c')).toBeUndefined();
  });

  it('publishes invalidation and swallows best-effort errors', async () => {
    const publisher = { publish: vi.fn().mockResolvedValue(2) };
    expect(await publishInvalidation(publisher, 'some.key')).toBe(2);
    expect(publisher.publish).toHaveBeenCalledWith(CONFIG_INVALIDATION_CHANNEL, 'some.key');
    const failing = { publish: vi.fn().mockRejectedValue(new Error('redis down')) };
    const errors: unknown[] = [];
    await publishInvalidationBestEffort(failing, null, (error) => errors.push(error));
    expect(errors).toHaveLength(1);
  });
});

describe('ConfigInvalidationSubscriber', () => {
  it('reloads on key and full invalidation messages and supports TTL fallback', async () => {
    const cache = new ConfigCache();
    const src = source([{ key: 'a', value: 10, version: 2 }]);
    const client = new FakeSubscriber();
    let now = 1000;
    const subscriber = new ConfigInvalidationSubscriber(client, cache, src, {
      ttlMs: 100,
      timerIntervalMs: 60_000,
      now: () => now,
    });
    await subscriber.start();
    expect(client.subscribed).toEqual([CONFIG_INVALIDATION_CHANNEL]);

    client.emit('message', CONFIG_INVALIDATION_CHANNEL, 'a');
    await vi.waitFor(() => expect(subscriber.reloads).toBe(1));
    expect(cache.get('a')).toBe(10);

    now = 1200;
    expect(await subscriber.ttlCheck()).toBe(true);
    expect(subscriber.ttlReloads).toBe(1);

    src.rows = [{ key: 'a', value: 11, version: 3 }];
    client.emit('message', CONFIG_INVALIDATION_CHANNEL, INVALIDATE_ALL);
    await vi.waitFor(() => expect(subscriber.reloads).toBe(2));
    expect(cache.get('a')).toBe(11);
    expect(await subscriber.ttlCheck()).toBe(false);
    await subscriber.stop();
  });
});


describe('ConfigInvalidationSubscriber (real local Redis)', () => {
  it('receives invalidation published by another connection', async () => {
    const dsn = process.env.LOOM_REDIS_DSN ?? 'redis://localhost:8702/0';
    const pub = new Redis(dsn, { lazyConnect: true, maxRetriesPerRequest: 1 });
    const sub = new Redis(dsn, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await pub.connect();
    await sub.connect();
    const cache = new ConfigCache();
    const src = source([{ key: 'k', value: 1, version: 1 }]);
    const subscriber = new ConfigInvalidationSubscriber(sub, cache, src);
    try {
      await subscriber.start();
      await pub.publish(CONFIG_INVALIDATION_CHANNEL, 'k');
      await vi.waitFor(() => expect(cache.get('k')).toBe(1), { timeout: 2000 });
      expect(subscriber.reloads).toBe(1);
    } finally {
      await subscriber.stop();
      pub.disconnect();
      sub.disconnect();
    }
  });
});
