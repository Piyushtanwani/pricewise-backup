import { Request, Response, NextFunction } from 'express';
import { livePriceCache } from '../utils/cache';

/**
 * Standard HTTP security headers without requiring external dependencies.
 */
export const securityHeaders = (_req: Request, res: Response, next: NextFunction): void => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
};

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

const MAX_LOCAL_RATE_LIMIT_ENTRIES = 10_000;

export const resolveClientIp = (req: Request): string => {
  // Rely exclusively on Express's trusted req.ip (governed by app.set('trust proxy', ...))
  // Never directly trust raw client-supplied X-Forwarded-For headers.
  const raw = req.ip || req.socket?.remoteAddress || '127.0.0.1';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
};

/**
 * Sliding-window rate limiter per trusted client IP.
 * Uses Redis INCR/EXPIRE when connected for distributed serverless safety,
 * with a bounded in-memory fallback for local development.
 */
export const createRateLimiter = (options: {
  windowMs: number;
  maxRequests: number;
  message?: string;
  prefix?: string;
}) => {
  const store = new Map<string, RateLimitRecord>();
  const {
    windowMs,
    maxRequests,
    message = 'Too many requests, please try again later.',
    prefix = 'rl',
  } = options;

  // Periodically clean up expired entries every 5 minutes
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, record] of store.entries()) {
      if (record.resetAt <= now) {
        store.delete(key);
      }
    }
  }, 5 * 60 * 1000);
  cleanupTimer.unref();

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const clientIp = resolveClientIp(req);
    const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
    const distributed = await livePriceCache.incrementRateLimit(
      `${prefix}:${clientIp}`,
      windowSec,
    );

    if (distributed !== null) {
      if (distributed.count > maxRequests) {
        const retryAfterSec = Math.max(1, distributed.ttlSeconds);
        res.setHeader('Retry-After', retryAfterSec);
        res.setHeader('X-RateLimit-Limit', maxRequests);
        res.setHeader('X-RateLimit-Remaining', 0);
        res.status(429).json({ message });
        return;
      }
      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, maxRequests - distributed.count));
      next();
      return;
    }

    const now = Date.now();
    const record = store.get(clientIp);

    if (!record || record.resetAt <= now) {
      if (store.size >= MAX_LOCAL_RATE_LIMIT_ENTRIES) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      store.set(clientIp, { count: 1, resetAt: now + windowMs });
      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', maxRequests - 1);
      next();
      return;
    }

    if (record.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
      res.setHeader('Retry-After', retryAfterSec);
      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', 0);
      res.status(429).json({ message });
      return;
    }

    record.count += 1;
    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, maxRequests - record.count));
    next();
  };
};

// Rate limiter for authentication attempts: 25 requests per 15 minutes
export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  prefix: 'rl:auth',
  message: 'Too many login or registration attempts. Please try again after 15 minutes.',
});

// Rate limiter for email alert requests: 10 requests per minute
export const emailAlertRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  prefix: 'rl:email',
  message: 'Too many price alert requests. Please slow down and try again shortly.',
});
