import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { RedisRunStore } from '../src/store-redis.js';
import { createStore } from '../src/create-store.js';
import { UpstreamError, ValidationError } from '../src/lib/errors.js';

async function fakeRedis(t, { fail = false } = {}) {
  const values = new Map();
  const server = http.createServer(async (req, res) => {
    if (fail) {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'boom' }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const command = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const [name, ...args] = command;
    let result = null;
    if (name === 'SET') {
      const [key, value, , ttl] = args;
      values.set(key, value);
      result = 'OK';
      if (ttl) values.set(`${key}:ttl`, String(ttl));
    } else if (name === 'GET') {
      result = values.get(args[0]) ?? null;
    } else if (name === 'DEL') {
      result = values.delete(args[0]) ? 1 : 0;
    } else if (name === 'MGET') {
      result = args.map((key) => values.get(key) ?? null);
    } else if (name === 'SCAN') {
      const matchIndex = args.indexOf('MATCH');
      const prefix = String(args[matchIndex + 1] ?? '*').replace(/\*$/, '');
      const keys = [...values.keys()].filter((key) => !key.endsWith(':ttl') && key.startsWith(prefix));
      result = ['0', keys];
    } else {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: `unknown command ${name}` }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, values };
}

const run = (runId, createdAt = new Date().toISOString(), extra = {}) => ({
  runId,
  phrase: 'K12 B2B Sales',
  mode: 'demo',
  status: 'complete',
  createdAt,
  counts: { posts: 5, uniqueProfiles: 16 },
  results: [{ score: 84.6 }],
  source: { isSynthetic: true },
  ...extra
});

test('redis store saves, reads, lists and deletes runs', async (t) => {
  const { url, values } = await fakeRedis(t);
  const store = new RedisRunStore({ url, token: 'token', retentionDays: 30 });

  await store.save(run('run_aaaaaaaaaaaa'));
  await store.save(run('run_bbbbbbbbbbbb', '2026-01-01T00:00:00.000Z'));

  const loaded = await store.get('run_aaaaaaaaaaaa');
  assert.equal(loaded.phrase, 'K12 B2B Sales');

  const list = await store.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].runId, 'run_aaaaaaaaaaaa'); // newest first
  assert.equal(list[0].topScore, 84.6);
  assert.equal(list[0].isSynthetic, true);

  const ttl = values.get('edxso:run:run_aaaaaaaaaaaa:ttl');
  assert.equal(ttl, String(30 * 24 * 60 * 60));

  await store.delete('run_aaaaaaaaaaaa');
  assert.equal(await store.get('run_aaaaaaaaaaaa'), null);
  assert.equal(await store.healthCheck(), true);
});

test('redis store compresses large records and survives the round trip', async (t) => {
  const { url } = await fakeRedis(t);
  const store = new RedisRunStore({ url, token: 'token' });
  const big = run('run_cccccccccccc', new Date().toISOString(), {
    results: [{ score: 79.2, note: 'x'.repeat(600 * 1024) }]
  });
  await store.save(big);
  const loaded = await store.get('run_cccccccccccc');
  assert.equal(loaded.results[0].note.length, 600 * 1024);
  assert.equal(loaded.results[0].score, 79.2);
});

test('redis store rejects invalid ids and reports upstream failures', async (t) => {
  const { url } = await fakeRedis(t);
  const store = new RedisRunStore({ url, token: 'token' });
  assert.throws(() => store.key('../etc/passwd'), ValidationError);

  const broken = await fakeRedis(t, { fail: true });
  const failing = new RedisRunStore({ url: broken.url, token: 'token' });
  await assert.rejects(() => failing.get('run_aaaaaaaaaaaa'), UpstreamError);
  assert.equal(await failing.healthCheck(), false);
});

test('createStore picks redis only when both credentials exist', () => {
  const settings = {
    dataDir: 'data',
    retentionDays: 30,
    redis: { url: 'https://example.upstash.io', token: 'token' }
  };
  assert.equal(createStore(settings).constructor.name, 'RedisRunStore');

  const fileBacked = createStore({ ...settings, redis: { url: '', token: '' } });
  assert.equal(fileBacked.constructor.name, 'RunStore');
});
