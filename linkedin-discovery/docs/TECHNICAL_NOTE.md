# Technical note

This note explains how the EDXSO Signal Desk works: where data comes from, how the six stages are implemented, how the AI/ML layer behaves, how ranking is calculated, and where the approach breaks down.

For a walkthrough see [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md); for schemas see [`DATA_MODEL.md`](DATA_MODEL.md).

---

## 1. Problem framing

**Input:** a short phrase, e.g. `K12 B2B Sales`.

**Required output:**

1. five recent LinkedIn posts containing that phrase;
2. every commenter profile link on those posts, de-duplicated, each traceable to the post(s) that surfaced it;
3. for each profile: name, URL, role, organisation, location, and school-ecosystem indicators;
4. a relevance score with a plain-language explanation;
5. CSV/JSON export that preserves the post ↔ commenter relationship.

The actual user job behind this is prioritisation: an edtech GTM team has limited outreach capacity and needs to know which commenters are consultants, former principals, trustees, owners or network operators — not just who commented most.

---

## 2. Data acquisition: what is possible, and what is not

LinkedIn does **not** expose a public API for phrase-based post search or comment retrieval. Automated collection from LinkedIn pages is contrary to its terms and to the assignment constraints (no auth bypass, CAPTCHA solving, scraping, or rate-limit evasion).

The implementation therefore separates the *pipeline* from the *source* behind one adapter interface:

```js
provider.discover(phrase, { limit: 5, capture }) → {
  posts: [{ id, url, author, postedAt, snippet, comments[] }],
  source: { kind, label, isSynthetic, compliance, accessMethod, capturedAt, notes },
  limitations: string[]
}
```

Three adapters implement it:

| Adapter | File | Real data? | Network? |
|---|---|---|---|
| `demo` | `src/discovery/index.js` | No — labelled synthetic fixture | No |
| `supplied` | `src/discovery/index.js` | Yes, operator-supplied JSON capture | No (local parse only) |
| `provider` | `src/discovery/index.js` | Yes, licensed provider | Yes, to the configured endpoint only |

### Demo adapter

Reads `src/data/demo-dataset.json`: 5 posts, 31 comments, 16 unique commenters, 15 repeated comments across posts, plus deliberately irrelevant profiles to test the ranking.

Important behaviours:

- **Phrase matching is genuine.** Posts are tokenised (stopwords removed, `K-12`/`K12` normalised) and must cover at least 50% of the phrase terms in snippet, topics or author headline. An unrelated phrase such as `quantum welding internships` returns zero posts and the run fails honestly at stage 2 — the demo never fabricates a match.
- **Dates are relative.** The fixture stores `postedDaysAgo` / `commentedDaysAgo`; the adapter converts them to ISO timestamps at run time so engagement recency works in any year.
- **All URLs use `demo.invalid`**, a reserved non-routable domain, so no synthetic persona can be mistaken for a real profile. `isSynthetic: true` propagates to every post, commenter, result, CSV row and run warning.

### Supplied-capture adapter

Validates and normalises operator JSON:

- non-empty `posts` array, max 20 posts and 2,000 comments per run;
- each post needs a valid `http(s)` URL;
- author/comment fields are trimmed to bounded lengths (name 120, headline 240, about 1,200, comment 700 characters);
- comments without a resolvable profile URL are **not guessed** — they are skipped and recorded in `stats.skipped` with a reason, then surfaced as run warnings;
- `isSynthetic` is true only if every supplied post is marked synthetic.

### Provider adapter

Disabled unless `DISCOVERY_PROVIDER_URL` is set. Sends `POST {phrase, limit}` with an optional bearer token and a 30 s timeout, then runs the response through the same capture normaliser. This is an integration seam, not a claim that any particular vendor is licensed or lawful for the operator's jurisdiction.

### Consequences and honest limits

