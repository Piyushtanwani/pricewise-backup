# PriceWise — Repository Integration Report

**Canonical Integration Branch:** `integration/all-21-bugs`  
**Workspace:** `d:\Pricewise Clone`  

## 1. Foundation Selection & Rationale
`PriceWise-Piyush` (`origin: https://github.com/Piyushtanwani/pricewise-backup.git`) was already established as the active local workspace foundation in `d:\Pricewise Clone`, as it provides the most complete backend and frontend feature set:
- Complete Admin Console & RBAC (`Admin.tsx`, `adminRoutes.ts`, `adminController.ts`, user banning/moderation)
- Back-in-Stock alert monitoring (`priceAlertMonitorService.ts`, `NotificationJob` queue)
- `storeOfferService.ts` live bank/cashback/EMI offer extraction
- `backend/src/services/gemini/` Gemini AI Orchestrator + Groq Markdown Stylist
- Comprehensive backend and ML test suites

## 2. Preserved Features from Both Repositories
- **Vercel Serverless Deployment (`PriceWise-MainProject`):** `backend/vercel.json`, `backend/api/index.ts`, serverless-compatible `redirectToStore` bounded background refresh (`Promise.race` with 800ms cap on `VERCEL`), and `trustProxy` configuration.
- **Updated Frontend UI (`PriceWise-MainProject`):** `ProductDetail.tsx` (centralized API base URLs, honest insufficient-data forecast empty state) and `AIAssistant.tsx` (internal scroll container, `ScrollToTop` route listener).
- **Enterprise Backend & ML (`PriceWise-Piyush`):** Admin CRUD & moderation, Back-in-Stock & Price Drop alerts, Gemini AI Orchestrator, FastAPI ML forecasting & recommender service.

## 3. Schema, Configuration & Test Reconciliation
- **Prisma Schema (`backend/prisma/schema.prisma`):** Added additive fields `User.hasPassword`, `User.googleId`, and `Alert.notifyPrice` with migration `20261203000000_auth_and_alert_isolation/migration.sql`.
- **Gemini Tests (`BUG-021`):** Deterministic mocked tests in `backend/tests/geminiAssistant.test.ts` are now part of `npm test`; live Gemini API tests were separated into `npm run test:integration:gemini` (`backend/tests/geminiAssistant.integration.test.ts`).
- **Git Hygiene (`BUG-015`):** Untracked `backend/prisma/dev.db` from Git without deleting the local file and expanded `.gitignore` for SQLite binaries/journals.
