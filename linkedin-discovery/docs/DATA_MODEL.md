# Data model

Everything the app exchanges is plain JSON or CSV. This document covers:

1. supplied-capture input,
2. demo-fixture format,
3. run record (stored and exported),
4. ranked result object,
5. CSV schemas,
6. HTTP endpoints,
7. storage and retention.

---

## 1. Supplied capture (input)

Used by `mode: "supplied"`, the example loader and the licensed provider adapter. Only `posts[].url` is strictly required; everything else degrades gracefully.

```json
{
  "source": {
    "label": "Licensed export or authorised manual capture",
    "accessMethod": "provider API / operator export / manual capture",
    "capturedAt": "2026-12-14T09:30:00.000Z",
    "notes": "Lawful basis, scope and any usage limits"
  },
  "posts": [
    {
      "id": "optional-stable-id",
      "url": "https://www.linkedin.com/posts/example-activity-123",
      "author": {
        "name": "Post author",
        "profileUrl": "https://www.linkedin.com/in/post-author",
        "headline": "Founder, school network"
      },
      "postedAt": "2026-12-11T08:00:00.000Z",
      "snippet": "Post text containing the search phrase…",
      "isSynthetic": false,
      "comments": [
        {
          "author": {
            "name": "Commenter name",
            "profileUrl": "https://www.linkedin.com/in/commenter",
            "headline": "Former Principal | School Leadership Consultant",
            "role": "School Leadership Consultant",
            "organisation": "Independent advisory",
            "location": "Bengaluru, Karnataka",
            "about": "Public profile summary…"
          },
          "text": "Comment text…",
          "commentedAt": "2026-12-13T10:15:00.000Z"
        }
      ]
    }
  ]
}
```

Top level may also be a bare array of post objects; `source` is then omitted and defaults are applied.

### Field rules

| Field | Type | Required | Limits / notes |
|---|---|---|---|
| `posts` | array | yes | 1–20 entries |
| `posts[].url` | string | yes | must parse as `http(s)`; tracking params stripped for display/dedupe |
| `posts[].id` | string | no | default `post-1`, `post-2`, … |
| `posts[].author.name` | string | no | truncated to 120 chars |
| `posts[].author.profileUrl` | string | no | kept only if it canonicalises to a profile URL |
| `posts[].author.headline` | string | no | ≤240 chars |
| `posts[].postedAt` | ISO string | no | invalid dates become `null` |
| `posts[].snippet` | string | no | falls back to `text`, ≤320 chars |
| `posts[].isSynthetic` | boolean | no | run is synthetic only if **all** posts are |
| `posts[].comments` | array | no | total across capture ≤2,000 |
| `comments[].author.name` | string | no | default `Unknown commenter`, ≤120 |
| `comments[].author.profileUrl` | string | effectively yes | no usable URL → comment is skipped and reported |
| `comments[].author.headline` | string | no | ≤240 |
| `comments[].author.role` | string | no | ≤160 |
| `comments[].author.organisation` | string | no | ≤160 |
| `comments[].author.location` | string | no | ≤120 |
| `comments[].author.about` | string | no | ≤1,200 |
| `comments[].text` | string | no | ≤700 |
| `comments[].commentedAt` | ISO string | no | drives recency and `last_commented_at` |

Unknown fields are ignored. There is no hidden enrichment step: what you supply is what is analysed.

### Demo fixture format

`src/data/demo-dataset.json` uses relative dates so the demo stays "recent":

```json
{
  "datasetId": "edxso-demo-v1",
  "label": "Synthetic demo dataset",
  "compliance": "Clearly labelled synthetic dataset…",
  "posts": [
    {
      "id": "post-1",
      "url": "https://demo.invalid/posts/k12-b2b-sales-cycles-stall-at-principals-office",
      "postedDaysAgo": 3,
      "topics": ["k12", "b2b sales", "procurement"],
      "author": { "name": "Demo author", "profileUrl": "https://demo.invalid/in/demo-author", "headline": "…" },
      "snippet": "Post text containing K12 B2B sales…",
      "comments": [
        {
          "author": {
            "name": "Demo commenter",
            "profileUrl": "https://demo.invalid/in/demo-commenter",
            "headline": "…",
            "role": "…",
            "organisation": "…",
            "location": "…",
            "about": "…"
          },
          "text": "Comment text…",
          "commentedDaysAgo": 2
        }
      ]
    }
  ]
}
```