- Without a provider or capture, only synthetic data is available. This is stated in the UI, the API, exports and README.
- If the operator only has post URLs, the app cannot invent comments. Discovery and comment retrieval are separate capabilities in practice; the capture format requires the comment payload.
- Comment completeness depends on the source: comments behind "load more", deleted comments or restricted visibility may be absent. The app reports coverage rather than silently assuming completeness.

---

## 3. Pipeline architecture

`src/pipeline.js` orchestrates six stages:

| # | Stage id | What happens | Failure mode |
|---|---|---|---|
| 1 | `phrase_input` | Trim, collapse whitespace, reject <2 or >140 chars and control characters | `ValidationError`, stage 1 failed |
| 2 | `post_discovery` | Call the selected adapter; reject zero posts | `ValidationError`, stage 2 failed |
| 3 | `commenter_extraction` | Canonicalise profile URLs, merge duplicates, keep post/comment traceability; reject zero unique profiles | `ValidationError`, stage 3 failed |
| 4 | `ai_analysis` | Embed, detect indicators, detect seniority, optionally classify with an LLM | Falls back internally; only throws on unexpected errors |
| 5 | `ranking` | Weighted score, tier assignment, deterministic sort | Stage 5 failed |
| 6 | `results` | Assemble run record, counts, warnings, post↔commenter map | Stage 6 failed |

Each stage records `status`, `startedAt`, `finishedAt`, `durationMs` and a one-line `summary`. The pipeline emits:

- `{ type: 'stage', stage, status, name, index, total, summary?, durationMs? }`
- `{ type: 'run', status: 'running' | 'complete' | 'failed', result?, error? }`

The HTTP layer publishes these into an in-memory hub. `GET /api/runs/:id/events` replays buffered events past `Last-Event-ID` (or `?after=`) and then streams live events over SSE, with a 15 s heartbeat. If the server restarted and the hub no longer has the run, the stored JSON is replayed once. The UI falls back to 1.2 s polling if SSE errors.

A failed run is still a first-class record: it is persisted with the stages completed so far, the failing stage marked `failed`, and a structured `error` object.

---

## 4. Extraction and de-duplication

`src/extraction/commenters.js`:

1. Normalises each profile URL (`canonicalProfileUrl`): lowercases host and path, strips protocol, `www.`, trailing slash, query string, fragment and common tracking params. The dedupe key is `host/path` (e.g. `linkedin.com/in/asha-rao`). Unsupported schemes, non-URLs and bare domains without a profile path are rejected.
2. Merges comments by canonical key. For duplicate profiles the richest non-empty field wins (longest about text, first usable title, etc.), and every comment is retained as `{ postId, postUrl, postAuthor, commentedAt, comment }`.
3. Counts distinct posts (`postsCount`) and comments (`commentCount`), and computes `lastSeenAt` from the newest comment.
4. Deduplicates identical comment records (same person, post and comment text) so a duplicated export does not inflate engagement.
5. Caps total unique commenters at `MAX_COMMENTERS` (default 750) and records skipped entries.

Stats returned: `commentsSeen`, `uniqueProfiles`, `returnedProfiles`, `duplicatesMerged`, `postsWithCommenters`, and `perPost` counts with a sample of commenters for the UI.

**Post-side canonicalisation:** `canonicalPostUrl` removes tracking params but preserves meaningful query strings such as `urn:li:activity` updates.

---

## 5. AI / ML layer

The system has three cooperating components. None requires a paid API; only the optional LLM and OpenAI embeddings do.

### 5.1 Embeddings

Default: `LocalConceptEmbedder` (`src/analysis/embeddings.js`), 512 dimensions, fully offline.

- A curated education/sales/leadership lexicon maps concept groups (`principal` ↔ `head of school` ↔ `headmaster`; `advisory` ↔ `consulting`; `trust` ↔ `board`; `K-12` ↔ `school`) into shared concept dimensions with weighted pushes.
- Hashed unigrams and bigrams are added so unseen phrasing still contributes.
- Vectors are L2-normalised; similarity is cosine.
- The *document* is the concatenation of role, headline, organisation, location, about and up to four comments.

