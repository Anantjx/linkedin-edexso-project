import { config } from '../config.js';
import { clamp, daysSince, truncate } from '../lib/text.js';
import {
  combineIndicatorStrength,
  detectIndicators,
  detectSeniority,
  INDICATORS,
  INDICATORS_BY_ID,
  PHRASE_QUERY_SUFFIX,
  TARGET_PERSONAS
} from './taxonomy.js';
import { cosine, getEmbedder, LocalConceptEmbedder } from './embeddings.js';

const SYSTEM_PROMPT = `You are a B2B education go-to-market analyst helping an edtech company (EDXSO) prioritise outreach to people in the school ecosystem.

Rules:
- Use ONLY the supplied professional fields and verbatim comments. Never invent employers, schools, credentials, relationships, or locations.
- Never infer protected characteristics (age, gender, religion, caste, ethnicity, health, family status).
- If the evidence is thin or ambiguous, return a lower confidence instead of guessing.
- "role_fit" measures how likely this person is to influence or advise school buying decisions relevant to the search phrase.
- Keep summaries factual and under 35 words. Keep outreach angles under 20 words.
- Return strict JSON only, matching the requested schema.`;

function roleZoneOf(person) {
  const role = String(person.role ?? '').trim();
  const headline = String(person.headline ?? '').trim();
  if (!role) return headline;
  if (!headline) return role;
  return headline.toLowerCase().includes(role.toLowerCase()) ? headline : `${role} — ${headline}`;
}

function joinProfileText(parts) {
  return parts
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join('. ')
    .replace(/\.\s*\./g, '.');
}

function buildCandidateInput(person) {
  // Privacy minimisation: no name and no profile URL leave the machine.
  return {
    id: person.id,
    current_role: person.role || null,
    headline: person.headline || null,
    organisation: person.organisation || null,
    location: person.location || null,
    about: truncate(person.about, 700) || null,
    detected_signals: person.heuristics.indicators.map((item) => ({
      id: item.id,
      confidence: item.confidence,
      evidence: truncate(item.evidence, 200)
    })),
    recent_comments: person.comments.slice(0, 4).map((comment) => truncate(comment.comment, 320))
  };
}

