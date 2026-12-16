import { normalizeText, truncate } from '../lib/text.js';

const EDUCATION_CONTEXT =
  /\b(school|schools|k-?12|k12|education|educational|academic|academics|classroom|student|students|principal|teacher|teachers|curriculum|campus|campuses|college|university|institution|trust|edtech|learning)\b/;

function pattern(source, confidence) {
  // Non-global on purpose: no lastIndex state leaking between candidates.
  return { regex: new RegExp(source, 'i'), confidence };
}

/**
 * School-ecosystem indicator taxonomy. Each indicator encodes the *kind* of
 * professional signal EDXSO cares about, not just a keyword. Where a signal is
 * only meaningful in a school context we also require education vocabulary, and
 * role-only indicators are matched against the role/headline zone so that a
 * passing mention ("we work with school consultants") does not count as being
 * a consultant.
 */
export const INDICATORS = [
  {
    id: 'former_principal',
    label: 'Former principal / head of school',
    weight: 0.95,
    description: 'Has led a school as principal or head and now operates in an advisory, entrepreneurial or commercial capacity.',
    rolePatterns: [
      pattern(String.raw`\b(ex|former|retired|erstwhile|previous)[- ]?(principal|head ?master|head ?mistress|head of school)\b`, 0.97),
      pattern(String.raw`\b(principal|head of school)\b[^.]{0,40}\b\d+\s*\+?\s*years?\b`, 0.82)
    ],
    patterns: [
      pattern(String.raw`\b(principal|head of school)\b[^.]{0,45}\b(turned|now|currently)\b[^.]{0,45}\b(consultant|advisor|founder|director|entrepreneur)\b`, 0.85)
    ]
  },
  {
    id: 'school_principal',
    label: 'School principal / head of school',
    weight: 0.85,
    description: 'Currently leads a school and is a direct buyer or approver of school products and services.',
    rolePatterns: [pattern(String.raw`\b(principal|head of school|headmaster|headmistress|vice[- ]principal|school head)\b`, 0.85)],
    patterns: [pattern(String.raw`\bprincipal of (a|an|the)[^.]{0,60}\bschool\b`, 0.78)]
  },
  {
    id: 'consultant',
    label: 'School / education consultant or advisor',
    weight: 0.9,
    description: 'Advises schools or education groups, usually across several client institutions.',
    requiresEducation: true,
    rolePatterns: [
      pattern(String.raw`\b(consultant|consultants|consulting|advisor|advisors|adviser|advisers|advisory)\b`, 0.92),
      pattern(String.raw`\b(school growth|education|academic|curriculum)\s+(advisor|adviser|consultant)\b`, 0.94)
    ],
    patterns: [
      pattern(String.raw`\b(advise|advises|advised|advising)\b[^.]{0,55}\b(school|schools|school group|trust|education group)\b`, 0.88),
      pattern(String.raw`\b(consultant|consulting)\b[^.]{0,30}\b(to|for|across)\b[^.]{0,20}\b\d+\s*\+?\s*schools\b`, 0.9),
      pattern(String.raw`\b(client schools|my client schools)\b`, 0.75)
    ]
  },
  {
    id: 'director',
    label: 'School director / academic director',
    weight: 0.72,
    description: 'Holds a director-level academic or school-operations role, typically across campuses.',
    requiresEducation: true,
    rolePatterns: [
      pattern(String.raw`\b(director of schools?|school director|academic director|director[- ]academics|director,? schools|director[- ]education)\b`, 0.93),
      pattern(String.raw`\bdirector\b`, 0.62)
    ],
    patterns: []
  },
  {
    id: 'owner',
    label: 'School owner / proprietor',
    weight: 0.88,
    description: 'Owns or runs a school or school group, with commercial decision authority.',
    requiresEducation: true,
    rolePatterns: [
      pattern(String.raw`\b(owner|proprietor|promoter|co-owner)\b`, 0.9)
    ],
    patterns: [
      pattern(String.raw`\b(owns?|owned|owning)\b[^.]{0,30}\b(school|schools|academy|institute)\b`, 0.9),
      pattern(String.raw`\b(operates?|running)\b\s+(a|the|his|her|their|our|\d+)\s+(school|schools|academy|institute|group of schools)\b`, 0.82)
    ]
  },
  {
    id: 'trustee',
    label: 'Trustee / board member',
    weight: 0.88,
    description: 'Sits on a school trust, society or governing board with budget and vendor oversight.',
    requiresEducation: true,
    rolePatterns: [
      pattern(String.raw`\b(trustee|trustees|board member|board of governors|chair(man)? of the trust)\b`, 0.95)
    ],
    patterns: [
      pattern(String.raw`\b(trustee|board member)\b[^.]{0,45}\b(school|schools|trust|foundation|education|college)\b`, 0.9)
    ]
  },
  {
    id: 'edu_entrepreneur',
    label: 'Education entrepreneur / founder',
    weight: 0.82,
    description: 'Founded or leads an education venture, school network or edtech company.',
    requiresEducation: true,
    rolePatterns: [pattern(String.raw`\b(founder|co[- ]founder|entrepreneur|managing partner)\b`, 0.85)],
    patterns: [
      pattern(String.raw`\b(started|built|launched|grew)\b[^.]{0,55}\b(from|one|a|an|the)?[^.]{0,20}\b(school|schools|network|academy|education company|edtech)\b`, 0.8)
    ]
  },
  {
    id: 'multi_school',
    label: 'Works across multiple schools',
    weight: 0.92,
    description: 'Has responsibility or influence across a network, group, chain or district of schools.',
    patterns: [
      pattern(String.raw`(?<![\w-])\d{1,4}\s*\+?\s*(?:[a-z-]+\s+){0,2}(schools|institutions|campuses)\b`, 0.95),
      pattern(String.raw`\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(k-?12\s+)?(schools|institutions|campuses)\b`, 0.92),
      pattern(String.raw`\b(multiple|several|many|network of|group of|chain of|portfolio of)\s+(k-?12\s+)?(schools|campuses|institutions)\b`, 0.95),
      pattern(String.raw`\b(school network|school group|school groups|school chain|education group|district schools association)\b`, 0.85),
      pattern(String.raw`\b\d{1,4}\s*\+?\s+(school groups?|education groups?)\b`, 0.9),
      pattern(String.raw`\bacross\s+(india|states|districts|schools)\b`, 0.45)
    ]
  },
  {
    id: 'decision_access',
    label: 'Relationships with school decision-makers',
    weight: 0.78,
    description: 'Works directly with principals, trustees, owners or school buying committees, or sells/partners into schools.',
    requiresEducation: true,
    rolePatterns: [
      pattern(String.raw`\b(head of partnerships|partnerships?|channel|alliances?|business development|enterprise sales)\b`, 0.7),
      pattern(String.raw`\b(account executive|enterprise account executive|sales development representative|sdr|inside sales|account manager)\b`, 0.55)
    ],
    patterns: [
      pattern(String.raw`\bdecision[- ]makers?\b`, 0.9),
      pattern(String.raw`\b(relationships?|access|introductions?|intros?)\b[^.]{0,40}\b(principals?|school leaders?|trustees?|school owners?|schools)\b`, 0.85),
      pattern(String.raw`\b(works?|working|work)\b[^.]{0,30}\b(with|alongside)\b[^.]{0,25}\b(principals?|school leaders?|schools|trustees?)\b`, 0.8),
      pattern(String.raw`\b(channel partners?|reseller|partner network)\b`, 0.65),
      pattern(String.raw`\b(vendor empanel+ment|buying committee)\b`, 0.75)
    ]
  }
];

