import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { HttpError } from '../utils/http';
import { env } from '../config/env';
import { livePriceCache } from '../utils/cache';

export interface PendingRegistration {
  name: string;
  email: string;
  passwordHash: string;
  otpHash: string;
  expiresAt: number;
  attempts: number;
  lastSentAt: number;
}

const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds

// Local fallback map for single-instance dev/test when Redis is not configured
const pendingRegistrations = new Map<string, PendingRegistration>();

const otpKey = (email: string) => `otp:${email}`;
const otpAttemptsKey = (email: string) => `otp:attempts:${email}`;

const assertDistributedStoreInProd = () => {
  if (env.nodeEnv === 'production' && env.redisUrl && !livePriceCache.isRedisReady()) {
    throw new HttpError(503, 'Verification service temporarily unavailable. Please try again shortly.');
  }
};

const getPendingRecord = async (email: string): Promise<PendingRegistration | undefined> => {
  const cached = await livePriceCache.get<PendingRegistration>(otpKey(email));
  if (cached) {
    pendingRegistrations.set(email, cached);
    return cached;
  }
  if (!livePriceCache.isRedisReady()) {
    return pendingRegistrations.get(email);
  }
  return undefined;
};

// Periodic cleanup of expired local records every 5 minutes
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [email, record] of pendingRegistrations.entries()) {
    if (record.expiresAt < now) {
      pendingRegistrations.delete(email);
    }
  }
}, 5 * 60 * 1000);
cleanupInterval.unref();

/**
 * Computes a secure HMAC-SHA256 hash of the OTP code
 */
export const hashOtp = (otp: string): string => {
  return crypto.createHmac('sha256', env.jwtSecret).update(otp).digest('hex');
};

/**
 * Generates a cryptographically secure 6-digit numeric OTP
 */
export const generateNumericOtp = (): string => {
  return crypto.randomInt(100000, 1000000).toString();
};

/**
 * Stores a pending registration and generates a new OTP
 */
export const createPendingRegistration = async (params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ otp: string; expiresAt: Date }> => {
  assertDistributedStoreInProd();

  const normalizedEmail = params.email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(params.password, 10);
  const otp = generateNumericOtp();
  const otpHash = hashOtp(otp);
  const now = Date.now();
  const ttlSeconds = Math.ceil(OTP_EXPIRY_MS / 1000);

  const newRecord: PendingRegistration = {
    name: params.name.trim(),
    email: normalizedEmail,
    passwordHash,
    otpHash,
    expiresAt: now + OTP_EXPIRY_MS,
    attempts: 0,
    lastSentAt: now,
  };
  pendingRegistrations.set(normalizedEmail, newRecord);
  await livePriceCache.set(otpKey(normalizedEmail), newRecord, ttlSeconds);
  await livePriceCache.del(otpAttemptsKey(normalizedEmail));

  return {
    otp,
    expiresAt: new Date(now + OTP_EXPIRY_MS),
  };
};

/**
 * Resends a registration OTP respecting the 60-second cooldown
 */
export const resendRegistrationOtp = async (email: string): Promise<{ otp: string; expiresAt: Date }> => {
  assertDistributedStoreInProd();

  const normalizedEmail = email.trim().toLowerCase();
  const existing = await getPendingRecord(normalizedEmail);

  if (!existing) {
    throw new HttpError(404, 'No pending registration found for this email. Please sign up again.');
  }

  const now = Date.now();
  const timeSinceLastSent = now - existing.lastSentAt;
  if (timeSinceLastSent < RESEND_COOLDOWN_MS) {
    const secondsRemaining = Math.ceil((RESEND_COOLDOWN_MS - timeSinceLastSent) / 1000);
    throw new HttpError(429, `Please wait ${secondsRemaining}s before requesting a new code.`);
  }

  const otp = generateNumericOtp();
  const ttlSeconds = Math.ceil(OTP_EXPIRY_MS / 1000);
  const updated: PendingRegistration = {
    ...existing,
    otpHash: hashOtp(otp),
    expiresAt: now + OTP_EXPIRY_MS,
    attempts: 0,
    lastSentAt: now,
  };

  pendingRegistrations.set(normalizedEmail, updated);
  await livePriceCache.set(otpKey(normalizedEmail), updated, ttlSeconds);
  await livePriceCache.del(otpAttemptsKey(normalizedEmail));

  return {
    otp,
    expiresAt: new Date(now + OTP_EXPIRY_MS),
  };
};

