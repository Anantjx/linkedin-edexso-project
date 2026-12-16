import path from 'node:path';

// Load a local .env when present (Node >= 20.12). Never throw if absent.
try {
  process.loadEnvFile(path.resolve(process.cwd(), '.env'));
} catch {
  /* no .env file — environment variables only */
}

export const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';

function toInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toFloat(value, fallback) {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBool(value, fallback = false) {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

// Vercel runs the app as one stateless function: no persistent disk, no server.
const ON_VERCEL = Boolean(process.env.VERCEL) || toBool(process.env.SERVERLESS, false);
const redisUrl = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';

const rawWeights = {
  semantic: toFloat(process.env.WEIGHT_SEMANTIC, 0.42),
  indicators: toFloat(process.env.WEIGHT_INDICATORS, 0.28),
  roleDepth: toFloat(process.env.WEIGHT_ROLE_DEPTH, 0.18),
  engagement: toFloat(process.env.WEIGHT_ENGAGEMENT, 0.12)
};
const weightSum = Object.values(rawWeights).reduce((sum, w) => sum + Math.max(0, w), 0) || 1;
const weights = Object.fromEntries(
  Object.entries(rawWeights).map(([key, value]) => [key, Number((Math.max(0, value) / weightSum).toFixed(4))])
);

const sharedBaseUrl = (process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const sharedApiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || '';

const authUsername = (process.env.AUTH_USERNAME || '').trim();
const authPassword = process.env.AUTH_PASSWORD || '';
const authToken = (process.env.AUTH_BEARER_TOKEN || '').trim();

export const config = {
  version: '1.1.0',
  env: NODE_ENV,
  isProduction: IS_PRODUCTION,
  serverless: ON_VERCEL,
  rootDir: ROOT_DIR,
  dataDir: path.resolve(ROOT_DIR, process.env.DATA_DIR || (ON_VERCEL ? '/tmp/edxso' : 'data')),
  port: toInt(process.env.PORT, 3000),
  host: process.env.HOST || '127.0.0.1',
  retentionDays: toInt(process.env.RETENTION_DAYS, 30),
  maxCommenters: toInt(process.env.MAX_COMMENTERS, 750),
  // Vercel caps function request bodies at 4.5 MB.
  maxBodyBytes: toInt(process.env.MAX_BODY_BYTES, ON_VERCEL ? 4 * 1024 * 1024 : 5 * 1024 * 1024),
  demoPhrase: 'K12 B2B Sales',
  redis: {
    url: redisUrl,
    token: redisToken
  },

  auth: {
    enabled: Boolean((authUsername && authPassword) || authToken),
    username: authUsername,
    password: authPassword,
    token: authToken,
    realm: 'EDXSO Signal Desk'
  },
  // Escape hatch for local/public demos. Refused by default in production.
  allowUnauthenticated: toBool(process.env.ALLOW_UNAUTHENTICATED, false),

  trustProxy: toBool(process.env.TRUST_PROXY, IS_PRODUCTION || ON_VERCEL),
  hsts: toBool(process.env.ENABLE_HSTS, IS_PRODUCTION || ON_VERCEL),
  logFormat: (process.env.LOG_FORMAT || (IS_PRODUCTION || ON_VERCEL ? 'json' : 'pretty')).toLowerCase(),
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
  metricsEnabled: toBool(process.env.METRICS_ENABLED, true),

  maxConcurrentRuns: toInt(process.env.MAX_CONCURRENT_RUNS, ON_VERCEL ? 20 : IS_PRODUCTION ? 2 : 4),
  runRateLimit: {
    windowMs: toInt(process.env.RUN_RATE_WINDOW_MS, 60_000),
    max: toInt(process.env.RUN_RATE_MAX, 12)
  },
  authFailureLimit: {
    windowMs: toInt(process.env.AUTH_FAILURE_WINDOW_MS, 60_000),
    max: toInt(process.env.AUTH_FAILURE_MAX, 20)
  },
  shutdownTimeoutMs: toInt(process.env.SHUTDOWN_TIMEOUT_MS, 15_000),
  requestTimeoutMs: toInt(process.env.REQUEST_TIMEOUT_MS, 30_000),

  audit: {
    path: process.env.AUDIT_LOG || '',
    retentionDays: toInt(process.env.AUDIT_RETENTION_DAYS, 90)
  },

  weights,
  llm: {
    baseUrl: sharedBaseUrl,
    apiKey: sharedApiKey,
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
    timeoutMs: toInt(process.env.LLM_TIMEOUT_MS, 45000),
    maxCandidatesPerCall: toInt(process.env.LLM_BATCH_SIZE, 6)
  },
  embeddings: {
    backend: (process.env.EMBEDDINGS_BACKEND || 'auto').toLowerCase(),
    baseUrl: (process.env.EMBEDDING_BASE_URL || sharedBaseUrl).replace(/\/+$/, ''),
    apiKey: process.env.EMBEDDING_API_KEY || sharedApiKey,
    model: process.env.EMBEDDING_MODEL || 'text-embedding-3-small',
    dimension: toInt(process.env.EMBEDDING_DIMENSION, 512)
  },
  provider: {
    url: process.env.DISCOVERY_PROVIDER_URL || '',
    token: process.env.DISCOVERY_PROVIDER_TOKEN || '',
    timeoutMs: toInt(process.env.PROVIDER_TIMEOUT_MS, 30000)
  }
};

/** Validate runtime settings. Throws only when called explicitly (startServer). */
export function validateRuntimeConfig(settings = config) {
  const errors = [];

  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    errors.push('PORT must be an integer between 1 and 65535.');
  }
  if (!Number.isInteger(settings.retentionDays) || settings.retentionDays < 1) {
    errors.push('RETENTION_DAYS must be a positive integer.');
  }
  if (!Number.isInteger(settings.maxConcurrentRuns) || settings.maxConcurrentRuns < 1) {
    errors.push('MAX_CONCURRENT_RUNS must be a positive integer.');
  }
  if (!['json', 'pretty'].includes(settings.logFormat)) {
    errors.push('LOG_FORMAT must be "json" or "pretty".');
  }
  if (!['auto', 'local', 'openai'].includes(settings.embeddings?.backend)) {
    errors.push('EMBEDDINGS_BACKEND must be auto, local or openai.');
  }

  const weightTotal = Object.values(settings.weights ?? {}).reduce((sum, value) => sum + Number(value || 0), 0);
  if (!(weightTotal > 0)) errors.push('At least one ranking weight must be greater than zero.');

  const { auth } = settings;
  const hasBasic = Boolean(auth?.username && auth?.password);
  const hasToken = Boolean(auth?.token);
  if (Boolean(auth?.username) !== Boolean(auth?.password)) {
    errors.push('AUTH_USERNAME and AUTH_PASSWORD must be set together.');
  }
  if (auth?.username && auth.username.includes(':')) {
    errors.push('AUTH_USERNAME cannot contain a colon.');
  }
  if (hasBasic && String(auth.password).length < 12) {
    errors.push('AUTH_PASSWORD must be at least 12 characters.');
  }
  if (settings.isProduction && !hasBasic && !hasToken && !settings.allowUnauthenticated) {
    errors.push(
      'Authentication is required in production. Set AUTH_USERNAME + AUTH_PASSWORD (and optionally AUTH_BEARER_TOKEN), or set ALLOW_UNAUTHENTICATED=1 for a public demo.'
    );
  }

  if (Boolean(settings.redis?.url) !== Boolean(settings.redis?.token)) {
    errors.push('KV_REST_API_URL and KV_REST_API_TOKEN must be set together.');
  }

  for (const [name, value] of [
    ['DISCOVERY_PROVIDER_URL', settings.provider?.url],
    ['LLM_BASE_URL', settings.llm?.baseUrl],
    ['EMBEDDING_BASE_URL', settings.embeddings?.baseUrl],
    ['KV_REST_API_URL', settings.redis?.url]
  ]) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('unsupported protocol');
    } catch {
      errors.push(`${name} must be a valid http(s) URL.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function llmIsConfigured() {
  return Boolean(config.llm.apiKey);
}

export function embeddingsPreferRemote() {
  if (config.embeddings.backend === 'local') return false;
  if (config.embeddings.backend === 'openai') return Boolean(config.embeddings.apiKey);
  return Boolean(config.embeddings.apiKey); // auto
}
