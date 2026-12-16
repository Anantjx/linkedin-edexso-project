import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { extractCommenters } from './extraction/commenters.js';
import { analyzeCommenters } from './analysis/analyze.js';
import { rankAnalyses } from './ranking/rank.js';
import { getProvider, validatePhrase } from './discovery/index.js';
import { ValidationError } from './lib/errors.js';

const STAGE_DEFINITIONS = [
  { id: 'phrase_input', name: 'Phrase input', description: 'Validate and normalise the search phrase.' },
  { id: 'post_discovery', name: 'Post discovery', description: 'Find the 5 most recent posts containing the phrase.' },
  { id: 'commenter_extraction', name: 'Commenter extraction', description: 'Collect every commenter profile and de-duplicate across posts.' },
  { id: 'ai_analysis', name: 'AI analysis', description: 'Embed professional context, detect school-ecosystem signals and classify each person.' },
  { id: 'ranking', name: 'Ranking', description: 'Blend semantic, indicator, role-depth and engagement signals.' },
  { id: 'results', name: 'Results', description: 'Package ranked profiles with post traceability and exports.' }
];

function stageRecord(definition) {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    status: 'pending',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    summary: ''
  };
}

/**
 * Runs the six-stage pipeline. `onEvent` receives { type, runId, ... } events
 * so the HTTP layer can stream progress over SSE and the CLI can print it.
 */
