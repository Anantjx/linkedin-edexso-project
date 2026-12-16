import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  config,
  embeddingsPreferRemote,
  llmIsConfigured,
  ROOT_DIR,
  validateRuntimeConfig
} from './config.js';
import { runPipeline, STAGE_DEFINITIONS } from './pipeline.js';
import { createStore } from './create-store.js';
import { resultsCsv, traceabilityCsv, postsCsv, runJson } from './export.js';
import { providerCatalog } from './discovery/index.js';
import { ValidationError } from './lib/errors.js';
import { createLogger, noopLogger, serializeError } from './lib/logger.js';
import { Metrics } from './lib/metrics.js';
import { FixedWindowLimiter } from './lib/rate-limit.js';
import { AuditLog } from './lib/audit.js';
import { authenticate, setAuthChallenge } from './auth.js';

const WEB_DIR = path.resolve(ROOT_DIR, 'web');
const SAMPLE_CAPTURE_PATH = path.resolve(ROOT_DIR, 'src/data/sample-capture.json');
const SHARED_MODULES = new Map([
  ['/shared/export.js', path.resolve(ROOT_DIR, 'src/export.js')],
  ['/shared/lib/text.js', path.resolve(ROOT_DIR, 'src/lib/text.js')]
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

function httpError(message, statusCode) {
  const error = new Error(message);
  error.name = 'HttpError';
  error.statusCode = statusCode;
  return error;
}

class RunHub {
  constructor() {
    this.runs = new Map();
  }

  ensure(runId) {
    if (!this.runs.has(runId)) {
      this.runs.set(runId, {
        events: [],
        sequence: 0,
        subscribers: new Set(),
        status: 'running',
        run: null,
        updatedAt: Date.now()
      });
    }
    return this.runs.get(runId);
  }

  publish(runId, event) {
    const entry = this.ensure(runId);
    entry.updatedAt = Date.now();
    entry.sequence += 1;
    const payload = { id: entry.sequence, ...event };
    entry.events.push(payload);
    if (entry.events.length > 600) entry.events.shift();
    if (event.type === 'run') {
      entry.status = event.status;
      if (event.result) entry.run = event.result;
    }
    for (const subscriber of entry.subscribers) {
      subscriber(payload);
    }
  }

  subscribe(runId, handler) {
    const entry = this.ensure(runId);
    entry.subscribers.add(handler);
    return () => entry.subscribers.delete(handler);
  }

  get(runId) {
    return this.runs.get(runId) ?? null;
  }

  remove(runId) {
    this.runs.delete(runId);
  }

  prune() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [runId, entry] of this.runs) {
      if (entry.subscribers.size === 0 && entry.status !== 'running' && entry.updatedAt < cutoff) {
        this.runs.delete(runId);
      }
    }
  }
}

function sendJson(res, statusCode, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
    ...headers
  });
  res.end(payload);
}

function requestIdFor(req) {
  const incoming = req.headers['x-request-id'];
  if (typeof incoming === 'string' && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)) return incoming;
  return randomUUID();
}

function clientIp(req, settings) {
  if (settings.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')[0]
      .trim();
    // Only accept a real IP so a spoofed header cannot create limiter keys.
    if (forwarded && net.isIP(forwarded)) return forwarded;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function sameOrigin(req, settings) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const host = settings.trustProxy
    ? String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
        .split(',')[0]
        .trim()
    : req.headers.host;
  return Boolean(host) && originHost === host;
}

function requiresJson(req) {
  const type = String(req.headers['content-type'] ?? '').toLowerCase();
  return type.startsWith('application/json');
}

function securityHeaders(req, res, settings) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  res.setHeader('x-dns-prefetch-control', 'off');
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = Boolean(req.socket.encrypted) || (settings.trustProxy && forwardedProto === 'https');
  if (settings.hsts && isHttps) {
    res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }
}

const KNOWN_API_ROUTES = new Set([
  '/api/health',
  '/api/ready',
  '/api/config',
  '/api/metrics',
  '/api/sample-capture',
  '/api/runs'
]);
const RUN_ACTIONS = new Set(['events', 'export.csv', 'export.json', 'traceability.csv', 'posts.csv']);

function normalizeRoute(pathname) {
  const match = pathname.match(/^\/api\/runs\/[^/]+(?:\/([^/]+))?$/);
  if (match) {
    if (!match[1]) return '/api/runs/:id';
    return RUN_ACTIONS.has(match[1]) ? `/api/runs/:id/${match[1]}` : '/api/runs/:id/unknown';
  }
  if (KNOWN_API_ROUTES.has(pathname)) return pathname;
  // Keep metric label cardinality bounded regardless of probe traffic.
  if (pathname.startsWith('/api/')) return '/api/unknown';
  return '/static';
}