All fixture URLs use the reserved `demo.invalid` domain. Do not convert these into real routes.

---

## 2. Run record

Returned by `GET /api/runs/:id`, `POST /api/runs?wait=1`, exported as JSON, and stored as `data/runs/<runId>.json`.

```json
{
  "schemaVersion": "1.0",
  "runId": "run_86ad1776e14b4144",
  "status": "complete",
  "phrase": "K12 B2B Sales",
  "mode": "demo",
  "createdAt": "2026-12-16T18:25:00.000Z",
  "completedAt": "2026-12-16T18:25:00.200Z",
  "durationMs": 200,
  "source": {
    "kind": "demo",
    "label": "Synthetic demo dataset",
    "datasetId": "edxso-demo-v1",
    "isSynthetic": true,
    "compliance": "…",
    "notes": "…",
    "limitations": ["…"]
  },
  "stages": [
    {
      "id": "post_discovery",
      "name": "Post discovery",
      "description": "Find the 5 most recent posts containing the phrase.",
      "status": "complete",
      "startedAt": "…",
      "finishedAt": "…",
      "durationMs": 21,
      "summary": "5 posts discovered via Synthetic demo dataset"
    }
  ],
  "posts": [
    {
      "id": "post-1",
      "url": "https://demo.invalid/posts/…",
      "author": { "name": "…", "profileUrl": "…", "headline": "…" },
      "postedAt": "2026-12-13T…",
      "snippet": "…",
      "commenterCount": 6,
      "sampleCommenters": ["Priya Raghunathan", "Vikram Shetty"],
      "isSynthetic": true,
      "source": "demo-fixture"
    }
  ],
  "commenters": [
    {
      "id": "c_asha_rao",
      "name": "…",
      "profileUrl": "https://demo.invalid/in/…",
      "headline": "…",
      "role": "…",
      "organisation": "…",
      "location": "…",
      "about": "…",
      "isSynthetic": true,
      "postsCount": 2,
      "commentCount": 2,
      "comments": [
        {
          "postId": "post-1",
          "postUrl": "https://demo.invalid/posts/…",
          "postAuthor": "…",
          "postSnippet": "First 120 characters of the post…",
          "commentedAt": "2026-12-14T…",
          "comment": "…"
        }
      ]
    }
  ],
  "results": [ /* ranked result objects, see §3 */ ],
  "counts": {
    "posts": 5,
    "comments": 31,
    "uniqueProfiles": 16,
    "returnedProfiles": 16,
    "postsWithCommenters": 5,
    "tierA": 6,
    "tierB": 7,
    "tierC": 3,
    "duplicatesMerged": 15
  },
  "summary": {
    "total": 16,
    "tierA": 6,
    "tierB": 7,
    "tierC": 3,
    "avgScore": 63.2,
    "topScore": 84.6,
    "strongestSignals": [{ "id": "multi_school", "count": 8 }]
  },
  "meta": {
    "weights": { "semantic": 0.42, "indicators": 0.28, "roleDepth": 0.18, "engagement": 0.12 },
    "analysis": {
      "embeddingBackend": "local",
      "embeddingModel": "concept-hash-512",
      "embeddingWarning": null,
      "llmEnabled": false,
      "llmUsed": false,
      "llmModel": null,
      "llmCalls": 0,
      "llmNotes": [],
      "weights": { "semantic": 0.42, "indicators": 0.28, "roleDepth": 0.18, "engagement": 0.12 }
    },
    "dataAccess": "…",
    "accessMethod": "Static synthetic fixture bundled with the app",
    "disclaimer": "Synthetic demo data…"
  },
  "warnings": ["This run uses clearly labelled synthetic demo profiles…"]
}
```

Failed runs use the same top-level shape with:

```json
{
  "status": "failed",
  "posts": [],
  "commenters": [],
  "results": [],
  "error": { "name": "ValidationError", "message": "No posts containing …", "statusCode": 400 }
}
```

