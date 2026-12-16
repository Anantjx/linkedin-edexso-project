const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STAGE_FALLBACK = [
  { id: 'phrase_input', name: 'Phrase input' },
  { id: 'post_discovery', name: 'Post discovery' },
  { id: 'commenter_extraction', name: 'Commenter extraction' },
  { id: 'ai_analysis', name: 'AI analysis' },
  { id: 'ranking', name: 'Ranking' },
  { id: 'results', name: 'Results' }
];

const state = {
  config: null,
  mode: 'demo',
  run: null,
  runId: null,
  eventSource: null,
  pollTimer: null,
  finished: false,
  activeTab: 'people',
  tier: 'ALL',
  query: ''
};

/* ── tiny DOM helper ───────────────────────────────────────────────── */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'style') el.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

function append(parent, children) {
  for (const child of children.flat(4)) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

function svgEl(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

const fmtDate = (iso) => {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 'date unavailable';
  return new Date(time).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

const fmtDateTime = (iso) => {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return 'time unavailable';
  return new Date(time).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const tierName = (tier) => (tier === 'A' ? 'Strong match' : tier === 'B' ? 'Worth a look' : 'Low priority');
const pretty = (text) => String(text ?? '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

let toastTimer = null;
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.hidden = false;
  requestAnimationFrame(() => node.classList.add('visible'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.classList.remove('visible');
    setTimeout(() => {
      node.hidden = true;
    }, 220);
  }, 2400);
}

/* ── boot ──────────────────────────────────────────────────────────── */

async function init() {
  try {
    const response = await fetch('/api/config');
    state.config = await response.json();
  } catch {
    state.config = { demoPhrase: 'K12 B2B Sales', phrases: ['K12 B2B Sales'], stages: STAGE_FALLBACK, weights: {} };
  }
  applyConfig();
  buildPipelineSkeleton();
  bindEvents();

  const runId = new URLSearchParams(location.search).get('run');
  if (runId) loadExistingRun(runId);
}

function applyConfig() {
  const config = state.config ?? {};
  const phrases = config.phrases ?? ['K12 B2B Sales'];
  $('#phrase').value = config.demoPhrase ?? phrases[0] ?? '';

  const suggestions = $('#suggestions');
  suggestions.textContent = '';
  for (const phrase of phrases.slice(0, 4)) {
    suggestions.appendChild(
      h('button', {
        class: 'suggestion',
        type: 'button',
        text: phrase,
        onclick: () => {
          $('#phrase').value = phrase;
          $('#phrase').focus();
        }
      })
    );
  }

  $('#retention-days').textContent = String(config.retentionDays ?? 30);
  $('#retention-pill').textContent = `Retention · ${config.retentionDays ?? 30} days`;
  if (config.serverless) {
    $('#env-pill').textContent = config.persistent ? 'Vercel · persistent' : 'Vercel · ephemeral';
    $('#env-pill').title = config.persistent
      ? 'Serverless deployment. Runs are stored in Redis with a TTL; share links and exports survive restarts.'
      : 'Serverless deployment without Redis. Runs are stored in /tmp, so share links and exports may disappear after a cold start.';
  } else {
    $('#env-pill').textContent = config.authEnabled
      ? 'Protected'
      : config.production
        ? 'Public demo · no auth'
        : 'Local · no auth';
    $('#env-pill').title = config.authEnabled
      ? 'Sign-in required. Requests are authenticated and audited.'
      : 'Authentication is disabled. Enable AUTH_USERNAME/AUTH_PASSWORD before exposing this service.';
  }

  const ai = config.ai ?? {};
  const embeddingLabel = ai.embeddings?.startsWith('local') ? 'Local embeddings' : 'Neural embeddings';
  $('#ai-pill').textContent = ai.llm ? `LLM · ${ai.llm}` : `Analysis · ${embeddingLabel}`;
  $('#ai-pill').title = ai.llm
    ? `LLM classification enabled (${ai.llm}). Embeddings: ${ai.embeddings}.`
    : `No LLM key configured. Deterministic concept embeddings plus taxonomy classification.`;

  if (config.disclaimer) $('#compliance-text').textContent = config.disclaimer;
}

function bindEvents() {
  $('#search-form').addEventListener('submit', startRun);

  $$('.mode-btn').forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  });

  $('#capture-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    $('#capture-text').value = text;
    validateCaptureText();
    event.target.value = '';
  });

  $('#capture-text').addEventListener('input', validateCaptureText);

  $('#load-sample').addEventListener('click', async () => {
    try {
      const response = await fetch('/api/sample-capture');
      const sample = await response.json();
      $('#capture-text').value = JSON.stringify(sample, null, 2);
      validateCaptureText();
      $('#capture-status').textContent = 'Example capture loaded · synthetic';
      $('#capture-status').className = 'capture-status ok';
      toast('Example capture loaded');
    } catch {
      toast('Could not load the example capture');
    }
  });

  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  $('#people-search').addEventListener('input', (event) => {
    state.query = event.target.value.trim().toLowerCase();
    renderPeople();
  });
}

function setMode(mode) {
  state.mode = mode;
  $$('.mode-btn').forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-checked', String(active));
  });
  const supplied = mode === 'supplied';
  $('#supplied-panel').hidden = !supplied;
  $('#mode-hint').textContent = supplied
    ? 'Your capture · no LinkedIn access · traceable real URLs'
    : 'Labelled synthetic data · works offline · safe for the demo';
}