Optional: `OpenAIEmbedder` (`text-embedding-3-small` by default) when `EMBEDDING_API_KEY`/`LLM_API_KEY` is present or `EMBEDDINGS_BACKEND=openai`. Batched, timeout-guarded, and on any failure the analysis logs a warning and falls back to local embeddings for the whole run.

**Semantic fit** is computed against two references:

- the phrase plus a short query suffix (`PHRASE_QUERY_SUFFIX`), and
- four target-persona descriptions (`TARGET_PERSONAS`): school consultant/advisor; former principal/director; owner/trustee/network founder; education B2B sales/partnerships leader.

```text
raw       = 0.55 × max(persona cosine) + 0.45 × phrase cosine
semantic  = clamp((raw − 0.15) / 0.65, 0, 1)
```

The affine calibration maps observed unrelated text (~0.05–0.15 raw) to 0 and close persona matches (~0.85–0.95 raw) to near 1. It is deliberately simple and documented rather than tuned to look impressive.

### 5.2 Indicator taxonomy

`src/analysis/taxonomy.js` defines nine indicators, each with a weight, context requirements and regex patterns:

| id | Label | Weight |
|---|---|---|
| `former_principal` | Former principal / head of school | 0.95 |
| `multi_school` | Works across multiple schools | 0.92 |
| `consultant` | School / education consultant or advisor | 0.90 |
| `owner` | School owner / proprietor | 0.88 |
| `trustee` | Trustee / board member | 0.88 |
| `school_principal` | School principal / head of school | 0.85 |
| `edu_entrepreneur` | Education entrepreneur / founder | 0.82 |
| `decision_access` | Relationships with school decision-makers | 0.78 |
| `director` | School director / academic director | 0.72 |

Design rules:

- **Context gating.** Indicators marked `requiresEducation` only fire when the text contains school/education vocabulary. "Consultant" alone does not count.
- **Role zone.** Role-like indicators (`consultant`, `director`, `owner`, `trustee`, `edu_entrepreneur`, `decision_access`) match the role/headline zone first. A sentence like "we build partnerships with school consultants" does not make the author a consultant.
- **Specificity.** If `former_principal` fires, `school_principal` is dropped so the person is not double-counted as both.
- **Evidence.** Each indicator keeps the exact matching sentence (up to 190 chars) as `evidence`. The UI shows it; CSV exports the labels; JSON contains the evidence.
- **Diminishing returns.** Strength is not a sum:

```text
strength = min(0.95, 0.65·top1 + 0.25·top2 + 0.10·top3)
```

where each term is `weight × confidence`. Three weak matches cannot outrank one very strong one by stacking alone.

**Seniority** is a separate ordered rule list (`detectSeniority`) mapping titles to bands: founder/owner/board (1.00), school leadership (0.95), director (0.86), advisory/partner (0.78), senior commercial (0.74), manager/lead (0.58), commercial IC (0.48), educator (0.40), unclear (0.35).

### 5.3 Optional LLM classification

Enabled by `LLM_API_KEY` (or `OPENAI_API_KEY`) against any OpenAI-compatible `/chat/completions` endpoint.

- Candidates are batched (`LLM_BATCH_SIZE`, default 6) with concurrency 2.
- The prompt contains the phrase, persona descriptions, taxonomy definitions and **redacted** candidates: current role, headline, organisation, location, about (≤700 chars), detected signals with evidence (≤200), and up to four comments (≤320 each). **Names and profile URLs are not sent.**
- The system prompt forbids inventing employers/credentials/relationships, forbids inferring protected characteristics, and requires strict JSON.
- `response_format: json_object` is requested; if a gateway rejects it with 400/404/422, the request is retried without it.
- Output is parsed defensively (fenced or embedded JSON tolerated) and never trusted blindly:
  - `role_fit` only contributes 30% of role depth: `0.7·seniority + 0.3·(role_fit/100)`;
  - an LLM indicator can only *raise* confidence for a signal the text matcher already found, or surface a new one at 60% of the stated confidence **with no evidence**;
  - evidence is always the deterministic source sentence;
  - summaries/outreach angles are length-capped and only used if valid.
