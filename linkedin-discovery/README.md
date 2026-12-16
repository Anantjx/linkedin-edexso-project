# EDXSO Signal Desk — School-Ecosystem Influencer Discovery

Turn a phrase like **“K12 B2B Sales”** into five recent LinkedIn posts, every commenter on those posts, and an AI-ranked, explained shortlist of people with real influence across schools.

Built for the EDXSO AI intern assignment. Zero runtime dependencies. Runs offline with a labelled synthetic dataset, or on real data you are authorised to supply. Hardened for a single-instance production deployment: authentication, rate limits, audit trail, metrics, readiness probes, structured logs and a TLS-terminating Compose stack.

```text
Phrase → 5 recent posts → all commenters → AI analysis → ranking → exports
```

---

## Why it exists

EDXSO sells into school networks. The people worth talking to are rarely the loudest vendor voices — they are the consultants, former principals, trustees, owners and school-group operators who turn up in the comments of the right conversation.

Finding them manually means searching LinkedIn, opening five posts, expanding every “load more”, copying profile links into a spreadsheet, and guessing who matters. This tool does that workflow end to end, keeps every profile traceable to the post that surfaced it, and explains every score.

---

## Quick start

**Requirements:** Node.js **20.12+** (developed on Node 24). No `npm install` is required — the app has no runtime dependencies.

```bash
# from the repository root
npm start
# open http://127.0.0.1:3000
```

The page pre-fills **K12 B2B Sales** from the labelled demo dataset. Press **Run discovery**.

### CLI (same pipeline, no browser)

```bash
npm run cli
# or
node src/cli.js --phrase "K12 B2B Sales"

# real data you are authorised to use
node src/cli.js --mode supplied --capture src/data/sample-capture.json

# machine-readable output
node src/cli.js --json > run.json
```

The CLI prints the six stages, the five posts, all de-duplicated commenter profile URLs, the ranked shortlist with explanations, and the paths of the JSON/CSV exports.

### Tests

```bash
npm test
```

38 tests cover URL canonicalisation and de-duplication, indicator detection, ranking, the full pipeline, CSV/JSON traceability, the HTTP API, upload validation, static-file safety, authentication, auth lockout, origin/body checks, deletion and audit logging, metrics/readiness, and production config validation.

---

## Demo output for “K12 B2B Sales”

A demo run produces:

| Metric | Value |
|---|---|
| Posts discovered | 5 (all five contain the phrase) |
| Comments seen | 31 |
| Unique commenter profiles | 16 (15 repeat comments merged across posts) |
| Strong matches (Tier A) | 6 |
| Worth a look (Tier B) | 7 |
| Low priority (Tier C) | 3 |

Top five by relevance:

| # | Person (synthetic) | Why | Score |
|---|---|---|---|
| 1 | Priya Raghunathan | Ex-principal, school leadership consultant, advises 14 schools | 84.6 |
| 2 | Vikram Shetty | Trustee of a six-school trust, vendor empanelment | 83.0 |
| 3 | Alok Menon | Founder mapping school decision-makers, 20+ school groups | 79.2 |
| 4 | Sneha Pillai | Ex-principal, turnaround consultant across 9 schools | 78.5 |
| 5 | Ananya Bose | Founder/CEO of an 11-school K-12 network | 78.4 |

The lowest-scoring profiles are a sales development rep (53.7), an academic coordinator with no ecosystem signal (31.4) and an unrelated fitness coach (16.8), which shows the ranking is not just rewarding comment frequency or keyword overlap.

