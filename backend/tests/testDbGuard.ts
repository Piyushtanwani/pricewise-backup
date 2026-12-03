import dotenv from 'dotenv';

const ALLOWED_LOCAL_TEST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const REMOTE_CLOUD_HOST_PATTERNS = [
  /\.supabase\.co$/i,
  /\.supabase\.com$/i,
  /\.neon\.tech$/i,
  /\.amazonaws\.com$/i,
  /\.render\.com$/i,
  /\.railway\.app$/i,
  /\.ondigitalocean\.com$/i,
];

const FORBIDDEN_URL_OVERRIDE_PARAMS = new Set(['host', 'hostaddr', 'options']);

const canonicalizeHost = (hostname: string): string => {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)
  ) {
    return '__loopback__';
  }
  return lower;
};

const normalizeDbTarget = (
  raw: string,
): { host: string; port: string; dbName: string; username: string } | null => {
  try {
    const u = new URL(raw.trim());
    return {
      host: canonicalizeHost(u.hostname),
      port: u.port || '5432',
      dbName: decodeURIComponent(u.pathname.replace(/^\/+/, '')).toLowerCase(),
      username: decodeURIComponent(u.username || '').toLowerCase(),
    };
  } catch {
    return null;
  }
};

const isExplicitTestDbName = (dbName: string): boolean => {
  const normalized = dbName.trim().toLowerCase();
  return normalized === 'test' || normalized.endsWith('_test') || normalized.includes('_test_');
};

/**
 * Fail-closed safety guard verifying that an isolated local PostgreSQL test database URL
 * is explicitly configured and cannot resolve to any remote, production, or dev database.
 */
