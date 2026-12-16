import { config } from '../config.js';
import { UpstreamError } from '../lib/errors.js';
import { hash32, normalizeText, tokenize } from '../lib/text.js';

/**
 * Concept lexicon used by the offline embedder. Terms are expanded into a
 * shared concept space (consultant → advisory, principal → leadership, etc.),
 * so similarity is driven by professional context rather than exact wording.
 */
const CONCEPTS = [
  { id: 'school', terms: ['school', 'schools', 'schooling', 'k12', 'k-12', 'k 12', 'classroom', 'classrooms', 'campus', 'campuses', 'k-12 schools'] },
  { id: 'education', terms: ['education', 'educational', 'academics', 'academic', 'learning', 'teaching', 'pedagogy', 'curriculum', 'syllabus', 'board exam', 'board exams', 'cbse', 'icse', 'ib', 'igcse'] },
  { id: 'student', terms: ['student', 'students', 'learner', 'learners', 'enrolment', 'enrollment', 'admissions', 'admission', 'outcomes'] },
  { id: 'teacher', terms: ['teacher', 'teachers', 'faculty', 'educator', 'educators', 'trainer', 'trainers', 'teacher training', 'professional development'] },
  { id: 'leadership', terms: ['leader', 'leaders', 'leadership', 'principal', 'principals', 'head of school', 'headmaster', 'headmistress', 'director', 'ceo', 'founder', 'trustee', 'chairman', 'board member', 'management committee', 'governing board'] },
  { id: 'consulting', terms: ['consultant', 'consultants', 'consulting', 'advisor', 'advisors', 'adviser', 'advisory', 'advising', 'advise', 'mentor', 'subject matter expert'] },
  { id: 'entrepreneur', terms: ['entrepreneur', 'entrepreneurship', 'founder', 'co-founder', 'startup', 'venture', 'bootstrapped', 'proprietor', 'owner', 'promoter'] },
  { id: 'sales', terms: ['sales', 'selling', 'sell', 'go-to-market', 'gtm', 'revenue', 'quota', 'quotas', 'pipeline', 'deal', 'deals', 'sales cycle', 'account executive', 'sdr', 'closing', 'new business', 'bookings'] },
  { id: 'b2b', terms: ['b2b', 'enterprise', 'b2b sales', 'saas', 'mid-market', 'enterprise sales', 'b2b saas'] },
  { id: 'marketing', terms: ['marketing', 'demand-gen', 'demand generation', 'brand', 'growth', 'campaigns', 'lead generation', 'leads'] },
  { id: 'crm', terms: ['crm', 'hubspot', 'salesforce', 'sales ops', 'revenue operations', 'revops', 'lead scoring'] },
  { id: 'procurement', terms: ['procurement', 'tender', 'tenders', 'rfq', 'rfp', 'purchase order', 'vendor', 'vendors', 'purchasing', 'rate contract', 'empanelment', 'empanelled'] },
  { id: 'partnerships', terms: ['partnership', 'partnerships', 'channel', 'channels', 'alliance', 'alliances', 'reseller', 'distributor', 'partner ecosystem', 'introductions'] },
  { id: 'technology', terms: ['technology', 'platform', 'software', 'saas', 'app', 'digitisation', 'digital', 'ai', 'product'] },
  { id: 'policy', terms: ['policy', 'policies', 'government', 'ministry', 'board of education', 'compliance', 'regulation', 'regulatory'] },
  { id: 'training', terms: ['training', 'workshop', 'workshops', 'coaching', 'upskilling', 'cpd', 'certification'] },
  { id: 'finance', terms: ['funding', 'investment', 'investor', 'investors', 'private equity', 'valuation', 'raise', 'm&a', 'acquisition', 'due diligence'] },
  { id: 'operations', terms: ['operations', 'school operations', 'administration', 'admin', 'erp', 'timetable', 'fee collection', 'infrastructure'] },
  { id: 'nonprofit', terms: ['ngo', 'nonprofit', 'not-for-profit', 'trust', 'foundation', 'society', 'philanthropy', 'csr'] },
  { id: 'recruiting', terms: ['hiring', 'recruitment', 'talent acquisition', 'careers', 'job', 'jobs', 'vacancy'] },
  { id: 'assessment', terms: ['assessment', 'assessments', 'exams', 'learning outcomes', 'testing', 'evaluation'] },
  { id: 'network', terms: ['school network', 'school group', 'group of schools', 'school chain', 'schools across', 'multiple schools', 'k12 schools', 'k-12 schools'] }
];