function validateCaptureText() {
  const raw = $('#capture-text').value.trim();
  const status = $('#capture-status');
  if (!raw) {
    status.textContent = 'No capture loaded';
    status.className = 'capture-status';
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    const posts = Array.isArray(parsed) ? parsed : parsed.posts;
    if (!Array.isArray(posts) || posts.length === 0) throw new Error('Expected a non-empty "posts" array');
    const comments = posts.reduce((sum, post) => sum + (Array.isArray(post.comments) ? post.comments.length : 0), 0);
    const label = parsed.source?.label ? `${parsed.source.label} · ` : '';
    status.textContent = `${label}${posts.length} posts · ${comments} comments · valid JSON`;
    status.className = 'capture-status ok';
    return parsed;
  } catch (error) {
    status.textContent = `Invalid capture: ${error.message}`;
    status.className = 'capture-status error';
    return null;
  }
}

/* ── pipeline UI ───────────────────────────────────────────────────── */

function buildPipelineSkeleton() {
  const stages = state.config?.stages ?? STAGE_FALLBACK;
  const list = $('#pipeline-steps');
  list.textContent = '';
  stages.forEach((stage, index) => {
    list.appendChild(
      h(
        'li',
        { class: 'pipeline-step status-pending', 'data-stage': stage.id },
        h(
          'div',
          { class: 'step-head' },
          h('span', { class: 'step-node', text: String(index + 1) }),
          h('span', { class: 'step-name', text: stage.name })
        ),
        h('p', { class: 'step-summary' })
      )
    );
  });
}

function resetPipeline() {
  buildPipelineSkeleton();
  $('#pipeline').hidden = false;
  $('#pipeline-title').textContent = 'Running discovery…';
  $('#pipeline-run').textContent = '';
  $('#error-banner').hidden = true;
  $('#results').hidden = true;
  $('#preview').hidden = true;
  $('#synthetic-banner').hidden = true;
  for (const button of $$('.mode-btn, .suggestion')) button.disabled = true;
}

function updateStage(id, status, summary) {
  const step = $(`.pipeline-step[data-stage="${id}"]`);
  if (!step) return;
  step.className = `pipeline-step status-${status}`;
  const node = $('.step-node', step);
  const index = $$('.pipeline-step').indexOf(step);
  node.textContent = status === 'complete' ? '✓' : status === 'failed' ? '✗' : String(index + 1);
  if (summary != null) $('.step-summary', step).textContent = summary;
}

function setRunning(running) {
  const button = $('#run-btn');
  button.disabled = running;
  $('.btn-label', button).textContent = running ? 'Discovering…' : 'Run discovery';
  for (const element of $$('.mode-btn, .suggestion')) element.disabled = running;
  for (const element of $$('.btn-file, #load-sample')) element.disabled = running;
}

function applyStages(stages) {
  for (const stage of stages ?? []) {
    updateStage(stage.id, stage.status === 'pending' ? 'pending' : stage.status, stage.summary ?? '');
  }
}

/* ── starting + streaming a run ────────────────────────────────────── */

