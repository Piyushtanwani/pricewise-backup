# PriceWise — Deployment & Configuration Guide

## 1. Local Development Setup
1. **Backend (`backend/`):**
   - Copy `backend/.env.example` to `backend/.env` and configure `DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, etc.
   - Install dependencies & generate Prisma Client:
     ```bash
     npm --prefix backend install
     npm --prefix backend run postinstall
     ```
   - Start dev server: `npm --prefix backend run dev`
2. **Frontend (`frontend/`):**
   - Copy `frontend/.env.example` to `frontend/.env` and set `VITE_API_URL=http://localhost:5000/api` and `VITE_GOOGLE_CLIENT_ID`.
   - Install & run: `npm --prefix frontend install && npm --prefix frontend run dev`
3. **ML Service (`ml-service/`):**
   - Copy `ml-service/.env.example` to `ml-service/.env` and set `ML_INTERNAL_API_KEY`.
   - Install Python dependencies in `ml-service/.venv` and run:
     ```bash
     uvicorn main:app --host 0.0.0.0 --port 8000
     ```

## 2. Database Migration Instructions
An additive, backward-compatible migration is included at:
`backend/prisma/migrations/20261203000000_auth_and_alert_isolation/migration.sql`

Before deploying the updated backend, apply the migration to your PostgreSQL database:
```bash
npx --prefix backend prisma migrate deploy
```
This safely adds `User.hasPassword` (default `true`), `User.googleId`, and `Alert.notifyPrice` (default `true`) without modifying or deleting any existing records.

## 3. Production Security Checklist
- **JWT_SECRET:** Must be >= 32 cryptographically random characters (`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`). Startup fails fast if missing or weak.
- **CORS_ORIGIN:** Set to exact comma-separated frontend origins (e.g., `https://pricewise.yourdomain.com`).
- **TRUST_PROXY:** Set to `1` on Vercel or single-hop reverse proxies so Express `req.ip` resolves the real client IP for rate limiting.
- **REDIS_URL:** Required in multi-instance/serverless production for distributed OTP attempt counters and rate limiting.
- **ML_INTERNAL_API_KEY:** Must match between `backend` and `ml-service` to authorize `POST /forecast/invalidate`.
- **Google OAuth & Supabase:** Enable Google provider in Supabase Dashboard if using Supabase OAuth, and register your production callback URL in Google Cloud Console.
