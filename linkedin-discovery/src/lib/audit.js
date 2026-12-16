import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Append-only JSONL audit log. Writes are serialized through a promise chain so
 * concurrent runs cannot interleave partial lines. Failures never break requests.
 */
export class AuditLog {
  constructor({ file, retentionDays = 90, logger } = {}) {
    this.file = file || '';
    this.retentionDays = retentionDays;
    this.logger = logger;
    this.queue = Promise.resolve();
    this.enabled = Boolean(this.file);
  }

  async init() {
    if (!this.enabled) return;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    try {
      const stat = await fs.stat(this.file);
      const cutoff = Date.now() - this.retentionDays * 24 * 60 * 60 * 1000;
      if (stat.mtimeMs < cutoff) {
        // Retention: archive rather than silently discard history.
        await fs.rename(this.file, `${this.file}.${new Date().toISOString().slice(0, 10)}.old`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  record(event, fields = {}) {
    if (!this.enabled) return;
    const line = `${JSON.stringify({ ts: new Date().toISOString(), event, ...fields })}\n`;
    this.queue = this.queue
      .then(() => fs.appendFile(this.file, line, { encoding: 'utf8', mode: 0o600 }))
      .catch((error) => {
        this.logger?.warn('audit write failed', { error: error.message });
      });
  }

  async close() {
    await this.queue;
  }
}
