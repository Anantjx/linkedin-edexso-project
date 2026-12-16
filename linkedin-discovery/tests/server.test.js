import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { RunStore } from '../src/store.js';

let server;
let baseUrl;
let dir;

test.before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'edxso-server-'));
  const store = new RunStore({ dataDir: dir, retentionDays: 30 });
  await store.init();
  const app = createApp({ store });
  server = app.server;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(dir, { recursive: true, force: true });
});

test('health endpoint responds', async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.status, 'ok');
});

test('index page and assets are served', async () => {
  const page = await fetch(`${baseUrl}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src/);
  const html = await page.text();
  assert.match(html, /EDXSO/);
  assert.match(html, /School Influencer Discovery/);

  const css = await fetch(`${baseUrl}/styles.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const traversal = await fetch(`${baseUrl}/..%2Fpackage.json`);
  assert.notEqual(traversal.status, 200);
});

test('full run via HTTP with synchronous wait returns ranked results and exports', async () => {
  const response = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phrase: 'K12 B2B Sales', mode: 'demo' })
  });
  assert.equal(response.status, 200);
  const { run } = await response.json();
  assert.equal(run.status, 'complete');
  assert.equal(run.counts.posts, 5);
  assert.equal(run.counts.uniqueProfiles, 16);
  assert.equal(run.results[0].rank, 1);

  const csv = await fetch(`${baseUrl}/api/runs/${run.runId}/export.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /attachment/);
  const csvText = await csv.text();
  assert.match(csvText, /^rank,score,tier,name,profile_url/);
  assert.ok(csvText.includes('Priya Raghunathan'));

  const trace = await fetch(`${baseUrl}/api/runs/${run.runId}/traceability.csv`);
  assert.equal(trace.status, 200);
  assert.ok((await trace.text()).includes(run.posts[0].url));

  const json = await fetch(`${baseUrl}/api/runs/${run.runId}/export.json`);
  assert.equal(json.status, 200);
  const exported = await json.json();
  assert.equal(exported.runId, run.runId);

  const stored = await fetch(`${baseUrl}/api/runs/${run.runId}`);
  const storedPayload = await stored.json();
  assert.equal(storedPayload.run.results.length, run.results.length);

  const list = await fetch(`${baseUrl}/api/runs`);
  const listPayload = await list.json();
  assert.ok(listPayload.runs.some((entry) => entry.runId === run.runId));
});

test('supplied capture over HTTP uses the supplied profile URLs', async () => {
  const capture = JSON.parse(
    await fs.readFile(new URL('../src/data/sample-capture.json', import.meta.url), 'utf8')
  );
  const response = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phrase: 'K12 B2B sales', mode: 'supplied', capture })
  });
  assert.equal(response.status, 200);
  const { run } = await response.json();
  assert.equal(run.counts.posts, 3);
  assert.ok(run.results.every((person) => !person.isSynthetic || person.profileUrl.includes('example.com')));
});

test('invalid requests return structured errors', async () => {
  const badPhrase = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phrase: 'x', mode: 'demo' })
  });
  assert.equal(badPhrase.status, 400);
  const badPayload = await badPhrase.json();
  assert.match(badPayload.error.message, /at least 2 characters/);

  const badJson = await fetch(`${baseUrl}/api/runs?wait=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json'
  });
  assert.equal(badJson.status, 400);

  const unknown = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(unknown.status, 404);
});
