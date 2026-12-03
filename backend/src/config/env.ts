import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config();

const str = (key: string, fallback = ''): string => (process.env[key] ?? fallback).trim();

const num = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Environment variable ${key} must be a number (received "${raw}")`);
  }
  return value;
};

const KNOWN_WEAK_JWT_SECRETS = new Set([
  'pricewise-dev-secret-key-32chars-min-length-12345',
  'your-super-secret-jwt-key-change-in-production',
  'changeme',
  'secret',
  'jwt-secret',
  'default',
  'test',
  '123456',
]);

export const resolveJwtSecret = (rawSecret?: string, nodeEnv = 'development'): string => {
  const secret = (rawSecret ?? '').trim();
  const isProd = nodeEnv.toLowerCase() === 'production';

  if (isProd) {
    if (!secret) {
      throw new Error('FATAL: JWT_SECRET must be explicitly configured in production.');
    }
    if (secret.length < 32) {
      throw new Error('FATAL: JWT_SECRET must be at least 32 characters long in production.');
    }
    if (KNOWN_WEAK_JWT_SECRETS.has(secret.toLowerCase()) || KNOWN_WEAK_JWT_SECRETS.has(secret)) {
      throw new Error('FATAL: JWT_SECRET cannot be a known placeholder or default secret in production.');
    }
    return secret;
  }

  if (secret) {
    if (secret.length < 32) {
      console.warn('[Config] Warning: JWT_SECRET is shorter than 32 characters. Use a 32+ char random secret.');
    }
    return secret;
  }

  console.warn('[Config] Warning: JWT_SECRET not set. Generated an ephemeral random secret for this process.');
  return crypto.randomBytes(32).toString('hex');
};

const parseTrustProxy = (raw: string, nodeEnv: string): boolean | number | string => {
  if (!raw) {
    return nodeEnv === 'production' || Boolean(process.env.VERCEL) ? 1 : false;
  }
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const asNum = Number(raw);
  if (Number.isInteger(asNum) && asNum >= 0) return asNum;
  return raw;
};

const nodeEnv = str('NODE_ENV', 'development');
const jwtSecret = resolveJwtSecret(process.env.JWT_SECRET, nodeEnv);

export const env = {
  port: num('PORT', 5000),
  nodeEnv,
  trustProxy: parseTrustProxy(str('TRUST_PROXY', ''), nodeEnv),
  corsOrigins: str('CORS_ORIGIN', 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),

  jwtSecret,
  jwtExpiresIn: str('JWT_EXPIRES_IN', '1d'),
  adminApiKey: str('ADMIN_API_KEY'),
  redisUrl: str('REDIS_URL', ''),

  mlServiceUrl: str('ML_SERVICE_URL', 'http://127.0.0.1:8000').replace(/\/+$/, ''),

  priceSyncIntervalMinutes: num('PRICE_SYNC_INTERVAL_MINUTES', 0),
  priceDropThresholdPercent: num('PRICE_DROP_THRESHOLD_PERCENT', 5),

  amazon: {
    clientId: str('AMAZON_CREATORS_CLIENT_ID'),
    clientSecret: str('AMAZON_CREATORS_CLIENT_SECRET'),
    partnerTag: str('AMAZON_PARTNER_TAG'),
    marketplace: str('AMAZON_MARKETPLACE', 'www.amazon.in'),
    tokenUrl: str('AMAZON_TOKEN_URL', 'https://api.amazon.co.uk/auth/o2/token'),
    baseUrl: str('AMAZON_CREATORS_API_BASE_URL', 'https://creatorsapi.amazon').replace(/\/+$/, ''),
  },

  flipkart: {
    affiliateId: str('FLIPKART_AFFILIATE_ID'),
    affiliateToken: str('FLIPKART_AFFILIATE_TOKEN'),
    baseUrl: str('FLIPKART_API_BASE_URL', 'https://affiliate-api.flipkart.net/affiliate/1.0').replace(/\/+$/, ''),
  },

  parseBot: {
    apiKey: str('PARSE_API_KEY'),
    baseUrl: str('PARSE_BASE_URL', 'https://api.parse.bot').replace(/\/+$/, ''),
    scraperId: str('PARSE_SMARTPRIX_SCRAPER_ID', '37d36dc7-0edf-44d4-8099-976c2da8a33e'),
    snapshotVersion: str('PARSE_SNAPSHOT_VERSION', '8'),
  },

  groq: {
    apiKey: str('GROQ_API_KEY'),
    model: str('GROQ_MODEL', 'llama-3.3-70b-versatile'),
  },

  email: {
    user: str('GMAIL_USER', ''),
    pass: str('GMAIL_APP_PASS') || str('GMAIL_APP_PASSWORD', ''),
  },

  serpApiKey: str('SERPAPI_API_KEY') || str('SERPAPI_KEY', ''),
  

  google: {
    clientId: str('GOOGLE_CLIENT_ID') || str('Client_ID', ''),
    clientSecret: str('GOOGLE_CLIENT_SECRET') || str('Client_secret', ''),
  },

  gemini: {
    apiKey: str('GEMINI_API_KEY'),
    model: str('GEMINI_MODEL', 'gemini-3.1-flash-lite'),
    maxToolRounds: num('GEMINI_MAX_TOOL_ROUNDS', 5),
    timeoutMs: num('GEMINI_TIMEOUT_MS', 30000),
  },
};

