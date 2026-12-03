import path from 'path';
import dotenv from 'dotenv';
import { defineConfig } from 'prisma/config';
import { assertIsolatedTestDatabaseUrl } from './tests/testDbGuard';

dotenv.config({ path: path.resolve(__dirname, '.env') });

const isTestMode =
  process.env.NODE_ENV === 'test' || process.env.PRICEWISE_TEST_ISOLATION === '1';

const isGenerateOnly = process.argv.includes('generate');

const resolvePrismaCliUrl = (): string => {
  if (isTestMode) {
    return assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL_TEST, {
      prodDbUrl: process.env.DATABASE_URL,
      directDbUrl: process.env.DIRECT_URL,
      allowDockerHost: process.env.DOCKER_TEST === '1',
    });
  }

  // CLI migrations require an explicit direct/session PostgreSQL connection (DIRECT_URL)
  // rather than a silent localhost fallback.
  const explicitUrl = (process.env.DIRECT_URL || process.env.DATABASE_URL || '').trim();
  if (explicitUrl) {
    return explicitUrl;
  }

  if (isGenerateOnly) {
    // `prisma generate` only reads schema.prisma and does not connect to a database.
    return 'postgresql://prisma-generate-only:invalid@127.0.0.1:1/prisma_generate_only';
  }

  throw new Error(
    'PRISMA CONFIG ERROR: DIRECT_URL or DATABASE_URL must be explicitly set for Prisma CLI commands (silent localhost fallback disabled).',
  );
};

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  engine: 'classic',
  datasource: {
    url: resolvePrismaCliUrl(),
  },
});