export const INDICATORS_BY_ID = Object.fromEntries(INDICATORS.map((indicator) => [indicator.id, indicator]));

const SENIORITY_RULES = [
  { score: 1.0, band: 'Founder / owner / board', regex: /\b(founder|co[- ]founder|owner|proprietor|promoter|chairman|chairperson|managing director|trustee|board member|ceo|chief executive)\b/ },
  { score: 0.95, band: 'School leadership', regex: /\b(principal|head of school|headmaster|headmistress|vice principal|school head)\b/ },
  { score: 0.86, band: 'Director', regex: /\b(director|academic head|head of academics|head of department|hods?)\b/ },
  { score: 0.78, band: 'Advisory / partner', regex: /\b(partner|consultant|advisor|adviser|advisory|practice lead)\b/ },
  { score: 0.74, band: 'Senior commercial', regex: /\b(vp|vice president|avp|general manager|head of sales|head of growth|head of partnerships|sales head|national head|regional head|business head)\b/ },
  { score: 0.58, band: 'Manager / lead', regex: /\b(manager|team lead|lead|coordinator|senior manager)\b/ },
  { score: 0.48, band: 'Individual contributor (commercial)', regex: /\b(account executive|enterprise account executive|sdr|sales development|business development executive|inside sales)\b/ },
  { score: 0.4, band: 'Educator / specialist', regex: /\b(teacher|faculty|trainer|curriculum specialist|counsell?or|resource person|specialist)\b/ }
];

