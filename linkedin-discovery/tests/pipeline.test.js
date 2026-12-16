import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { runPipeline } from '../src/pipeline.js';
import { postsCsv, resultsCsv, runJson, traceabilityCsv } from '../src/export.js';
import { RunStore } from '../src/store.js';
import os from 'node:os';
import path from 'node:path';

let demoRun;

async function getDemoRun() {
  if (!demoRun) demoRun = await runPipeline({ phrase: 'K12 B2B Sales', mode: 'demo' });
  return demoRun;
}

test('demo pipeline fulfils the minimum working output', async () => {
  const run = await getDemoRun();
  assert.equal(run.status, 'complete');
  assert.equal(run.counts.posts, 5);
  assert.equal(run.counts.uniqueProfiles, 16);
  assert.equal(run.counts.comments, 31);
  assert.equal(run.counts.postsWithCommenters, 5);
  assert.ok(run.results.length <= run.counts.uniqueProfiles);

  for (const post of run.posts) {
    assert.match(post.url, /^https:\/\/demo\.invalid\/posts\//);
    assert.ok(post.author?.name);
    assert.ok(post.postedAt);
    assert.ok(post.snippet.length > 30);
    assert.ok(post.commenterCount > 0);
  }

  const postUrls = new Set(run.posts.map((post) => post.url));
  for (const person of run.results) {
    assert.ok(person.profileUrl, 'profile URL present');
    assert.ok(person.name);
    assert.ok(person.explanation.length > 20);
    assert.ok(person.outreachAngle.length > 10);
    assert.ok(person.score >= 0 && person.score <= 100);
    assert.ok(['A', 'B', 'C'].includes(person.tier));
    assert.ok(person.comments.length >= 1);
    for (const comment of person.comments) {
      assert.ok(postUrls.has(comment.postUrl), 'comment traces to a discovered post');
    }
    const contributionSum = Object.values(person.breakdown).reduce(
      (sum, part) => sum + part.contribution,
      0
    );
    assert.ok(Math.abs(contributionSum * 100 - person.score) < 0.3, 'breakdown adds up to score');
  }

  const scores = run.results.map((person) => person.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'results are sorted');
  assert.equal(run.results[0].tier, 'A');
  assert.ok(run.results.some((person) => person.tier === 'C'));

  const topNames = run.results.slice(0, 6).map((person) => person.name);
  assert.ok(topNames.includes('Priya Raghunathan'));
  assert.ok(topNames.includes('Ananya Bose'));
  assert.ok(!topNames.includes('Tanya Grover'));
  const tanya = run.results.find((person) => person.name === 'Tanya Grover');
  assert.equal(tanya.tier, 'C');

  assert.match(run.meta.disclaimer, /synthetic/i);
  assert.equal(run.source.isSynthetic, true);
  assert.ok(run.warnings.some((warning) => /synthetic/i.test(warning)));
});

test('exports preserve post-to-commenter traceability', async () => {
  const run = await getDemoRun();
  const results = resultsCsv(run).trimEnd().split(/\r?\n/);
  assert.equal(results.length, run.results.length + 1);
  assert.match(results[0], /^rank,score,tier,name,profile_url/);
  for (const post of run.posts) {
    assert.ok(results.some((row) => row.includes(post.url)), 'each post URL appears in results CSV');
  }

  const trace = traceabilityCsv(run).trimEnd().split(/\r?\n/);
  assert.equal(trace.length, run.counts.comments + 1);
  for (const person of run.results) {
    assert.ok(trace.some((row) => row.includes(person.profileUrl)), `${person.name} appears in trace CSV`);
  }

  const posts = postsCsv(run).trimEnd().split(/\r?\n/);
  assert.equal(posts.length, run.posts.length + 1);

  const json = JSON.parse(runJson(run));
  assert.equal(json.schemaVersion, '1.0');
  assert.equal(json.results[0].rank, 1);
  assert.ok(json.stages.every((stage) => stage.status === 'complete'));
  assert.ok(json.stages.every((stage) => stage.durationMs >= 0));
});

test('supplied capture mode works end to end and merges repeat commenters', async () => {
  const capture = JSON.parse(
    await fs.readFile(new URL('../src/data/sample-capture.json', import.meta.url), 'utf8')
  );
  const run = await runPipeline({ phrase: 'K12 B2B sales', mode: 'supplied', capture });
  assert.equal(run.status, 'complete');
  assert.equal(run.counts.posts, 3);
  assert.equal(run.counts.uniqueProfiles, 5);
  assert.equal(run.counts.comments, 7);
  assert.ok(run.results.length === 5);
  const rhea = run.results.find((person) => person.name.includes('Rhea Kapoor'));
  assert.ok(rhea);
  assert.equal(rhea.postsCount, 2, 'repeat commenter merged across posts');
  assert.match(run.meta.disclaimer, /operator-supplied/i);
});

test('a phrase with no matching posts fails cleanly with a failed run record', async () => {
  await assert.rejects(
    () => runPipeline({ phrase: 'quantum welding internships', mode: 'demo' }),
    (error) => {
      assert.match(error.message, /No posts containing/);
      assert.equal(error.run.status, 'failed');
      const failedStage = error.run.stages.find((stage) => stage.status === 'failed');
      assert.equal(failedStage.id, 'post_discovery');
      return true;
    }
  );
});

test('invalid phrases and modes are rejected at the first stage', async () => {
  await assert.rejects(() => runPipeline({ phrase: 'x', mode: 'demo' }), /at least 2 characters/);
  await assert.rejects(() => runPipeline({ phrase: 'K12 B2B Sales', mode: 'nope' }), /Unknown discovery mode/);
});

test('run store persists JSON and CSV exports with restrictive naming', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'edxso-store-'));
  try {
    const store = new RunStore({ dataDir: dir, retentionDays: 30 });
    await store.init();
    const run = await getDemoRun();
    await store.save(run);

    const loaded = await store.get(run.runId);
    assert.equal(loaded.results.length, run.results.length);

    const files = await fs.readdir(store.runsDir);
    assert.ok(files.includes(`${run.runId}.json`));
    assert.ok(files.includes(`${run.runId}.results.csv`));
    assert.ok(files.includes(`${run.runId}.traceability.csv`));
    assert.ok(files.includes(`${run.runId}.posts.csv`));

    const list = await store.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].phrase, 'K12 B2B Sales');

    await assert.rejects(() => store.get('../../etc/passwd'), /Invalid run id/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
