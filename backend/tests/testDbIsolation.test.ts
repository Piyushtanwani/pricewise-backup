import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertIsolatedTestDatabaseUrl } from './testDbGuard';

test('Test DB Guard: rejects missing DATABASE_URL_TEST and never falls back to DATABASE_URL', () => {
  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl(undefined, {
        prodDbUrl: 'postgresql://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
      }),
    /DATABASE_URL_TEST is required/,
  );

  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl('   ', {
        prodDbUrl: 'postgresql://postgres:secret@localhost:5432/pricewise',
      }),
    /DATABASE_URL_TEST is required/,
  );
});

test('Test DB Guard: rejects remote/cloud database targets even with "test" in database name', () => {
  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl(
        'postgresql://postgres:pass@aws-0-ap-south-1.pooler.supabase.com:6543/pricewise_test',
      ),
    /Remote cloud host/,
  );

  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl(
        'postgresql://postgres:pass@db.production.example.com:5432/pricewise_test',
      ),
    /not an allowed local test host/,
  );
});

test('Test DB Guard: rejects conflicting DIRECT_URL, alternate loopback aliases, or URL host overrides', () => {
  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl('postgresql://postgres:pass@127.0.0.1:5432/pricewise_dev', {
        directDbUrl: 'postgresql://postgres:pass@127.0.0.1:5432/pricewise_dev',
      }),
    /must explicitly be "test" or end with "_test"/,
  );

  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl('postgresql://postgres:pass@127.0.0.1:5432/pricewise_test', {
        directDbUrl: 'postgresql://postgres:pass@127.0.0.1:5432/pricewise_test',
      }),
    /same database endpoint as DIRECT_URL/,
  );

  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl('postgresql://test_user:other@localhost:5433/pricewise_test', {
        prodDbUrl: 'postgresql://dev_user:secret@127.0.0.1:5433/pricewise_test',
      }),
    /same database endpoint as DATABASE_URL/,
  );

  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl('postgresql://postgres:pass@[::1]:5433/pricewise_test', {
        directDbUrl: 'postgresql://postgres:pass@127.0.0.1:5433/pricewise_test',
      }),
    /same database endpoint as DIRECT_URL/,
  );

  assert.throws(
    () =>
      assertIsolatedTestDatabaseUrl(
        'postgresql://postgres:pass@127.0.0.1:5433/pricewise_test?host=evil.supabase.co',
      ),
    /Query parameter "host" is forbidden/,
  );
});

test('Test DB Guard: accepts valid isolated local PostgreSQL test URL', () => {
  const valid = 'postgresql://postgres:password@127.0.0.1:5433/pricewise_test';
  const result = assertIsolatedTestDatabaseUrl(valid, {
    prodDbUrl: 'postgresql://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
    directDbUrl: 'postgresql://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres',
  });
  assert.equal(result, valid);
});

test('Test Setup: prevents real email/external API usage, isolates ML_SERVICE_URL, and isolates DATABASE_URL when DATABASE_URL_TEST is unset', () => {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.PRICE_SYNC_INTERVAL_MINUTES, '0');
  assert.equal(process.env.PRICEWISE_DISABLE_SCHEDULERS, '1');
  assert.equal(process.env.ALLOW_LIVE_EXTERNAL_IN_TESTS, undefined);
  assert.equal(process.env.GEMINI_LIVE_TEST, undefined);
  assert.equal(process.env.GMAIL_USER, '');
  assert.equal(process.env.GMAIL_APP_PASS, '');
  assert.equal(process.env.SERPAPI_API_KEY, '');
  assert.equal(process.env.GEMINI_API_KEY, '');
  assert.equal(process.env.GROQ_API_KEY, '');
  assert.equal(process.env.ML_SERVICE_URL, 'http://127.0.0.1:1');
  if (!process.env.DATABASE_URL_TEST) {
    assert.ok(
      process.env.DATABASE_URL?.includes('unconfigured_test_db'),
      'DATABASE_URL must be fail-closed when DATABASE_URL_TEST is unset',
    );
    assert.equal(process.env.DIRECT_URL, undefined);
  }
});

test('Test Fixtures: all DB-dependent suites enforce requireIsolatedTestDatabase and prisma.config.ts has no silent fallback', () => {
  const emailSrc = fs.readFileSync(path.join(__dirname, 'emailNotificationPipeline.test.ts'), 'utf8');
  assert.equal(emailSrc.includes('prisma.product.findFirst'), false);
  assert.ok(emailSrc.includes('createIsolatedEmailFixture'));
  assert.ok(emailSrc.includes('requireIsolatedTestDatabase'));
  assert.ok(emailSrc.includes('verifyConnectedTestDatabaseIdentity'));

  const monitorSrc = fs.readFileSync(path.join(__dirname, 'priceAlertMonitoring.test.ts'), 'utf8');
  assert.ok(monitorSrc.includes('requireIsolatedTestDatabase'));
  assert.ok(monitorSrc.includes('verifyConnectedTestDatabaseIdentity'));

  const mlSrc = fs.readFileSync(path.join(__dirname, 'predictionAndMlIntegration.test.ts'), 'utf8');
  assert.ok(mlSrc.includes('requireIsolatedTestDatabase'));
  assert.ok(mlSrc.includes('verifyConnectedTestDatabaseIdentity'));

  const prismaConfigSrc = fs.readFileSync(path.join(__dirname, '..', 'prisma.config.ts'), 'utf8');
  assert.equal(prismaConfigSrc.includes('localhost:5432/postgres'), false);
  assert.ok(prismaConfigSrc.includes('assertIsolatedTestDatabaseUrl'));
});
