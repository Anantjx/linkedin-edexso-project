import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config, validateRuntimeConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { RunStore } from '../src/store.js';

async function startApp(t, overrides = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'edxso-prod-'));
  const store = new RunStore({ dataDir: dir, retentionDays: 30 });
  await store.init();
  const settings = {
    ...config,
    isProduction: false,
    allowUnauthenticated: false,
    auth: { ...config.auth, enabled: false, username: '', password: '', token: '' },
    audit: { path: '', retentionDays: 90 },
    ...overrides
  };
  const app = createApp({ store, settings });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { app, baseUrl, dir, settings };
}

const basic = (username, password) =>
  `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;

test('authentication protects the UI and API but not health/readiness', async (t) => {
  const { baseUrl } = await startApp(t, {
    auth: {
      enabled: true,
      username: 'admin',
      password: 'supersecret123',
      token: 'api-token-value',
      realm: 'EDXSO Signal Desk'
    }
  });

  const denied = await fetch(`${baseUrl}/api/runs`);
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('www-authenticate'), /Basic realm=/);

  const deniedPage = await fetch(`${baseUrl}/`);
  assert.equal(deniedPage.status, 401);

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);

  const ready = await fetch(`${baseUrl}/api/ready`);
  assert.equal(ready.status, 200);

  const basicOk = await fetch(`${baseUrl}/api/config`, {
    headers: { authorization: basic('admin', 'supersecret123') }
  });
  assert.equal(basicOk.status, 200);
  const configPayload = await basicOk.json();
  assert.equal(configPayload.authEnabled, true);

  const bearerOk = await fetch(`${baseUrl}/api/runs`, {
    headers: { authorization: 'Bearer api-token-value' }
  });
  assert.equal(bearerOk.status, 200);

  const wrong = await fetch(`${baseUrl}/api/runs`, {
    headers: { authorization: basic('admin', 'wrong-password') }
  });
  assert.equal(wrong.status, 401);
});

test('repeated auth failures are rate limited', async (t) => {
  const { baseUrl } = await startApp(t, {
    auth: {
      enabled: true,
      username: 'admin',
      password: 'supersecret123',
      token: '',
      realm: 'EDXSO'
    },
    authFailureLimit: { windowMs: 60_000, max: 2 }
  });

  for (let i = 0; i < 2; i += 1) {
    const response = await fetch(`${baseUrl}/api/runs`, {
      headers: { authorization: basic('admin', 'nope') }
    });
    assert.equal(response.status, 401);
  }
  const blocked = await fetch(`${baseUrl}/api/runs`, {
    headers: { authorization: basic('admin', 'nope') }
  });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers.get('retry-after'));
});

test('state-changing requests enforce JSON content type and same origin', async (t) => {
  const { baseUrl } = await startApp(t);

  const noType = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    body: '{"phrase":"K12 B2B Sales","mode":"demo"}'
  });
  assert.equal(noType.status, 415);

  const crossOrigin = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example'
    },
    body: JSON.stringify({ phrase: 'K12 B2B Sales', mode: 'demo' })
  });
  assert.equal(crossOrigin.status, 403);
});

test('runs can be deleted and deletion is audited', async (t) => {
  const { app, baseUrl, dir } = await startApp(t, {
    audit: { path: path.join(os.tmpdir(), `edxso-audit-${Date.now()}.log`), retentionDays: 90 }
  });
  const auditFile = app.audit.file;

  const runResponse = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phrase: 'K12 B2B Sales', mode: 'demo' })
  });
  assert.equal(runResponse.status, 200);
  const { run } = await runResponse.json();

  const deleted = await fetch(`${baseUrl}/api/runs/${run.runId}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).deleted, true);

  const missing = await fetch(`${baseUrl}/api/runs/${run.runId}`);
  assert.equal(missing.status, 404);

  await app.audit.close();
  const audit = await fs.readFile(auditFile, 'utf8');
  assert.match(audit, /"event":"run.started"/);
  assert.match(audit, /"event":"run.completed"/);
  assert.match(audit, /"event":"run.deleted"/);
  await fs.rm(auditFile, { force: true });
});

test('metrics, readiness and static revalidation work', async (t) => {
  const { baseUrl } = await startApp(t);

  const css = await fetch(`${baseUrl}/styles.css`);
  assert.equal(css.status, 200);
  const etag = css.headers.get('etag');
  assert.ok(etag);
  const revalidated = await fetch(`${baseUrl}/styles.css`, { headers: { 'if-none-match': etag } });
  assert.equal(revalidated.status, 304);

  const metrics = await fetch(`${baseUrl}/api/metrics`);
  assert.equal(metrics.status, 200);
  assert.match(metrics.headers.get('content-type'), /text\/plain/);
  const body = await metrics.text();
  assert.match(body, /edxso_http_requests_total/);
  assert.match(body, /edxso_active_runs 0/);
  assert.doesNotMatch(body, /Priya/);

  const marker = `probe-${Date.now()}`;
  await fetch(`${baseUrl}/api/${marker}`);
  await fetch(`${baseUrl}/api/runs/run_${marker}/what`);
  const after = await (await fetch(`${baseUrl}/api/metrics`)).text();
  assert.match(after, /route="\/api\/unknown"/);
  assert.match(after, /route="\/api\/runs\/:id\/unknown"/);
  assert.doesNotMatch(after, new RegExp(marker));

  const ready = await fetch(`${baseUrl}/api/ready`);
  const payload = await ready.json();
  assert.equal(payload.status, 'ready');
  assert.equal(payload.checks.storage, true);
});

test('runtime config validation refuses unsafe production settings', () => {
  const productionWithoutAuth = validateRuntimeConfig({
    ...config,
    isProduction: true,
    allowUnauthenticated: false,
    auth: { ...config.auth, enabled: false, username: '', password: '', token: '' }
  });
  assert.equal(productionWithoutAuth.ok, false);
  assert.match(productionWithoutAuth.errors.join(' '), /Authentication is required/);

  const weakPassword = validateRuntimeConfig({
    ...config,
    isProduction: true,
    auth: { enabled: true, username: 'admin', password: 'short', token: '', realm: 'x' }
  });
  assert.equal(weakPassword.ok, false);
  assert.match(weakPassword.errors.join(' '), /at least 12 characters/);

  const invalidPort = validateRuntimeConfig({ ...config, port: 99999 });
  assert.equal(invalidPort.ok, false);
  assert.match(invalidPort.errors.join(' '), /PORT/);

  const valid = validateRuntimeConfig({
    ...config,
    isProduction: true,
    auth: { enabled: true, username: 'admin', password: 'supersecret123', token: '', realm: 'x' }
  });
  assert.equal(valid.ok, true);

  const tokenOnly = validateRuntimeConfig({
    ...config,
    isProduction: true,
    auth: { enabled: true, username: '', password: '', token: 'api-only-token', realm: 'x' }
  });
  assert.equal(tokenOnly.ok, true);
});
