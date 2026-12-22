---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-21T13:56:48-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-22T11:48:11-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-21T14:01:08-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-21T14:01:08-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-21T14:01:08-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-21T14:01:08-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-21T13:56:48-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-22T11:48:11-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:**

- `nestjs-project/` — no explicit note in the Phase 03 block of `docs/project-plan.md`; every capability (storage, queue, upload, processing, thumbnail, unique URL, streaming, download) is an API or worker concern, and the container diagram (`docs/diagrams/software-arch.mermaid`) places `API`, `Video Worker`, `Object Storage` and `Message Queue` in the backend side of the system.

**Deferred subprojects:** `next-frontend/` — none of the 9 Phase 03 capabilities is a screen; the video player and the download button are listed under Fase 05 of `docs/project-plan.md`.

**Sequencing notes:** Depende de: Fase 01, Fase 02.

**Neighbors (for boundary detection only):**

- **Phase 02:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública.

## Decisions Index

_(one row per TD of this slice)_

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Object Storage Server for Local Docker | decided | A | — |
|     └─ Last revision: 2026-12-22 — Image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (digest `sha256:... | | | | | | |
| phase-03-videos/TD-02 | phase | Cross-layer | Large-File Upload Protocol (10GB, resumable) | decided | A | `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` |
|     └─ Last revision: 2026-12-22 — Owner endpoints (all authenticated, `@SkipThrottle()` per TD-09)... | | | | | | |
| phase-03-videos/TD-03 | phase | Cross-layer | Storage Access, Buckets/Keys and Public vs Presigned Reads | decided | A | — |
|     └─ Last revision: 2026-12-22 — Storage layout: one private bucket named `videos`; the source ob... | | | | | | |
| phase-03-videos/TD-04 | phase | Backend | Processing Queue Technology | decided | A | `bullmq`, `@nestjs/bullmq`, `ioredis` |
|     └─ Last revision: 2026-12-22 — Plan-level naming (assistant proposal, not a user decision): the... | | | | | | |
| phase-03-videos/TD-05 | phase | Backend | Video Worker Runtime and FFmpeg Usage | decided | A | — |
|     └─ Last revision: 2026-12-22 — `ffprobe` is run as `ffprobe -v error -print_format json -show_f... | | | | | | |
| phase-03-videos/TD-06 | phase | Backend | Status Lifecycle, Upload Completion and Failure Handling | decided | A | — |
|     └─ Last revision: 2026-12-22 — The re-enqueue contract is the one in the first revision of TD-0... | | | | | | |
| phase-03-videos/TD-07 | phase | Cross-layer | Unique Video URL Identifier | decided | A | — |
|     └─ Last revision: 2026-12-22 — The `public_id` has 11 characters from a 64-symbol URL-safe alph... | | | | | | |
| phase-03-videos/TD-08 | phase | Cross-layer | Streaming and Download Delivery | decided | A | — |
|     └─ Last revision: 2026-12-22 — Public endpoints: `GET /videos/:publicId/stream` returns `{ url,... | | | | | | |
| phase-03-videos/TD-09 | phase | Backend | Operational Policy Values (sizes, TTLs, expiry, retries) | decided | A | — |
|     └─ Last revision: 2026-12-22 — Values (each one an environment key, see TD-10): `VIDEO_MAX_SIZE... | | | | | | |
| phase-03-videos/TD-10 | phase | Backend | Bucket/CORS Bootstrap and Canonical Env Keys | decided | A | — |
|     └─ Last revision: 2026-12-22 — Canonical environment keys (the Joi schema, `compose.yaml` and `... | | | | | | |
| phase-03-videos/TD-11 | phase | Backend | Test Strategy for Queue, Worker, Storage and FFmpeg | decided | A | — |
|     └─ Last revision: 2026-12-22 — Layers per artifact: entity `Video` integration; `StorageService... | | | | | | |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-01, phase-03-videos/TD-10 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-04, phase-03-videos/TD-10, phase-03-videos/TD-11 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-09, phase-03-videos/TD-10, phase-03-videos/TD-11 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-06, phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-09, phase-03-videos/TD-11 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05, phase-03-videos/TD-11 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-03, phase-03-videos/TD-08, phase-03-videos/TD-09 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08, phase-03-videos/TD-09 |

## Decisions Detail

_(current-phase TDs only)_

### phase-03-videos/TD-01

**Recommendation:** `pgsty/silo`, pinned tag — it is the only candidate that keeps the MinIO semantics the project already assumes, passes the full spike with default CORS, and needs no license key; the archive/fork risk is contained because the application talks plain S3 through `@aws-sdk/client-s3`, so swapping to Option B is a `compose.yaml` and env change. Pin the tag, never `latest`.
**Libraries:** —

**Revisions:**
- 2026-12-22 — Image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (digest `sha256:e4c99e238f95c277084ff4ea3d1767cda5cd53739d1405d86f5bb6cfa5022d8f`), never `latest`; it runs `server /data` with `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`, listens on port 9000 and includes the `mcli` client. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-02

**Recommendation:** S3 multipart with presigned part URLs — it is the only option that keeps bytes off the API, supports the 10GB ceiling and resume without a new service, and it is already validated end to end against the chosen storage. Handle the non-idempotent complete by persisting an upload state on the video row (TD-06).
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

**Revisions:**
- 2026-12-22 — Size limit fixed at 10 GB = 10,000,000,000 bytes (150 parts of 64 MiB at the limit): the API checks the size declared at the handshake and re-checks it against the storage object size when the upload is completed. The uploader is any authenticated user, uploading to their own channel (the login in `nestjs-project/src/auth/auth.service.ts` already rejects unconfirmed emails, so a valid access token implies a confirmed account), and the accepted content types are `video/mp4` and `video/quicktime`. Rationale: user decisions of 2026-12-21 that were recorded only in the notes of this document, which `plan-build` does not read.
- 2026-12-22 — The upload start request carries the original file name, the declared size in bytes and the content type, and it does not carry a title; the draft is created with `title` equal to the file name without its extension (editable in Phase 04), and the original file name, declared size and content type are persisted on the video row. Rationale: user decision (AMB-2), avoiding friction at upload start.
- 2026-12-22 — Owner endpoints (all authenticated, `@SkipThrottle()` per TD-09): `POST /videos` starts the upload (creates the draft and calls `CreateMultipartUpload`; the response carries the `public_id`, the S3 `UploadId`, the part size and the number of parts), `GET /videos/:publicId/upload` returns `ListParts` for resume, `GET /videos/:publicId/upload/parts/:partNumber` returns one presigned `UploadPart` URL, and `POST /videos/:publicId/upload/complete` receives the list of `{ PartNumber, ETag }` and completes the upload. The batch form of the part-URL request mentioned in the options is not part of this phase. The part size is 64 MiB (67,108,864 bytes) and is returned by the API, never chosen by the client. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-03

**Recommendation:** Private bucket, internal + public endpoints, everything presigned — it keeps bytes off the API, keeps unlisted and draft videos private, and is the only layout that works both inside Compose and from a browser. Bucket creation and CORS (allowed origin = frontend origin, `ExposeHeaders: ETag`, methods `PUT/GET/HEAD`) belong to environment bootstrap, because the spike showed CORS defaults differ between servers.
**Libraries:** —

**Revisions:**
- 2026-12-22 — Verified with the AWS SDK v3 (`@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1195.0, `forcePathStyle: true`) against `silo`: server-side calls through the internal endpoint (`CreateMultipartUpload`, `ListParts`, `HeadObject`) and presigned URLs signed with the public endpoint worked; a part uploaded through the public-host URL returned `ETag` and CORS headers; a ranged GET returned 206 with `Content-Range` and the requested `Content-Disposition`; the same URL sent with another host, and an expired URL, both returned 403; a 7-day expiry is accepted by the signer. Rationale: spike `aws_sdk_v3_spike.js`; replaces the earlier evidence that came from `boto3` only.
- 2026-12-22 — Storage layout: one private bucket named `videos`; the source object key is `videos/{publicId}/source.<extension>` and the thumbnail key is `videos/{publicId}/thumb.jpg`. The bucket CORS rule allows the origin in `STORAGE_CORS_ORIGIN`, the methods `PUT`, `GET` and `HEAD`, all headers, and exposes `ETag`. The API holds two S3 clients: one on `STORAGE_ENDPOINT` for server-side calls and one on `STORAGE_PUBLIC_ENDPOINT` used only to presign. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-04

**Recommendation:** BullMQ + Redis — the queue stays a separate component as the architecture shows, the job model (attempts, backoff, unrecoverable failure, deterministic `jobId`) fits video processing directly, and the dual-write weakness is containable with an idempotent enqueue plus a reconciliation sweep (TD-06). If the team prefers fewer containers over architectural fidelity, Option B is the credible alternative, at the cost of an unverified TypeORM transaction adapter.
**Libraries:** `bullmq`, `@nestjs/bullmq`, `ioredis`

**Revisions:**
- 2026-12-22 — Jobs are added with `jobId` equal to the video id, `removeOnComplete: true` and `removeOnFail` bounded by a count (1,000 initially, adjustable); failure history lives in the database (the failure reason on the video row), not in the queue; and before re-enqueueing a video stuck in `processing` the reconciliation sweep removes any job that still exists with that id. Rationale: measured with `bullmq` 6.9.0 on Redis 7: adding a job whose `jobId` belongs to a retained completed or failed job creates nothing, while `removeOnComplete: true` or an explicit `job.remove()` lets the same id be added and processed again (validation issue IC-1).
- 2026-12-22 — Pin `bullmq` 6.9.0, `@nestjs/bullmq` 11.0.5 (CommonJS; peers `bullmq` `^6` and Nest `^11`) and `ioredis` (6.2.0 in the spike; `bullmq` declares it an optional peer `>=5.0.0`). `@nestjs/bullmq` 12.x is ESM-only and was not exercised with this CommonJS/Jest backend. Rationale: the three load and ran the full queue spike on Node 25.6.0 (`module_load_spike.js`, `bullmq_spike.js`).
- 2026-12-22 — Option D was added: BullMQ 6.9 also runs on PostgreSQL (`createPostgresBackend`), measured with the same results as Redis on 12 of 13 checks (it raised no `stalled` event for a job that blocks the event loop); the documentation says Redis is the default and the most battle-tested backend. Option A (BullMQ + Redis) was kept by the user on 2026-12-22 because Redis is the default backend and the queue stays a separate service, as drawn in `docs/diagrams/software-arch.mermaid`. Rationale: the original research compared BullMQ only with a Redis backend and missed this option.
- 2026-12-22 — Plan-level naming (assistant proposal, not a user decision): the queue is named `video-processing`, the job name is `process-video`, and the job data is `{ videoId }` where `videoId` is the video's internal UUID, which is also the `jobId`. The queue connection reads `REDIS_HOST` and `REDIS_PORT`; the Redis service runs with `--maxmemory-policy noeviction --appendonly yes`. Job attempts, backoff, retention and concurrency come from TD-09.

### phase-03-videos/TD-05

**Recommendation:** Second Nest entrypoint, `ffmpeg`/`ffprobe` spawned directly, source read via presigned URL — it reuses the API's entities and config, keeps heavy work in a child process, avoids copying 10GB, and was measured against the chosen storage. Pin the FFmpeg source (the Debian package version measured here is 5.1.9) in the worker Dockerfile.
**Libraries:** —

**Revisions:**
- 2026-12-22 — Accepted formats are MOV and MP4 only (`video/mp4`, `video/quicktime`) and the worker checks the container, not the codec: the `ffprobe` `format_name` must belong to the `mov,mp4,m4a,3gp,3g2,mj2` family, a video stream must exist, and `format.tags.major_brand` must be consistent with the declared content type (measured: `isom` for an MP4 and `qt  ` for MOV files, while `format_name` is identical for both). A MOV or MP4 whose video codec a browser cannot decode (for example HEVC or ProRes) is accepted and marked `ready` and may not play; the accepted `major_brand` set must be defined from real camera and phone samples, because only FFmpeg-generated files were measured; a file that fails the check ends as `error` through `UnrecoverableError`. Rationale: user decision of 2026-12-21, recorded only in the notes of this document, which `plan-build` does not read.
- 2026-12-22 — The worker persists `duration_seconds`, `width`, `height` and `video_codec` as columns of the video row and the remaining `ffprobe` fields (container name, `major_brand`, bit rate, frame rate, size and audio stream data) as one JSONB column named `metadata`. Rationale: user decision (AMB-3): columns for what listings and filters will need, JSONB for the rest without a migration per new field.
- 2026-12-22 — The FFmpeg package is installed and pinned in `nestjs-project/Dockerfile.dev` (the Debian package; version 5.1.9 was measured), and the worker Compose service reuses that image with its own command; there is no separate worker Dockerfile. Rationale: TD-11 decides one image shared by API, worker and tests (validation issue IC-3).
- 2026-12-22 — `ffprobe` is run as `ffprobe -v error -print_format json -show_format -show_streams <presigned URL>` with `-rw_timeout 30000000`; duration comes from `format.duration`, container from `format.format_name` and `format.tags.major_brand`, size and bit rate from `format`, and codec, width, height and frame rate from the first video stream. The thumbnail is one JPEG, 1280 px wide at most (`scale='min(1280,iw)':-2`, `-q:v 3`, `-frames:v 1`), taken with `-ss` before `-i` at `t = min(max(duration * 0.10, 1), max(duration - 0.5, 0))` seconds, written to a temporary file, uploaded to `videos/{publicId}/thumb.jpg` and deleted. The worker is a second Nest entrypoint (`src/worker/`) started with its own command. Source: spike `ffmpeg_presigned_spike.py`, 120 MB MP4; behavior on multi-gigabyte files was not measured. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-06

**Recommendation:** Explicit status machine with a persisted upload state, guarded transitions, idempotent enqueue and reconciliation — the spike's non-idempotent completion and the database/queue dual write make Option B incorrect in practice, and Option C violates a stated acceptance criterion. Keep the status transitions in a service (not the controller or the processor) per the layer rules.
**Libraries:** —

**Revisions:**
- 2026-12-22 — Allowed transitions and who performs them: `draft -> processing` by the API once the upload is completed (one guarded update), `processing -> ready` and `processing -> error` by the worker, and `draft -> error` with the reason `upload_expired` by the reconciliation sweep after `VIDEO_DRAFT_EXPIRY_HOURS`; any other transition is rejected. The failure reason is stored in a nullable text column of the video row (its name is fixed in the plan's Data Model). Rationale: TD-09 introduced the `draft -> error` transition, which this TD did not list (validation issue IC-2).
- 2026-12-22 — The re-enqueue contract is the one in the first revision of TD-04: the sweep removes any job that still exists with the video id before adding it again, and failure history is kept in the database. Rationale: validation issue IC-1.

### phase-03-videos/TD-07

**Recommendation:** Short random `public_id` with a unique index and retry on conflict — it is the only option that satisfies both "short" and "never conflicts", and a database unique constraint, not luck, enforces the second. Library choice (a `nanoid`-style helper versus `crypto.randomBytes`) is an implementation detail for `implement`; note that `nanoid` 6.x is ESM-only and declares `engines.node` as `^22 || ^24 || >=26`; the backend container runs `node:25.6.0-slim` (`nestjs-project/Dockerfile.dev`), which is **outside** that range, and the backend is CommonJS. Prefer `crypto.randomBytes` unless `plan-resolve` confirms otherwise.
**Libraries:** —

**Revisions:**
- 2026-12-22 — The `public_id` is the only video identifier exposed outside the backend: it appears in every API path (wherever TD-02 writes `/videos/:id/...` for the owner endpoints, read `/videos/:publicId/...`, the same parameter that TD-08 uses for stream and download) and in the storage keys (`videos/{publicId}/...`). The UUID primary key stays internal: foreign keys, and the BullMQ `jobId` (the "video id" of TD-04 is this UUID). Rationale: user decision (AMB-5): one identifier outward and no mapping layer.
- 2026-12-22 — The `public_id` has 11 characters from a 64-symbol URL-safe alphabet (66 bits), is generated from a cryptographically secure random source, lives in a column with a unique index, and creation retries with a new value when the insert violates that index (the retry pattern of `nestjs-project/src/channels/channels.service.ts`). Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-08

**Recommendation:** Presigned GET URL returned in a JSON body (not a redirect) — it keeps bytes off the API, matches what the spike verified, and avoids depending on redirect semantics that were not tested. Exposure of the stream endpoint for non-`ready` or non-public videos is a Phase 04 concern (visibility); this phase serves only `ready` videos.
**Libraries:** —

**Revisions:**
- 2026-12-22 — The stream and download endpoints are `@Public()` and answer only for videos in `ready`; a video in any other status, and an unknown id, answers 404 so that existence is not leaked; the owner reads the status of their own videos in every state through a separate authenticated endpoint. Rationale: user decision (AMB-4); anonymous viewing matches `docs/project-plan.md` section 1 (anyone can watch videos without an account).
- 2026-12-22 — The authenticated owner endpoint that returns a video's status and details also returns `thumbnailUrl`: a presigned GET URL of the `thumb.jpg` object, valid for the stream URL lifetime, once the video is `ready`, and `null` before that; the public stream and download endpoints do not return the thumbnail in this phase, and public listings with thumbnails belong to Phases 04 and 07. Rationale: user decision (AMB-6): the delivery must show that the thumbnail was generated and stored, without building listings.
- 2026-12-22 — Public endpoints: `GET /videos/:publicId/stream` returns `{ url, expiresAt }` for a presigned GET of the source object, and `GET /videos/:publicId/download` returns `{ url, expiresAt }` for a presigned GET signed with `ResponseContentDisposition` set to `attachment` and the file name. The owner's status and details endpoint is `GET /videos/:publicId`. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-09

**Recommendation:** Suggested values, every one overridable by environment — the values keep the 10 GB ceiling well inside the S3 limits, keep URL exposure short, and match what the spike measured for the worker; all of them are overridable, so tuning later is a configuration change.
**Libraries:** —

**Revisions:**
- 2026-12-22 — The stuck-`processing` rule is: the sweep re-enqueues a video in `processing` that has no job in the waiting, active or delayed states, and a retained completed or failed job with the same id is removed first (revision on TD-04). Rationale: the original wording ("job not found in the queue in any state") contradicted the next sentence, which removes a retained failed job (validation issue IC-5).
- 2026-12-22 — Rate limiting: the global limit of 10 requests per minute (`ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }])` in `nestjs-project/src/auth/auth.module.ts`, applied to every route by the global `ThrottlerGuard`) is skipped with `@SkipThrottle()` on the owner upload endpoints (part URL, upload status and complete), which still require the owner's JWT; the public stream and download endpoints get their own limit of 120 requests per minute per client IP, overridable by environment. Rationale: a 10 GB upload asks for 150 part URLs, which the global limit would stretch to about 15 minutes, and a player that renews its URL would be blocked (validation issue AMB-7).
- 2026-12-22 — Values (each one an environment key, see TD-10): `VIDEO_MAX_SIZE_BYTES` 10000000000; `VIDEO_PART_SIZE_BYTES` 67108864 (64 MiB, 150 parts at the limit); `VIDEO_PART_URL_TTL_SECONDS` 900; `VIDEO_STREAM_URL_TTL_SECONDS` 3600; `VIDEO_DOWNLOAD_URL_TTL_SECONDS` 900; `VIDEO_DRAFT_EXPIRY_HOURS` 24; `VIDEO_RECONCILE_INTERVAL_SECONDS` 300; `VIDEO_PROCESSING_ATTEMPTS` 3; `VIDEO_PROCESSING_BACKOFF_MS` 30000 (exponential, `2 ^ (attempts - 1) * delay`); `VIDEO_WORKER_CONCURRENCY` 1; and, for the 120 requests per minute per IP limit of the public endpoints, `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` 120 (a key added with this revision, not listed in TD-10). Job retention is `removeOnComplete: true` and `removeOnFail: { count: 1000 }`. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-10

**Recommendation:** One-shot `storage-init` service in `compose.yaml` — it keeps bucket and CORS creation out of the application code, it was verified to be idempotent, and it makes the bucket and CORS part of the same Compose graph the tests use. The Redis service sets `maxmemory-policy noeviction` and AOF persistence, as the BullMQ production guide requires (https://docs.bullmq.io/guide/going-to-production).
**Libraries:** —

**Revisions:**
- 2026-12-22 — In local development the application uses the storage server's root credentials (one pair in `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY`); the earlier claim that the application never has administration rights was removed from the text of this TD. The benefit of the `storage-init` service is an idempotent bootstrap visible in the Compose graph, not privilege reduction; production uses its own IAM credentials, and a restricted storage user created by `storage-init` was not tried in this research. Rationale: user decision (IC-4).
- 2026-12-22 — Canonical environment keys (the Joi schema, `compose.yaml` and `.env.example` must carry the same set): `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION` (`us-east-1`), `STORAGE_BUCKET` (`videos`), `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_CORS_ORIGIN`, `REDIS_HOST`, `REDIS_PORT`, `VIDEO_MAX_SIZE_BYTES`, `VIDEO_PART_SIZE_BYTES`, `VIDEO_PART_URL_TTL_SECONDS`, `VIDEO_STREAM_URL_TTL_SECONDS`, `VIDEO_DOWNLOAD_URL_TTL_SECONDS`, `VIDEO_DRAFT_EXPIRY_HOURS`, `VIDEO_RECONCILE_INTERVAL_SECONDS`, `VIDEO_PROCESSING_ATTEMPTS`, `VIDEO_PROCESSING_BACKOFF_MS`, `VIDEO_WORKER_CONCURRENCY`, plus `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` (added by the TD-09 revision). The `storage-init` service runs `mcli alias set`, `mcli mb --ignore-existing`, `mcli cors set <alias>/<bucket> -` and `mcli cors get`, uses the default (non-distroless) image tag because the script needs `sh`, and API and worker declare `depends_on` it with `condition: service_completed_successfully`. Shell scripts mounted into containers need LF line endings (`.gitattributes`). Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

### phase-03-videos/TD-11

**Recommendation:** FFmpeg in the dev image, shared by API, worker and tests; fixtures generated at setup — it is the only option that keeps a single test entry point while using the real infrastructure; the image size cost is accepted.
**Libraries:** —

**Revisions:**
- 2026-12-22 — Layers per artifact: entity `Video` integration; `StorageService` integration against the real storage server; queue producer and processor integration with real Redis, real storage and real `ffprobe`; services with branching (the status machine) unit for the branches plus integration for the database contract; controllers and DTOs e2e only; module compilation unit test. Fixtures are generated with FFmpeg's `lavfi` sources at test setup: a valid MP4, a valid MOV, and a file that is not a video. Tests run in the `nestjs-api` container with `npm test` and `npm run test:e2e`. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

## Inherited Decisions Detail

_(TDs from prior phases `phase-01-configuracao-base`, `phase-02-auth` and `phase-02-auth-frontend`, plus the correlator-confirmed ad-hoc doc `openapi-docs-nestjs`; refs already in current scope removed)_

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** `@nestjs/swagger` + CLI plugin — é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger

**Revisions:**
- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** Runtime UI + openapi.json exportado — o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** Apenas em dev/staging via env flag — alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

_(from `phase-02-auth` context.md — the only prior phase that carries conventions; they originate in phase 01)_

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

_(informational-only; plan-validate does NOT fire issues based on unaddressed entries)_

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

_(from `testing-guide-nestjs-project` — Feature Implementation Checklist, `.claude/skills/testing-guide-nestjs-project/SKILL.md` § 3)_

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |

### next-frontend

_Deferred subproject — no Phase 03 capability targets it; testing requirements are not gathered for this phase._