Only the stages that ran have `durationMs`; the failing stage has `status: "failed"` and its error message as `summary`.

---

## 3. Ranked result object

Each entry in `run.results` (also the unit of the results CSV):

| Field | Type | Description |
|---|---|---|
| `rank` | integer | 1-based, deterministic |
| `percentile` | integer | `round((total − index)/total × 100)` |
| `score` | number | 0–100, one decimal |
| `tier` | `"A" \| "B" \| "C"` | A ≥ 72, B ≥ 55, C < 55 |
| `commenterId` | string | joins to `run.commenters[].id` |
| `name` | string | display name |
| `profileUrl` | string | canonical-link display URL |
| `role` | string | current role, may be empty |
| `headline` | string | raw headline, may be empty |
| `organisation` | string | may be empty |
| `location` | string | may be empty |
| `isSynthetic` | boolean | true for demo profiles |
| `postsCount` | integer | distinct discovered posts commented on |
| `commentCount` | integer | deduplicated comments |
| `lastSeenAt` | ISO string \| null | newest comment timestamp |
| `comments` | array | `{ postId, postUrl, postAuthor, postSnippet, commentedAt, comment }`; `comment` is capped at 600 characters in run records |
| `indicators` | array | `{ id, label, weight, confidence, evidence, source }` |
| `seniority` | object | `{ score, band }` |
| `similarity` | object | `{ persona, phrase, combined, semantic }` |
| `engagement` | number | 0–1 engagement component |
| `llm` | object \| null | `{ roleFit, confidence, summary, outreachAngle }` |
| `score` / `tier` | | final ranking outputs |
| `breakdown` | object | `semantic`, `indicators`, `roleDepth`, `engagement`, each `{ weight, value, contribution, note }` |
| `explanation` | string | template-built rationale |
| `outreachAngle` | string | suggested opening |
| `flags` | string[] | `synthetic-profile`, `no-ecosystem-signal`, `low-semantic-similarity` |

Invariant (test-enforced): the four `breakdown.*.contribution` values sum to `score / 100` within 0.003.

Indicator ids: `former_principal`, `school_principal`, `consultant`, `director`, `owner`, `trustee`, `edu_entrepreneur`, `multi_school`, `decision_access`.

---

## 4. CSV schemas

All CSVs are UTF-8, RFC 4180-escaped, CRLF line endings, with a header row.

### `<runId>.results.csv`

| Column | Source |
|---|---|
| `rank` | result rank |
| `score` | 0–100 |
| `tier` | A/B/C |
| `name` | display name |
| `profile_url` | profile URL |
| `current_role` | `role` or fallback `headline` |
| `organisation` | organisation |
| `location` | location |
| `school_ecosystem_indicators` | labels joined by `; ` |
| `ai_summary` | LLM summary if used, else empty |
| `outreach_angle` | suggested angle |
| `explanation` | full explanation |
| `posts_commented` | distinct post count |
| `comment_count` | deduplicated comment count |
| `post_urls` | unique post URLs joined by ` | ` |
| `last_commented_at` | ISO timestamp |
| `data_type` | `synthetic-demo` or `supplied` |

### `<runId>.traceability.csv`

One row per comment. This is the audit table for "which post surfaced this person".

| Column | Description |
|---|---|
| `post_id` | post identifier |
| `post_url` | post URL |
| `post_author` | author name (comment record or post fallback) |
| `post_date` | `YYYY-MM-DD` or empty |
| `commenter_name` | display name |
| `commenter_profile_url` | profile URL |
| `commented_at` | ISO timestamp or empty |
| `comment_text` | verbatim comment |
| `rank` | final rank |
| `score` | final score |
| `tier` | final tier |

Row count = `counts.comments + 1` for a normal run (deduplicated comments).

### `<runId>.posts.csv`

| Column | Description |
|---|---|
| `post_id` | post identifier |
| `post_url` | post URL |
| `post_author` | author name |
| `author_profile_url` | author profile URL or empty |
| `posted_at` | ISO timestamp |
| `snippet` | post text |
| `commenter_count` | extracted commenters |
| `commenters` | `Name <profileUrl> | Name <profileUrl> …` |

---

## 5. HTTP endpoints

