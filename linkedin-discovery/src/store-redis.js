import { gzipSync, gunzipSync } from 'node:zlib';
import { ValidationError, UpstreamError } from './lib/errors.js';

const RUN_ID = /^run_[a-z0-9]{6,40}$/i;
const PREFIX = 'edxso:run:';
const GZIP_MARKER = 'gz:';
const COMPRESS_ABOVE_BYTES = 512 * 1024;
const MAX_SCAN_KEYS = 300;

/**
 * Run store backed by a Redis REST endpoint (Upstash / Vercel Marketplace).
 * Keeps the same interface as the file store so the server does not care which
 * one is active. Values get a TTL, so retention is enforced by Redis itself.
 */
export class RedisRunStore {
  constructor({
    url,
    token,
    retentionDays = 30,
    fetchImpl = globalThis.fetch,
    logger = null,
    timeoutMs = 10_000
  } = {}) {
    this.url = url || '';
    this.token = token || '';
    this.retentionDays = retentionDays;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.timeoutMs = timeoutMs;
  }

  get enabled() {
    return Boolean(this.url && this.token);
  }

  key(runId) {
    return `${PREFIX}${this.validateId(runId)}`;
  }

  validateId(runId) {
    if (!RUN_ID.test(String(runId ?? ''))) throw new ValidationError('Invalid run id.');
    return runId;
  }

  /** Upstash REST: POST a JSON command array, read { result } or { error }. */
  async command(command) {
    if (!this.enabled) throw new UpstreamError('Redis is not configured.');

    let response;
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout?.(this.timeoutMs)
      });
    } catch (error) {
      throw new UpstreamError(`Redis request failed: ${error.message}`);
    }

    if (!response.ok) {
      throw new UpstreamError(`Redis responded with HTTP ${response.status}.`);
    }
    const payload = await response.json();
    if (payload?.error) throw new UpstreamError(`Redis error: ${payload.error}`);
    return payload?.result;
  }

  async init() {
    /* TTLs and SCAN need no schema setup. */
  }

  async save(run) {
    const key = this.key(run.runId);
    const json = JSON.stringify(run);
    const value =
      json.length > COMPRESS_ABOVE_BYTES
        ? `${GZIP_MARKER}${gzipSync(json).toString('base64')}`
        : json;
    const ttl = Math.max(60, Math.floor(this.retentionDays * 24 * 60 * 60));
    await this.command(['SET', key, value, 'EX', String(ttl)]);
    return run;
  }

  async get(runId) {
    const raw = await this.command(['GET', this.key(runId)]);
    if (!raw) return null;
    return decode(raw);
  }

  async list(limit = 25) {
    const keys = [];
    let cursor = '0';
    do {
      const page = await this.command(['SCAN', cursor, 'MATCH', `${PREFIX}*`, 'COUNT', '100']);
      if (!Array.isArray(page)) break;
      const [next, batch] = page;
      cursor = String(next ?? '0');
      if (Array.isArray(batch)) keys.push(...batch);
      if (keys.length >= MAX_SCAN_KEYS) break;
    } while (cursor !== '0');

    if (!keys.length) return [];
    const values = await this.command(['MGET', ...keys]);
    if (!Array.isArray(values)) return [];

    const summaries = [];
    for (const raw of values) {
      if (!raw) continue;
      try {
        const run = decode(raw);
        summaries.push({
          runId: run.runId,
          phrase: run.phrase,
          mode: run.mode,
          status: run.status,
          createdAt: run.createdAt,
          counts: run.counts ?? null,
          topScore: run.results?.[0]?.score ?? null,
          isSynthetic: Boolean(run.source?.isSynthetic)
        });
      } catch (error) {
        this.logger?.warn('skipping corrupt run record', { error: error.message });
      }
    }
    return summaries
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit);
  }

  async delete(runId) {
    await this.command(['DEL', this.key(runId)]);
  }

  async cleanup() {
    // Keys carry a TTL; nothing to sweep.
    return { removed: 0 };
  }

  async healthCheck() {
    try {
      const probe = `${PREFIX}health:${process.pid}:${Date.now()}`;
      await this.command(['SET', probe, 'ok', 'EX', '10']);
      return true;
    } catch (error) {
      this.logger?.warn('redis health check failed', { error: error.message });
      return false;
    }
  }
}

function decode(raw) {
  const text = String(raw);
  if (!text.startsWith(GZIP_MARKER)) return JSON.parse(text);
  return JSON.parse(gunzipSync(Buffer.from(text.slice(GZIP_MARKER.length), 'base64')).toString('utf8'));
}