- Any failure logs a run warning and the deterministic analysis stands.

This keeps the LLM additive and auditable rather than letting it invent school relationships.

---

## 6. Ranking

`src/analysis/analyze.js` computes components; `src/ranking/rank.js` sorts and assigns ranks.

```text
score = 100 × (
    0.42 × semantic
  + 0.28 × indicator_strength
  + 0.18 × role_depth
  + 0.12 × engagement
)
```

Weights come from `WEIGHT_*` env vars and are normalised to sum to 1.

- **Semantic (42%)** — as above. Largest weight because the phrase captures intent, and persona similarity catches adjacent roles the taxonomy does not enumerate.
- **Indicators (28%)** — taxonomy strength, capped at 0.95. This is the domain prior: a trustee with multi-school scope outranks someone merely adjacent to education.
- **Role depth (18%)** — seniority score (optionally blended with LLM role fit). Decision proximity matters for outreach.
- **Engagement (12%)** — `0.55 × breadth + 0.25 × recency + 0.20 × substance`:
  - breadth = `1 − e^(−postsCount/1.6)`;
  - recency = `clamp(1 − daysSince/35, 0.1, 1)`;
  - substance = total comment characters / 320, clamped to [0.15, 1].

  Deliberately the smallest weight: commenting a lot is weak evidence of influence.

**Tiers:** A ≥ 72, B ≥ 55, C < 55.

**Tie-breaks (deterministic):** score → posts commented → indicator count → raw combined similarity → name. The ordering is stable across runs with the same input.

**Explanation** is template-built, not free-form: role at organisation, location, up to three signal labels, and how many of the discovered posts the person commented on. This avoids the common failure where an LLM writes a confident but unsupported claim.

**Breakdown** returned per person contains weight, normalised value, contribution and a note for each factor; contributions sum to the score (test-enforced within 0.3 points).

### Calibration on the demo benchmark

Current demo output for `K12 B2B Sales`:

| Rank | Person (synthetic) | Score | Tier | Dominant reason |
|---|---|---|---|---|
| 1 | Priya Raghunathan | 84.6 | A | ex-principal + consultant + multi-school, 2 posts |
| 2 | Vikram Shetty | 83.0 | A | trustee + multi-school + decision access |
| 3 | Alok Menon | 79.2 | A | founder + multi-school + decision access |
| 4 | Sneha Pillai | 78.5 | A | ex-principal + consultant + multi-school, high engagement |
| 5 | Ananya Bose | 78.4 | A | founder/CEO of an 11-school network |
| 6 | Ritu Sharma | 73.3 | A | director + decision access |
| 7–13 | … | 68.2–57.5 | B | adjacent roles, weaker scope |
| 14 | Karan Malhotra | 53.7 | C | commercial IC, relevant topic but low role depth |
| 15 | Neha Kulkarni | 31.4 | C | academic coordinator, no ecosystem signal |
| 16 | Tanya Grover | 16.8 | C | fitness coach, unrelated |

The tail is as important as the head: a high-engagement SDR and an unrelated fitness coach both land in C, showing the model is not simply rewarding comment volume or phrase overlap.

---

## 7. HTTP and persistence

