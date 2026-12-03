import { Redis } from "@upstash/redis";
import crypto from "crypto";
import { getUpstashRedisConfig } from "@/lib/env";

interface MemoryLockEntry {
  token: string;
  expiresAt: number;
}

interface MemoryCacheEntry {
  value: string;
  expiresAt: number;
}

const globalForRedis = globalThis as unknown as {
  upstashRedis?: Redis | null;
  memoryLocks?: Map<string, MemoryLockEntry>;
  memoryCache?: Map<string, MemoryCacheEntry>;
};

function getMemoryLocks() {
  if (!globalForRedis.memoryLocks) {
    globalForRedis.memoryLocks = new Map();
  }
  return globalForRedis.memoryLocks;
}

function getMemoryCache() {
  if (!globalForRedis.memoryCache) {
    globalForRedis.memoryCache = new Map();
  }
  return globalForRedis.memoryCache;
}

function getUpstashClient(): Redis | null {
  if (globalForRedis.upstashRedis !== undefined) {
    return globalForRedis.upstashRedis;
  }

  const cfg = getUpstashRedisConfig();
  if (cfg.configured && cfg.url && cfg.token) {
    globalForRedis.upstashRedis = new Redis({ url: cfg.url, token: cfg.token });
  } else {
    globalForRedis.upstashRedis = null;
  }

  return globalForRedis.upstashRedis;
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLock(
  key: string,
  token: string,
  ttlMs: number
): Promise<boolean> {
  const redis = getUpstashClient();
  if (redis) {
    try {
      const result = await redis.set(key, token, { nx: true, px: ttlMs });
      return result === "OK";
    } catch {
      // Val terug op in-memory lock als Redis tijdelijk onbereikbaar is
    }
  }

  const locks = getMemoryLocks();
  const now = Date.now();
  const existing = locks.get(key);
  if (existing && existing.expiresAt > now) {
    return false;
  }
  locks.set(key, { token, expiresAt: now + ttlMs });
  return true;
}

async function releaseLock(key: string, token: string): Promise<void> {
  const redis = getUpstashClient();
  if (redis) {
    try {
      await redis.eval(RELEASE_LOCK_LUA, [key], [token]);
      return;
    } catch {
      // Fallback
    }
  }

  const locks = getMemoryLocks();
  const existing = locks.get(key);
  if (existing?.token === token) {
    locks.delete(key);
  }
}

/**
 * Distributed lock op `lock:kadaster:${kadastraleAanduiding}` zodat gelijktijdige
 * requests voor hetzelfde perceel nooit leiden tot dubbele betaalde Kadaster-calls.
 */
export async function withKadasterLock<T>(
  kadastraleAanduiding: string,
  task: () => Promise<T>,
  options?: { ttlMs?: number; maxWaitMs?: number }
): Promise<T> {
  const key = `lock:kadaster:${kadastraleAanduiding}`;
  const ttlMs = options?.ttlMs ?? 15_000;
  const maxWaitMs = options?.maxWaitMs ?? 10_000;
  const token = crypto.randomUUID();
  const deadline = Date.now() + maxWaitMs;

  let acquired = false;
  let attempt = 0;

  while (Date.now() < deadline) {
    acquired = await acquireLock(key, token, ttlMs);
    if (acquired) break;
    attempt++;
    await sleep(Math.min(50 * attempt, 250));
  }

  if (!acquired) {
    throw new Error(
      `Time-out bij wachten op lock voor perceel ${kadastraleAanduiding}`
    );
  }

  try {
    return await task();
  } finally {
    await releaseLock(key, token);
  }
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  const redis = getUpstashClient();
  if (redis) {
    try {
      const value = await redis.get<T>(key);
      if (value !== null && value !== undefined) return value;
    } catch {
      // Fallback
    }
  }

  const cache = getMemoryCache();
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return JSON.parse(entry.value) as T;
}

export async function setCachedJson<T>(
  key: string,
  value: T,
  ttlSeconds: number
): Promise<void> {
  const redis = getUpstashClient();
  if (redis) {
    try {
      await redis.set(key, value, { ex: ttlSeconds });
      return;
    } catch {
      // Fallback
    }
  }

  const cache = getMemoryCache();
  cache.set(key, {
    value: JSON.stringify(value),
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}
