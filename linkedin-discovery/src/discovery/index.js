import fs from 'node:fs/promises';
import path from 'node:path';
import { config, ROOT_DIR } from '../config.js';
import { ValidationError, UpstreamError } from '../lib/errors.js';
import {
  canonicalPostUrl,
  canonicalProfileUrl,
  isoDaysAgo,
  normalizeText,
  tokenize,
  truncate
} from '../lib/text.js';

const DATASET_PATH = path.resolve(ROOT_DIR, 'src/data/demo-dataset.json');
const STOPWORDS = new Set(['a', 'an', 'the', 'for', 'and', 'or', 'in', 'on', 'of', 'to', 'with', 'my', 'your']);

let datasetCache = null;

export function validatePhrase(phrase) {
  const text = String(phrase ?? '').trim().replace(/\s+/g, ' ');
  if (text.length < 2) throw new ValidationError('Enter a search phrase with at least 2 characters.');
  if (text.length > 140) throw new ValidationError('Keep the search phrase under 140 characters.');
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new ValidationError('The search phrase contains unsupported control characters.');
  return text;
}

function phraseTerms(phrase) {
  const terms = tokenize(phrase)
    .map((token) => token.replace(/[-_]/g, ''))
    .filter((token) => token.length > 1 && !STOPWORDS.has(token));
  return [...new Set(terms)];
}

function phraseCoverage(text, terms) {
  if (!terms.length) return 0;
  const haystack = ` ${normalizeText(text).replace(/[-_]/g, '')} `;
  let hits = 0;
  for (const term of terms) {
    if (term === 'k12') {
      if (/k\s*-?\s*12/.test(haystack)) hits += 1;
    } else if (haystack.includes(term)) {
      hits += 1;
    }
  }
  return hits / terms.length;
}