export async function runPipeline({
  runId = `run_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
  phrase,
  mode = 'demo',
  capture = null,
  weights = config.weights,
  onEvent = () => {},
  now = () => Date.now()
}) {
  const startedAt = new Date(now()).toISOString();
  const startedTime = now();
  const stages = STAGE_DEFINITIONS.map(stageRecord);
  const warnings = [];
  let status = 'running';

  const emit = (event) => {
    try {
      onEvent({ runId, at: new Date(now()).toISOString(), ...event });
    } catch {
      /* progress listeners must never break the pipeline */
    }
  };

  const stage = (id) => stages.find((entry) => entry.id === id);

  const execute = async (id, worker, summaryFn) => {
    const record = stage(id);
    record.status = 'running';
    record.startedAt = new Date(now()).toISOString();
    emit({ type: 'stage', stage: record.id, status: 'running', name: record.name, index: stages.indexOf(record) + 1, total: stages.length });
    const stageStart = now();
    try {
      const value = await worker();
      record.durationMs = now() - stageStart;
      record.status = 'complete';
      record.finishedAt = new Date(now()).toISOString();
      record.summary = typeof summaryFn === 'function' ? summaryFn(value) : String(summaryFn ?? '');
      emit({
        type: 'stage',
        stage: record.id,
        status: 'complete',
        name: record.name,
        index: stages.indexOf(record) + 1,
        total: stages.length,
        summary: record.summary,
        durationMs: record.durationMs
      });
      return value;
    } catch (error) {
      record.durationMs = now() - stageStart;
      record.status = 'failed';
      record.finishedAt = new Date(now()).toISOString();
      record.summary = error.message;
      emit({
        type: 'stage',
        stage: record.id,
        status: 'failed',
        name: record.name,
        index: stages.indexOf(record) + 1,
        total: stages.length,
        summary: error.message
      });
      throw error;
    }
  };

  emit({ type: 'run', status: 'running', phrase: phrase ?? null, mode });

  try {
    const cleanPhrase = await execute(
      'phrase_input',
      async () => validatePhrase(phrase),
      (value) => `Phrase accepted: “${value}”`
    );

    const provider = getProvider(mode);
    const discovery = await execute(
      'post_discovery',
      async () => {
        const result = await provider.discover(cleanPhrase, { limit: 5, capture });
        if (result.posts.length === 0) {
          throw new ValidationError(
            `No posts containing “${cleanPhrase}” were found in the ${result.source.label}. Try a school/K12 phrase or supply your own capture.`
          );
        }
        return result;
      },
      (value) => `${value.posts.length} post${value.posts.length === 1 ? '' : 's'} discovered via ${value.source.label}`
    );

    if (discovery.posts.length < 5) {
      warnings.push(
        `Only ${discovery.posts.length} post(s) matched the phrase and data source. The brief asks for 5 recent posts; completeness is limited by the source.`
      );
    }

    const extraction = await execute(
      'commenter_extraction',
      async () => {
        const result = extractCommenters(discovery.posts, { maxCommenters: config.maxCommenters });
        if (result.stats.uniqueProfiles === 0) {
          throw new ValidationError('No commenters with a usable profile URL were found in the discovered posts.');
        }
        return result;
      },
      (value) =>
        `${value.stats.commentsSeen} comments → ${value.stats.uniqueProfiles} unique profiles (${value.stats.duplicatesMerged} repeat comment(s) merged)`
    );

    for (const skipped of extraction.stats.skipped) {
      warnings.push(
        `Skipped ${skipped.name} on ${skipped.postUrl ?? 'a post'}: ${skipped.reason.replaceAll('_', ' ')}.`
      );
    }
    if (discovery.source.isSynthetic) {
      warnings.push(
        'This run uses clearly labelled synthetic demo profiles (demo.invalid). Nothing here represents a real person; do not contact them.'
      );
    }

    const analysis = await execute(
      'ai_analysis',
      async () =>
        analyzeCommenters({
          phrase: cleanPhrase,
          commenters: extraction.commenters,
          posts: discovery.posts,
          weights,
          log: (message) => warnings.push(message)
        }),
      (value) =>
        `${value.analyses.length} profiles analysed · embeddings: ${value.meta.embeddingBackend}${value.meta.llmUsed ? ` · LLM: ${value.meta.llmModel}` : ' · LLM: off'}`
    );

    const ranked = await execute(
      'ranking',
      async () => rankAnalyses(analysis.analyses),
      (value) =>
        `${value.results.length} people ranked · ${value.summary.tierA} tier A, ${value.summary.tierB} tier B, ${value.summary.tierC} tier C`
    );

    const postCommentCounts = new Map(extraction.stats.perPost.map((entry) => [entry.postId, entry]));
    const posts = discovery.posts.map((post) => {
      const stats = postCommentCounts.get(post.id) ?? { commenterCount: 0, sample: [] };
      return {
        id: post.id,
        url: post.url,
        author: post.author,
        postedAt: post.postedAt,
        snippet: post.snippet,
        commenterCount: stats.commenterCount,
        sampleCommenters: stats.sample,
        isSynthetic: Boolean(post.isSynthetic),
        source: post.source ?? mode
      };
    });

    const run = {
      schemaVersion: '1.0',
      runId,
      status: 'complete',
      phrase: cleanPhrase,
      mode,
      createdAt: startedAt,
      completedAt: new Date(now()).toISOString(),
      durationMs: now() - startedTime,
      source: {
        ...discovery.source,
        limitations: discovery.limitations ?? []
      },
      stages,
      posts,
      commenters: extraction.commenters.map((person) => ({
        id: person.id,
        name: person.name,
        profileUrl: person.profileUrl,
        headline: person.headline,
        role: person.role,
        organisation: person.organisation,
        location: person.location,
        about: person.about,
        isSynthetic: person.isSynthetic,
        postsCount: person.postsCount,
        commentCount: person.commentCount,
        comments: person.comments
      })),
      results: ranked.results,
      counts: {
        posts: posts.length,
        comments: extraction.stats.commentsSeen,
        uniqueProfiles: extraction.stats.uniqueProfiles,
        returnedProfiles: extraction.stats.returnedProfiles,
        postsWithCommenters: posts.filter((post) => post.commenterCount > 0).length,
        tierA: ranked.summary.tierA,
        tierB: ranked.summary.tierB,
        tierC: ranked.summary.tierC,
        duplicatesMerged: extraction.stats.duplicatesMerged
      },
      summary: ranked.summary,
      meta: {
        weights,
        analysis: analysis.meta,
        dataAccess: discovery.source.compliance,
        accessMethod: discovery.source.accessMethod ?? (mode === 'demo' ? 'Static synthetic fixture bundled with the app' : 'Operator supplied'),
        disclaimer:
          mode === 'demo'
            ? 'Synthetic demo data. Person names, organisations and URLs are fictional; no real LinkedIn data was accessed.'
            : 'Derived from the operator-supplied capture. Verify each profile before outreach and follow applicable data-protection rules.'
      },
      warnings: [...new Set(warnings)]
    };

    await execute(
      'results',
      async () => run,
      () => `${posts.length} posts · ${run.counts.uniqueProfiles} unique commenters · top match ${ranked.results[0]?.name ?? 'n/a'} (${ranked.results[0]?.score ?? 0})`
    );

    emit({ type: 'run', status: 'complete', runId, result: run });
    return run;
  } catch (error) {
    status = 'failed';
    const failed = {
      schemaVersion: '1.0',
      runId,
      status,
      phrase: typeof phrase === 'string' ? phrase : '',
      mode,
      createdAt: startedAt,
      completedAt: new Date(now()).toISOString(),
      durationMs: now() - startedTime,
      stages,
      posts: [],
      commenters: [],
      results: [],
      warnings: [...new Set(warnings)],
      error: {
        name: error.name ?? 'Error',
        message: error.message,
        statusCode: error.statusCode ?? 500
      }
    };
    emit({ type: 'run', status: 'failed', runId, error: failed.error });
    throw Object.assign(error, { run: failed });
  }
}

export { STAGE_DEFINITIONS };