> **The bundled dataset is synthetic.** Every name, school, trust and organisation is fictional, and every profile URL uses the reserved non-routable domain `demo.invalid`. It exists so the workflow can be demonstrated end to end without touching real personal data. It is labelled as such in the UI, in every export, in the API response and in this repository. See [Data access & compliance](#data-access--compliance).

---

## The six stages

1. **Phrase input** — trims, validates and normalises the phrase (2–140 characters).
2. **Post discovery** — returns up to five recent posts containing the phrase, each with URL, author, date, snippet and source provenance. Demo mode only returns posts whose text actually matches the phrase; an unrelated phrase returns zero posts rather than fabricated matches.
3. **Commenter extraction** — resolves every comment author to a canonical profile URL, merges duplicates across posts (including `www`, http/https, trailing slash, query-string and case variants), keeps every post/comment trace, and reports profiles skipped for missing URLs.
4. **AI analysis** — embeds professional context, matches school-ecosystem indicator patterns with verbatim evidence, detects seniority, and optionally asks an LLM to classify role fit with strict, grounded JSON output.
5. **Ranking** — blends semantic fit, indicator strength, role depth and engagement into a 0–100 score; assigns tiers; breaks ties deterministically.
6. **Results** — adds post-to-commenter traceability, summary metrics and CSV/JSON exports, and persists the run under `data/runs/`.

Every stage streams status and a one-line summary to the UI over SSE. Failures mark the exact stage that failed and persist a failed run record.

---

## Data access & compliance

LinkedIn has **no public API** for phrase-based post search or comment retrieval. Automated scraping of LinkedIn is contrary to its terms and the assignment constraints. This app therefore supports three explicitly labelled paths:

| Mode | What it does | When to use |
|---|---|---|
| **Demo dataset** (`demo`) | Reads a bundled, clearly labelled synthetic capture of 5 posts and 31 comments. | Offline demo, evaluation, UI/UX review. |
| **Supplied capture** (`supplied`) | Parses a JSON file of posts and comments that the operator exported or collected through a lawful path. Real profile URLs supported. | Real outreach work, POC with a compliant export. |
| **Licensed provider** (`provider`) | Calls a configured third-party endpoint under a commercial agreement. Disabled until `DISCOVERY_PROVIDER_URL` is set. | Production, when a compliant data contract exists. |

What this app deliberately does **not** do:

- no LinkedIn login or session-cookie use;
- no CAPTCHA solving, proxy rotation, rate-limit evasion or access-control bypass;
- no scraping of LinkedIn pages;
- no enrichment from data brokers;
- no private contact details, emails or phone numbers.

If only post URLs are supplied, the app cannot invent comments — it needs the comment payload from a lawful capture/provider, or it returns an explicit limitation. That is the honest constraint the brief asks to surface.

### Supplied capture format

```json
{
  "source": {
    "label": "Licensed export or authorised manual capture",
    "accessMethod": "e.g. provider API / operator export",
    "capturedAt": "2026-12-14T09:30:00.000Z",
    "notes": "Lawful basis and any usage limits"
  },
  "posts": [
    {
      "url": "https://www.linkedin.com/posts/...",
      "author": { "name": "...", "profileUrl": "https://www.linkedin.com/in/...", "headline": "..." },
      "postedAt": "2026-12-11T08:00:00.000Z",
      "snippet": "Post text...",
      "comments": [
        {
          "author": {
            "name": "...",
            "profileUrl": "https://www.linkedin.com/in/...",
            "headline": "...",
            "role": "...",
            "organisation": "...",
            "location": "...",
            "about": "Public profile summary..."
          },
          "text": "Comment text...",
          "commentedAt": "2026-12-13T10:15:00.000Z"
        }
      ]
    }
  ]
}
```

A working example lives at [`src/data/sample-capture.json`](src/data/sample-capture.json) and the full schema is in [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md). Fields other than `posts[].url` are optional and degrade gracefully; comments without a valid profile URL are skipped and reported, never guessed.

### Provider adapter contract

Set `DISCOVERY_PROVIDER_URL` (and optionally `DISCOVERY_PROVIDER_TOKEN`). The app sends:

```http
POST {DISCOVERY_PROVIDER_URL}
Authorization: Bearer <token>
Content-Type: application/json

{ "phrase": "K12 B2B Sales", "limit": 5 }
```

The response must match the supplied-capture shape above. This is an integration point, not a claim that a specific vendor is available or compliant for your jurisdiction.

### Compliant production path

1. Contract a licensed provider that covers LinkedIn post search and comment retrieval, or use an official/partner API whose terms permit the use case.
2. Ingest incrementally, store only the fields the outreach team needs, and record provenance per record.
3. Add consent/lawful-basis tracking per contact, a retention clock, an audit log and a deletion (DSAR) path.
4. Put the service behind SSO, add per-user quotas, and review the provider's data-processing agreement.
5. Keep a fallback to supplied capture so the workflow remains usable when a provider cannot cover a phrase.

---

## AI & ranking methodology

Full detail: [`docs/TECHNICAL_NOTE.md`](docs/TECHNICAL_NOTE.md).

### Score

```text
score = 100 × (
    42% × semantic fit
  + 28% × school-ecosystem signal strength
  + 18% × role depth
  + 12% × engagement
)
```

Weights are configurable (`WEIGHT_SEMANTIC`, `WEIGHT_INDICATORS`, `WEIGHT_ROLE_DEPTH`, `WEIGHT_ENGAGEMENT`) and normalised at startup. Tiers: **A ≥ 72**, **B ≥ 55**, **C below 55**.

- **Semantic fit (42%)** — cosine similarity between the commenter's professional text and (a) the phrase plus (b) four target-persona descriptions (school consultant; former principal/director; owner/trustee/network founder; education B2B sales/partnerships leader). It is not an exact keyword match: a phrase and a profile can share meaning without sharing words.
- **Ecosystem signals (28%)** — a weighted taxonomy of consultant, former principal, sitting principal, school director, owner, trustee, education entrepreneur, multi-school scope, and decision-maker access. Patterns are context-gated (a passing mention of “school consultants” does not make someone a consultant), role-aware, and each match carries the exact source sentence as evidence.
- **Role depth (18%)** — seniority/decision proximity from the role and headline, optionally blended with an LLM role-fit judgement. A founder or trustee outranks a coordinator or SDR at equal semantic fit.
- **Engagement (12%)** — breadth across posts, recency, and comment substance. It is deliberately the smallest weight so a prolific commenter cannot outrank a highly relevant consultant.

Two embedding backends:

- **Local (default, works offline):** a 512-dimensional concept-hash embedder. It maps a curated education/sales/leadership lexicon into a shared concept space and adds hashed unigrams/bigrams, then cosine-compares. It generalises across synonyms (`principal` ↔ `head of school`, `advisory` ↔ `consulting`) but is not a neural model.
- **OpenAI-compatible (optional):** set `LLM_API_KEY` / `EMBEDDING_API_KEY` (or `EMBEDDINGS_BACKEND=openai`) to use `text-embedding-3-small` or another embeddings model. If the remote call fails, the app falls back to the local embedder and records why.

Optional **LLM classification** (`LLM_MODEL`, default `gpt-4o-mini`) adds a role-fit score, confidence and a short summary. Guardrails:

- the prompt receives a **redacted** professional profile — name, profile URL, email and location-adjacent identifiers are not sent;
- output must be strict JSON and is schema-validated;
- the LLM may adjust confidence only for indicators the text matcher already supports, or surface a weak extra signal at reduced confidence;
- evidence always comes from the source text, so a model cannot invent a school or credential;
- any failure falls back silently to the deterministic analysis and is noted in the run.

### Why these signals

EDXSO's target list is explicit: consultants/advisors, former principals, directors, owners, trustees, education entrepreneurs, school-network professionals, people working with multiple schools, and people with relationships with school decision-makers. The taxonomy encodes those categories directly; the semantic layer catches adjacent language the taxonomy does not enumerate.

---

## Configuration

Local development works with zero configuration. Copy `.env.example` to `.env` only if you need to override defaults. For a production deployment start from `.env.production.example`.

### Runtime

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | HTTP bind address (`HOST=0.0.0.0` in containers) |
| `DATA_DIR` | `data` | Run + audit storage directory |
| `RETENTION_DAYS` | `30` | Runs older than N days are purged on startup and every 6 hours |
| `MAX_COMMENTERS` | `750` | Safety cap per run |
| `MAX_BODY_BYTES` | `5242880` | Maximum JSON request size |
| `MAX_CONCURRENT_RUNS` | `2` prod / `4` dev | Concurrent pipeline executions before queueing returns `429` |
| `RUN_RATE_MAX` / `RUN_RATE_WINDOW_MS` | `12` / `60000` | Per-IP run-creation rate limit |

### Authentication & proxying

| Variable | Default | Purpose |
|---|---|---|
| `AUTH_USERNAME` + `AUTH_PASSWORD` | empty | HTTP Basic auth for the UI and API. **Required in production** (password ≥ 12 chars) |
| `AUTH_BEARER_TOKEN` | empty | Token for scripts/CI. API-only: browser login still needs the username/password pair |
| `ALLOW_UNAUTHENTICATED` | `0` | Escape hatch for a deliberately public demo. Refused by default in production |
| `AUTH_FAILURE_MAX` / `AUTH_FAILURE_WINDOW_MS` | `20` / `60000` | Failed sign-in lockout per IP |
| `TRUST_PROXY` | `1` prod | Trust `X-Forwarded-For`/`-Proto`/`-Host` from the reverse proxy |
| `ENABLE_HSTS` | `1` prod | Send HSTS on HTTPS requests |

The server refuses to start in `NODE_ENV=production` with no credentials unless `ALLOW_UNAUTHENTICATED=1` is set explicitly.

### Observability

| Variable | Default | Purpose |
|---|---|---|
| `LOG_FORMAT` | `json` prod / `pretty` dev | Structured request + lifecycle logs |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `METRICS_ENABLED` | `1` | Expose Prometheus text metrics at `/api/metrics` |
| `AUDIT_LOG` | empty | JSONL audit trail path (run started/completed/failed/deleted, auth failures) |
| `AUDIT_RETENTION_DAYS` | `90` | Rotate the audit file once it is older than N days |

### AI and discovery

| Variable | Default | Purpose |
|---|---|---|
| `LLM_API_KEY` | empty | Enables optional LLM classification |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible endpoint |
| `LLM_MODEL` | `gpt-4o-mini` | Classification model |
| `LLM_BATCH_SIZE` | `6` | Candidates per LLM call |
| `EMBEDDINGS_BACKEND` | `auto` | `auto`, `local` or `openai` |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | Embedding model |
| `WEIGHT_*` | 0.42 / 0.28 / 0.18 / 0.12 | Ranking weights (normalised) |
| `DISCOVERY_PROVIDER_URL` | empty | Licensed provider adapter |
| `DISCOVERY_PROVIDER_TOKEN` | empty | Provider bearer token |
| `PROVIDER_TIMEOUT_MS` | `30000` | Provider request timeout |

The app runs fully without any key: analysis is deterministic, embeddings are local, and the workflow is complete.

---

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Liveness (always unauthenticated) |
| `GET` | `/api/ready` | Readiness: proves the data directory is writable |
| `GET` | `/api/config` | Modes, stages, weights, AI backend, retention, disclaimer |
| `GET` | `/api/metrics` | Prometheus text metrics (when enabled) |
| `GET` | `/api/sample-capture` | Example supplied-capture JSON |
| `POST` | `/api/runs` | Start a run: `{ phrase, mode, capture? }`. Add `?wait=1` for a synchronous response |
| `GET` | `/api/runs` | Recent run summaries |
| `GET` | `/api/runs/:id` | Full run record |
| `DELETE` | `/api/runs/:id` | Delete a run and its exports (audited) |
| `GET` | `/api/runs/:id/events` | SSE stream of stage/run events (replays missed events) |
| `GET` | `/api/runs/:id/export.csv` | Ranked results CSV |
| `GET` | `/api/runs/:id/export.json` | Full run JSON |
| `GET` | `/api/runs/:id/traceability.csv` | One row per post/commenter pair |
| `GET` | `/api/runs/:id/posts.csv` | Post list with commenter mapping |

Example:

```bash
# With auth enabled, send the bearer token (scripts) or use -u user:password.
curl -X POST http://127.0.0.1:3000/api/runs?wait=1 \
  -H "authorization: Bearer $AUTH_BEARER_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"phrase":"K12 B2B Sales","mode":"demo"}'
```

All `/api/*` routes except `/api/health` and `/api/ready` require authentication when it is enabled. State-changing requests enforce `application/json`, same-origin `Origin`, a 5 MB body cap and a per-IP rate limit. Responses carry CSP, nosniff, frame-deny, referrer and permissions policies; static serving is path-traversal safe.

---

## Exports & traceability

Each completed run writes four files under `data/runs/`:

| File | Contents |
|---|---|
| `<runId>.json` | Complete run: phrase, stages, posts, commenters, analyses, scores, breakdowns, metadata |
| `<runId>.results.csv` | One ranked row per person: score, tier, role, organisation, location, indicators, AI summary, outreach angle, explanation, post URLs, data type |
| `<runId>.traceability.csv` | One row per comment: post ID/URL/author/date → commenter name/profile URL, comment text, rank, score, tier |
| `<runId>.posts.csv` | Posts with commenter names and profile URLs |

Traceability is also available in the UI: every person card expands to show the posts and the exact comments that surfaced them.

Schema details: [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md).

---

## Project structure

```text
src/
  server.js                  HTTP server, auth, SSE, exports, static UI, probes
  auth.js                    HTTP Basic + bearer authentication (constant-time)
  pipeline.js                Six-stage orchestration + progress events
  config.js                  Environment configuration + startup validation
  store.js                   Atomic run persistence, readiness probe, retention
  export.js                  Results / traceability / posts CSV + JSON
  cli.js                     Headless runner and report
  lib/logger.js              Structured JSON / pretty logs
  lib/metrics.js             Prometheus text metrics
  lib/rate-limit.js          Fixed-window per-IP limiter
  lib/audit.js               Append-only JSONL audit trail
  discovery/index.js         Demo, supplied-capture and provider adapters
  extraction/commenters.js   Canonicalisation, de-duplication, traceability
  analysis/taxonomy.js       Indicator taxonomy + seniority
  analysis/embeddings.js     Local concept embedder + OpenAI embedder
  analysis/analyze.js        Semantic scoring, LLM classification, explanations
  ranking/rank.js            Weighted ranking, tiers, tie-breaks
  data/demo-dataset.json     Labelled synthetic 5-post dataset
  data/sample-capture.json   Supplied-capture format example
web/
  index.html, styles.css, app.js   Dependency-free single-page UI
tests/                       node:test suites (38 tests)
docs/
  TECHNICAL_NOTE.md          Architecture, retrieval, AI/ML, ranking, limits
  DATA_MODEL.md              Run/capture/CSV schemas and API contracts
  DEMO_SCRIPT.md             5–10 minute walkthrough with timestamps
  PRODUCTION.md              Deployment runbook, operations, security checklist
scripts/
  inspect-scores.js          Dev utility: score breakdown per person
  inspect-signals.js         Dev utility: detected signals + evidence
Dockerfile / docker-compose.prod.yml / Caddyfile   Production image + HTTPS proxy
render.yaml / fly.toml                           Managed platform blueprints
```

---

## Deployment

The app is built for a **single instance behind a TLS-terminating proxy**. Run state is a local directory, and SSE fan-out plus rate limiting are in-process. Scale horizontally only after moving run storage to a shared database and rate limiting to the proxy.

### Option A — Docker Compose with automatic HTTPS (recommended)

```bash
cp .env.production.example .env.production
# set DOMAIN, ACME_EMAIL
# generate AUTH_PASSWORD and AUTH_BEARER_TOKEN:
openssl rand -base64 32

docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f app
```

Open `https://$DOMAIN` and sign in with `AUTH_USERNAME` / `AUTH_PASSWORD`. Caddy obtains and renews certificates, redirects HTTP to HTTPS, and proxies to the app over the private network. The app container runs as the non-root `node` user with a read-only root filesystem, all capabilities dropped, `no-new-privileges`, a tmpfs `/tmp`, an init process and a health-gated startup.

```bash
# stop / update
docker compose -f docker-compose.prod.yml down
docker compose -f docker-compose.prod.yml up -d --build

# backup the data volume (runs + audit log)
docker run --rm -v edxso-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/edxso-data-$(date +%F).tgz -C /data .
```

### Option B — Render

`render.yaml` provisions a Node web service with a 1 GB persistent disk at `/var/data`, readiness checks and JSON logs. Set `AUTH_USERNAME`, `AUTH_PASSWORD` and optionally `AUTH_BEARER_TOKEN` as secret env vars in the dashboard; the service will not start without them.

### Option C — Fly.io

`fly.toml` mounts the `edxso_data` volume and configures HTTP health checks:

```bash
fly volumes create edxso_data --size 1
fly secrets set AUTH_USERNAME=admin AUTH_PASSWORD='<32+ random chars>' AUTH_BEARER_TOKEN='<random>'
fly deploy
```

Keep a single machine: the filesystem store is not shared between machines.

### Option D — Bare Node behind Nginx/Caddy

```bash
NODE_ENV=production HOST=127.0.0.1 PORT=3000 DATA_DIR=/var/lib/edxso \
AUTH_USERNAME=admin AUTH_PASSWORD='<32+ random chars>' \
node src/server.js
```

Run it under systemd (or another supervisor) with `Restart=always`, and terminate TLS at the proxy. The server handles `SIGTERM`/`SIGINT` by refusing new work, draining active runs for up to `SHUTDOWN_TIMEOUT_MS`, flushing the audit log and exiting.

### Probes and graceful shutdown

| Probe | Use |
|---|---|
| `GET /api/health` | Liveness — process is up. Never requires auth. |
| `GET /api/ready` | Readiness — data directory is writable. Returns `503` when not. |

Detailed runbook, backup/restore, alert thresholds and security checklist: [`docs/PRODUCTION.md`](docs/PRODUCTION.md).

---

## Privacy & responsible data handling

- **Minimisation:** only professional fields needed for outreach are stored — name, profile URL, role, organisation, location, public about text, and the comments that placed the person in the search. No emails, phone numbers or private data are collected.
- **Retention:** runs live only on the local disk under `data/runs/`, are created with owner-only permissions (0600), and are purged after `RETENTION_DAYS` (default 30). Deleting `data/runs/` removes all run data.
- **LLM prompts** exclude names and profile URLs; only role, organisation, location, headline, about and truncated comments are sent, and only when a key is configured.
- **Consent/lawful basis:** the operator is responsible for having a lawful basis to process supplied data. The tool is for B2B professional research, not automated outreach, profiling of protected characteristics, or resale.
- **Synthetic data is clearly labelled** everywhere: UI banner, per-card badge, `isSynthetic` flags, CSV `data_type`, run metadata and warnings.
- **No LinkedIn automation** of any kind.

Production hardening is built in: HTTP Basic auth with constant-time comparison, failed-login lockout, per-IP run limits, request size/origin checks, CSP and related headers, structured logs, Prometheus metrics, an append-only audit trail, readiness probes and scheduled retention.

Before exposing this to a wider team, add SSO and per-user accounts, role-based access, encrypted backups, a documented DSAR/erasure process, and a data-processing agreement with your provider. For multi-instance deployments, move the run store to a shared database and rate limiting to the proxy.

---

## Limitations

- **No live LinkedIn search by design.** Without a licensed provider or supplied capture, only the synthetic demo dataset is available.
- **Comment completeness depends on the source.** Comments behind “load more”, deleted comments or restricted visibility may be missing from a capture. The app reports what it saw and how many profiles it skipped.
- **Demo dataset is small and synthetic.** It is a benchmark for the workflow, not evidence of real-world precision.
- **Local embeddings are lexical/concept-based**, not neural. They generalise across curated synonyms but can miss novel phrasing. Enable the OpenAI embedder for better semantic coverage.
- **Signals are heuristics over public professional text.** They can be fooled by ambiguous headlines, and role/location may be stale.
- **Scores are prioritisation aids, not probabilities.** Always verify the profile and the lawful basis before outreach.
- **English/India-centric lexicon and demo data.** The taxonomy and demo are biased toward the Indian K-12 market; other markets should extend the lexicon.
- **Single shared operator login.** There is no per-user identity, role separation or SSO; audit events record the shared actor name.
- **Single-instance by design.** Run storage is a local directory and SSE/rate limiting are in-process, so do not run multiple replicas against one data volume.
- **LLM output is constrained but not infallible.** Evidence is deterministic, and failures fall back to local analysis, but summaries should be reviewed before external use.

---

## How this maps to the assignment

| Requirement | Where it is implemented |
|---|---|
| Phrase input via UI or CLI | Web search card + `src/cli.js` |
| 5 recent posts with URL, author, date, snippet | Post discovery adapters + Posts tab + CSV/JSON |
| All commenters' profile links, de-duplicated, with posts | `extraction/commenters.js`, traceability CSV, expandable cards |
| Name, URL, role, org, location | Extracted per commenter; shown in cards and exports |
| School-ecosystem indicators | `analysis/taxonomy.js`, evidence chips, exports |
| Relevance score + explanation | Weighted ranking, per-factor breakdown, plain-language explanation, outreach angle |
| Embeddings / LLM classification, not keywords alone | Concept + optional neural embeddings, optional grounded LLM classification |
| Export CSV/JSON with traceability | `export.js`, `data/runs/*`, download buttons |
| Real or clearly labelled test data | Labelled synthetic fixture; supplied capture; provider adapter |
| Compliant access | No scraping/login bypass; documented limitation and production path |
| Working MVP, repo, demo, technical note | This repo, `docs/TECHNICAL_NOTE.md`, `docs/DEMO_SCRIPT.md`, Docker + Render config |
| Production readiness | Basic/bearer auth, lockout, per-IP limits, CSP, audit log, Prometheus metrics, `/api/health` + `/api/ready`, graceful shutdown, Compose + Caddy TLS — see `docs/PRODUCTION.md` |

---

## License

MIT — see [LICENSE](LICENSE). The synthetic demo dataset is provided for evaluation only and does not describe real people.
