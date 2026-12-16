# Production runbook

This document is the operator guide for running EDXSO Signal Desk as a single-instance internal service. It covers topology, security controls, deployment, monitoring, backups, retention and incident response.

For architecture and ranking methodology see [`TECHNICAL_NOTE.md`](TECHNICAL_NOTE.md). For schemas see [`DATA_MODEL.md`](DATA_MODEL.md).

---

## 1. Topology

```text
Internet / VPN
      │  HTTPS 443
      ▼
  Caddy / Nginx / managed proxy   ← TLS, HTTP→HTTPS, request limits
      │  HTTP 3000 (private network)
      ▼
  Node app (single instance)      ← Basic/bearer auth, rate limits, audit
      │
      ▼
  DATA_DIR volume                 ← runs/*.json, *.csv, audit.log
```

Design constraints:

- **File-backed run store.** Runs live in `DATA_DIR/runs`. A shared volume is not a database; do not point two app instances at one volume for writes.
- **In-process SSE hub** for live progress and **in-process rate limits**. Both are per-instance.
- **No outbound calls unless configured.** LLM/embedding/provider calls only happen when their URLs/keys are set.

To scale beyond one instance, first move runs to Postgres/S3, move rate limiting to the proxy or Redis, and publish progress through a shared channel.

---

## 2. Security controls

| Control | Implementation |
|---|---|
| Authentication | HTTP Basic (UI + API) and bearer token (scripts). Constant-time comparison. |
| Production auth requirement | Startup refuses to run with `NODE_ENV=production` and no credentials unless `ALLOW_UNAUTHENTICATED=1`. |
| Password policy | Basic auth password must be at least 12 characters. |
| Brute-force protection | Failed attempts per IP are limited by `AUTH_FAILURE_MAX` / `AUTH_FAILURE_WINDOW_MS` (`429` + `Retry-After`). |
| CSRF / cross-origin | State-changing requests require `application/json` and a same-origin `Origin` header. |
| Body limits | `MAX_BODY_BYTES` (5 MB default) enforced while streaming, plus declared `Content-Length`. |
| Run rate limiting | Per-IP fixed window (`RUN_RATE_MAX` per `RUN_RATE_WINDOW_MS`). |
| Concurrency cap | `MAX_CONCURRENT_RUNS`; excess requests get `429` with `Retry-After`. |
| Headers | CSP, `nosniff`, frame-deny, referrer, permissions policy, CORP/COOP; HSTS when `ENABLE_HSTS=1` and HTTPS. |
| Static files | Path traversal rejected; no directory listing; HTML `no-store`, assets ETag revalidation. |
| Secrets | Environment only. Nothing is written to disk except run data and the audit log. |
| Container | Non-root `node`, read-only rootfs, `cap_drop: ALL`, `no-new-privileges`, tmpfs `/tmp`, init. |
| Audit | Append-only JSONL with auth failures, run lifecycle and deletion events. |

### Trusted proxy

Set `TRUST_PROXY=1` only when the app is reachable exclusively through your proxy. The app then trusts `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`. If the app is directly exposed, leave `TRUST_PROXY=0`; otherwise clients can spoof their IP and origin.

---

## 3. Pre-flight checklist

- [ ] `NODE_ENV=production`
- [ ] `AUTH_USERNAME` + `AUTH_PASSWORD` set (≥ 12 chars, randomly generated), `AUTH_BEARER_TOKEN` set for scripts/CI
- [ ] `DATA_DIR` points at a persistent volume owned by uid 1000
- [ ] `TRUST_PROXY=1` and TLS terminated at the proxy
- [ ] `ENABLE_HSTS=1` once HTTPS is confirmed working
- [ ] `LOG_FORMAT=json`, `AUDIT_LOG` set to a path on the data volume
- [ ] `RETENTION_DAYS` agreed with your data owner
- [ ] `ALLOW_UNAUTHENTICATED` is unset
- [ ] Backups configured for the data volume
- [ ] `GET /api/ready` returns `200` and `/api/health` is wired to the orchestrator

Generate secrets:

```bash
openssl rand -base64 32   # AUTH_PASSWORD
openssl rand -hex 32      # AUTH_BEARER_TOKEN
```

---

## 4. Deploy

### Docker Compose + Caddy (recommended)

```bash
cp .env.production.example .env.production
# edit DOMAIN, ACME_EMAIL, AUTH_USERNAME, AUTH_PASSWORD, AUTH_BEARER_TOKEN

docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f app
```

Verify:

```bash
curl -fsS https://$DOMAIN/api/health
curl -fsS https://$DOMAIN/api/ready
curl -fsS -u "$AUTH_USERNAME:$AUTH_PASSWORD" https://$DOMAIN/api/config >/dev/null
curl -s -o /dev/null -w '%{http_code}\n' https://$DOMAIN/api/runs   # expect 401
```

The stack builds the app image, runs it read-only on an internal network, and exposes only Caddy (80/443). Caddy issues and renews certificates automatically.

### Render

Deploy the blueprint (`render.yaml`). Set `AUTH_USERNAME`, `AUTH_PASSWORD` and `AUTH_BEARER_TOKEN` in the dashboard as secrets. Confirm the disk is mounted at `/var/data` and the health check path is `/api/ready`.

### Fly.io