async function readBody(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    throw httpError(`Request body is too large. Maximum size is ${limit} bytes.`, 413);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw httpError(`Request body is too large. Maximum size is ${limit} bytes.`, 413);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ValidationError('Request body must be valid JSON.');
  }
}

async function serveStatic(req, res, pathname) {
  let relative;
  try {
    relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return sendJson(res, 400, { error: { message: 'Malformed URL.' } });
  }
  const file = path.resolve(WEB_DIR, relative);
  if (!file.startsWith(WEB_DIR + path.sep) && file !== WEB_DIR) {
    return sendJson(res, 403, { error: { message: 'Forbidden.' } });
  }

  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return sendJson(res, 404, { error: { message: 'Not found.' } });
  }
  if (!stat.isFile()) return sendJson(res, 404, { error: { message: 'Not found.' } });

  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  const cacheControl = path.extname(file) === '.html' ? 'no-store' : 'no-cache';
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'cache-control': cacheControl });
    return res.end();
  }

  const data = await fs.readFile(file);
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': cacheControl,
    'content-length': data.length,
    etag,
    'last-modified': stat.mtime.toUTCString()
  });
  if (req.method === 'HEAD') return res.end();
  return res.end(data);
}

async function handleExport(runId, kind, store, res) {
  const run = await store.get(runId);
  if (!run) return sendJson(res, 404, { error: { message: 'Run not found.' } });
  const slug =
    String(run.phrase ?? 'run')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'run';
  const filename = `edxso-${slug}-${run.runId}`;
  if (kind === 'json') {
    const body = runJson(run);
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}.json"`
    });
    return res.end(body);
  }
  if (kind === 'traceability') {
    const body = traceabilityCsv(run);
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}-traceability.csv"`
    });
    return res.end(body);
  }
  if (kind === 'posts') {
    const body = postsCsv(run);
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}-posts.csv"`
    });
    return res.end(body);
  }
  const body = resultsCsv(run);
  res.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}-results.csv"`
  });
  return res.end(body);
}

