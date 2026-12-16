import { RunStore } from './store.js';
import { RedisRunStore } from './store-redis.js';

/**
 * File store for long-running servers, Redis for serverless (Vercel).
 * Falling back to the file store on Vercel writes to /tmp, which is ephemeral
 * but still lets a demo run and its exports work within the same instance.
 */
export function createStore(settings, logger = null) {
  if (settings.redis?.url && settings.redis?.token) {
    return new RedisRunStore({
      url: settings.redis.url,
      token: settings.redis.token,
      retentionDays: settings.retentionDays,
      logger
    });
  }
  return new RunStore({
    dataDir: settings.dataDir,
    retentionDays: settings.retentionDays
  });
}