```bash
fly volumes create edxso_data --size 1
fly secrets set AUTH_USERNAME=admin AUTH_PASSWORD='...' AUTH_BEARER_TOKEN='...'
fly deploy
fly logs
```

Keep one machine. `fly.toml` forces HTTPS and checks both `/api/health` and `/api/ready`.

### Bare Node

```bash
NODE_ENV=production HOST=127.0.0.1 PORT=3000 DATA_DIR=/var/lib/edxso \
AUTH_USERNAME=admin AUTH_PASSWORD='...' AUTH_BEARER_TOKEN='...' \
node src/server.js
```

Supervise with systemd:

```ini
[Unit]
Description=EDXSO Signal Desk
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/edxso
EnvironmentFile=/etc/edxso/env
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=3
User=edxso
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/edxso
TimeoutStopSec=25

[Install]
WantedBy=multi-user.target
```

---

## 5. Monitoring

### Metrics

`GET /api/metrics` (requires auth) exposes Prometheus text format:

- `edxso_http_requests_total{method,route,status}`
- `edxso_http_request_duration_seconds` (histogram)
- `edxso_runs_total{status="complete"|"failed"}`
- `edxso_run_duration_seconds` (histogram)
- `edxso_active_runs`
- `edxso_sse_connections`
- `edxso_auth_failures_total`
- `edxso_runs_deleted_total`
- process uptime, RSS and Node version

Suggested alerts:

| Alert | Condition |
|---|---|
| Error rate | `5xx / total > 2%` for 5 min |
| Run failures | `rate(edxso_runs_total{status="failed"}[10m]) > 0` |
| Readiness | `/api/ready` non-200 for 2 min |
| Auth attack | `rate(edxso_auth_failures_total[5m]) > 1/s` |
| Disk | data volume > 80% used |
| Stalled runs | `edxso_active_runs` non-zero for > 5 min with no completions |

### Logs

JSON lines on stdout/stderr. Every request logs `requestId`, `method`, `path`, `status`, `durationMs`, `actor`. Client-supplied `x-request-id` values are reused when they match `[a-zA-Z0-9._-]{8,64}`, so you can correlate proxy and app logs.

Never log request bodies — they can contain profile data.

### Audit

`AUDIT_LOG` receives JSONL events with timestamps: `auth.failure`, `run.started`, `run.completed`, `run.failed`, `run.deleted`, `server.stop`. Ship it to your SIEM or keep it on the data volume with `AUDIT_RETENTION_DAYS`.

---

## 6. Backup and restore

The data volume contains `runs/` and `audit.log`. It does not contain secrets.

```bash
# backup
docker run --rm \
  -v edxso-data:/data \
  -v "$PWD":/backup \
  alpine tar czf /backup/edxso-data-$(date +%F).tgz -C /data .

# restore (app stopped)
docker run --rm \
  -v edxso-data:/data \
  -v "$PWD":/backup \
  alpine sh -c 'rm -rf /data/* && tar xzf /backup/edxso-data-YYYY-MM-DD.tgz -C /data'
```

Encrypt backups at rest if they leave the host. Backups inherit the retention of the run files they contain; do not keep them longer than your privacy policy allows.

---

## 7. Retention and deletion

- Runs older than `RETENTION_DAYS` are deleted at startup and every 6 hours.
- `DELETE /api/runs/:id` removes the JSON record and all three CSVs immediately and writes an audit event.
- Deleting the data volume removes everything.
- To honour an erasure request, delete the run(s) that reference the person, then confirm the audit entry. Because comment text may contain personal data, treat `runs/` as personal data in backups too.

---

## 8. Upgrades and rotation

1. Back up the data volume.
2. Build and deploy the new image.
3. Confirm `/api/ready` and one demo run.
4. Rotate `AUTH_PASSWORD` / `AUTH_BEARER_TOKEN` by updating the environment and restarting; sessions are stateless, so no session store needs clearing.
5. Rotate `LLM_API_KEY` / provider tokens the same way.

Schema changes are additive within `schemaVersion 1.x`; see `docs/DATA_MODEL.md`.

---

## 9. Incident response

| Symptom | Checks | Action |
|---|---|---|
| Container exits at boot | `docker compose logs app` | Usually missing/short auth credentials or invalid `PORT`/URL. The startup error names the variable. |
| `/api/ready` 503 | Disk mounted? Permissions? | Fix volume ownership (`uid 1000`) or free space. |
| 401 loop in browser | Proxy stripping `Authorization` | Ensure Caddy/Nginx forwards it; check `AUTH_*`. |
| 429 for everyone | `trustProxy` mismatch | With a proxy set `TRUST_PROXY=1`; without one set `0`. |
| Runs never finish | Provider/LLM timeout, disk full | Check `run_duration`, provider status, free space; raise `PROVIDER_TIMEOUT_MS`/`LLM_TIMEOUT_MS` only with cause. |
| Stale runs after restart | SSE hub is in-memory | Clients replay via `GET /api/runs/:id`; completed runs are on disk. |
| Suspected credential leak | Audit log | Rotate password/token, review `auth.failure` and `run.*` events, redeploy. |

---

## 10. Known gaps before a wider rollout

- No SSO, per-user accounts or role-based access; one shared operator identity.
- No encryption at rest inside the app — rely on volume encryption.
- No shared run store, so horizontal scaling is not supported.
- No built-in DSAR workflow; deletion is manual/API-driven.
- Demo ranking is not calibrated against real outreach outcomes.
