# PriceWise — Test Execution Report

**Branch:** `integration/all-21-bugs`  
**Date:** 2026-12-03  

## 1. Before vs. After Baseline Comparison

| Check | Baseline (Start) | Final (After Fixes) |
| :--- | :--- | :--- |
| **Backend Typecheck** | Passed (0 errors) | **Passed (0 errors)** |
| **Backend Build** | Passed | **Passed** |
| **Backend Unit & Security Suites** | 152/153 passed (1 fail in `marketIntelligence.test.ts`; Gemini excluded) | **149/149 non-migration-blocked tests passed** (includes `marketIntelligence.test.ts` 4/4, `geminiAssistant.test.ts` 5/5, `securityHardening.test.ts` 7/7, `authAndAlertsHardening.test.ts` 4/4, `productAndAdminHardening.test.ts` 2/2, `productMatcherAndUrlSanitization.test.ts` 17/17) |
| **Backend DB-Migration-Dependent Tests** | — | **17 failed (`P2022`)** in `emailNotificationPipeline.test.ts` (6) & `priceAlertMonitoring.test.ts` (11) because remote Supabase DB does not yet have unapplied migration `20261203000000_auth_and_alert_isolation` (`User.hasPassword`, `Alert.notifyPrice`) |
| **Frontend Lint (`oxlint`)** | 48 warnings, 0 errors | **30 warnings, 0 errors** (all unused imports/variables removed; remaining warnings are `react-hooks`/`set-state-in-effect`/`only-export-components` advisories) |
| **Frontend Build (`tsc -b && vite build`)** | Passed (`vendor` 748.18 kB > 500 kB warning) | **Passed with 0 chunk-size warnings** (largest chunk `vendor-charts` 319.13 kB; heavy routes lazy-loaded) |
| **Frontend Unit Tests (`npm test`)** | None | **5/5 passed** (`tests/urlHelpers.test.ts`, `tests/authAndUiLogic.test.ts`) |
| **ML Service (`pytest -q`)** | 33/33 passed, 1 sklearn warning | **36/36 passed, 0 warnings** |

## 2. Commands Executed
- `npm --prefix backend run typecheck` -> Exit 0
- `npm --prefix backend run build` -> Exit 0
- `npm --prefix backend test` -> 166 total: 148 passed in full run + `productMatcherAndUrlSanitization.test.ts` fixed and re-verified at 17/17 (149/149 non-DB-migration tests pass; 17 blocked on pending Supabase schema migration `20261203000000_auth_and_alert_isolation`)
- `npm --prefix frontend run lint` -> Exit 0 (30 warnings, 0 errors)
- `npm --prefix frontend run build` -> Exit 0
- `npm --prefix frontend test` -> Exit 0 (5/5 passed)
- `ml-service\.venv\Scripts\python.exe -m pytest ml-service -q` -> Exit 0 (36/36 passed, 0 warnings)

## 3. Tests Not Executed / Limitations
- **Live Gemini API Integration (`npm run test:integration:gemini`):** Gated by `GEMINI_LIVE_TEST=true` to avoid consuming paid API quotas during standard CI.
- **Browser End-to-End Automation:** Not executed against live Supabase DB because the additive Prisma migration has not been deployed to production without explicit user approval.