const CONCEPT_BLOCK = 24;
const DIM = 512;
const HASH_BLOCK = DIM - CONCEPT_BLOCK;

const COMPILED = CONCEPTS.map((concept, index) => ({
  index,
  terms: concept.terms.map((term) => ({
    text: term,
    // Word-boundary matching; escaped terms avoid regex surprises.
    regex: new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'gi')
  }))
}));

function l2normalize(vector) {
  let norm = 0;
  for (let i = 0; i < vector.length; i += 1) norm += vector[i] * vector[i];
  norm = Math.sqrt(norm);
  if (norm === 0) return vector;
  for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
  return vector;
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Offline, deterministic concept embedder. Not a neural model; it is a
 * feature-hashed bag of concepts + n-grams. It exists so the tool is fully
 * functional without API keys, and it already generalises across synonyms.
 * Set LLM_API_KEY / EMBEDDINGS_BACKEND=openai for neural embeddings.
 */
export class LocalConceptEmbedder {
  constructor() {
    this.name = 'local-concept-embedding';
    this.model = 'concept-hash-v1 (512d)';
    this.dimension = DIM;
    this.backend = 'local';
  }

  embedOne(text) {
    const vector = new Float64Array(DIM);
    const raw = normalizeText(text);
    if (!raw) return vector;

    // 1) Semantic concept block.
    for (const concept of COMPILED) {
      let hits = 0;
      for (const term of concept.terms) {
        term.regex.lastIndex = 0;
        if (term.regex.test(raw)) hits += 1;
      }
      if (hits > 0) vector[concept.index] += 2.2 * (1 + Math.log1p(hits));
    }

    // 2) Hashed unigrams + bigrams capture residual signal (school names, roles).
    const tokens = tokenize(raw);
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      vector[CONCEPT_BLOCK + (hash32(`u:${token}`) % HASH_BLOCK)] += 0.5;
      if (i + 1 < tokens.length) {
        const bigram = `${token} ${tokens[i + 1]}`;
        vector[CONCEPT_BLOCK + (hash32(`b:${bigram}`) % HASH_BLOCK)] += 0.28;
      }
    }

    return l2normalize(vector);
  }

  async embed(texts) {
    return texts.map((text) => this.embedOne(text));
  }
}

export class OpenAIEmbedder {
  constructor(options) {
    this.name = 'openai-embedding';
    this.model = options.model;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.backend = 'openai';
    this.cache = new Map();
    this.dimension = 0;
  }

  async embed(texts) {
    const missing = texts.filter((text) => !this.cache.has(this.cacheKey(text)));
    if (missing.length > 0) {
      const response = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model: this.model, input: missing.map((text) => text.slice(0, 6000)) }),
        signal: AbortSignal.timeout(config.llm.timeoutMs)
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new UpstreamError(`Embedding request failed (HTTP ${response.status}). ${detail.slice(0, 160)}`);
      }
      const payload = await response.json();
      const vectors = payload.data ?? [];
      if (vectors.length !== missing.length) throw new UpstreamError('Embedding response length mismatch.');
      missing.forEach((text, index) => {
        const vector = Float64Array.from(vectors[index].embedding);
        this.dimension = vector.length;
        this.cache.set(this.cacheKey(text), l2normalize(vector));
      });
    }
    return texts.map((text) => Array.from(this.cache.get(this.cacheKey(text))));
  }

  cacheKey(text) {
    return `${this.model}:${hash32(text)}:${text.length}`;
  }
}

let singleton = null;

export function getEmbedder() {
  if (singleton) return singleton;
  const preferRemote =
    config.embeddings.backend === 'openai' ||
    (config.embeddings.backend === 'auto' && Boolean(config.embeddings.apiKey));
  singleton = preferRemote
    ? new OpenAIEmbedder({
        model: config.embeddings.model,
        baseUrl: config.embeddings.baseUrl,
        apiKey: config.embeddings.apiKey
      })
    : new LocalConceptEmbedder();
  return singleton;
}

/** Test/CLI helper: force a fresh embedder (e.g. after env changes). */
export function resetEmbedder() {
  singleton = null;
}