function extractJson(text) {
  const cleaned = String(text ?? '').replace(/```(?:json)?/gi, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export class LLMClient {
  constructor(options = config.llm) {
    this.options = options;
    this.model = options.model;
    this.calls = 0;
    this.lastError = null;
  }

  get enabled() {
    return Boolean(this.options.apiKey);
  }

  async classify(candidates) {
    const payload = {
      search_phrase: this.phrase,
      target_personas: TARGET_PERSONAS,
      indicator_taxonomy: INDICATORS.map(({ id, label, description }) => ({ id, label, description })),
      candidates
    };
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Classify each candidate for school-ecosystem outreach relevance.\n\nReturn JSON:\n{"candidates":[{"id":"<same id>","role_fit":0-100,"confidence":0-1,"indicators":[{"id":"<taxonomy id>","confidence":0-1}],"summary":"<35 words>","outreach_angle":"<20 words>"}]}\n\nDATA:\n${JSON.stringify(payload)}`
      }
    ];

    const body = {
      model: this.model,
      temperature: 0.1,
      max_tokens: 2200,
      response_format: { type: 'json_object' },
      messages
    };

    const doRequest = async (requestBody) =>
      fetch(`${this.options.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey}` },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.options.timeoutMs)
      });

    this.calls += 1;
    let response = await doRequest(body);
    if (!response.ok && [400, 404, 422].includes(response.status)) {
      // Some OpenAI-compatible gateways don't support response_format.
      const { response_format: _ignored, ...fallbackBody } = body;
      response = await doRequest(fallbackBody);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`LLM HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    const data = await response.json();
    const content = data.choices?.[0]?.message?.content ?? '';
    const parsed = extractJson(content);
    if (!parsed || !Array.isArray(parsed.candidates)) {
      throw new Error('LLM returned an unparseable or malformed JSON payload.');
    }
    return parsed.candidates;
  }
}

function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  return Promise.all(runners).then(() => results);
}

function relevanceFromSimilarity(raw) {
  // Calibrated on the bundled benchmark: unrelated professional text lands
  // near 0.05, adjacent roles ~0.4 and a close persona match ~0.85-0.95.
  return Number(clamp((raw - 0.15) / 0.65, 0, 1).toFixed(3));
}

function engagementScore(person, now) {
  const postsScore = 1 - Math.exp(-person.postsCount / 1.6);
  const lastSeen = person.lastSeenAt ? daysSince(person.lastSeenAt, now) : 45;
  const recency = clamp(1 - lastSeen / 35, 0.1, 1);
  const depth = clamp(
    person.comments.reduce((sum, comment) => sum + comment.comment.length, 0) / 320,
    0.15,
    1
  );
  return Number((0.55 * postsScore + 0.25 * recency + 0.2 * depth).toFixed(3));
}

function mergeIndicatorConfidence(heuristic, llmIndicators) {
  const merged = new Map(heuristic.map((item) => [item.id, { ...item, source: 'text' }]));
  for (const candidate of llmIndicators ?? []) {
    if (!candidate || !INDICATORS_BY_ID[candidate.id]) continue;
    const confidence = clamp(Number(candidate.confidence) || 0, 0, 1);
    const existing = merged.get(candidate.id);
    if (existing) {
      merged.set(candidate.id, {
        ...existing,
        confidence: Number(Math.max(existing.confidence, confidence * 0.95).toFixed(2)),
        source: 'text+llm'
      });
    } else if (confidence >= 0.55) {
      // LLM may only *surface* an indicator, never supply evidence for it.
      const definition = INDICATORS_BY_ID[candidate.id];
      merged.set(candidate.id, {
        id: candidate.id,
        label: definition.label,
        weight: definition.weight,
        confidence: Number((confidence * 0.6).toFixed(2)),
        evidence: '',
        source: 'llm'
      });
    }
  }
  const indicators = [...merged.values()].sort(
    (a, b) => b.weight * b.confidence - a.weight * a.confidence
  );
  return { indicators, strength: combineIndicatorStrength(indicators) };
}

function buildExplanation(person, indicators, postsTotal) {
  const role = person.role || person.headline || 'Professional';
  const org = person.organisation ? ` at ${person.organisation}` : '';
  const location = person.location ? `, ${person.location}` : '';
  const labels = indicators.slice(0, 3).map((item) => item.label.toLowerCase());
  let signalSentence;
  if (labels.length === 0) {
    signalSentence = 'No strong school-ecosystem signal was found in the supplied profile text.';
  } else if (labels.length === 1) {
    signalSentence = `School-ecosystem signal: ${labels[0]}.`;
  } else {
    signalSentence = `School-ecosystem signals: ${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}.`;
  }
  const engagement =
    person.postsCount > 1
      ? `Commented on ${person.postsCount} of ${postsTotal} discovered posts, showing sustained interest in the topic.`
      : `Commented on ${person.postsCount} of ${postsTotal} discovered posts.`;
  return `${role}${org}${location}. ${signalSentence} ${engagement}`;
}

const OUTREACH_BY_INDICATOR = {
  former_principal:
    'Lead with their school leadership experience, then ask how they advise schools on vendor selection.',
  school_principal:
    'Share evidence from comparable schools and ask about their next academic-year priorities.',
  consultant:
    'Position EDXSO as something their client schools can adopt; explore referral or co-delivery.',
  director:
    'Discuss multi-campus rollout, academic calendars and procurement constraints.',
  owner: 'Frame group-level ROI and offer a pilot across one or two campuses.',
  trustee: 'Anchor on governance, budget cycles and board-approved success metrics.',
  edu_entrepreneur: 'Explore partnership or integration before pitching a straight sale.',
  multi_school: 'Ask about their school portfolio and where a group-wide pilot would fit.',
  decision_access: 'Ask for an introduction to the school decision-makers they already work with.'
};

function buildOutreachAngle(indicators) {
  for (const item of indicators) {
    if (OUTREACH_BY_INDICATOR[item.id]) return OUTREACH_BY_INDICATOR[item.id];
  }
  return 'Reference the post they commented on, then ask about their work with schools.';
}

export async function analyzeCommenters({ phrase, commenters, posts, weights = config.weights, log = () => {} }) {
  const now = Date.now();
  const embedder = getEmbedder();
  let embeddingBackend = embedder.backend;
  let embeddingModel = embedder.model;
  let embeddingWarning = null;

  const heuristicById = new Map(
    commenters.map((person) => {
      const text = joinProfileText([
        person.role,
        person.headline,
        person.organisation,
        person.location,
        person.about,
        ...person.comments.map((comment) => comment.comment)
      ]);
      return [person.id, detectIndicators(text, roleZoneOf(person))];
    })
  );

  const candidateTexts = commenters.map((person) =>
    joinProfileText([
      person.role,
      person.headline,
      person.organisation,
      person.location,
      person.about,
      ...person.comments.slice(0, 4).map((comment) => comment.comment)
    ])
  );
  const queryText = `${phrase}. ${PHRASE_QUERY_SUFFIX}`;
  const corpus = [queryText, ...TARGET_PERSONAS, ...candidateTexts];

  let vectors;
  try {
    vectors = await embedder.embed(corpus);
  } catch (error) {
    embeddingWarning = `${embedder.name} failed (${truncate(error.message, 160)}); fell back to the local concept embedder.`;
    const fallback = new LocalConceptEmbedder();
    embeddingBackend = fallback.backend;
    embeddingModel = fallback.model;
    vectors = await fallback.embed(corpus);
  }

  const queryVector = vectors[0];
  const personaVectors = vectors.slice(1, 1 + TARGET_PERSONAS.length);
  const candidateVectors = vectors.slice(1 + TARGET_PERSONAS.length);

  const prepared = commenters.map((person, index) => {
    const heuristics = heuristicById.get(person.id);
    const vector = candidateVectors[index];
    const personaSimilarity = Math.max(...personaVectors.map((p) => cosine(vector, p)));
    const phraseSimilarity = cosine(vector, queryVector);
    const rawSimilarity = 0.55 * Math.max(0, personaSimilarity) + 0.45 * Math.max(0, phraseSimilarity);
    const semantic = relevanceFromSimilarity(rawSimilarity);
    const seniority = detectSeniority(roleZoneOf(person));
    return {
      ...person,
      heuristics,
      seniority,
      similarity: {
        persona: Number(personaSimilarity.toFixed(4)),
        phrase: Number(phraseSimilarity.toFixed(4)),
        combined: Number(rawSimilarity.toFixed(4)),
        semantic
      },
      engagement: engagementScore(person, now)
    };
  });

  // ── Optional LLM classification (batched, grounded, failure-tolerant) ──
  const llm = new LLMClient();
  const llmNotes = [];
  let llmUsed = false;
  const llmById = new Map();

  if (llm.enabled) {
    llm.phrase = phrase;
    const batchSize = Math.max(1, config.llm.maxCandidatesPerCall);
    const batches = [];
    for (let i = 0; i < prepared.length; i += batchSize) batches.push(prepared.slice(i, i + batchSize));

    const batchResults = await mapWithConcurrency(batches, 2, async (batch) => {
      try {
        const input = batch.map(buildCandidateInput);
        const output = await llm.classify(input);
        llmUsed = true;
        return output;
      } catch (error) {
        llmNotes.push(truncate(error.message, 200));
        return [];
      }
    });

    for (const output of batchResults.flat()) {
      if (!output || typeof output.id !== 'string') continue;
      const roleFit = clamp(Number(output.role_fit), 0, 100);
      llmById.set(output.id, {
        roleFit: Number.isFinite(roleFit) ? Number(roleFit.toFixed(1)) : null,
        confidence: clamp(Number(output.confidence) || 0, 0, 1),
        indicators: Array.isArray(output.indicators) ? output.indicators : [],
        summary: truncate(output.summary ?? '', 260),
        outreachAngle: truncate(output.outreach_angle ?? '', 180)
      });
    }
    log(
      llmUsed
        ? `LLM classified ${llmById.size}/${prepared.length} candidates with ${llm.model}.`
        : `LLM enabled but unavailable; using deterministic analysis. ${llmNotes[0] ?? ''}`
    );
  }

  const analyses = prepared.map((person) => {
    const llmResult = llmById.get(person.id) ?? null;
    const merged = mergeIndicatorConfidence(person.heuristics.indicators, llmResult?.indicators);
    const llmRoleFit = llmResult?.roleFit ?? null;
    const roleDepth = clamp(
      llmRoleFit != null
        ? 0.7 * person.seniority.score + 0.3 * (llmRoleFit / 100)
        : person.seniority.score,
      0,
      1
    );

    const contributions = {
      semantic: Number((weights.semantic * person.similarity.semantic).toFixed(4)),
      indicators: Number((weights.indicators * merged.strength).toFixed(4)),
      roleDepth: Number((weights.roleDepth * roleDepth).toFixed(4)),
      engagement: Number((weights.engagement * person.engagement).toFixed(4))
    };
    const score01 = Object.values(contributions).reduce((sum, value) => sum + value, 0);
    const score = Number((clamp(score01, 0, 1) * 100).toFixed(1));
    const tier = score >= 72 ? 'A' : score >= 55 ? 'B' : 'C';

    const flags = [];
    if (person.isSynthetic) flags.push('synthetic-profile');
    if (merged.indicators.length === 0) flags.push('no-ecosystem-signal');
    if (person.similarity.semantic < 0.25) flags.push('low-semantic-similarity');

    const explanation = buildExplanation(person, merged.indicators, posts.length);
    const outreachAngle = llmResult?.outreachAngle || buildOutreachAngle(merged.indicators);

    return {
      commenterId: person.id,
      name: person.name,
      profileUrl: person.profileUrl,
      role: person.role,
      headline: person.headline,
      organisation: person.organisation,
      location: person.location,
      isSynthetic: person.isSynthetic,
      postsCount: person.postsCount,
      commentCount: person.commentCount,
      lastSeenAt: person.lastSeenAt,
      comments: person.comments,
      indicators: merged.indicators,
      seniority: person.seniority,
      similarity: person.similarity,
      engagement: person.engagement,
      llm: llmResult,
      score,
      tier,
      breakdown: {
        semantic: {
          weight: weights.semantic,
          value: person.similarity.semantic,
          contribution: contributions.semantic,
          note: `cosine ${person.similarity.combined} vs phrase + 4 target personas`
        },
        indicators: {
          weight: weights.indicators,
          value: merged.strength,
          contribution: contributions.indicators,
          note: `${merged.indicators.length} school-ecosystem indicator(s)`
        },
        roleDepth: {
          weight: weights.roleDepth,
          value: Number(roleDepth.toFixed(3)),
          contribution: contributions.roleDepth,
          note: `${person.seniority.band}${llmRoleFit != null ? ` · LLM role fit ${llmRoleFit}/100` : ''}`
        },
        engagement: {
          weight: weights.engagement,
          value: person.engagement,
          contribution: contributions.engagement,
          note: `${person.postsCount} post(s), ${person.commentCount} comment(s)`
        }
      },
      explanation,
      outreachAngle,
      flags
    };
  });

  return {
    analyses,
    meta: {
      embeddingBackend,
      embeddingModel,
      embeddingWarning,
      llmEnabled: llm.enabled,
      llmUsed,
      llmModel: llm.enabled ? llm.model : null,
      llmCalls: llm.calls,
      llmNotes: llmNotes.slice(0, 3),
      weights
    }
  };
}