async function startRun(event) {
  event?.preventDefault();
  const phrase = $('#phrase').value.trim();
  if (phrase.length < 2) {
    showError('Enter a search phrase with at least 2 characters.');
    return;
  }

  let capture = null;
  if (state.mode === 'supplied') {
    capture = validateCaptureText();
    if (!capture) {
      showError('Load a valid JSON capture before running in supplied mode.');
      return;
    }
  }

  cleanupStreams();
  state.run = null;
  state.runId = null;
  state.finished = false;
  state.tier = 'ALL';
  state.query = '';
  $('#people-search').value = '';
  resetPipeline();
  setRunning(true);

  try {
    const serverless = Boolean(state.config?.serverless);
    const response = await fetch(serverless ? '/api/runs?wait=1' : '/api/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phrase, mode: state.mode, capture })
    });
    if (response.status === 401) throw new Error('Authentication required. Refresh the page and sign in.');
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error?.message ?? `Request failed (HTTP ${response.status}).`);

    if (serverless) {
      if (!data.run) throw new Error('The run did not return a result.');
      state.runId = data.run.runId;
      history.replaceState(null, '', `?run=${encodeURIComponent(data.run.runId)}`);
      finish(data.run);
      return;
    }

    state.runId = data.runId;
    $('#pipeline-run').textContent = data.runId;
    history.replaceState(null, '', `?run=${encodeURIComponent(data.runId)}`);
    connectEvents(data.runId);
  } catch (error) {
    fail(error.message);
  }
}

function connectEvents(runId) {
  const source = new EventSource(`/api/runs/${runId}/events`);
  state.eventSource = source;

  source.addEventListener('stage', (event) => {
    const payload = safeParse(event.data);
    if (!payload || !payload.stage) return;
    updateStage(payload.stage, payload.status, payload.summary ?? '');
    if (payload.status === 'running') {
      $('#pipeline-title').textContent = `${payload.name}…`;
    }
    if (payload.status === 'complete') {
      $('#pipeline-title').textContent = `${payload.name} complete`;
    }
  });

  source.addEventListener('run', (event) => {
    const payload = safeParse(event.data);
    if (!payload) return;
    if (payload.status === 'complete' && payload.result) {
      finish(payload.result);
    } else if (payload.status === 'failed') {
      fail(payload.error?.message ?? 'The pipeline failed.', payload.error);
    }
  });

  source.onerror = () => {
    if (state.finished) return;
    source.close();
    pollRun(runId);
  };
}

function pollRun(runId) {
  clearInterval(state.pollTimer);
  let attempts = 0;
  state.pollTimer = setInterval(async () => {
    attempts += 1;
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
      if (response.status === 401) {
        fail('Authentication required. Refresh the page and sign in.');
        return;
      }
      if (!response.ok) return;
      const data = await response.json();
      const run = data.run;
      if (!run) return;
      if (run.status === 'complete') {
        finish(run);
      } else if (run.status === 'failed') {
        fail(run.error?.message ?? 'The pipeline failed.', run.error);
      } else if (attempts > 80) {
        fail('Timed out waiting for the run to finish.');
      }
    } catch {
      if (attempts > 80) fail('Lost connection to the run.');
    }
  }, 1200);
}

function finish(run) {
  if (state.finished) return;
  state.finished = true;
  cleanupStreams();
  state.run = run;
  state.runId = run.runId;
  applyStages(run.stages);
  $('#pipeline-title').textContent = 'Discovery complete';
  $('#pipeline-run').textContent = `${run.runId} · ${run.durationMs} ms`;
  setRunning(false);
  renderRun(run);
  toast(`Found ${run.counts.uniqueProfiles} people across ${run.counts.posts} posts`);
  document.title = `${run.phrase} · EDXSO Signal Desk`;
}

function fail(message, error) {
  state.finished = true;
  cleanupStreams();
  setRunning(false);
  $('#pipeline-title').textContent = 'Run failed';
  $('#preview').hidden = false;
  showError(message, error);
}

function cleanupStreams() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  clearInterval(state.pollTimer);
  state.pollTimer = null;
}

