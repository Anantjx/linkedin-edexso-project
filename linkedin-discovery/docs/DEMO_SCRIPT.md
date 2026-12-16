# Demo script — 7 minutes

A tight walkthrough for the EDXSO AI intern assignment review. Times are cumulative; the whole thing fits in 5–10 minutes with questions.

**Before you start**

```bash
npm start          # Node 20.12+; no npm install needed
# open http://127.0.0.1:3000
```

Confirm `GET /api/health` returns `{"status":"ok"}`. Use a clean browser window at desktop width; keep a second tab on the repository.

---

## 0:00 — Framing (45 s)

> "The brief is a phrase-to-people workflow: turn a phrase into five recent LinkedIn posts, every commenter on them, and a ranked shortlist of school-ecosystem influencers — with a score and an explanation."

> "One thing up front: LinkedIn has no public API for phrase search or comments, and the brief rules out scraping and auth bypass. So the pipeline is source-agnostic. It runs on a clearly labelled synthetic dataset out of the box, and supports an authorised capture file or a licensed-provider adapter for real data. The demo you're about to see never touches LinkedIn."

Point at the compliance strip under the search card. It states the same thing in the UI.

---

## 0:45 — The UI tour (1 min)

Show, without running anything:

- the phrase field, pre-filled with **K12 B2B Sales**, and suggestion chips;
- the mode toggle: *Demo dataset* / *Supplied capture*;
- the retention pill (`Retention · 30 days`) and analysis pill (`Analysis · Local embeddings`);
- the three-step preview and the footer links to methodology, responsible data handling and data model.

> "Everything is local: Node 24 ESM, vanilla HTML/CSS/JS, zero runtime dependencies. The analysis is deterministic by default. Set an LLM key and it adds a grounded classification pass — still no key required for the workflow."

---

## 1:45 — Run the pipeline (1 min 45 s)

Click **Run discovery**.

Narrate the stepper as it advances:

1. **Phrase input** — trimmed, validated.
2. **Post discovery** — 5 posts returned from the dataset.
3. **Commenter extraction** — 31 comments collapse to 16 unique profiles, 15 repeats merged.
4. **AI analysis** — embeddings + indicator taxonomy, LLM off.
5. **Ranking** — weighted score, tiers.
6. **Results** — exports and traceability assembled.

It should complete in well under a second; call out that stages stream over SSE, not a fake progress bar. The run id appears in the panel and the URL becomes shareable (`?run=run_…`).

**Expected stat cards:**

| Card | Value |
|---|---|
| Post discovery | 5 posts |
| Unique commenters | 16 people · 31 comments · 15 repeats merged |
| Strong matches | 6 tier A · 7 tier B · 3 tier C |
| Comment coverage | 100% (5/5 posts) |

A yellow **SYNTHETIC** banner appears above the results. Read one line aloud: names, schools and links are fictional, `demo.invalid`, nobody should be contacted.

---

## 3:30 — Explain the ranking (2 min)

Point at the top three cards: **Priya Raghunathan 84.6**, **Vikram Shetty 83.0**, **Alok Menon 79.2**.

Expand Priya's **Why this score**:

- **Score breakdown** — semantic 42%, ecosystem signals 28%, role depth 18%, engagement 12%. Point out that the four contributions add up to the score.
- **Similarity signals** — persona cosine / phrase cosine / role band / posts commented.
- **Indicators with evidence** — former principal, works across multiple schools, consultant. Each chip has the exact source sentence behind it.
- **Suggested outreach angle** — generated from the strongest signal, not generic.
- **Source comments** — every comment, linked to its post. This is the traceability requirement.

Then scroll to the bottom of the list and show the contrast:

- **Karan Malhotra (53.7, C)** — an SDR: relevant topic, high engagement, but low role depth.
- **Neha Kulkarni (31.4, C)** — academic coordinator, no ecosystem signal.
- **Tanya Grover (16.8, C)** — fitness coach, unrelated profession.