export function detectSeniority(roleText) {
  const text = normalizeText(roleText);
  for (const rule of SENIORITY_RULES) {
    if (rule.regex.test(text)) return { score: rule.score, band: rule.band };
  }
  return { score: 0.35, band: 'Unclear / other' };
}

const SENTENCE_SPLIT = /(?<=[.!?])\s+|\n+/;

function evidenceFor(text, regex, maxLength = 190) {
  const sentences = text.split(SENTENCE_SPLIT).filter(Boolean);
  for (const sentence of sentences) {
    if (regex.test(sentence)) return truncate(sentence.trim(), maxLength).replace(/\.{2,}$/, '.');
  }
  const match = regex.exec(text);
  if (!match) return '';
  const start = Math.max(0, match.index - 60);
  return truncate(text.slice(start, match.index + match[0].length + 60).trim(), maxLength).replace(/\.{2,}$/, '.');
}

function testPatterns(patterns, text, sourceText) {
  let best = 0;
  let evidence = '';
  for (const { regex, confidence } of patterns) {
    if (!regex.test(text)) continue;
    if (confidence > best) {
      best = confidence;
      const found = evidenceFor(sourceText, regex);
      if (found) evidence = found;
    }
  }
  return { confidence: best, evidence };
}

/** Top-weighted aggregation with diminishing returns; avoids "signal stacking". */
export function combineIndicatorStrength(indicators) {
  const contributions = indicators
    .map((item) => item.weight * item.confidence)
    .sort((a, b) => b - a);
  const strength =
    0.65 * (contributions[0] ?? 0) + 0.25 * (contributions[1] ?? 0) + 0.1 * (contributions[2] ?? 0);
  return Number(Math.min(0.95, strength).toFixed(3));
}

/**
 * Deterministic indicator detection. Returns per-indicator confidence plus the
 * exact source sentence used as evidence, so every claim is auditable.
 */
export function detectIndicators(text, roleText = '') {
  const source = normalizeText(text);
  if (!source) return { indicators: [], strength: 0, matchedCount: 0, hasEducationContext: false };
  const roleSource = normalizeText(roleText);

  const hasEducationContext = EDUCATION_CONTEXT.test(source);
  const indicators = [];

  for (const indicator of INDICATORS) {
    if (indicator.requiresEducation && !hasEducationContext) continue;
    let best = { confidence: 0, evidence: '' };
    if (indicator.rolePatterns?.length && roleSource) {
      best = testPatterns(indicator.rolePatterns, roleSource, roleSource);
    }
    if (indicator.patterns?.length) {
      const fromText = testPatterns(indicator.patterns, source, source);
      if (fromText.confidence > best.confidence) best = fromText;
    }
    if (best.confidence > 0) {
      indicators.push({
        id: indicator.id,
        label: indicator.label,
        weight: indicator.weight,
        confidence: Number(Math.min(0.99, best.confidence).toFixed(2)),
        evidence: best.evidence
      });
    }
  }

  // A former principal is also a principal; keep the more specific signal.
  const hasFormer = indicators.some((item) => item.id === 'former_principal');
  const filtered = hasFormer ? indicators.filter((item) => item.id !== 'school_principal') : indicators;

  return {
    indicators: filtered.sort((a, b) => b.weight * b.confidence - a.weight * a.confidence),
    strength: combineIndicatorStrength(filtered),
    matchedCount: filtered.length,
    hasEducationContext
  };
}

export function indicatorLabels(ids) {
  return ids.map((id) => INDICATORS_BY_ID[id]?.label ?? id);
}

export const TARGET_PERSONAS = [
  'Independent school consultant advising K-12 principals, trusts and school groups on growth, admissions and vendor partnerships.',
  'Former principal or school director now working across multiple schools as an advisor, board member or interim leader.',
  'Owner, trustee or education entrepreneur running a school network and making budget decisions for multiple campuses.',
  'Education company leader responsible for B2B sales, partnerships and relationships with school decision-makers.'
];

export const PHRASE_QUERY_SUFFIX =
  'school education K-12 decision makers principals trustees partnerships outreach';
