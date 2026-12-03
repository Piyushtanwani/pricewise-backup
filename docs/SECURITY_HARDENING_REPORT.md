# PriceWise — Security Hardening Report

**Branch:** `integration/all-21-bugs`  
**Date:** 2026-12-03  

## 1. Authentication & JWT Security (`BUG-001`, `BUG-003`, `BUG-004`, `BUG-016`)
- **Fail-Fast Secret Validation:** Removed the hardcoded production JWT secret fallback in `backend/src/config/env.ts`. Production startup now throws immediately if `JWT_SECRET` is missing, shorter than 32 characters, or matches a known weak/placeholder value. Development/test generates an ephemeral CSPRNG secret when unset.
- **Strict JWT Algorithm:** `signToken` and `verifyToken` explicitly enforce `HS256`.
- **Banned-User & Role Enforcement:** `authenticateToken` now checks `prisma.user.findUnique` on every protected request, rejecting deleted accounts (`401`) and suspended accounts (`403`) even if they hold an unexpired JWT, and refreshing `req.user.role` from trusted DB state.
- **Google OAuth Verification:** `verifyGoogleIdToken` validates `iss`, `exp`, `aud`/`azp`, `sub`, and `email_verified`. `verifyGoogleAccessToken` now validates the access token via Google `tokeninfo` (checking `aud`/`azp`, `expires_in`, `email_verified`, and `sub`) before reading `userinfo`.
- **OAuth Password Setup:** Replaced broken `startsWith('GOOGLE_SSO_')` bcrypt check with explicit `User.hasPassword` and `User.googleId` schema fields.
- **Frontend Auth Lifecycle:** `AuthContext.tsx` no longer submits Supabase access tokens as Google provider tokens, terminates the Supabase session via `supabase.auth.signOut()` on logout, and guards against in-flight `refreshUser()` races.

## 2. CORS, Rate Limiting & Proxy Trust (`BUG-002`, `BUG-009`)
- **Strict CORS:** Replaced `.endsWith('.vercel.app')` and `.includes('localhost')` with URL-parsed exact normalized origin matching (`createOriginChecker` in `backend/src/app.ts`). Production never trusts `localhost` implicitly.
- **ML Service CORS & Auth (`BUG-019`):** Removed wildcard `allow_origins=["*"]` with `allow_credentials=True` in `ml-service/main.py` and protected `POST /forecast/invalidate` with `x-internal-key` verified via `hmac.compare_digest`.
- **Rate Limiter Proxy Trust:** Configured Express `trust proxy` via `env.trustProxy` and updated `resolveClientIp` to use `req.ip` rather than raw spoofable `X-Forwarded-For` headers, backed by Redis `INCR`/`EXPIRE` when connected.

## 3. OTP, Email Relay & URL Safety (`BUG-005`, `BUG-006`, `BUG-008`, `BUG-014`)
- **Atomic OTP Verification:** `otpService.ts` uses atomic Redis Lua counters (`atomicIncrementCounter`) preserving original TTL and atomic single-use consumption (`getAndDelete`), failing closed (`503`) in production if Redis is configured but unavailable.
- **Email Relay Prevention:** `setPriceNotification`, `testPriceAlertEmail`, and `testBackInStockEmail` reject mismatched recipient overrides (`403`) and send strictly to the authenticated user's DB email, reporting `emailSent: false` honestly on SMTP failure.
- **Strict URL Sanitization & SSRF:** `sanitizeRetailerUrl` rejects non-HTTP/HTTPS schemes (`javascript:`, `data:`, `file:`), embedded credentials, and malformed URLs (returning `''` instead of raw input). Added `isSafeServerFetchUrl` to block loopback/private IP ranges.