function toIso(value) {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function demoPostToBundle(post, now) {
  return {
    id: post.id,
    url: post.url,
    author: {
      name: post.author?.name ?? 'Unknown author',
      profileUrl: post.author?.profileUrl ?? null,
      headline: post.author?.headline ?? ''
    },
    postedAt: isoDaysAgo(Number(post.postedDaysAgo) || 0, now),
    snippet: truncate(post.snippet, 320),
    comments: (post.comments ?? []).map((comment) => ({
      author: {
        name: comment.author?.name ?? 'Unknown commenter',
        profileUrl: comment.author?.profileUrl ?? null,
        headline: comment.author?.headline ?? '',
        role: comment.author?.role ?? '',
        organisation: comment.author?.organisation ?? '',
        location: comment.author?.location ?? '',
        about: comment.author?.about ?? ''
      },
      text: truncate(comment.text, 700),
      commentedAt: comment.commentedDaysAgo != null ? isoDaysAgo(Number(comment.commentedDaysAgo), now) : null
    })),
    isSynthetic: true,
    source: 'demo-fixture'
  };
}

async function loadDataset() {
  if (datasetCache) return datasetCache;
  const raw = await fs.readFile(DATASET_PATH, 'utf8');
  datasetCache = JSON.parse(raw);
  return datasetCache;
}

const demoProvider = {
  id: 'demo',
  label: 'Synthetic demo dataset',
  compliance: 'Clearly labelled synthetic dataset. No LinkedIn authentication, scraping or real profiles involved.',
  async discover(phrase, { limit = 5 } = {}) {
    const dataset = await loadDataset();
    const now = Date.now();
    const terms = phraseTerms(phrase);
    const scored = dataset.posts.map((post) => {
      const text = `${post.snippet} ${(post.topics ?? []).join(' ')} ${post.author?.headline ?? ''}`;
      const coverage = phraseCoverage(text, terms);
      return { post, coverage };
    });

    // Demo data is only returned when the phrase genuinely matches the dataset,
    // so an unrelated phrase honestly yields zero posts instead of fake matches.
    const matched = scored
      .filter((entry) => entry.coverage >= 0.5)
      .sort((a, b) => a.post.postedDaysAgo - b.post.postedDaysAgo)
      .slice(0, limit)
      .map((entry) => demoPostToBundle(entry.post, now));

    const unmatched = scored.length - scored.filter((entry) => entry.coverage >= 0.5).length;
    return {
      posts: matched,
      source: {
        kind: 'demo',
        label: dataset.label ?? 'Synthetic demo dataset',
        datasetId: dataset.datasetId,
        isSynthetic: true,
        compliance: dataset.compliance,
        notes:
          unmatched > 0
            ? `${unmatched} demo posts were excluded because they did not contain the phrase. The demo dataset is tuned for school / K12 / B2B sales language.`
            : 'All returned demo posts contain the search phrase.'
      },
      limitations: [
        'Demo personas and URLs are synthetic (demo.invalid) and must never be treated as real people.',
        'For real data, switch to a supplied capture file or configure a licensed discovery provider.'
      ]
    };
  }
};

function normalizeCapturePayload(payload) {
  if (!payload) throw new ValidationError('A capture payload is required for supplied mode.');
  const posts = Array.isArray(payload) ? payload : payload.posts;
  if (!Array.isArray(posts) || posts.length === 0) {
    throw new ValidationError('The capture must include a non-empty "posts" array.');
  }
  if (posts.length > 20) throw new ValidationError('A capture may contain at most 20 posts.');

  let totalComments = 0;
  const cleaned = posts.map((post, index) => {
    const url = canonicalPostUrl(post?.url);
    if (!url) throw new ValidationError(`Post ${index + 1} is missing a valid http(s) URL.`);
    const author = post?.author ?? {};
    const comments = Array.isArray(post?.comments) ? post.comments : [];
    totalComments += comments.length;
    if (totalComments > 2000) throw new ValidationError('A capture may contain at most 2000 comments.');
    return {
      id: String(post.id ?? `post-${index + 1}`),
      url: post.url,
      author: {
        name: String(author.name ?? 'Unknown author').slice(0, 120),
        profileUrl: canonicalProfileUrl(author.profileUrl) ? author.profileUrl : null,
        headline: String(author.headline ?? '').slice(0, 240)
      },
      postedAt: toIso(post.postedAt),
      snippet: truncate(post.snippet ?? post.text ?? '', 320),
      comments: comments.map((comment) => {
        const commenter = comment?.author ?? {};
        return {
          author: {
            name: String(commenter.name ?? 'Unknown commenter').slice(0, 120),
            profileUrl: commenter.profileUrl ? String(commenter.profileUrl).slice(0, 500) : null,
            headline: String(commenter.headline ?? '').slice(0, 240),
            role: String(commenter.role ?? '').slice(0, 160),
            organisation: String(commenter.organisation ?? '').slice(0, 160),
            location: String(commenter.location ?? '').slice(0, 120),
            about: String(commenter.about ?? '').slice(0, 1200)
          },
          text: truncate(comment?.text ?? '', 700),
          commentedAt: toIso(comment?.commentedAt)
        };
      }),
      isSynthetic: Boolean(post.isSynthetic),
      source: 'supplied-capture'
    };
  });

  return { posts: cleaned, sourceInfo: payload && !Array.isArray(payload) ? payload.source ?? null : null };
}

const suppliedProvider = {
  id: 'supplied',
  label: 'Supplied capture (user-authorised)',
  compliance:
    'Parses a post + comment capture that the operator exported or supplied from a source they are authorised to use. No network access to LinkedIn is performed.',
  async discover(_phrase, { capture } = {}) {
    const { posts, sourceInfo } = normalizeCapturePayload(capture);
    return {
      posts,
      source: {
        kind: 'supplied-capture',
        label: sourceInfo?.label || 'User-supplied capture',
        isSynthetic: posts.every((post) => post.isSynthetic),
        accessMethod: sourceInfo?.accessMethod || 'Operator-supplied JSON export',
        capturedAt: sourceInfo?.capturedAt || null,
        notes: sourceInfo?.notes || 'Operator confirmed they are authorised to use this data.',
        compliance: suppliedProvider.compliance
      },
      limitations: [
        'Completeness is limited by the capture supplied: comments hidden behind "load more" or deleted comments may be absent.',
        'Keep only the fields needed for outreach and follow your retention policy.'
      ]
    };
  }
};

/** Adapter for a licensed/compliant data provider or an internal capture service. */
const providerAdapter = {
  id: 'provider',
  label: 'Licensed provider adapter',
  compliance: 'Calls a provider endpoint configured by the operator. Contract and lawful basis are the operator’s responsibility.',
  isConfigured() {
    return Boolean(config.provider.url);
  },
  async discover(phrase, { limit = 5 } = {}) {
    if (!this.isConfigured()) {
      throw new ValidationError(
        'No licensed discovery provider is configured. Set DISCOVERY_PROVIDER_URL, or use supplied-capture / demo mode.'
      );
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.provider.timeoutMs);
    try {
      const response = await fetch(config.provider.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.provider.token ? { authorization: `Bearer ${config.provider.token}` } : {})
        },
        body: JSON.stringify({ phrase, limit }),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new UpstreamError(`Discovery provider returned HTTP ${response.status}.`);
      }
      const payload = await response.json();
      const { posts, sourceInfo } = normalizeCapturePayload(payload);
      return {
        posts,
        source: {
          kind: 'provider',
          label: sourceInfo?.label || 'Licensed data provider',
          isSynthetic: false,
          accessMethod: 'Configured provider API',
          capturedAt: new Date().toISOString(),
          compliance: 'Data supplied by the configured provider under the operator’s agreement with that provider.'
        },
        limitations: ['Provider coverage, freshness and completeness are determined by the provider contract.']
      };
    } catch (error) {
      if (error.name === 'AbortError') throw new UpstreamError('Discovery provider timed out.');
      if (error instanceof ValidationError || error instanceof UpstreamError) throw error;
      throw new UpstreamError(`Discovery provider request failed: ${error.message}`);
    } finally {
      clearTimeout(timeout);
    }
  }
};

export const providers = {
  demo: demoProvider,
  supplied: suppliedProvider,
  provider: providerAdapter
};

export function providerCatalog() {
  return [
    {
      id: 'demo',
      label: 'Synthetic demo dataset',
      description: '5 labelled demo posts with comments. Works offline. Tuned for K12 / school / B2B sales phrases.',
      available: true
    },
    {
      id: 'supplied',
      label: 'Supplied capture',
      description: 'Paste or load a JSON capture of posts and comments you are authorised to use. Real profile URLs supported.',
      available: true
    },
    {
      id: 'provider',
      label: 'Licensed provider',
      description: 'Adapter for a compliant data provider. Requires DISCOVERY_PROVIDER_URL.',
      available: providerAdapter.isConfigured()
    }
  ];
}

export function getProvider(mode) {
  const provider = providers[mode];
  if (!provider) {
    throw new ValidationError(`Unknown discovery mode "${mode}". Use demo, supplied or provider.`);
  }
  return provider;
}
