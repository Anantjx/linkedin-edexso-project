import { config, validateRuntimeConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { createStore } from '../src/create-store.js';
import { createLogger } from '../src/lib/logger.js';
import { Metrics } from '../src/lib/metrics.js';
import { AuditLog } from '../src/lib/audit.js';

// Vercel runs this file as one stateless Node function. The whole HTTP app is
// reused through its request listener; run storage is Redis when configured,
// otherwise the ephemeral /tmp directory.
const settings = { ...config, serverless: true };
const logger = createLogger({ format: settings.logFormat, level: settings.logLevel });
const validation = validateRuntimeConfig(settings);
const metrics = new Metrics();

let app = null;

if (validation.ok) {
  const store = createStore(settings, logger);
  await store.init();

  const audit = new AuditLog({
    file: settings.audit?.path,
    retentionDays: settings.audit?.retentionDays,
    logger
  });
  await audit.init();

  app = createApp({ store, settings, logger, metrics, audit });
  logger.info('serverless function ready', {
    store: settings.redis?.url ? 'redis' : 'ephemeral:/tmp',
    auth: settings.auth?.enabled ? 'on' : 'off',
    version: settings.version
  });
} else {
  logger.error('refusing to serve with invalid configuration', { errors: validation.errors });
}

export default function handler(req, res) {
  if (!app) {
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(
      JSON.stringify({
        error: {
          message: 'Service is misconfigured. Check the deployment environment variables.',
          details: validation.errors
        }
      })
    );
    return;
  }
  return app.listener(req, res);
}