function showError(message, error) {
  $('#error-banner').hidden = false;
  $('#error-message').textContent = error?.name ? `${message} (${error.name})` : message;
  $('#error-banner').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function safeParse(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

async function loadExistingRun(runId) {
  $('#pipeline').hidden = false;
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
    if (!response.ok) {
      throw new Error(
        state.config?.serverless
          ? 'That run is not available on this serverless instance. Run the search again.'
          : 'Run not found.'
      );
    }
    const data = await response.json();
    applyStages(data.run.stages);
    if (data.run.status === 'complete') {
      finish(data.run);
    } else {
      $('#pipeline-title').textContent = 'Loading run…';
      connectEvents(runId);
    }
  } catch (error) {
    $('#pipeline').hidden = true;
    showError(error.message);
  }
}

/* ── browser-side exports (serverless) ─────────────────────────────── */

let exportModulePromise = null;

function slugify(value) {
  return (
    String(value ?? 'run')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'run'
  );
}

async function downloadRun(kind) {
  if (!state.run) return;
  try {
    exportModulePromise ??= import('/shared/export.js');
    const mod = await exportModulePromise;
    const text =
      kind === 'json'
        ? mod.runJson(state.run)
        : kind === 'traceability'
          ? mod.traceabilityCsv(state.run)
          : mod.resultsCsv(state.run);
    const extension = kind === 'json' ? 'json' : 'csv';
    const suffix = kind === 'results' ? 'results' : kind;
    const blob = new Blob([text], {
      type: extension === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `edxso-${slugify(state.run.phrase)}-${state.run.runId}-${suffix}.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    toast(`Export failed: ${error.message}`);
  }
}

/* ── rendering results ─────────────────────────────────────────────── */

function renderRun(run) {
  $('#preview').hidden = true;
  $('#results').hidden = false;

  const embed = run.meta?.analysis?.embeddingBackend === 'local' ? 'local concept embeddings' : 'neural embeddings';
  const llm = run.meta?.analysis?.llmUsed ? `LLM ${run.meta.analysis.llmModel}` : 'deterministic classifier';
  $('#run-title').textContent = `“${run.phrase}”`;
  $('#run-sub').textContent = `${fmtDateTime(run.completedAt)} · ${run.source?.label ?? run.mode} · ${embed} · ${llm} · ${run.durationMs} ms`;

  const base = `/api/runs/${encodeURIComponent(run.runId)}`;
  const exports = [
    ['#export-csv', 'results', `${base}/export.csv`],
    ['#export-json', 'json', `${base}/export.json`],
    ['#export-trace', 'traceability', `${base}/traceability.csv`]
  ];
  for (const [selector, kind, href] of exports) {
    const link = $(selector);
    if (state.config?.serverless) {
      // No stable server-side run storage: build the file in the browser.
      link.href = '#';
      link.onclick = (event) => {
        event.preventDefault();
        downloadRun(kind);
      };
    } else {
      link.href = href;
      link.onclick = null;
    }
  }

  const synthetic = Boolean(run.source?.isSynthetic);
  $('#synthetic-banner').hidden = !synthetic;
  if (synthetic) {
    $('#synthetic-text').textContent =
      run.source?.compliance ??
      'Names, organisations and links are fictional and use the reserved domain demo.invalid. No real LinkedIn data was accessed. Do not contact anyone in this run.';
  }

  renderStats(run);
  renderFilters(run);
  renderPeople();
  renderPosts(run);
  renderMethod(run);
  $('#people-count').textContent = String(run.results.length);
  $('#posts-count').textContent = String(run.posts.length);
  $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderStats(run) {
  const grid = $('#stats');
  grid.textContent = '';
  const counts = run.counts ?? {};
  const coverage = counts.posts ? Math.round((counts.postsWithCommenters / counts.posts) * 100) : 0;

  const cards = [
    {
      value: counts.posts ?? 0,
      suffix: 'posts',
      label: 'Post discovery',
      foot: 'Most recent posts containing the phrase'
    },
    {
      value: counts.uniqueProfiles ?? 0,
      suffix: 'people',
      label: 'Unique commenters',
      foot: `${counts.comments ?? 0} comments · ${counts.duplicatesMerged ?? 0} repeats merged`
    },
    {
      value: counts.tierA ?? 0,
      suffix: 'tier A',
      label: 'Strong matches',
      foot: `Tier B ${counts.tierB ?? 0} · Tier C ${counts.tierC ?? 0}`
    },
    {
      value: coverage,
      suffix: '%',
      label: 'Comment coverage',
      foot: `${counts.postsWithCommenters ?? 0}/${counts.posts ?? 0} posts with extracted commenters`
    }
  ];

  for (const card of cards) {
    grid.appendChild(
      h(
        'article',
        { class: 'stat-card' },
        h('div', { class: 'stat-value' }, String(card.value), h('small', { text: card.suffix })),
        h('div', { class: 'stat-label', text: card.label }),
        h('div', { class: 'stat-foot', text: card.foot })
      )
    );
  }
}

function renderFilters(run) {
  const counts = { ALL: run.results.length, A: 0, B: 0, C: 0 };
  for (const person of run.results) counts[person.tier] += 1;

  const wrap = $('#tier-filters');
  wrap.textContent = '';
  for (const [key, label] of [
    ['ALL', 'All'],
    ['A', 'Tier A'],
    ['B', 'Tier B'],
    ['C', 'Tier C']
  ]) {
    wrap.appendChild(
      h('button', {
        class: `filter-chip${state.tier === key ? ' active' : ''}`,
        type: 'button',
        text: `${label} · ${counts[key]}`,
        onclick: () => {
          state.tier = key;
          renderFilters(run);
          renderPeople();
        }
      })
    );
  }
}

function scoreRing(score, tier) {
  const size = 66;
  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - Math.min(100, Math.max(0, score)) / 100);
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' });
  svg.appendChild(svgEl('circle', { class: 'ring-track', cx: size / 2, cy: size / 2, r: radius }));
  svg.appendChild(
    svgEl('circle', {
      class: 'ring-value',
      cx: size / 2,
      cy: size / 2,
      r: radius,
      'stroke-dasharray': `${circumference} ${circumference}`,
      'stroke-dashoffset': offset
    })
  );
  return h(
    'div',
    { class: `score-ring tier-${tier.toLowerCase()}`, title: `Relevance score ${score}/100` },
    svg,
    h('span', { class: 'score-number', text: String(Math.round(score)) })
  );
}

function personCard(person) {
  const detailsId = `person-details-${person.commenterId}`;
  const tier = String(person.tier ?? 'C').toLowerCase();
  const card = h('article', { class: `person-card tier-${tier}` });

  const uniquePosts = new Map();
  for (const comment of person.comments ?? []) {
    if (!uniquePosts.has(comment.postId)) uniquePosts.set(comment.postId, comment);
  }

  const metaParts = [];
  const roleText = person.role || person.headline || 'Role not supplied';
  metaParts.push(h('span', { text: roleText }));
  if (person.organisation) metaParts.push(h('span', { class: 'muted', text: ` · ${person.organisation}` }));
  if (person.location) metaParts.push(h('span', { class: 'muted', text: ` · ${person.location}` }));

  const tags = (person.indicators ?? []).slice(0, 4).map((indicator) =>
    h('span', { class: 'tag', text: indicator.label, title: indicator.evidence || indicator.label })
  );
  if (tags.length === 0) tags.push(h('span', { class: 'tag tag-neutral', text: 'No school-ecosystem signal' }));

  const details = h('div', { class: 'person-details', id: detailsId, hidden: true });

  const toggle = h(
    'button',
    {
      class: 'link-btn toggle-details',
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': detailsId,
      onclick: (event) => {
        const open = event.currentTarget.getAttribute('aria-expanded') === 'true';
        event.currentTarget.setAttribute('aria-expanded', String(!open));
        details.hidden = open;
      }
    },
    'Why this score ',
    h('span', { class: 'chevron', text: '▾' })
  );

  const copy = h('button', {
    class: 'link-btn dim',
    type: 'button',
    text: 'Copy profile URL',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(person.profileUrl);
        toast('Profile URL copied');
      } catch {
        toast('Copy failed — select the link instead');
      }
    }
  });

  const main = h(
    'div',
    { class: 'person-main' },
    h(
      'div',
      { class: 'person-top' },
      h(
        'span',
        { class: 'person-name' },
        h('a', { href: person.profileUrl, target: '_blank', rel: 'noreferrer', text: person.name })
      ),
      h('span', { class: `tier-badge tier-${tier}`, text: `TIER ${person.tier}` }),
      person.isSynthetic ? h('span', { class: 'demo-badge', text: 'SYNTHETIC' }) : null
    ),
    h('p', { class: 'person-meta' }, ...metaParts),
    h('div', { class: 'person-tags' }, ...tags),
    h('p', { class: 'person-explanation', text: person.explanation }),
    h(
      'div',
      { class: 'person-actions' },
      toggle,
      h('a', { class: 'link-btn', href: person.profileUrl, target: '_blank', rel: 'noreferrer', text: 'Open profile ↗' }),
      copy
    )
  );

  // Breakdown + outreach + evidence.
  const breakdown = h('div', { class: 'breakdown' });
  const rows = [
    ['Semantic fit', 'semantic', '42%'],
    ['Ecosystem signals', 'indicators', '28%'],
    ['Role depth', 'roleDepth', '18%'],
    ['Engagement', 'engagement', '12%']
  ];
  for (const [label, key, defaultWeight] of rows) {
    const item = person.breakdown?.[key] ?? { value: 0, contribution: 0, weight: 0, note: '' };
    breakdown.appendChild(
      h(
        'div',
        { class: 'breakdown-row', title: item.note || label },
        h(
          'span',
          { class: 'breakdown-label' },
          label,
          h('small', { text: `${Math.round((item.weight ?? 0) * 100) || defaultWeight}% weight` })
        ),
        h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${Math.round((item.value ?? 0) * 100)}%` })),
        h('span', { class: 'breakdown-value', text: `${((item.contribution ?? 0) * 100).toFixed(1)} pts` })
      )
    );
  }

  const evidence = (person.indicators ?? [])
    .filter((indicator) => indicator.evidence)
    .slice(0, 3)
    .map((indicator) =>
      h('blockquote', { class: 'evidence-quote' }, h('b', { text: indicator.label }), indicator.evidence)
    );

  const traces = h('div', { class: 'comment-links' });
  for (const comment of person.comments ?? []) {
    traces.appendChild(
      h(
        'div',
        { class: 'comment-link' },
        h('span', { class: 'post-tag', text: comment.postId }),
        h('a', {
          href: comment.postUrl,
          target: '_blank',
          rel: 'noreferrer',
          text: `${comment.postAuthor || 'Post'} · ${comment.commentedAt ? fmtDate(comment.commentedAt) : 'date unknown'}`
        })
      )
    );
    traces.appendChild(h('blockquote', { class: 'evidence-quote', text: comment.comment }));
  }

  const signalItem = (label, value) =>
    h(
      'div',
      { class: 'signal-item' },
      h('span', { text: label }),
      h('strong', { text: value })
    );

  details.append(
    h(
      'div',
      {},
      h('p', { class: 'detail-heading', text: 'Score breakdown' }),
      breakdown,
      h('p', { class: 'detail-heading', text: 'Similarity signals', style: 'margin-top:14px' }),
      h(
        'div',
        { class: 'signal-grid' },
        signalItem('Persona cosine', (person.similarity?.persona ?? 0).toFixed(2)),
        signalItem('Phrase cosine', (person.similarity?.phrase ?? 0).toFixed(2)),
        signalItem('Role band', person.seniority?.band ?? 'Unclear'),
        signalItem('Posts commented', String(person.postsCount))
      ),
      h(
        'p',
        { class: 'muted-note', style: 'margin-top:10px' },
        `Tier ${person.tier} · ${tierName(person.tier)} · score ${person.score}/100`
      )
    ),
    h(
      'div',
      {},
      h(
        'div',
        { class: 'outreach-note' },
        h('strong', { text: 'Suggested outreach angle' }),
        person.outreachAngle
      ),
      evidence.length
        ? h('div', {}, h('p', { class: 'detail-heading', text: 'Evidence from their profile / comments', style: 'margin-top:14px' }), h('div', { class: 'evidence-list' }, ...evidence))
        : null,
      traces.children.length
        ? h('div', {}, h('p', { class: 'detail-heading', text: `Commented on ${uniquePosts.size} post(s)`, style: 'margin-top:14px' }), traces)
        : null
    )
  );

  card.append(
    h('div', { class: 'person-rank', text: `#${person.rank}` }),
    main,
    h('div', { class: 'person-score' }, scoreRing(person.score, person.tier), h('span', { class: 'score-caption', text: 'match' })),
    details
  );

  return card;
}

