import fs from 'node:fs/promises';
import path from 'node:path';
import { postsCsv, resultsCsv, traceabilityCsv, runJson } from './export.js';
import { ValidationError } from './lib/errors.js';

const RUN_ID = /^run_[a-z0-9]{6,40}$/i;

export class RunStore {
  constructor({ dataDir, retentionDays = 30 }) {
    this.dataDir = dataDir;
    this.runsDir = path.join(dataDir, 'runs');
    this.retentionDays = retentionDays;
  }

  async init() {
    await fs.mkdir(this.runsDir, { recursive: true });
    await this.cleanup();
  }

  validateId(runId) {
    if (!RUN_ID.test(String(runId ?? ''))) throw new ValidationError('Invalid run id.');
    return runId;
  }

  fileFor(runId) {
    return path.join(this.runsDir, `${this.validateId(runId)}.json`);
  }

  async save(run) {
    this.validateId(run.runId);
    const file = this.fileFor(run.runId);
    const temp = `${file}.tmp`;
    await fs.writeFile(temp, runJson(run), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, file);

    if (run.status === 'complete') {
      const options = { encoding: 'utf8', mode: 0o600 };
      await fs.writeFile(path.join(this.runsDir, `${run.runId}.results.csv`), resultsCsv(run), options);
      await fs.writeFile(
        path.join(this.runsDir, `${run.runId}.traceability.csv`),
        traceabilityCsv(run),
        options
      );
      await fs.writeFile(path.join(this.runsDir, `${run.runId}.posts.csv`), postsCsv(run), options);
    }
    return run;
  }

  async get(runId) {
    try {
      const raw = await fs.readFile(this.fileFor(runId), 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async list(limit = 25) {
    let files = [];
    try {
      files = await fs.readdir(this.runsDir);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const summaries = [];
    for (const name of files.filter((entry) => entry.endsWith('.json') && entry.startsWith('run_'))) {
      try {
        const raw = await fs.readFile(path.join(this.runsDir, name), 'utf8');
        const run = JSON.parse(raw);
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
      } catch {
        /* ignore corrupt run files and keep listing */
      }
    }
    return summaries
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit);
  }

  /** Readiness probe: prove the runs directory is writable, then clean up. */
  async healthCheck() {
    const probe = path.join(this.runsDir, `.ready-${process.pid}-${Date.now()}`);
    try {
      await fs.writeFile(probe, 'ok', { encoding: 'utf8', mode: 0o600 });
      await fs.rm(probe, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  async delete(runId) {
    const base = this.fileFor(runId).replace(/\.json$/, '');
    for (const suffix of ['.json', '.results.csv', '.traceability.csv', '.posts.csv']) {
      await fs.rm(`${base}${suffix}`, { force: true });
    }
  }

  async cleanup(now = Date.now()) {
    if (!this.retentionDays || this.retentionDays <= 0) return { removed: 0 };
    const cutoff = now - this.retentionDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    let files = [];
    try {
      files = await fs.readdir(this.runsDir);
    } catch {
      return { removed: 0 };
    }
    for (const name of files) {
      const file = path.join(this.runsDir, name);
      try {
        const stat = await fs.stat(file);
        if (stat.mtimeMs < cutoff) {
          await fs.rm(file, { force: true });
          removed += 1;
        }
      } catch {
        /* ignore */
      }
    }
    return { removed };
  }
}
