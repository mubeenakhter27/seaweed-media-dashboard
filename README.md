# Seaweed media dashboard

NestJS + React + MongoDB in front of a private SeaweedFS S3. It stores images uploaded from the dashboard and videos uploaded in chunks by the ML system, and serves them back.

```
Internet ──80/443──► Caddy (TLS, static UI, load balancer)
                        │  round-robin
                        ├──► backend #1 ─┐
                        └──► backend #2 ─┼──► MongoDB (metadata, job locks)
                                         └──► SeaweedFS S3 10.10.30.101:8333 (files, thumbnails, backups)
```

The public VM only exposes **80** and **443**. SeaweedFS stays on the internal network.

## Deploy

```bash
cp .env.example .env
nano .env        # S3_*, ML_API_TOKEN, ADMIN_PASSWORD, JWT_SECRET, DOMAIN, ACME_EMAIL
docker compose up -d --build
```

- With `DOMAIN` + `ACME_EMAIL` set, Caddy gets a Let's Encrypt certificate. Without them it serves HTTP on port 80.
- The backend **refuses to start** if a required setting is missing or still `replace-me`. The error lists every problem: `docker compose logs backend`.
- Two backend replicas run by default (`BACKEND_REPLICAS`). If one crashes or hangs, Caddy retries the request on the other. Note that `docker compose up -d --build` still recreates both together, so there is a short gap on redeploy.

## Features

| Area | What it does |
|---|---|
| ML video upload | INIT → PUT parts (parallel and retryable) → complete (safe to retry). `playUrl` is returned at INIT. |
| Webhook | Optional `callbackUrl` on INIT. Gets `video.ready` with retries and an optional HMAC signature. |
| Playback | Range requests, ETag/304, cache headers. Player disconnects free the SeaweedFS connection. |
| Thumbnails | 320px WebP for images (sharp), JPEG poster for videos (ffmpeg), made in the background. |
| Dashboard | Search, store/camera filter, status and date filters, "load more" pagination, select → delete or **download zip**. |
| Retention | Optional auto-delete after N days (`RETENTION_DAYS_VIDEOS`, `RETENTION_DAYS_IMAGES`). |
| Reliability | Abandoned uploads expire. Crashed completes and deletes are recovered. No orphan objects on DB failure. |
| Backups | Nightly `mongodump` streamed into SeaweedFS; keeps the last `BACKUP_KEEP`. |
| Observability | JSON logs with request IDs, Prometheus `/api/metrics`, `/api/health` and `/api/health/ready`. |
| API docs | Swagger UI at **`/api/docs`** (OpenAPI JSON at `/api/docs/openapi.json`). |

ML integration details and curl examples: `VIDEO_API_TEST.txt`. SeaweedFS CLI commands: `SEAWEED_COMMANDS.txt`.

## Operations

**Health**
- `GET /api/health`: liveness. Docker and Caddy use it.
- `GET /api/health/ready`: checks MongoDB and SeaweedFS (503 if either is down).

**Background jobs.** Each replica schedules them, and a MongoDB lock makes sure only one replica runs each one.

| Job | When | Purpose |
|---|---|---|
| `webhooks` | every minute | deliver due webhooks |
| `thumbnails` | every 2 min | thumbnail anything missing one |
| `recover-stuck` | every 5 min | finish or roll back records stuck in completing/deleting |
| `stale-uploads` | every 15 min | abort uploads idle > `STALE_UPLOAD_HOURS` |
| `backup` | `BACKUP_CRON` (02:00) | MongoDB backup into SeaweedFS |
| `retention` | `RETENTION_CRON` (03:00) | delete old items (only if retention days > 0) |
| `orphans` | `ORPHAN_CRON` (Sun 04:00) | report objects with no DB record (`ORPHAN_CLEANUP=true` deletes them) |

List them or run one now while logged in to the dashboard:
- `GET /api/admin/jobs` lists the jobs.
- `POST /api/admin/jobs/<name>/run` runs one now.

You can also do both from the Swagger UI.

**Backups and restore**

```bash
./scripts/restore-mongo.sh list      # what is stored
./scripts/restore-mongo.sh latest    # restore newest (asks for confirmation; replaces collections)
```

`scripts/e2e.sh` runs this restore as a drill on every test run. Prefer a separate `BACKUP_BUCKET`, ideally on different disks.

**Metrics.** Point Prometheus at `https://DOMAIN/api/metrics` (set `METRICS_TOKEN` and use it as a Bearer token). Useful series:
- `http_request_duration_seconds`
- `s3_request_duration_seconds`
- `videos{status}`
- `video_uploads_total{result}`
- `webhook_deliveries_total`
- `mongo_backup_last_success_timestamp_seconds`
- `s3_orphan_objects`

Each scrape reaches one replica through Caddy, so counters are per replica.

**Logs** are JSON, one line per request, with `req.id` matching the `X-Request-Id` response header. Docker rotates them at 20 MB × 5 files per container.

## Development and tests

```bash
cd backend && npm ci && npm run test:unit   # build + unit tests
./scripts/e2e.sh                            # full stack in Docker + end-to-end tests + restore drill
KEEP=1 ./scripts/e2e.sh                     # same, but leave it running on http://localhost:18080
```

The e2e stack uses its own project name (`seaweed-e2e`), its own ports (18080, 18333) and a throwaway SeaweedFS, so it never touches a real deployment. GitHub Actions (`.github/workflows/ci.yml`) runs:
- the build and unit tests
- `npm audit` (fails on high)
- the e2e suite
- a Trivy image scan

## Images API (dashboard login)

- `GET /api/images?limit=&cursor=&q=&from=&to=`: returns `{ items, nextCursor, total }`
- `POST /api/images/upload`: multipart `file`, optional `name`, `data`
- `POST /api/images/base64`: JSON `{ name, data?, imageBase64 }`
- `GET /api/images/:id/file`, `GET /api/images/:id/thumb`
- `DELETE /api/images/:id`, `POST /api/images/delete-many { ids }`
- `GET /api/downloads/zip?videos=id,id&images=id,id`: streamed zip, up to 200 items