function streamEvents(req, res, hub, store, runId, metrics) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  res.write('retry: 3000\n\n: connected\n\n');
  metrics.counter('edxso_sse_connections_total');

  const entry = hub.get(runId);
  const lastId =
    Number.parseInt(req.headers['last-event-id'] ?? req.url?.split('after=')[1] ?? '0', 10) || 0;

  if (entry) {
    for (const event of entry.events) {
      if (event.id > lastId) {
        res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
    }
  } else {
    // Server restarted or run already evicted: replay the stored result once.
    store
      .get(runId)
      .then((run) => {
        if (!run) {
          res.write(`event: error\ndata: ${JSON.stringify({ message: 'Unknown run.' })}\n\n`);
          return res.end();
        }
        res.write(`event: run\ndata: ${JSON.stringify({ type: 'run', status: run.status, result: run })}\n\n`);
        res.end();
      })
      .catch(() => res.end());
    return;
  }

  const unsubscribe = hub.subscribe(runId, (event) => {
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    if (event.type === 'run' && event.status !== 'running') {
      setTimeout(() => res.end(), 50);
    }
  });

  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
  heartbeat.unref?.();
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

export function createApp({
  store,
  settings = config,
  logger = noopLogger,
  metrics = new Metrics(),
  audit
} = {}) {
  const runStore = store ?? createStore(settings, logger);
  const hub = new RunHub();
  const auditLog =
    audit ?? new AuditLog({ file: settings.audit?.path, retentionDays: settings.audit?.retentionDays, logger });
  const runLimiter = new FixedWindowLimiter(settings.runRateLimit);
  const authLimiter = new FixedWindowLimiter(settings.authFailureLimit);
  const startedAt = Date.now();
  let activeRuns = 0;
  let sseConnections = 0;
  metrics.gauge('edxso_active_runs', {}, 0);
  metrics.gauge('edxso_sse_connections', {}, 0);

  const pruneTimer = setInterval(() => hub.prune(), 10 * 60 * 1000);
  pruneTimer.unref?.();

  const server = http.createServer();

  const listener = async (req, res) => {
    const requestId = requestIdFor(req);
    const started = process.hrtime.bigint();
    let pathname = '/';
    let route = '/static';
    let actor = 'anonymous';

    res.setHeader('x-request-id', requestId);
    securityHeaders(req, res, settings);

    let finalized = false;
    const finalize = () => {
      if (finalized) return;
      finalized = true;
      const durationSeconds = Number(process.hrtime.bigint() - started) / 1e9;
      metrics.counter('edxso_http_requests_total', {
        method: req.method ?? 'GET',
        route,
        status: String(res.statusCode)
      });
      metrics.observe('edxso_http_request_duration_seconds', durationSeconds, {
        method: req.method ?? 'GET',
        route
      });
      logger.info('http request', {
        requestId,
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs: Math.round(durationSeconds * 1000),
        actor
      });
    };
    res.on('finish', finalize);
    res.on('close', finalize);

    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      pathname = url.pathname;
      route = normalizeRoute(pathname);

      // Liveness and readiness stay open so orchestrators and load balancers work.
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          status: 'ok',
          time: new Date().toISOString(),
          version: settings.version ?? '1.0.0',
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000)
        });
      }

      if (pathname === '/api/ready' && req.method === 'GET') {
        const storage = await runStore.healthCheck();
        return sendJson(res, storage ? 200 : 503, {
          status: storage ? 'ready' : 'unavailable',
          checks: { storage }
        });
      }

      // ── Authentication ────────────────────────────────────────────────
      if (settings.auth?.enabled) {
        const ip = clientIp(req, settings);
        const blocked = authLimiter.isBlocked(ip);
        if (blocked.blocked) {
          res.setHeader('retry-after', String(Math.max(1, Math.ceil(blocked.retryAfterMs / 1000))));
          return sendJson(res, 429, { error: { message: 'Too many failed sign-in attempts. Wait and try again.' } });
        }

        const authResult = authenticate(req, settings);
        if (!authResult.ok) {
          authLimiter.hit(ip);
          metrics.counter('edxso_auth_failures_total', { method: req.method ?? 'GET' });
          auditLog.record('auth.failure', { requestId, ip, path: pathname, method: req.method });
          setAuthChallenge(res, settings);
          return sendJson(res, 401, { error: { message: 'Authentication required.' } });
        }
        authLimiter.reset(ip);
        actor = authResult.actor;
      }

      // ── Metrics ──────────────────────────────────────────────────────
      if (pathname === '/api/metrics' && req.method === 'GET') {
        if (!settings.metricsEnabled) {
          return sendJson(res, 404, { error: { message: 'Unknown API endpoint.' } });
        }
        res.writeHead(200, {
          'content-type': 'text/plain; version=0.0.4; charset=utf-8',
          'cache-control': 'no-store'
        });
        return res.end(metrics.render());
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        return sendJson(res, 200, {
          demoPhrase: settings.demoPhrase,
          phrases: ['K12 B2B Sales', 'school ERP procurement', 'school leadership', 'admissions growth'],
          modes: providerCatalog(),
          stages: STAGE_DEFINITIONS,
          weights: settings.weights,
          retentionDays: settings.retentionDays,
          authEnabled: Boolean(settings.auth?.enabled),
          production: Boolean(settings.isProduction),
          serverless: Boolean(settings.serverless),
          persistent: Boolean(settings.redis?.url && settings.redis?.token),
          ai: {
            embeddings: embeddingsPreferRemote() ? `openai:${settings.embeddings.model}` : 'local:concept-hash-v1',
            llm: llmIsConfigured() ? settings.llm.model : null
          },
          disclaimer:
            'LinkedIn has no public API for phrase-based post search or comments. This app works from a labelled demo dataset, a user-supplied capture, or a licensed provider adapter. It never bypasses authentication, CAPTCHA or rate limits.'
        });
      }

      if (pathname === '/api/sample-capture' && req.method === 'GET') {
        const sample = JSON.parse(await fs.readFile(SAMPLE_CAPTURE_PATH, 'utf8'));
        return sendJson(res, 200, sample);
      }

      // Browser-side CSV/JSON export for serverless deployments (no round trip).
      const sharedModule = SHARED_MODULES.get(pathname);
      if (sharedModule && (req.method === 'GET' || req.method === 'HEAD')) {
        const data = await fs.readFile(sharedModule);
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-cache',
          'content-length': data.length
        });
        return req.method === 'HEAD' ? res.end() : res.end(data);
      }

      if (pathname === '/api/runs' && req.method === 'GET') {
        return sendJson(res, 200, { runs: await runStore.list(25) });
      }

      if (pathname === '/api/runs' && req.method === 'POST') {
        if (!requiresJson(req)) {
          throw httpError('Content-Type must be application/json.', 415);
        }
        if (!sameOrigin(req, settings)) {
          throw httpError('Cross-origin requests are not allowed.', 403);
        }

        const ip = clientIp(req, settings);
        const limit = runLimiter.hit(ip);
        if (!limit.allowed) {
          res.setHeader('retry-after', String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))));
          return sendJson(res, 429, { error: { message: 'Too many runs. Wait a minute and try again.' } });
        }

        const body = (await readBody(req, settings.maxBodyBytes)) ?? {};
        if (activeRuns >= settings.maxConcurrentRuns) {
          res.setHeader('retry-after', '5');
          return sendJson(res, 429, {
            error: { message: 'The run queue is full. Try again in a few seconds.' }
          });
        }

        const phrase = typeof body.phrase === 'string' ? body.phrase : '';
        const mode = typeof body.mode === 'string' ? body.mode : 'demo';
        const capture = body.capture ?? null;
        const wait = url.searchParams.get('wait') === '1' || body.wait === true;
        const runId = `run_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
        const entry = hub.ensure(runId);
        entry.status = 'running';

        activeRuns += 1;
        metrics.gauge('edxso_active_runs', {}, activeRuns);
        const runStarted = Date.now();
        auditLog.record('run.started', { requestId, runId, phrase, mode, actor, ip });

        const execute = async () => {
          try {
            const run = await runPipeline({
              runId,
              phrase,
              mode,
              capture,
              onEvent: (event) => hub.publish(runId, event)
            });
            await runStore.save(run);
            entry.run = run;
            metrics.counter('edxso_runs_total', { status: 'complete' });
            metrics.observe('edxso_run_duration_seconds', (Date.now() - runStarted) / 1000, {
              status: 'complete'
            });
            auditLog.record('run.completed', {
              requestId,
              runId,
              phrase: run.phrase,
              mode: run.mode,
              actor,
              posts: run.counts?.posts,
              people: run.counts?.uniqueProfiles,
              durationMs: run.durationMs
            });
            return run;
          } catch (error) {
            metrics.counter('edxso_runs_total', { status: 'failed' });
            metrics.observe('edxso_run_duration_seconds', (Date.now() - runStarted) / 1000, {
              status: 'failed'
            });
            if (error.run) {
              await runStore.save(error.run).catch(() => {});
              entry.run = error.run;
            }
            auditLog.record('run.failed', {
              requestId,
              runId,
              phrase,
              mode,
              actor,
              error: serializeError(error)
            });
            throw error;
          } finally {
            activeRuns = Math.max(0, activeRuns - 1);
            metrics.gauge('edxso_active_runs', {}, activeRuns);
            entry.updatedAt = Date.now();
            setTimeout(() => hub.prune(), 60_000).unref?.();
          }
        };

        if (wait) {
          try {
            const run = await execute();
            return sendJson(res, 200, { run });
          } catch (error) {
            const statusCode = error.statusCode ?? 500;
            return sendJson(res, statusCode, {
              error: { message: error.message, details: error.details ?? null },
              run: error.run ?? null
            });
          }
        }

        execute().catch(() => {
          /* failures are published to the hub and persisted as failed runs */
        });
        return sendJson(res, 202, { runId, status: 'running', eventsUrl: `/api/runs/${runId}/events` });
      }

      const runMatch = pathname.match(
        /^\/api\/runs\/([^/]+)(?:\/(events|export\.csv|export\.json|traceability\.csv|posts\.csv))?$/
      );
      if (runMatch) {
        const [, runId, action] = runMatch;

        if (!action && req.method === 'DELETE') {
          const existing = await runStore.get(runId);
          if (!existing) return sendJson(res, 404, { error: { message: 'Run not found.' } });
          await runStore.delete(runId);
          hub.remove(runId);
          metrics.counter('edxso_runs_deleted_total');
          auditLog.record('run.deleted', {
            requestId,
            runId,
            actor,
            ip: clientIp(req, settings)
          });
          return sendJson(res, 200, { deleted: true, runId });
        }

        if (action === 'events' && req.method === 'GET') {
          sseConnections += 1;
          metrics.gauge('edxso_sse_connections', {}, sseConnections);
          res.on('close', () => {
            sseConnections = Math.max(0, sseConnections - 1);
            metrics.gauge('edxso_sse_connections', {}, sseConnections);
          });
          return streamEvents(req, res, hub, runStore, runId, metrics);
        }

        if (!action && req.method === 'GET') {
          const live = hub.get(runId);
          const run = (live?.run ?? null) || (await runStore.get(runId));
          if (!run) return sendJson(res, 404, { error: { message: 'Run not found.' } });
          return sendJson(res, 200, { run, live: Boolean(live) });
        }

        if (action && req.method === 'GET') {
          const kind = action === 'export.csv' ? 'results' : action === 'export.json' ? 'json' : action.replace('.csv', '');
          return handleExport(runId, kind, runStore, res);
        }
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: { message: 'Unknown API endpoint.' } });
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        return serveStatic(req, res, pathname);
      }

      return sendJson(res, 405, { error: { message: 'Method not allowed.' } });
    } catch (error) {
      const statusCode = error.statusCode ?? 500;
      if (statusCode >= 500) {
        logger.error('request failed', {
          requestId,
          method: req.method,
          path: pathname,
          error: serializeError(error),
          stack: settings.isProduction ? undefined : error.stack
        });
      }
      if (!res.headersSent) {
        const message =
          statusCode >= 500 && settings.isProduction
            ? 'Internal server error.'
            : error.message || 'Unexpected server error.';
        sendJson(res, statusCode, {
          error: { message, details: error.details ?? null, requestId }
        });
      } else {
        res.end();
      }
    }
  };

  server.on('request', listener);
  server.requestTimeout = settings.requestTimeoutMs;
  server.headersTimeout = Math.min(settings.requestTimeoutMs, 15_000);
  server.keepAliveTimeout = 65_000;

  server.on('clientError', (_error, socket) => {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    }
  });

  async function waitForIdle(timeoutMs = settings.shutdownTimeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (activeRuns > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return activeRuns === 0;
  }

  return {
    server,
    listener,
    store: runStore,
    hub,
    metrics,
    audit: auditLog,
    waitForIdle,
    getActiveRuns: () => activeRuns,
    close: () => {
      clearInterval(pruneTimer);
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

export async function startServer() {
  const validation = validateRuntimeConfig(config);
  if (!validation.ok) {
    throw new Error(`Refusing to start with an invalid configuration:\n- ${validation.errors.join('\n- ')}`);
  }

  const logger = createLogger({ format: config.logFormat, level: config.logLevel });
  const audit = new AuditLog({ file: config.audit.path, retentionDays: config.audit.retentionDays, logger });
  await audit.init();

  const store = createStore(config, logger);
  await store.init();

  const app = createApp({ store, settings: config, logger, audit });
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      app.server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      app.server.off('error', onError);
      resolve();
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(config.port, config.host);
  });
  const address = app.server.address();

  const cleanupTimer = setInterval(async () => {
    try {
      const result = await store.cleanup();
      if (result.removed > 0) logger.info('retention sweep', { removed: result.removed });
    } catch (error) {
      logger.warn('retention sweep failed', { error: error.message });
    }
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();

  logger.info('server started', {
    url: `http://${config.host}:${address.port}`,
    env: config.env,
    version: config.version,
    auth: config.auth.enabled ? 'basic' : 'disabled',
    embeddings: embeddingsPreferRemote() ? config.embeddings.model : 'local:concept-hash-v1',
    llm: llmIsConfigured() ? config.llm.model : 'off',
    retentionDays: config.retentionDays,
    store: config.redis?.url ? 'redis' : 'file',
    audit: config.audit.path ? 'enabled' : 'disabled'
  });
  if (!config.auth.enabled) {
    logger.warn('authentication is disabled', { hint: 'Set AUTH_USERNAME and AUTH_PASSWORD before exposing this service.' });
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });
    audit.record('server.stop', { signal });
    clearInterval(cleanupTimer);

    const forced = setTimeout(() => {
      logger.error('graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, config.shutdownTimeoutMs + 5_000);
    forced.unref?.();

    const serverClosed = new Promise((resolve) => app.server.close(() => resolve()));
    const idle = await app.waitForIdle(config.shutdownTimeoutMs);
    app.server.closeAllConnections?.();
    await Promise.race([serverClosed, new Promise((resolve) => setTimeout(resolve, 2_000))]);
    await audit.close();
    clearTimeout(forced);
    process.exit(idle ? 0 : 1);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled rejection', { error: serializeError(reason) });
    shutdown('unhandledRejection');
  });
  process.on('uncaughtException', (error) => {
    logger.error('uncaught exception', { error: serializeError(error), stack: error.stack });
    shutdown('uncaughtException');
  });

  return { server: app.server, store, app };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.js')) {
  startServer().catch((error) => {
    console.error('Failed to start server:', error.message);
    process.exit(1);
  });
}
