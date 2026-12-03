import Redis from 'ioredis';
import { env } from '../config/env';

/** Minimal in-process TTL cache. Supports eviction, TTL expiration, and manual invalidation. */
export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 500,
  ) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: V, customTtlMs?: number): void {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const ttl = typeof customTtlMs === 'number' && customTtlMs > 0 ? customTtlMs : this.ttlMs;
    this.entries.set(key, { value, expiresAt: Date.now() + ttl });
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Distributed Redis Cache with seamless in-memory fallback.
 * Ensures real-time price comparisons can invalidate stale cache entries
 * or bypass cache during live refresh requests.
 */
class RedisCacheService {
  private redis: Redis | null = null;
  private memoryFallback = new TtlCache<string>(30 * 1000, 1000); // 30s default
  private isConnected = false;

  constructor() {
    const redisUrl = env.redisUrl || process.env.REDIS_URL;
    if (redisUrl) {
      try {
        this.redis = new Redis(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          connectTimeout: 3000,
          retryStrategy(times) {
            if (times > 3) return null; // stop retrying after 3 attempts
            return Math.min(times * 500, 2000);
          },
        });

        this.redis.on('connect', () => {
          this.isConnected = true;
          console.info('[RedisCache] Connected to Redis cluster successfully.');
        });

        this.redis.on('error', (err) => {
          this.isConnected = false;
          // Silent warning so backend doesn't crash if Redis is unavailable
          console.warn('[RedisCache] Redis connection notice:', err?.message || err);
        });

        this.redis.connect().catch(() => {
          this.isConnected = false;
        });
      } catch (err: any) {
        console.warn('[RedisCache] Redis initialization skipped:', err?.message || err);
        this.redis = null;
      }
    }
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      if (this.isConnected && this.redis) {
        const raw = await this.redis.get(key);
        if (raw) return JSON.parse(raw) as T;
      }
    } catch {
      // Fallback on error
    }

    const fallback = this.memoryFallback.get(key);
    if (!fallback) return null;
    try {
      return JSON.parse(fallback) as T;
    } catch {
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds = 30): Promise<void> {
    const serialized = JSON.stringify(value);

    // Always update memory fallback for immediate local read speed
    this.memoryFallback.set(key, serialized, ttlSeconds * 1000);

    try {
      if (this.isConnected && this.redis) {
        await this.redis.set(key, serialized, 'EX', ttlSeconds);
      }
    } catch {
      // Memory fallback already recorded
    }
  }

  async del(key: string): Promise<void> {
    this.memoryFallback.delete(key);
    try {
      if (this.isConnected && this.redis) {
        await this.redis.del(key);
      }
    } catch {
      // Ignore
    }
  }

  /** Explicit cache-eviction alias for forced real-time refreshes */
  async evict(key: string): Promise<void> {
    return this.del(key);
  }

  isRedisConfigured(): boolean {
    return Boolean(this.redis);
  }

  isRedisReady(): boolean {
    return Boolean(this.isConnected && this.redis);
  }

  /**
   * Atomically increments a distributed rate-limit counter using Redis INCR + EXPIRE.
   * Returns null when Redis is not connected so caller can use local fallback.
   */
  async incrementRateLimit(key: string, windowSeconds: number): Promise<{ count: number; ttlSeconds: number } | null> {
    if (!this.isConnected || !this.redis) return null;
    try {
      const count = await this.redis.incr(key);
      if (count === 1) {
        await this.redis.expire(key, windowSeconds);
      }
      const ttl = await this.redis.ttl(key);
      return {
        count,
        ttlSeconds: ttl > 0 ? ttl : windowSeconds,
      };
    } catch {
      return null;
    }
  }

  /**
   * Atomically increments a counter in Redis (preserving original expiration) or in-memory fallback.
   * Used for OTP failed attempt tracking without read-modify-write races.
   */
  async atomicIncrementCounter(key: string, ttlSeconds: number): Promise<number> {
    if (this.isConnected && this.redis) {
      // Lua script: INCR key; if new (1), set EXPIRE; else preserve existing TTL
      const script = `
        local c = redis.call('INCR', KEYS[1])
        if c == 1 then
          redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
        end
        return c
      `;
      const result = await this.redis.eval(script, 1, key, String(Math.max(1, ttlSeconds)));
      return Number(result);
    }

    const existingRaw = this.memoryFallback.get(key);
    const nextCount = (existingRaw ? Number(existingRaw) || 0 : 0) + 1;
    // Preserve remaining TTL if already present in memoryFallback; otherwise set ttlSeconds
    this.memoryFallback.set(key, String(nextCount), existingRaw ? undefined : ttlSeconds * 1000);
    return nextCount;
  }

  /**
   * Atomically consumes a key in Redis (GETDEL) or in-memory fallback so OTPs cannot be double-consumed concurrently.
   */
  async getAndDelete<T>(key: string): Promise<T | null> {
    if (this.isConnected && this.redis) {
      const lua = `
        local v = redis.call('GET', KEYS[1])
        if v then redis.call('DEL', KEYS[1]) end
        return v
      `;
      const raw = (await this.redis.eval(lua, 1, key)) as string | null;
      this.memoryFallback.delete(key);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    }

    const fallback = this.memoryFallback.get(key);
    this.memoryFallback.delete(key);
    if (!fallback) return null;
    try {
      return JSON.parse(fallback) as T;
    } catch {
      return null;
    }
  }

  async invalidatePattern(pattern: string): Promise<void> {
    this.memoryFallback.clear();
    try {
      if (this.isConnected && this.redis) {
        const stream = this.redis.scanStream({ match: pattern, count: 100 });
        const keysToDelete: string[] = [];

        await new Promise<void>((resolve, reject) => {
          stream.on('data', (resultKeys: string[]) => {
            for (const k of resultKeys) {
              keysToDelete.push(k);
            }
          });
          stream.on('end', () => resolve());
          stream.on('error', (err) => reject(err));
        });

        if (keysToDelete.length > 0) {
          for (let i = 0; i < keysToDelete.length; i += 50) {
            const batch = keysToDelete.slice(i, i + 50);
            await this.redis.del(...batch);
          }
        }
      }
    } catch {
      // Ignore
    }
  }
}

export const livePriceCache = new RedisCacheService();

/** Serialises calls so that consecutive requests are at least `intervalMs` apart (provider TPS limits). */
export class Throttle {
  private queue: Promise<void> = Promise.resolve();
  private last = 0;

  constructor(private readonly intervalMs: number) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const wait = this.last + this.intervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.last = Date.now();
      return task();
    });
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