/**
 * Verifies the OTP code for a pending registration using atomic distributed counters
 * and single-use atomic consumption.
 */
export const verifyRegistrationOtp = async (
  email: string,
  submittedOtp: string,
): Promise<{ name: string; email: string; passwordHash: string }> => {
  assertDistributedStoreInProd();

  const normalizedEmail = email.trim().toLowerCase();
  const record = await getPendingRecord(normalizedEmail);

  if (!record) {
    throw new HttpError(400, 'No pending registration found or the verification code has expired. Please sign up again.');
  }

  const now = Date.now();
  if (record.expiresAt < now) {
    pendingRegistrations.delete(normalizedEmail);
    await livePriceCache.del(otpKey(normalizedEmail));
    await livePriceCache.del(otpAttemptsKey(normalizedEmail));
    throw new HttpError(400, 'Verification code has expired. Please request a new code.');
  }

  const currentAttempts = (await livePriceCache.get<number>(otpAttemptsKey(normalizedEmail))) ?? record.attempts ?? 0;
  if (currentAttempts >= MAX_ATTEMPTS) {
    pendingRegistrations.delete(normalizedEmail);
    await livePriceCache.del(otpKey(normalizedEmail));
    await livePriceCache.del(otpAttemptsKey(normalizedEmail));
    throw new HttpError(429, 'Too many invalid attempts. For your security, this code has been invalidated. Please register again.');
  }

  const cleanOtp = submittedOtp.trim().replace(/\s+/g, '');
  const submittedHash = hashOtp(cleanOtp);

  // Timing-safe comparison to prevent timing attacks
  const submittedBuffer = Buffer.from(submittedHash, 'hex');
  const storedBuffer = Buffer.from(record.otpHash, 'hex');
  const isMatch = submittedBuffer.length === storedBuffer.length && crypto.timingSafeEqual(submittedBuffer, storedBuffer);

  if (!isMatch) {
    const remainingTtlSeconds = Math.max(1, Math.ceil((record.expiresAt - now) / 1000));
    const nextAttempts = await livePriceCache.atomicIncrementCounter(
      otpAttemptsKey(normalizedEmail),
      remainingTtlSeconds,
    );
    record.attempts = nextAttempts;

    const remaining = MAX_ATTEMPTS - nextAttempts;
    if (remaining <= 0) {
      pendingRegistrations.delete(normalizedEmail);
      await livePriceCache.del(otpKey(normalizedEmail));
      await livePriceCache.del(otpAttemptsKey(normalizedEmail));
      throw new HttpError(400, 'Invalid verification code. Maximum attempts exceeded. Please register again.');
    }
    throw new HttpError(400, `Invalid verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`);
  }

  // Verification successful: atomically consume and clear single-use OTP
  pendingRegistrations.delete(normalizedEmail);
  const consumed = await livePriceCache.getAndDelete<PendingRegistration>(otpKey(normalizedEmail));
  await livePriceCache.del(otpAttemptsKey(normalizedEmail));

  if (!consumed) {
    throw new HttpError(400, 'Verification code has already been used or expired. Please sign up again.');
  }

  return {
    name: consumed.name,
    email: consumed.email,
    passwordHash: consumed.passwordHash,
  };
};

/**
 * For testing and inspection
 */
export const getPendingRegistration = (email: string): PendingRegistration | undefined => {
  return pendingRegistrations.get(email.trim().toLowerCase());
};

export const clearAllPendingRegistrations = async (): Promise<void> => {
  const keys = Array.from(pendingRegistrations.keys());
  pendingRegistrations.clear();
  for (const email of keys) {
    await livePriceCache.del(otpKey(email));
    await livePriceCache.del(otpAttemptsKey(email));
  }
};
