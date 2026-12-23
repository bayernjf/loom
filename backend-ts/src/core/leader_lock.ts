export const SWEEP_LOCK = 'loom:lock:sla-sweep';
export const RESTOCK_LOCK = 'loom:lock:restock-worker';
export const DEFAULT_LOCK_TTL_SECONDS = 60;

export interface LockRedisLike {
  set(key: string, value: string, px: 'PX', ttlMs: number, nx: 'NX'): Promise<'OK' | null>;
  incr(key: string): Promise<number>;
  eval(script: string, numKeys: number, key: string, ...args: string[]): Promise<unknown>;
}

const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

export class LockUnavailable extends Error {}
export class LockBackendError extends Error {}
export class LockLost extends Error {}

export interface LeaderLease {
  ownerToken: string | null;
  fence: number | null;
  lost: boolean;
  release(): Promise<void>;
  raiseIfLost(): void;
}

export async function acquireLeaderLease(
  redis: LockRedisLike | null | undefined,
  name: string,
  ttlSeconds: number = DEFAULT_LOCK_TTL_SECONDS,
): Promise<LeaderLease> {
  if (!redis) throw new LockBackendError('distributed lock backend unavailable');
  const ownerToken = Array.from({ length: 32 }, () =>
    Math.floor(Math.random() * 16).toString(16),
  ).join('');
  const ttlMs = Math.max(1, Math.floor(ttlSeconds * 1000));
  let acquired: string | null;
  try {
    acquired = await redis.set(name, ownerToken, 'PX', ttlMs, 'NX');
  } catch (error) {
    throw new LockBackendError(`cannot acquire lock ${name}: ${String(error)}`);
  }
  if (acquired !== 'OK') throw new LockUnavailable(name);
  let fence: number;
  try {
    fence = await redis.incr(`loom:fence:${name}`);
  } catch (error) {
    await redis.eval(RELEASE_LUA, 1, name, ownerToken).catch(() => undefined);
    throw new LockBackendError(`cannot allocate fence token ${name}: ${String(error)}`);
  }
  const lease: LeaderLease = {
    ownerToken,
    fence,
    lost: false,
    async release() {
      await redis.eval(RELEASE_LUA, 1, name, ownerToken).catch(() => undefined);
    },
    raiseIfLost() {
      if (lease.lost) throw new LockLost(name);
    },
  };
  const renew = setInterval(() => {
    void redis
      .eval(RENEW_LUA, 1, name, ownerToken, String(ttlMs))
      .then((renewed) => {
        if (!renewed) lease.lost = true;
      })
      .catch(() => {
        lease.lost = true;
      });
  }, Math.max(200, ttlMs / 3));
  renew.unref?.();
  const originalRelease = lease.release;
  lease.release = async () => {
    clearInterval(renew);
    await originalRelease();
  };
  return lease;
}