> "The tail matters as much as the top. The model isn't just rewarding comment frequency or keyword overlap: engagement is the smallest weight, and context-gated indicators stop a passing mention of 'school consultants' from turning someone into a consultant."

Mention one deliberate design choice if asked: the LLM can only raise confidence for signals the text matcher already supports, or surface a weak one without evidence. It can never invent a school or credential.

---

## 5:30 — Traceability and exports (45 s)

Switch to the **Posts** tab.

- Five post cards, each with URL, author, date, snippet and commenter chips.
- Expand *Read all N comments* on one post; every comment shows the commenter and role.
- Show that a person who commented on two posts appears once in the ranked list with two traces.

Click **Results CSV** and open it. Point at:

- `rank, score, tier, name, profile_url, …`
- `post_urls` (pipe-separated) and `last_commented_at`;
- `data_type = synthetic-demo`.

Click **Traceability CSV**. One row per post/commenter pair with `post_id`, `post_url`, `commenter_profile_url`, `comment_text`, `rank`, `score`, `tier`. This is the join that makes the output auditable.

Click **JSON** if there is time: full run record with stage timings and scoring metadata.

---

## 6:15 — Real-data path (45 s)

Switch mode to **Supplied capture** → **Load example**.

- Status reads `Example supplied capture (synthetic) · 3 posts · 7 comments · valid JSON`.

Run it. Result: 3 posts, 5 unique profiles, and Rhea Kapoor merged across two posts.

> "This is the same pipeline on operator-supplied JSON. For real work you'd paste a capture you are authorised to use — a licensed export or a manual capture — or set `DISCOVERY_PROVIDER_URL` to a licensed provider. The app never logs into LinkedIn, never scrapes, never evades rate limits. If a commenter has no usable profile URL, the comment is skipped and reported, not guessed."

Point at the response format in the README if asked: the capture schema is documented, with a 20-post / 2,000-comment cap and bounded field lengths.

---

## 7:00 — Close (30 s)

> "To summarise: six stages, five posts, all de-duplicated commenters with post traceability, an explainable 0–100 score, and CSV/JSON exports. It runs offline with labelled synthetic data, and the real-data path is a documented capture or licensed provider — no scraping, no auth bypass."

> "The repo includes a technical note covering retrieval, embeddings, the indicator taxonomy, LLM guardrails and ranking calibration, a data-model doc, a production runbook, and 38 tests covering dedupe, taxonomy negatives, ranking, the full pipeline, exports, the HTTP API, authentication and readiness."

Offer the repo link and `npm test`.

---

## If something goes wrong

| Symptom | Recovery |
|---|---|
| Server not running | `npm start`, refresh; check `http://127.0.0.1:3000/api/health` |
| Port 3000 busy | `PORT=3100 npm start` (PowerShell: `$env:PORT=3100; npm start`) |
| Run fails at post discovery | The demo only matches school/K12/B2B-sales phrases. Reset the phrase to `K12 B2B Sales`. |
| UI shows no results | Check the error banner; open `/api/runs` to confirm the run was stored |
| SSE blocked by a proxy | The UI falls back to polling automatically; the run still completes |
| Need a quick CLI fallback | `node src/cli.js --phrase "K12 B2B Sales"` |

## Optional extras if the reviewer asks

- **No API keys?** Demo runs entirely offline with local concept embeddings.
- **Why synthetic data?** To demonstrate the workflow without processing real personal data or violating LinkedIn's terms. It is labelled at every layer: UI banner, per-card badge, `isSynthetic`, CSV `data_type`, run warnings, README.
- **How would you validate it for real?** Build an evaluation set from consented outreach outcomes, then recalibrate weights and tier thresholds; the current 42/28/18/12 blend is a documented prior, not a fitted model.
- **Privacy?** Professional fields only, no emails/phones, LLM prompts exclude names and profile URLs, runs purge after `RETENTION_DAYS`, owner-only files.
- **Scale?** The bottleneck is provider throughput and comment completeness, not scoring; analysis is linear in commenters.