function renderPeople() {
  const run = state.run;
  if (!run) return;
  const list = $('#people-list');
  list.textContent = '';
  const query = state.query;
  const people = run.results.filter((person) => {
    if (state.tier !== 'ALL' && person.tier !== state.tier) return false;
    if (!query) return true;
    const haystack = [person.name, person.role, person.headline, person.organisation, person.location, ...(person.indicators ?? []).map((item) => item.label)]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
  $('#empty-filter').hidden = people.length > 0;
  for (const person of people) list.appendChild(personCard(person));
}

function renderPosts(run) {
  const list = $('#posts-list');
  list.textContent = '';
  for (const [index, post] of run.posts.entries()) {
    const commenters = run.results.filter((person) => person.comments.some((comment) => comment.postId === post.id));
    const pills = h('div', { class: 'post-comments' });
    for (const person of commenters) {
      pills.appendChild(
        h(
          'a',
          {
            class: 'commenter-pill',
            href: person.profileUrl,
            target: '_blank',
            rel: 'noreferrer',
            title: `Rank #${person.rank} · score ${person.score}`
          },
          h('span', { class: 'mini-rank', text: String(person.rank) }),
          person.name
        )
      );
    }

    const commentsDetail = h('details', { class: 'post-comments-block' });
    commentsDetail.appendChild(h('summary', { text: `Read all ${commenters.reduce((sum, person) => sum + person.comments.filter((comment) => comment.postId === post.id).length, 0)} comments` }));
    const commentList = h('div', { class: 'post-comment-list' });
    for (const person of commenters) {
      for (const comment of person.comments.filter((entry) => entry.postId === post.id)) {
        commentList.appendChild(
          h(
            'div',
            { class: 'post-comment' },
            h('div', { class: 'post-comment-head' },
              h('a', { href: person.profileUrl, target: '_blank', rel: 'noreferrer', text: person.name }),
              h('span', { text: ` · ${person.headline || person.role || 'role unavailable'}` })
            ),
            h('p', { text: comment.comment })
          )
        );
      }
    }
    commentsDetail.appendChild(commentList);

    list.appendChild(
      h(
        'article',
        { class: 'post-card' },
        h(
          'div',
          { class: 'post-top' },
          h('span', { class: 'post-index', text: String(index + 1) }),
          h(
            'div',
            {},
            h(
              'div',
              { class: 'post-author' },
              post.author?.profileUrl
                ? h('a', { href: post.author.profileUrl, target: '_blank', rel: 'noreferrer', text: post.author?.name ?? 'Unknown author' })
                : post.author?.name ?? 'Unknown author',
              h('span', { text: post.author?.headline ?? '' })
            )
          ),
          h('span', { class: 'post-date', text: fmtDate(post.postedAt) })
        ),
        h('p', { class: 'post-snippet', text: post.snippet }),
        h('a', { class: 'post-url', href: post.url, target: '_blank', rel: 'noreferrer', text: post.url }),
        h(
          'div',
          { class: 'post-foot' },
          h('span', { class: 'post-foot-label', text: `${post.commenterCount} commenters` }),
          pills,
          commenters.length === 0 ? h('span', { class: 'muted-note', text: 'No commenter profiles could be extracted.' }) : null
        ),
        commentsDetail
      )
    );
  }
}

function renderMethod(run) {
  const grid = $('#method-grid');
  grid.textContent = '';
  const weights = run.meta?.weights ?? state.config?.weights ?? {};
  const analysis = run.meta?.analysis ?? {};
  const embedLabel =
    analysis.embeddingBackend === 'local'
      ? 'Local 512-d concept-hash embedder (offline)'
      : `Neural embeddings · ${analysis.embeddingModel}`;

  const add = (title, content, options = {}) => {
    const card = h('section', { class: `method-card${options.wide ? ' wide' : ''}${options.warn ? ' warn' : ''}` });
    card.appendChild(h('h3', { text: title }));
    append(card, [content]);
    grid.appendChild(card);
  };

  add(
    'Retrieval path',
    h('div', {},
      h('p', { text: run.source?.compliance ?? 'No retrieval compliance note supplied.' }),
      h('p', { class: 'muted-note', text: `Access method: ${run.meta?.accessMethod ?? pretty(run.mode)}. Source: ${run.source?.label ?? run.mode}.` }),
      h('p', { class: 'muted-note', text: `Captured: ${run.source?.capturedAt ? fmtDateTime(run.source.capturedAt) : 'bundled fixture — post dates are relative to run time'}.` }),
      h('p', { class: 'method-tag', text: 'NO AUTH BYPASS · NO SCRAPING' })
    ),
    { wide: false }
  );

  add(
    'Ranking formula',
    h('div', {},
      h('div', { class: 'method-formula', text:
        `score = 100 × (\n  ${Math.round((weights.semantic ?? 0.42) * 100)}% × semantic fit\n+ ${Math.round((weights.indicators ?? 0.28) * 100)}% × ecosystem signals\n+ ${Math.round((weights.roleDepth ?? 0.18) * 100)}% × role depth\n+ ${Math.round((weights.engagement ?? 0.12) * 100)}% × engagement )` }),
      h('p', { text: 'Semantic fit is cosine similarity against the phrase and four target-persona descriptions. Ecosystem signals come from a weighted taxonomy with verbatim evidence. Role depth combines seniority with an optional LLM role-fit judgement. Engagement rewards breadth across posts, recency and comment substance.' }),
      h('p', { class: 'muted-note', text: 'Tiers: A ≥ 72 · B ≥ 55 · C below 55. Ties break on breadth, then signal count, then raw similarity.' })
    )
  );

  add(
    'AI / ML stack',
    h('div', {},
      h('p', { text: `Embeddings: ${embedLabel}.` }),
      h('p', { text: analysis.llmUsed ? `LLM classification: ${analysis.llmModel} (${analysis.llmCalls} call(s)). Only redacted professional context is sent — no names or profile URLs.` : 'LLM classification: disabled or unavailable. The deterministic taxonomy classifier and concept embeddings produced this run.' }),
      analysis.embeddingWarning ? h('p', { class: 'muted-note', text: analysis.embeddingWarning }) : null,
      h('p', { class: 'muted-note', text: 'LLM output can only adjust confidence for indicators that the text matcher already supports (or surface a weak extra indicator at reduced confidence). Evidence always comes from the source text.' })
    )
  );

  add(
    'Traceability & exports',
    h('div', {},
      h('p', { text: `${run.counts.comments} comments from ${run.counts.uniqueProfiles} unique profiles were mapped to ${run.counts.posts} posts.` }),
      h('ul', {},
        h('li', { text: 'Results CSV — one ranked row per person, with profile URL, signals, explanation, outreach angle and post URLs.' }),
        h('li', { text: 'Traceability CSV — one row per post/commenter pair, including the comment text and post URL.' }),
        h('li', { text: 'JSON — the complete run record, including stage timings and scoring metadata.' })
      )
    )
  );

  const limitations = [
    ...(run.source?.limitations ?? []),
    ...(run.warnings ?? []),
    ...(run.meta?.analysis?.llmNotes ?? []).map((note) => `LLM note: ${note}`)
  ];
  if (limitations.length) {
    add(
      'Limitations & run notes',
      h('ul', {}, ...limitations.map((item) => h('li', { text: item }))),
      { wide: true }
    );
  }

  add(
    'Responsible data handling',
    h('div', {},
      h('p', { text: 'Only professional fields needed for outreach are stored: name, profile URL, role, organisation, location, public about text and the comments that placed the person in this search. No private contact details are collected.' }),
      h('p', { class: 'muted-note', text: `Runs are stored locally under data/runs and purged after ${run.retentionDays ?? state.config?.retentionDays ?? 30} days. The LLM prompt excludes names and profile URLs. Verify every profile and lawful basis before outreach; honour deletion requests.` })
    ),
    { wide: true }
  );
}

/* ── tabs ──────────────────────────────────────────────────────────── */

function switchTab(tab) {
  state.activeTab = tab;
  $$('.tab').forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  for (const panel of ['people', 'posts', 'method']) {
    $(`#tab-${panel}`).hidden = panel !== tab;
  }
}

init();
