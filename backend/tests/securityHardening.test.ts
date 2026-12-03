import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { env, resolveJwtSecret } from '../src/config/env';
import { createOriginChecker } from '../src/app';
import { authenticateToken, signToken, verifyToken } from '../src/middlewares/auth';
import { createRateLimiter, resolveClientIp } from '../src/middlewares/security';
import {
  authenticateWithGoogle,
  verifyGoogleAccessToken,
  verifyGoogleIdToken,
} from '../src/services/googleAuthService';
import {
  clearAllPendingRegistrations,
  createPendingRegistration,
  verifyRegistrationOtp,
} from '../src/services/otpService';
import prisma from '../src/utils/prisma';
import type { Request, Response } from 'express';

// ---------------------------------------------------------------------------
// BUG-001: JWT Secret Validation & Verification
// ---------------------------------------------------------------------------
test('BUG-001: resolveJwtSecret rejects missing, empty, weak, and placeholder secrets in production', () => {
  assert.throws(() => resolveJwtSecret(undefined, 'production'), /explicitly configured/);
  assert.throws(() => resolveJwtSecret('   ', 'production'), /explicitly configured/);
  assert.throws(() => resolveJwtSecret('too-short-secret', 'production'), /at least 32 characters/);
  assert.throws(
    () => resolveJwtSecret('pricewise-dev-secret-key-32chars-min-length-12345', 'production'),
    /placeholder or default/,
  );

  const valid = 'a9f8c2d1e4b706358912abcdef4567890fedcba123456789';
  assert.equal(resolveJwtSecret(valid, 'production'), valid);
});

test('BUG-001: verifyToken rejects tokens signed with wrong secret or expired tokens', () => {
  const wrongToken = jwt.sign({ id: 'u1', email: 'u1@example.com' }, 'completely-different-secret-key-32-chars', {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  assert.throws(() => verifyToken(wrongToken));

  const expiredToken = jwt.sign({ id: 'u1', email: 'u1@example.com' }, env.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: -10,
  });
  assert.throws(() => verifyToken(expiredToken));
});

// ---------------------------------------------------------------------------
// BUG-002: Strict CORS Origin Validation
// ---------------------------------------------------------------------------
test('BUG-002: createOriginChecker enforces strict URL-parsed origin matching', () => {
  const prodChecker = createOriginChecker(['https://pricewise.example.com'], 'production');
  assert.equal(prodChecker('https://pricewise.example.com'), true);
  assert.equal(prodChecker('https://evil.vercel.app'), false);
  assert.equal(prodChecker('http://localhost:5173'), false);
  assert.equal(prodChecker('http://localhost.evil.com:5173'), false);
  assert.equal(prodChecker('javascript:alert(1)'), false);
  assert.equal(prodChecker('https://pricewise.example.com/path'), false);

  const devChecker = createOriginChecker(['https://pricewise.example.com'], 'development');
  assert.equal(devChecker('http://localhost:5173'), true);
  assert.equal(devChecker('http://127.0.0.1:3000'), true);
  assert.equal(devChecker('http://localhost.evil.com:5173'), false);
  assert.equal(devChecker('https://random-preview.vercel.app'), false);
});

// ---------------------------------------------------------------------------
// BUG-003: Google OAuth Verification & Banned User Enforcement
// ---------------------------------------------------------------------------
test('BUG-003: verifyGoogleIdToken and verifyGoogleAccessToken reject invalid, wrong-aud, and unverified claims', async (t) => {
  const origFetch = globalThis.fetch;
  const origClientId = env.google.clientId;
  env.google.clientId = 'expected-google-client-id.apps.googleusercontent.com';

  t.after(() => {
    globalThis.fetch = origFetch;
    env.google.clientId = origClientId;
  });

  // Wrong audience
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        email: 'user@example.com',
        email_verified: 'true',
        sub: 'google-sub-1',
        aud: 'attacker-client-id',
        iss: 'https://accounts.google.com',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      { status: 200 },
    )) as any;

  await assert.rejects(() => verifyGoogleIdToken('fake-id-token'), /audience/);

  // Unverified email
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        email: 'user@example.com',
        email_verified: false,
        sub: 'google-sub-1',
        aud: env.google.clientId,
      }),
      { status: 200 },
    )) as any;

  await assert.rejects(() => verifyGoogleAccessToken('fake-access-token'), /not verified/);

  // Valid access token flow (tokeninfo + userinfo)
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('tokeninfo')) {
      return new Response(
        JSON.stringify({
          email: 'verified@example.com',
          email_verified: 'true',
          sub: 'sub-123',
          aud: env.google.clientId,
          expires_in: 3600,
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        email: 'verified@example.com',
        email_verified: true,
        sub: 'sub-123',
        name: 'Verified User',
      }),
      { status: 200 },
    );
  }) as any;

  const verified = await verifyGoogleAccessToken('valid-access-token');
  assert.equal(verified.email, 'verified@example.com');
  assert.equal(verified.googleId, 'sub-123');
});