| Method | Path | Response |
|---|---|---|
| `GET` | `/api/health` | `{ status: "ok", time, version, uptimeSeconds }` — never requires auth |
| `GET` | `/api/ready` | `{ status: "ready", checks: { storage: true } }`, or `503` when the data directory is not writable |
| `GET` | `/api/config` | demo phrase, phrase suggestions, modes, stages, weights, retention, AI backends, auth/production flags, disclaimer |
| `GET` | `/api/metrics` | Prometheus text exposition (when `METRICS_ENABLED=1`) |
| `GET` | `/api/sample-capture` | example supplied capture |
| `POST` | `/api/runs` | `202 { runId, status, eventsUrl }`; with `?wait=1` → `200 { run }` |
| `GET` | `/api/runs` | `{ runs: [summaries] }`, newest first, max 25 |
| `GET` | `/api/runs/:id` | `{ run, live }` |
| `DELETE` | `/api/runs/:id` | `{ deleted: true, runId }` — removes the run record and all exports |
| `GET` | `/api/runs/:id/events` | SSE: `stage` and `run` events; supports `Last-Event-ID` / `?after=` |
| `GET` | `/api/runs/:id/export.csv` | results CSV attachment |
| `GET` | `/api/runs/:id/export.json` | full run JSON attachment |
| `GET` | `/api/runs/:id/traceability.csv` | traceability CSV attachment |
| `GET` | `/api/runs/:id/posts.csv` | posts CSV attachment |

When authentication is enabled, every `/api/*` route except `/api/health` and `/api/ready` requires `Authorization: Basic …` (browser/UI) or `Authorization: Bearer …` (scripts).

`POST /api/runs` body:

```json
{ "phrase": "K12 B2B Sales", "mode": "demo" }
{ "phrase": "school ERP procurement", "mode": "supplied", "capture": { "posts": [ … ] } }
```

Errors are always `{ "error": { "message": string, "details"?: any, "requestId"?: string } }` with an appropriate status: `400` validation, `401` unauthenticated, `403` cross-origin, `404` unknown run/route, `405` method, `413` body too large, `415` wrong content type, `429` rate limit or concurrency cap, `5xx` upstream/server. `5xx` messages are masked in production and correlated with the `x-request-id` response header and structured logs.

### SSE event shapes

```text
event: stage
data: {"id":3,"type":"stage","stage":"post_discovery","status":"complete","name":"Post discovery","index":2,"total":6,"summary":"5 posts discovered via …","durationMs":21}

event: run
data: {"id":9,"type":"run","status":"complete","runId":"run_…","result":{ …full run… }}
```

On failure the `run` event carries `error: { name, message, statusCode }` instead of `result`.

---

## 6. Storage and retention

```text
data/
  runs/
    run_<24 hex>.json
    run_<24 hex>.results.csv
    run_<24 hex>.traceability.csv
    run_<24 hex>.posts.csv
  audit.log                 (when AUDIT_LOG points here)
```

- Writes are atomic: temp file next to the target, then rename.
- Files are created with mode `0600` where the platform supports it.
- Run ids must match `^run_[a-z0-9]{6,40}$`; anything else (including `../`) is rejected before touching the filesystem.
- At startup, and every 6 hours, run files older than `RETENTION_DAYS` (default 30) are deleted. `DELETE /api/runs/:id` removes one run immediately; deleting `data/runs/` removes all run data.
- The audit log is append-only JSONL (`auth.failure`, `run.started`, `run.completed`, `run.failed`, `run.deleted`, `server.stop`) and is rotated to `<file>.<date>.old` when it is older than `AUDIT_RETENTION_DAYS` (default 90).
- `data/` is gitignored (except the bundled fixture, which lives under `src/data/`).

Environment overrides: `DATA_DIR`, `RETENTION_DAYS`, `MAX_COMMENTERS`, `MAX_BODY_BYTES`, `MAX_CONCURRENT_RUNS`, `AUDIT_LOG`, `PORT`, `HOST`.

---

## 7. Versioning

`schemaVersion` is `"1.0"`. Any breaking change to the run record, capture input or CSV columns must bump it. Additive fields are allowed within 1.x, so consumers should ignore unknown keys.