export function assertIsolatedTestDatabaseUrl(
  rawTestUrl: string | undefined,
  opts: {
    prodDbUrl?: string;
    directDbUrl?: string;
    allowDockerHost?: boolean;
  } = {},
): string {
  const candidate = (rawTestUrl ?? '').trim();
  if (!candidate) {
    throw new Error(
      'SAFETY GUARD: DATABASE_URL_TEST is required for database tests. Refusing to fall back to DATABASE_URL or DIRECT_URL.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('SAFETY GUARD: DATABASE_URL_TEST is not a valid URL.');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`SAFETY GUARD: DATABASE_URL_TEST must use postgresql:// or postgres:// (got ${parsed.protocol}).`);
  }

  if (parsed.host.includes(',')) {
    throw new Error('SAFETY GUARD: Multi-host database URLs are forbidden in DATABASE_URL_TEST.');
  }

  for (const key of parsed.searchParams.keys()) {
    if (FORBIDDEN_URL_OVERRIDE_PARAMS.has(key.toLowerCase())) {
      throw new Error(`SAFETY GUARD: Query parameter "${key}" is forbidden in DATABASE_URL_TEST.`);
    }
  }

  const host = parsed.hostname.toLowerCase();
  if (REMOTE_CLOUD_HOST_PATTERNS.some((re) => re.test(host))) {
    throw new Error(`SAFETY GUARD: Remote cloud host "${host}" is forbidden in DATABASE_URL_TEST.`);
  }

  const isAllowedHost =
    ALLOWED_LOCAL_TEST_HOSTS.has(host) || (Boolean(opts.allowDockerHost) && host === 'postgres');
  if (!isAllowedHost) {
    throw new Error(
      `SAFETY GUARD: Host "${host}" is not an allowed local test host (localhost, 127.0.0.1, ::1).`,
    );
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).toLowerCase();
  if (!dbName || !isExplicitTestDbName(dbName)) {
    throw new Error(
      `SAFETY GUARD: Test database name "${dbName || '(empty)'}" must explicitly be "test" or end with "_test".`,
    );
  }

  const testTarget = normalizeDbTarget(candidate);
  for (const [label, otherRaw] of [
    ['DATABASE_URL', opts.prodDbUrl],
    ['DIRECT_URL', opts.directDbUrl],
  ] as const) {
    if (!otherRaw || !otherRaw.trim()) continue;
    const otherTarget = normalizeDbTarget(otherRaw);
    if (!otherTarget || !testTarget) continue;
    const sameEndpoint =
      testTarget.host === otherTarget.host &&
      testTarget.port === otherTarget.port &&
      testTarget.dbName === otherTarget.dbName;
    if (sameEndpoint) {
      throw new Error(
        `SAFETY GUARD: DATABASE_URL_TEST targets the same database endpoint as ${label}.`,
      );
    }
  }

  return candidate;
}

/**
 * Configures an isolated, fail-closed test environment before any PrismaClient or
 * application config module is imported. Always disables live external APIs and schedulers.
 */
export function configureUnitTestEnvironment(): void {
  dotenv.config();

  const originalDbUrl = process.env.DATABASE_URL;
  const originalDirectUrl = process.env.DIRECT_URL;
  const rawTestUrl = process.env.DATABASE_URL_TEST;

  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET ??= 'test-only-secret-for-unit-tests-min-32-chars';
  process.env.PRICE_SYNC_INTERVAL_MINUTES = '0';
  process.env.PRICEWISE_DISABLE_SCHEDULERS = '1';

  // Default test commands must never inherit live external API opt-in flags
  delete process.env.ALLOW_LIVE_EXTERNAL_IN_TESTS;
  delete process.env.GEMINI_LIVE_TEST;

  process.env.GMAIL_USER = '';
  process.env.GMAIL_APP_PASS = '';
  process.env.GMAIL_APP_PASSWORD = '';
  process.env.SERPAPI_API_KEY = '';
  process.env.SERPAPI_KEY = '';
  process.env.PARSE_API_KEY = '';
  process.env.AMAZON_CREATORS_CLIENT_ID = '';
  process.env.AMAZON_CREATORS_CLIENT_SECRET = '';
  process.env.FLIPKART_AFFILIATE_ID = '';
  process.env.FLIPKART_AFFILIATE_TOKEN = '';
  process.env.REDIS_URL = '';
  process.env.GEMINI_API_KEY = '';
  process.env.GROQ_API_KEY = '';
  process.env.ML_SERVICE_URL = 'http://127.0.0.1:1';

  if (rawTestUrl && rawTestUrl.trim()) {
    const validated = assertIsolatedTestDatabaseUrl(rawTestUrl, {
      prodDbUrl: originalDbUrl,
      directDbUrl: originalDirectUrl,
      allowDockerHost: process.env.DOCKER_TEST === '1',
    });
    process.env.DATABASE_URL = validated;
    process.env.DIRECT_URL = validated;
  } else {
    // Fail-closed: prevent unit tests from ever falling back to remote Supabase DATABASE_URL or DIRECT_URL
    process.env.DATABASE_URL = 'postgresql://unconfigured-test-db:invalid@127.0.0.1:1/unconfigured_test_db';
    delete process.env.DIRECT_URL;
  }
}

/**
 * Explicit guard for database-writing integration tests.
 * Throws immediately if DATABASE_URL_TEST is missing or invalid.
 */
export function requireIsolatedTestDatabase(): string {
  const validated = assertIsolatedTestDatabaseUrl(process.env.DATABASE_URL_TEST, {
    allowDockerHost: process.env.DOCKER_TEST === '1',
  });
  process.env.DATABASE_URL = validated;
  process.env.DIRECT_URL = validated;
  return validated;
}

let verifiedIdentityForUrl: string | null = null;

/**
 * Queries the connected PostgreSQL server to verify actual database identity,
 * restricted non-superuser role, non-access to `postgres`, and local container/loopback socket
 * before any DB-writing test runs.
 */
export async function verifyConnectedTestDatabaseIdentity(prismaClient: {
  $queryRawUnsafe: <T = unknown>(query: string) => Promise<T>;
}): Promise<{ dbName: string; dbUser: string; serverAddr: string | null; serverPort: number | null }> {
  const expectedUrl = requireIsolatedTestDatabase();
  const expectedTarget = normalizeDbTarget(expectedUrl);
  if (!expectedTarget) {
    throw new Error('SAFETY GUARD: Could not parse validated DATABASE_URL_TEST.');
  }

  const rows = await prismaClient.$queryRawUnsafe<
    Array<{
      db_name: string;
      db_user: string;
      server_addr: string | null;
      server_port: number | null;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      can_connect_postgres: boolean | null;
    }>
  >(
    `SELECT
       current_database() AS db_name,
       current_user AS db_user,
       inet_server_addr()::text AS server_addr,
       inet_server_port() AS server_port,
       r.rolsuper,
       r.rolcreatedb,
       r.rolcreaterole,
       CASE
         WHEN EXISTS (SELECT 1 FROM pg_database WHERE datname = 'postgres')
           THEN has_database_privilege(current_user, 'postgres', 'CONNECT')
         ELSE false
       END AS can_connect_postgres
     FROM pg_roles r
     WHERE r.rolname = current_user`,
  );

  const row = rows?.[0];
  if (!row || !row.db_name) {
    throw new Error('SAFETY GUARD: Failed to query connected database identity.');
  }

  if (row.db_name.toLowerCase() !== expectedTarget.dbName || !isExplicitTestDbName(row.db_name)) {
    throw new Error(
      `SAFETY GUARD: Connected database "${row.db_name}" does not match expected isolated test database "${expectedTarget.dbName}".`,
    );
  }

  if (expectedTarget.username && row.db_user.toLowerCase() !== expectedTarget.username) {
    throw new Error(
      `SAFETY GUARD: Connected user "${row.db_user}" does not match expected test user "${expectedTarget.username}".`,
    );
  }

  if (row.rolsuper || row.rolcreatedb || row.rolcreaterole) {
    throw new Error(
      `SAFETY GUARD: Test user "${row.db_user}" must not have superuser, createdb, or createrole privileges.`,
    );
  }

  if (row.can_connect_postgres) {
    throw new Error(
      `SAFETY GUARD: Test user "${row.db_user}" must not have CONNECT privilege on unrelated "postgres" database.`,
    );
  }

  if (!row.server_addr) {
    if (process.env.ALLOW_UNIX_SOCKET_TEST_DB !== '1') {
      throw new Error(
        'SAFETY GUARD: Null server address (Unix socket) rejected unless ALLOW_UNIX_SOCKET_TEST_DB=1.',
      );
    }
  } else {
    const addr = row.server_addr.split('/')[0].toLowerCase();
    const isLoopback = addr === '127.0.0.1' || addr === '::1';
    const isDockerContainerBridge =
      expectedTarget.host === '__loopback__' &&
      row.server_port === 5432 &&
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(addr);
    if (!isLoopback && !isDockerContainerBridge) {
      throw new Error(
        `SAFETY GUARD: Connected server address "${row.server_addr}" (port ${row.server_port}) is not a verified local or Docker-forwarded test PostgreSQL instance.`,
      );
    }
  }

  verifiedIdentityForUrl = expectedUrl;
  return {
    dbName: row.db_name,
    dbUser: row.db_user,
    serverAddr: row.server_addr,
    serverPort: row.server_port,
  };
}

export function getVerifiedIdentityUrl(): string | null {
  return verifiedIdentityForUrl;
}