test('BUG-003: banned users are rejected during Google auth and existing JWT middleware checks', async (t) => {
  const origFetch = globalThis.fetch;
  const origFindUnique = prisma.user.findUnique;
  const origClientId = env.google.clientId;
  env.google.clientId = 'expected-client-id';

  t.after(() => {
    globalThis.fetch = origFetch;
    prisma.user.findUnique = origFindUnique;
    env.google.clientId = origClientId;
  });

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        email: 'banned@example.com',
        email_verified: 'true',
        sub: 'sub-banned',
        aud: env.google.clientId,
        iss: 'https://accounts.google.com',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      { status: 200 },
    )) as any;

  prisma.user.findUnique = (async () => ({
    id: 'usr-banned',
    email: 'banned@example.com',
    name: 'Banned',
    password: 'hash',
    role: 'USER',
    isBanned: true,
  })) as any;

  await assert.rejects(() => authenticateWithGoogle({ credential: 'valid-token' }), /suspended/);

  // Existing JWT for newly banned user must be rejected by authenticateToken with 403
  const token = signToken({ id: 'usr-banned', email: 'banned@example.com', role: 'ADMIN' });
  let statusCode = 0;
  const mockReq: Partial<Request> = { headers: { authorization: `Bearer ${token}` } };
  const mockRes: Partial<Response> = {
    status: (s: number) => {
      statusCode = s;
      return mockRes as Response;
    },
    json: () => mockRes as Response,
  };
  let nextCalled = false;
  await authenticateToken(mockReq as Request, mockRes as Response, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(statusCode, 403);
});

// ---------------------------------------------------------------------------
// BUG-008: OTP Attempt Counter & Single-Use Consumption
// ---------------------------------------------------------------------------
test('BUG-008: OTP verification enforces concurrent attempt limits and single-use consumption', async (t) => {
  await clearAllPendingRegistrations();
  t.after(async () => {
    await clearAllPendingRegistrations();
  });

  const email = 'otp-security@example.com';
  const { otp } = await createPendingRegistration({
    name: 'OTP User',
    email,
    password: 'StrongPassword123!',
  });

  // Concurrent wrong attempts should all be counted accurately
  const wrongResults = await Promise.allSettled([
    verifyRegistrationOtp(email, '000001'),
    verifyRegistrationOtp(email, '000002'),
    verifyRegistrationOtp(email, '000003'),
  ]);
  assert.equal(wrongResults.filter((r) => r.status === 'rejected').length, 3);

  // Successful verification consumes OTP once
  const verified = await verifyRegistrationOtp(email, otp);
  assert.equal(verified.email, email);

  // Replay of consumed OTP must fail
  await assert.rejects(() => verifyRegistrationOtp(email, otp), /No pending registration|expired/);
});

// ---------------------------------------------------------------------------
// BUG-009: Rate Limiter Header Spoofing Prevention
// ---------------------------------------------------------------------------
test('BUG-009: resolveClientIp ignores untrusted X-Forwarded-For and enforces 429', async () => {
  const reqSpoofed = {
    ip: '203.0.113.10',
    headers: { 'x-forwarded-for': '198.51.100.99' },
    socket: { remoteAddress: '203.0.113.10' },
  } as unknown as Request;

  assert.equal(resolveClientIp(reqSpoofed), '203.0.113.10');

  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, prefix: 'test-rl' });
  const runLimit = async (forwardedFor: string) => {
    let status = 200;
    let nextCalled = false;
    const req = {
      ip: '203.0.113.10',
      headers: { 'x-forwarded-for': forwardedFor },
      socket: { remoteAddress: '203.0.113.10' },
    } as unknown as Request;
    const res = {
      setHeader: () => res,
      status: (s: number) => {
        status = s;
        return res;
      },
      json: () => res,
    } as unknown as Response;
    await limiter(req, res, () => {
      nextCalled = true;
    });
    return { status, nextCalled };
  };

  assert.equal((await runLimit('1.1.1.1')).nextCalled, true);
  assert.equal((await runLimit('2.2.2.2')).nextCalled, true);
  const blocked = await runLimit('3.3.3.3');
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.status, 429);
});
