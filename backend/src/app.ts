import express from 'express';
import cors from 'cors';
import { env } from './config/env';
import authRoutes from './routes/authRoutes';
import productRoutes from './routes/productRoutes';
import userRoutes from './routes/userRoutes';
import intelligenceRoutes from './routes/intelligenceRoutes';
import { adminRouter, integrationRouter } from './routes/integrationRoutes';
import webAdminRoutes from './routes/adminRoutes';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler';
import { securityHeaders } from './middlewares/security';

const normalizeOrigin = (raw: string): string | null => {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
};

export const createOriginChecker = (allowedOrigins: string[], nodeEnv: string) => {
  const normalizedAllowed = new Set(
    allowedOrigins.map((o) => normalizeOrigin(o)).filter((o): o is string => o !== null),
  );
  const isDev = nodeEnv.toLowerCase() !== 'production';

  return (origin?: string): boolean => {
    if (!origin) return true;
    const normalized = normalizeOrigin(origin);
    if (!normalized) return false;
    if (normalizedAllowed.has(normalized)) return true;

    if (isDev) {
      try {
        const parsed = new URL(normalized);
        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
          return true;
        }
      } catch {
        return false;
      }
    }

    return false;
  };
};

export const createApp = () => {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);
  app.use(securityHeaders);

  const isAllowedOrigin = createOriginChecker(env.corsOrigins, env.nodeEnv);

  const corsOptions: cors.CorsOptions = {
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        console.warn(`[CORS] Blocked request from origin: ${origin}`);
        callback(null, false);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'x-admin-key'],
  };

  app.use(cors(corsOptions));
  app.use(express.json({ limit: '100kb' }));

  // Root and health check endpoints
  app.get('/', (_req, res) => {
    res.json({ status: 'ok', message: 'PriceWise Core Backend API is live' });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', message: 'PriceWise Core Backend is running' });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/products', productRoutes);
  app.use('/api/user', userRoutes);
  app.use('/api/intelligence', intelligenceRoutes);
  app.use('/api/integrations', integrationRouter);
  app.use('/api/admin', webAdminRoutes);
  app.use('/api/operator', adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