- `src/server.js` is a plain `node:http` server. No framework, no runtime dependency.
- Security headers: CSP (self-only scripts/styles with inline styles allowed), `nosniff`, `DENY` framing, no-referrer, restricted permissions policy.
- Static serving resolves paths under `web/` and rejects traversal.
- JSON body capped at 5 MB; capture caps at 20 posts / 2,000 comments; 12 runs per IP per minute.
- `POST /api/runs` without `?wait=1` returns `202 {runId, eventsUrl}` and runs in the background. With `?wait=1` (or `{wait:true}`) it returns the run synchronously — used by tests and scripts.
- `src/store.js` writes each run atomically (`tmp` + rename) as `<runId>.json` plus three CSV sidecars, with owner-only permissions where supported. It validates run IDs against a strict pattern, refuses path traversal, and prunes files older than `RETENTION_DAYS` at startup.
- `GET /api/runs` lists the 25 most recent summaries; a share link `?run=<id>` reloads a stored run in the UI.

---

## 8. Evaluation

`npm test` runs 38 tests with `node:test`:

- URL canonicalisation and dedupe across protocol/www/slash/query/case;
- rejection of junk profile URLs and path traversal;
- CSV RFC 4180 escaping;
- extraction merging, skip reporting, duplicate-comment handling, missing-field tolerance;
- taxonomy positive/negative cases (passing mentions must not create signals);
- diminishing-returns aggregation and seniority ordering;
- ranking order, ranks, tie-breaks, empty input;
- full demo pipeline: 5 posts, 16 profiles, 31 comments, 15 merged repeats, every comment traceable to a discovered post, breakdown sums to score, sorted order, tiers, synthetic labelling;
- supplied-capture run with real-format URLs and merged repeat commenter;
- honest failure for a non-matching phrase (failed stage = `post_discovery`, failed run persisted);
- exports (row counts, headers, every post URL present) and store persistence/retention naming;
- HTTP health/readiness/config/static assets/CSP, full run, exports, stored run, list, supplied capture, structured errors;
- production controls: auth required, Basic challenge, bearer tokens, auth lockout, JSON content type, same-origin enforcement, deletion, audit log, metrics, readiness and config validation that refuses unsafe production settings.

The demo benchmark is a workflow test, not a claim of real-world precision. There is no labelled ground truth for "influence", so offline metrics would be misleading rather than useful.

---

## 9. Limitations and failure modes

1. **No live LinkedIn data by design.** Without a provider/capture, the tool is a demo. This is the central constraint, not an implementation gap to paper over.
2. **Local embeddings are lexical/concept-based.** They generalise across curated synonyms but miss novel or ironic phrasing. Neural embeddings are one env var away but add a third-party data flow.
3. **Regex indicators are brittle.** "Former principal" is easy; "led academic strategy at a school group" may be missed. Ambiguous titles can produce false positives. Evidence display exists so a human can check.
4. **Role and location can be stale.** Profiles are self-reported and time-sensitive.
5. **Engagement is not influence.** The weight is small, but a prolific commenter still gains some score.
6. **Demo data is India/K-12-centric** in names, schools and vocabulary. Other markets need lexicon and fixture extension.
7. **Scores are prioritisation aids, not probabilities.** Tier boundaries are product choices (72/55), not statistically derived cut-offs.
8. **Privacy depends on the operator.** The app minimises fields, redacts LLM input and expires runs, but lawful basis, consent and deletion obligations remain with the operator.
9. **No authentication.** The MVP is a local/trusted-network tool; add SSO and audit logging before broader exposure.
10. **LLM summaries can still be wrong.** They are constrained and evidence-backed, but should be reviewed before external use.

---

## 10. Production path

1. Contract a licensed provider (or official/partner API) that permits phrase search + comment retrieval; implement it behind the existing adapter.
2. Add per-record provenance, lawful-basis/consent state, audit log and a DSAR deletion path.
3. Put the service behind SSO, per-user quotas and encrypted storage.
4. Add observability (stage latency, failure rate, provider error rate, skip reasons) and alerting.
5. Build an evaluation set from real, consented outreach outcomes and recalibrate weights/tiers against it.
6. Keep the demo fixture as a deterministic smoke test, clearly separated from production data.
