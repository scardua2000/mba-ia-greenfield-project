---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-21
scope_description: "Backend side of Phase 03 (upload and video processing): object-storage server for local Docker, upload protocol for files up to 10GB, processing queue, worker runtime and FFmpeg usage, unique URL identifier, streaming and download, and the video status lifecycle with failure handling."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that owns the videos module, the storage and queue integrations, the migration for videos and the video worker.
- `next-frontend/` — no open decision in this document. None of the nine Phase 03 capabilities in `docs/project-plan.md` is a screen (the video player, download button and other UI belong to Phase 05 in that plan), and the challenge statement for this delivery is backend-only, so the browser-side upload client is not built here. The contract it will consume (upload handshake, presigned URL behavior, CORS) is decided in TD-02 and TD-03 so a later phase does not have to reopen it.

> **Inherited decisions (not reopened here):**
>
> - Error contract `{ statusCode, error, message }` with domain exceptions mapped by filters (`phase-02-auth/TD-07`); new video errors extend it.
> - Config through `ConfigModule` + Joi schema + namespaced configs (`phase-01-configuracao-base/TD-01..TD-03`); every new env key goes through `env.validation.ts`, `.env.example` and `compose.yaml`.
> - Custom JWT guard and `@Public()` decorator (`phase-02-auth/TD-02`); the stream endpoint decided in TD-05 is the first one that needs `@Public()` for a resource.
> - Object storage is S3-compatible (project-plan and `docs/diagrams/software-arch.mermaid`). The doc decides which server runs locally and how it is used, not whether S3 is the interface.
>
> **Evidence:** measurements cited below come from throwaway spikes stored in `docs/decisions/evidence/phase-03-videos/` (run on 2026-12-21). Claims taken from documentation cite the source URL.

---

## TD-01: Object Storage Server for Local Docker

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The project points to "S3 or MinIO". The interface is S3, so application code does not depend on this choice; what is open is which server the `compose.yaml` runs. The upstream MinIO project changed in 2026, so the obvious default no longer works.

**Facts verified (2026-12-21):**

- The upstream `minio/minio` repository is archived (read-only since 2026-04-25) and its README states the community edition is "distributed as source code only" with no pre-compiled releases — https://github.com/minio/minio. `docker manifest inspect minio/minio:latest` and `quay.io/minio/minio:latest` both fail from this machine.
- `quay.io/minio/aistor/minio:latest` exists, but the vendor page offers AIStor Free as a "60 day trial license" requested via a license key — https://www.min.io/download. A trial license in a challenge repository that others must run is a poor fit.
- `pgsty/silo` (the former `pgsty/minio`) is a community fork of MinIO `RELEASE.2025-12-03`, AGPL-3.0, with the web console restored and multi-arch images; the tag `RELEASE.2026-12-16T00-00-00Z` was pushed 2026-12-15 — https://hub.docker.com/r/pgsty/silo, https://github.com/pgsty/minio. Its README calls compatibility with unmodified upstream "best effort".
- `rustfs/rustfs` is Apache-2.0, version `1.1.0` pushed 2026-12-18 — https://hub.docker.com/r/rustfs/rustfs, https://github.com/rustfs/rustfs.

**Measured (spike `s3_compat_spike.py`, `s3_cors_spike.py`, same script against both servers, `boto3` 1.45.5 presigning):**

| Capability needed by this phase | `pgsty/silo` `RELEASE.2026-12-16` | `rustfs` `1.1.0` |
|---|---|---|
| Multipart with presigned `UploadPart` (5 MiB + 1 KB parts) and `CompleteMultipartUpload` | OK | OK |
| `ListParts` (resume) and `ListMultipartUploads` | OK | OK |
| Presigned GET with `Range` -> `206` + `Content-Range` + `Accept-Ranges` | OK | OK |
| `response-content-disposition=attachment` honored | OK | OK |
| Anonymous GET on the object | `403` | `403` |
| URL signed for host A rejected on host B | `403 SignatureDoesNotMatch` | `403 SignatureDoesNotMatch` |
| Browser CORS with no bucket CORS configured (`Origin` header on `PUT`) | `Access-Control-Allow-Origin` + exposes `ETag` | no CORS headers |
| Browser CORS after `put_bucket_cors` (`ExposeHeaders: ETag`) | preflight OK, `ETag` exposed | preflight OK, `ETag` exposed |
| `CompleteMultipartUpload` repeated for the same `UploadId` | `NoSuchUpload` error | `200` |
| `put_bucket_lifecycle_configuration` with `AbortIncompleteMultipartUpload` | accepted | accepted |

Two behaviors matter for the design. First, a repeated `CompleteMultipartUpload` is **not** idempotent on `silo` (and the S3 behavior varies), so the API must never rely on it being repeatable and must keep its own completion state (see TD-02, TD-06). Second, "accepted" for the lifecycle rule only proves the call does not fail; the spike did not wait out the rule, so cleanup of abandoned uploads is not verified and the design must not depend on it (TD-02).

**Options:**

### Option A: `pgsty/silo` (MinIO fork), pinned to a dated release tag
- Runs `minio server /data` semantics with the usual `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`, image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (digest `sha256:e4c99e23…`). Includes the `mcli` client in the image for bucket bootstrap.
- **Pros:** Behaves like the MinIO the project's docs and the S3 ecosystem assume; CORS works out of the box in the spike; console available for debugging uploads; passes every check in the table.
- **Cons:** Community fork of an archived project, "best effort" upstream compatibility, AGPL-3.0 (acceptable for a local dev dependency run as a separate container, but must be stated); maintenance depends on one maintainer. Image is 245 MB.

### Option B: RustFS `1.1.0`
- Apache-2.0 S3 server written in Rust, image `rustfs/rustfs:1.1.0`, credentials via `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY`.
- **Pros:** Permissive license, actively released (1.1.0 on 2026-12-18), passes every check in the table, and its repeated-complete behavior is more forgiving.
- **Cons:** No default CORS headers, so the bucket CORS must be set explicitly at bootstrap; younger project with a shorter track record; image is about 1.1 GB. The spike covers only the calls this phase needs, not broader S3 behavior.

### Option C: AIStor Free (`quay.io/minio/aistor/minio`)
- The vendor's current standalone edition.
- **Pros:** Maintained by the original vendor.
- **Cons:** Requires requesting a license key and is described as a 60-day trial; the container invocation was not verifiable from public pages. Anyone cloning the repository would need their own key.

**Recommendation:** **Option A (`pgsty/silo`, pinned tag)** — it is the only candidate that keeps the MinIO semantics the project already assumes, passes the full spike with default CORS, and needs no license key; the archive/fork risk is contained because the application talks plain S3 through `@aws-sdk/client-s3`, so swapping to Option B is a `compose.yaml` and env change. Pin the tag, never `latest`.

**Decision:** A (`pgsty/silo`, pinned release tag)

**Revisions:**
- 2026-12-22 — Image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (digest `sha256:e4c99e238f95c277084ff4ea3d1767cda5cd53739d1405d86f5bb6cfa5022d8f`), never `latest`; it runs `server /data` with `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`, listens on port 9000 and includes the `mcli` client. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-02: Large-File Upload Protocol (up to 10GB, resumable, outside the API process)

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The file must not flow through the NestJS process (challenge rule: passing 10GB through the API is the wrong path), the plan requires resuming after a connection failure (`project-plan.md` §4), and the video must be pre-registered as a draft when the upload starts. This is cross-layer because the handshake (which calls, in which order, with which headers) lives on both sides, even though only the API side is built now.

**Facts verified:** S3 limits are 10,000 parts per upload, parts of 5 MiB to 5 GiB (last part smaller), 5 TB per object; a single `PutObject` is capped at 5 GB, so 10GB cannot use a single PUT — https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html. The 10GB limit is read as 10 GB = 10,000,000,000 bytes (user confirmation); at 64 MiB per part that is 150 parts, well inside the 10,000-part limit. `ListParts` returns at most 1,000 parts per page — https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListParts.html. The AWS SDK v3 packages `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` (3.1195.0, Node >= 20) provide `getSignedUrl` for `UploadPartCommand`; the host is part of the SigV4 signature (confirmed in the spike: a URL signed for `localhost` fails with `403 SignatureDoesNotMatch` on `127.0.0.1`).

**Options:**

### Option A: S3 multipart with presigned part URLs, driven by the API
- `POST /videos` creates the draft row and calls `CreateMultipartUpload`; the API returns `videoId`, `uploadId`, part size and the number of parts. The client asks `GET /videos/:id/upload/parts/:n` (or a batch) for a presigned `UploadPart` URL, `PUT`s each part straight to storage, then calls `POST /videos/:id/upload/complete` with `{ PartNumber, ETag }[]`. To resume, the client calls `GET /videos/:id/upload` which returns `ListParts` and sends only the missing parts.
- **Pros:** The file never touches the API; resume is native (`ListParts`); no extra service; the spike proved the whole sequence on the chosen server; the draft row and the storage upload share one identifier.
- **Cons:** The client must implement chunking, retries and `ETag` collection (and storage CORS must expose `ETag`); the API must hand out many presigned URLs; `CompleteMultipartUpload` is not idempotent on every server (spike), so completion state has to be tracked by the API.

### Option B: tus protocol (resumable upload server)
- Run a tus server (for example `@tus/server` with the S3 store) in or beside the API; clients use any tus client.
- **Pros:** Standard resumable protocol with off-the-shelf clients; the server hides the part bookkeeping.
- **Cons:** Adds a protocol server that is either inside the API process (data flows through the API, which the challenge forbids) or a new container to build and secure; the bytes still go client -> tus server -> storage, doubling the hop.

### Option C: Single presigned `PUT` for the whole file
- One presigned `PutObject` URL per video.
- **Pros:** Smallest client and API surface.
- **Cons:** Capped at 5 GB, so it cannot satisfy the 10GB requirement, and any failure restarts from zero (contradicts the resume requirement).

**Part size and expiry (policy, not implementation):** fix the part size on the server and return it in the handshake (recommended 64 MiB: 150 parts at the 10 GB limit, and a single failed part costs 64 MiB of retransfer). Presigned part URLs should be short-lived (minutes) and issued on demand, never all at once.

**Abandoned uploads:** the spike shows the lifecycle `AbortIncompleteMultipartUpload` call is accepted but does not prove it runs, and the upstream MinIO docs state the lifecycle action is not supported with `PutBucketLifecycle` — https://minio.community/community/minio-object-store/reference/s3-api-compatibility.html. So the design must not rely on the storage-side rule: the API (or a scheduled job) marks drafts with no completed upload as expired and calls `AbortMultipartUpload`. The retention period is a business policy left to the plan.

**Recommendation:** **Option A (S3 multipart with presigned part URLs)** — it is the only option that keeps bytes off the API, supports the 10GB ceiling and resume without a new service, and it is already validated end to end against the chosen storage. Handle the non-idempotent complete by persisting an upload state on the video row (TD-06).

**Decision:** A (S3 multipart with presigned part URLs, API-driven handshake with resume)
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

**Revisions:**
- 2026-12-22 — Size limit fixed at 10 GB = 10,000,000,000 bytes (150 parts of 64 MiB at the limit): the API checks the size declared at the handshake and re-checks it against the storage object size when the upload is completed. The uploader is any authenticated user, uploading to their own channel (the login in `nestjs-project/src/auth/auth.service.ts` already rejects unconfirmed emails, so a valid access token implies a confirmed account), and the accepted content types are `video/mp4` and `video/quicktime`. Rationale: user decisions of 2026-12-21 that were recorded only in the notes of this document, which `plan-build` does not read.
- 2026-12-22 — The upload start request carries the original file name, the declared size in bytes and the content type, and it does not carry a title; the draft is created with `title` equal to the file name without its extension (editable in Phase 04), and the original file name, declared size and content type are persisted on the video row. Rationale: user decision (AMB-2), avoiding friction at upload start.
- 2026-12-22 — Owner endpoints (all authenticated, `@SkipThrottle()` per TD-09): `POST /videos` starts the upload (creates the draft and calls `CreateMultipartUpload`; the response carries the `public_id`, the S3 `UploadId`, the part size and the number of parts), `GET /videos/:publicId/upload` returns `ListParts` for resume, `GET /videos/:publicId/upload/parts/:partNumber` returns one presigned `UploadPart` URL, and `POST /videos/:publicId/upload/complete` receives the list of `{ PartNumber, ETag }` and completes the upload. The batch form of the part-URL request mentioned in the options is not part of this phase. The part size is 64 MiB (67,108,864 bytes) and is returned by the API, never chosen by the client. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-03: Storage Access, Buckets/Keys and Public vs Presigned Reads

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo)

**Context:** The browser both uploads to storage (TD-02) and later streams from it (the architecture diagram draws `Frontend -> Object Storage: Streams`). Three coupled questions: which hostname the browser sees (the signature binds the host), how objects are laid out, and whether reads are public or signed. Cross-layer because the browser-facing storage URL and CORS are part of the contract with the frontend.

**Facts verified (spike):** the host is part of the SigV4 signature, so a presigned URL is only valid for the exact `host:port` it was signed for. Signing with a public hostname offline and then connecting to the real server with that `Host` header works (`206`).

**Premise (not measured):** inside Compose the API reaches storage by its service name (project rule: use the Compose service name as host, never `localhost`), while a browser can only reach a published port such as `localhost:<port>`; these are two different hosts, so a URL signed with the internal name is unusable from the browser.

**Options:**

### Option A: Two endpoints — internal for server-side calls, public for presigned URLs
- The API uses an internal endpoint (Compose service name) for `CreateMultipartUpload`, `ListParts` and `Complete`, and a second S3 client configured with the browser-reachable public endpoint (`STORAGE_PUBLIC_ENDPOINT`) only to presign URLs. Buckets: one private bucket (`videos`) with keys `videos/{videoKey}/source.<ext>`, `videos/{videoKey}/thumb.jpg`. All reads and writes are presigned and expire.
- **Pros:** Works in Docker (no `localhost` inside containers) and in production (public hostname); nothing is publicly readable, so unlisted/draft videos stay private; the spike confirmed signing offline for a public host.
- **Cons:** Two storage env keys that must stay consistent (Joi schema + `compose.yaml` + `.env.example`); every playback request needs a fresh presigned URL.

### Option B: Public-read bucket (or prefix) for processed videos and thumbnails
- Make the bucket readable anonymously and serve plain URLs.
- **Pros:** No signing on read; trivially cacheable; the browser can use the object URL directly.
- **Cons:** Any URL holder (or anyone who guesses a key) reads the object forever, which conflicts with draft/unlisted visibility planned for Phase 04; a leaked URL cannot be revoked.

### Option C: Proxy all reads through the API
- The API streams bytes from storage to the client.
- **Pros:** Full control of authorization and headers on every request.
- **Cons:** Puts video bytes through the Node process, which is exactly what the architecture and the challenge avoid, and it scales badly for large files.

**Recommendation:** **Option A (private bucket, internal + public endpoints, everything presigned)** — it keeps bytes off the API, keeps unlisted and draft videos private, and is the only layout that works both inside Compose and from a browser. Bucket creation and CORS (allowed origin = frontend origin, `ExposeHeaders: ETag`, methods `PUT/GET/HEAD`) belong to environment bootstrap, because the spike showed CORS defaults differ between servers.

**Decision:** A (private bucket, internal + public endpoints, all reads and writes presigned)

**Revisions:**
- 2026-12-22 — Verified with the AWS SDK v3 (`@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1195.0, `forcePathStyle: true`) against `silo`: server-side calls through the internal endpoint (`CreateMultipartUpload`, `ListParts`, `HeadObject`) and presigned URLs signed with the public endpoint worked; a part uploaded through the public-host URL returned `ETag` and CORS headers; a ranged GET returned 206 with `Content-Range` and the requested `Content-Disposition`; the same URL sent with another host, and an expired URL, both returned 403; a 7-day expiry is accepted by the signer. Rationale: spike `aws_sdk_v3_spike.js`; replaces the earlier evidence that came from `boto3` only.
- 2026-12-22 — Storage layout: one private bucket named `videos`; the source object key is `videos/{publicId}/source.<extension>` and the thumbnail key is `videos/{publicId}/thumb.jpg`. The bucket CORS rule allows the origin in `STORAGE_CORS_ORIGIN`, the methods `PUT`, `GET` and `HEAD`, all headers, and exposes `ETag`. The API holds two S3 clients: one on `STORAGE_ENDPOINT` for server-side calls and one on `STORAGE_PUBLIC_ENDPOINT` used only to presign. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-04: Processing Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The `project-plan.md` and the architecture diagram leave the queue as "TBD". The queue decouples "upload finished" from "video processed": the API publishes a job, a separate worker container consumes it. Jobs run for seconds to minutes, must survive worker crashes, must be retried, and failed ones must be inspectable. This is the main stack decision of the phase.

**Facts verified (2026-12-21):**

| | BullMQ + Redis | pg-boss (PostgreSQL) | RabbitMQ |
|---|---|---|---|
| Current version / Node | `bullmq` 6.9.0, `@nestjs/bullmq` 11.0.5 is CommonJS (peers: bullmq ^6, Nest ^11), 12.0.2 is ESM-only | `pg-boss` 12.43.0, ESM, Node >= 22.12 | `amqplib` 2.4.4, Nest RMQ transport |
| Extra container | Redis (or Valkey) | none (uses the existing `db`) | broker |
| Retries / backoff | documented | "automatic retries with exponential backoff" | via DLX + requeue |
| Dead-letter | failed set (jobs "kept forever" unless `removeOnFail`) | "dead letter queues with redrive" | DLX |
| Enqueue in the same DB transaction as the video row | no (two systems) | "Create jobs in an existing db transaction" | no |
| Long jobs | worker renews the lock; a job whose worker cannot renew is "stalled", moved back to waiting or to failed after the maximum stall count | not documented in the pages read | default delivery acknowledgement timeout of 30 minutes |
| TypeORM | independent of the ORM | README lists Drizzle, Knex, Kysely, Prisma; **TypeORM not listed** | independent of the ORM |

Sources: https://registry.npmjs.org/bullmq/latest, https://registry.npmjs.org/@nestjs%2Fbullmq, https://docs.bullmq.io/guide/workers/stalled-jobs, https://docs.bullmq.io/guide/going-to-production, https://github.com/timgit/pg-boss, https://docs.nestjs.com/microservices/rabbitmq, https://www.rabbitmq.com/consumers.html. BullMQ production guide: Redis must use `maxmemory-policy noeviction` ("BullMQ ... cannot work properly if Redis evicts keys arbitrarily"), AOF persistence is recommended, and `Worker` connections use `maxRetriesPerRequest: null` so they wait for reconnection instead of failing. `UnrecoverableError` exists in BullMQ 6.9.0 and moves a job to failed regardless of remaining attempts (type declaration inspected). Docker images `redis:7-alpine` and `valkey/valkey:8-alpine` both resolve; BullMQ documents Valkey as compatible (https://docs.bullmq.io/).

**Verified later (2026-12-22, spikes in `docs/decisions/evidence/phase-03-videos/`):** `bullmq` 6.9.0, `@nestjs/bullmq` 11.0.5 (CommonJS) and `ioredis` load and run on Node 25.6.0, and the queue behaviors the design depends on were measured (see the revisions on this TD and on TD-06 and TD-09). **Still not verified:** `@nestjs/bullmq` 12.x and `pg-boss` are ESM-only and were not exercised with Jest/ts-jest in this CommonJS backend, and a TypeORM transaction adapter for `pg-boss` was not tried.

**Options:**

### Option A: BullMQ + Redis (new Compose service)
- The API enqueues a job per video with `jobId = videoId`; a separate worker process consumes it. Redis runs as its own container with AOF and `noeviction`.
- **Pros:** The queue is its own infrastructure component, which is what the architecture diagram draws (`API -> Queue -> Worker`); first-class NestJS integration; per-job attempts, backoff, `UnrecoverableError`, retention of failed jobs and a deterministic `jobId` that makes a duplicate enqueue a no-op; queue load does not compete with the application database.
- **Cons:** New moving part (Redis) to operate and persist; the job and the video row live in two systems, so "row committed but job never enqueued" is possible and needs a reconciliation sweep (TD-06); memory policy is a hard requirement.

### Option B: pg-boss on the existing PostgreSQL
- Jobs are rows in the application database; enqueue can happen inside the same transaction as the status change.
- **Pros:** No new container for the queue; atomic "status = processing + job created"; fewer systems to run locally.
- **Cons:** TypeORM is not a documented adapter, so sharing the transaction means writing a custom executor (unverified); the queue is no longer a separate component in the architecture diagram or in `compose.yaml`, which weakens the "queue, worker and storage as real services" evidence; queue polling load goes to the same database as the API; ESM-only package in a CommonJS backend.

### Option C: RabbitMQ
- Message broker with manual ack and dead-letter exchanges, consumed through Nest's RMQ transport or `amqplib`.
- **Pros:** Mature broker, separate container, explicit DLX semantics.
- **Cons:** Messages, not jobs: no built-in per-job retry/backoff state or inspection of failed jobs; the 30-minute default acknowledgement timeout has to be raised or managed for long processing; more code to express what BullMQ gives directly.

### Option D: BullMQ on its PostgreSQL backend _(added 2026-12-22, after the research missed it)_
- BullMQ 6.x ships an optional backend that runs the same `Queue` / `Worker` API on PostgreSQL: the factory `createPostgresBackend` is passed as the last constructor argument, `pg` is an optional peer dependency, and `runMigrations` creates the `bullmq` schema (15 tables in the spike) in an explicit step (https://docs.bullmq.io/guide/postgresql). No Redis container.
- **Pros:** No new infrastructure and no `REDIS_*` keys; uses the `pg` driver the backend already has; measured on `postgres:17` with `bullmq` 6.9.0: the same results as Redis on 12 of the 13 spike checks (re-adding a retained `jobId`, `removeOnComplete`, `job.remove()`, `UnrecoverableError`, long job with lock renewal, default worker options).
- **Cons:** The documentation states "The Redis backend remains the default and the most battle-tested option" and that processing throughput is usually 1.5 to 2 times lower on PostgreSQL; a worker whose event loop is blocked raised no `stalled` event in the spike (it did on Redis); the queue stops being a distinct service in `compose.yaml` and in the architecture diagram; the page does not say whether an enqueue can share the application's transaction (not verified); needs a `runMigrations` deployment step.

**Recommendation:** **Option A (BullMQ + Redis)** — the queue stays a separate component as the architecture shows, the job model (attempts, backoff, unrecoverable failure, deterministic `jobId`) fits video processing directly, and the dual-write weakness is containable with an idempotent enqueue plus a reconciliation sweep (TD-06). If the team prefers fewer containers over architectural fidelity, Option B is the credible alternative, at the cost of an unverified TypeORM transaction adapter.

**Decision:** A (BullMQ + Redis)
**Libraries:** `bullmq`, `@nestjs/bullmq`, `ioredis`

**Revisions:**
- 2026-12-22 — Jobs are added with `jobId` equal to the video id, `removeOnComplete: true` and `removeOnFail` bounded by a count (1,000 initially, adjustable); failure history lives in the database (the failure reason on the video row), not in the queue; and before re-enqueueing a video stuck in `processing` the reconciliation sweep removes any job that still exists with that id. Rationale: measured with `bullmq` 6.9.0 on Redis 7: adding a job whose `jobId` belongs to a retained completed or failed job creates nothing, while `removeOnComplete: true` or an explicit `job.remove()` lets the same id be added and processed again (validation issue IC-1).
- 2026-12-22 — Pin `bullmq` 6.9.0, `@nestjs/bullmq` 11.0.5 (CommonJS; peers `bullmq` `^6` and Nest `^11`) and `ioredis` (6.2.0 in the spike; `bullmq` declares it an optional peer `>=5.0.0`). `@nestjs/bullmq` 12.x is ESM-only and was not exercised with this CommonJS/Jest backend. Rationale: the three load and ran the full queue spike on Node 25.6.0 (`module_load_spike.js`, `bullmq_spike.js`).
- 2026-12-22 — Option D was added: BullMQ 6.9 also runs on PostgreSQL (`createPostgresBackend`), measured with the same results as Redis on 12 of 13 checks (it raised no `stalled` event for a job that blocks the event loop); the documentation says Redis is the default and the most battle-tested backend. Option A (BullMQ + Redis) was kept by the user on 2026-12-22 because Redis is the default backend and the queue stays a separate service, as drawn in `docs/diagrams/software-arch.mermaid`. Rationale: the original research compared BullMQ only with a Redis backend and missed this option.
- 2026-12-22 — Plan-level naming (assistant proposal, not a user decision): the queue is named `video-processing`, the job name is `process-video`, and the job data is `{ videoId }` where `videoId` is the video's internal UUID, which is also the `jobId`. The queue connection reads `REDIS_HOST` and `REDIS_PORT`; the Redis service runs with `--maxmemory-policy noeviction --appendonly yes`. Job attempts, backoff, retention and concurrency come from TD-09.

---

## TD-05: Video Worker Runtime and FFmpeg Usage (metadata and thumbnail)

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker consumes the job, extracts duration and metadata, produces a thumbnail from a frame, stores the thumbnail and updates the database. Three coupled questions: where the worker code and container live, how FFmpeg is invoked, and how the worker reads a source file that may be 10GB.

**Facts verified (spike `ffmpeg_presigned_spike.py`, `ffmpeg_range_spike.py`; FFmpeg 5.1.9 from the Debian 12 `ffmpeg` package on `node:25.6.0-slim`; 120.1 MB test MP4, H.264 1080p30 at about 16 Mbps, `moov` atom written **at the end** of the file, keyframes every 8.33 s):**

| Operation, reading from a presigned GET URL (no local copy) | Time | Bytes read | Notes |
|---|---|---|---|
| `ffprobe -print_format json -show_format -show_streams` | 0.14 s | 1.5 MB (1.2 % of the file) | duration, size, bit rate, codec, width/height and frame rate all returned |
| Thumbnail at 6 s | 0.55 s | 35.8 MB (29.8 %) | `-ss` before `-i`, JPEG 1280 px wide, 108,765 bytes |
| Thumbnail at 30 s | n/a | 11.3 MB (9.4 %) | |
| Thumbnail at 55 s | n/a | 11.6 MB (9.7 %) | |
| Thumbnail at 1 s | n/a | 32.1 MB (26.7 %) | |

`-noaccurate_seek` changed nothing (35.8 / 11.2 / 11.5 MB). The image with FFmpeg added is 976 MB. The read volume is expected to depend on bit rate and keyframe spacing rather than on total file size, but this was **measured only on a 120 MB file**; it was not run on a multi-gigabyte object, so the 10GB behavior is an inference. The `fluent-ffmpeg` repository was archived on 2025-05-22 — https://github.com/fluent-ffmpeg/node-fluent-ffmpeg. `ffprobe` JSON options are documented at https://ffmpeg.org/ffprobe.html.

**Options:**

### Option A: Same codebase, second Nest entrypoint, `ffmpeg`/`ffprobe` spawned directly, source read via presigned URL
- A `src/worker/` entrypoint boots `NestFactory.createApplicationContext` with the queue processor, the TypeORM entities and the storage service; Compose runs it as its own service from an image that has the `ffmpeg` apt package. FFmpeg is launched with `child_process` (`execFile`/`spawn`, argument arrays, no shell) and JSON is parsed from `ffprobe`. The worker signs a short-lived GET URL for the source and lets FFmpeg read it; the thumbnail is written to a temp file, uploaded, and removed.
- **Pros:** One set of entities, config and storage code shared with the API (no schema drift); the FFmpeg child process keeps the worker's event loop free, which is what avoids BullMQ "stalled" jobs; no 10GB copy to local disk; no unmaintained wrapper dependency; measured to work against the chosen storage.
- **Cons:** The worker image carries FFmpeg (976 MB image in the spike) and must be built separately from the API image; reading by URL depends on the storage honoring `Range` (verified) and on the file layout (a file whose index sits at the end worked here, but unusual containers are untested); thumbnail bytes read vary with the keyframe layout.

### Option B: Download the source to the worker's disk, then run FFmpeg locally
- Stream the object to a temp file, run `ffprobe`/`ffmpeg` on it, delete it.
- **Pros:** Behaves identically for any container layout; no dependency on `Range` behavior while FFmpeg runs.
- **Cons:** Needs free local disk of at least the largest upload (10GB) per concurrent job and spends the full transfer time before any metadata is available — the spike extracted metadata after reading 1.2 % of the file.

### Option C: Separate worker project with its own `package.json` and models
- A standalone Node service folder (for example `video-worker/`) with its own dependencies and a copy of the video table mapping.
- **Pros:** Smaller, independent image; clear deploy boundary.
- **Cons:** Duplicates the `Video` entity and config and invites drift between the API and the worker, and it adds a second dependency tree to install in a Docker setup where `npm ci` on the bind mount is already slow (the first install here took about 4 minutes).

**Scope boundaries stated so the plan does not invent requirements:** the project-plan asks for duration, metadata and one thumbnail; it does **not** ask for transcoding, multiple renditions or HLS. This document therefore does not decide any of those.

**Accepted formats (user decision, 2026-12-21): MOV and MP4 only, container check only, no codec restriction.** Streaming serves the original file (TD-08), so a MOV or MP4 whose video codec a browser cannot decode (for example HEVC or ProRes) is accepted, processed and marked `ready`, but may not play in the browser. This limitation is accepted and must be documented in the API contract. Verified fact that shapes the check (spike `format_probe.sh`, `jrottenberg/ffmpeg:7-alpine`, three 2-second files generated by FFmpeg): `ffprobe` reports the same `format_name` (`mov,mp4,m4a,3gp,3g2,mj2`) for an MP4, a MOV (H.264/AAC) and a MOV with HEVC video, so `format_name` alone cannot tell the two formats apart; `format.tags.major_brand` does: `isom` for the MP4 and `qt  ` for both MOV files. The worker therefore checks `format_name` belongs to the QuickTime/MP4 family, that a video stream exists, and that the `major_brand` is consistent with the declared extension / `Content-Type` (`video/mp4`, `video/quicktime`) sent at the handshake. **Not verified:** `major_brand` was measured only on FFmpeg-generated files; cameras and phones write other brands for MP4 (for example `mp42`, `M4V `) that were not tested, so the plan must define the accepted brand set from real sample files rather than from this measurement. Files that fail the `ffprobe` check end as `error` with `UnrecoverableError` (TD-06).

**Thumbnail instant (policy):** `t = min(max(duration * 0.10, 1), max(duration - 0.5, 0))` seconds — roughly 10 % into the video, never earlier than 1 s and never past the end.

**Recommendation:** **Option A** — it reuses the API's entities and config, keeps heavy work in a child process, avoids copying 10GB, and was measured against the chosen storage. Pin the FFmpeg source (the Debian package version measured here is 5.1.9) in the worker Dockerfile.

**Decision:** A (second Nest entrypoint, spawned `ffmpeg`/`ffprobe`, source read via presigned URL)

**Revisions:**
- 2026-12-22 — Accepted formats are MOV and MP4 only (`video/mp4`, `video/quicktime`) and the worker checks the container, not the codec: the `ffprobe` `format_name` must belong to the `mov,mp4,m4a,3gp,3g2,mj2` family, a video stream must exist, and `format.tags.major_brand` must be consistent with the declared content type (measured: `isom` for an MP4 and `qt  ` for MOV files, while `format_name` is identical for both). A MOV or MP4 whose video codec a browser cannot decode (for example HEVC or ProRes) is accepted and marked `ready` and may not play; the accepted `major_brand` set must be defined from real camera and phone samples, because only FFmpeg-generated files were measured; a file that fails the check ends as `error` through `UnrecoverableError`. Rationale: user decision of 2026-12-21, recorded only in the notes of this document, which `plan-build` does not read.
- 2026-12-22 — The worker persists `duration_seconds`, `width`, `height` and `video_codec` as columns of the video row and the remaining `ffprobe` fields (container name, `major_brand`, bit rate, frame rate, size and audio stream data) as one JSONB column named `metadata`. Rationale: user decision (AMB-3): columns for what listings and filters will need, JSONB for the rest without a migration per new field.
- 2026-12-22 — The FFmpeg package is installed and pinned in `nestjs-project/Dockerfile.dev` (the Debian package; version 5.1.9 was measured), and the worker Compose service reuses that image with its own command; there is no separate worker Dockerfile. Rationale: TD-11 decides one image shared by API, worker and tests (validation issue IC-3).
- 2026-12-22 — `ffprobe` is run as `ffprobe -v error -print_format json -show_format -show_streams <presigned URL>` with `-rw_timeout 30000000`; duration comes from `format.duration`, container from `format.format_name` and `format.tags.major_brand`, size and bit rate from `format`, and codec, width, height and frame rate from the first video stream. The thumbnail is one JPEG, 1280 px wide at most (`scale='min(1280,iw)':-2`, `-q:v 3`, `-frames:v 1`), taken with `-ss` before `-i` at `t = min(max(duration * 0.10, 1), max(duration - 0.5, 0))` seconds, written to a temporary file, uploaded to `videos/{publicId}/thumb.jpg` and deleted. The worker is a second Nest entrypoint (`src/worker/`) started with its own command. Source: spike `ffmpeg_presigned_spike.py`, 120 MB MP4; behavior on multi-gigabyte files was not measured. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-06: Status Lifecycle, Upload Completion and Failure Handling

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The challenge requires the status cycle draft -> processing -> ready/error to be reflected in the database, and the architecture has two actors that change it (API and worker) plus two systems that must agree (database and queue). The spike showed that completing a multipart upload twice is not safe on every storage server, and the queue choice (TD-04) means "video row updated" and "job enqueued" are not one transaction. This TD fixes who moves the status, how a double completion or a lost job is handled, and what a failure does.

**Facts verified:** the repeated-`Complete` behavior (spike table, TD-01); BullMQ re-delivers a stalled job to another worker or fails it after the maximum stall count (https://docs.bullmq.io/guide/workers/stalled-jobs); BullMQ `jobId` deduplicates equal ids and `UnrecoverableError` skips remaining attempts. The Phase 02 services rule requires background handlers to log and route to retry/dead-letter rather than rethrow in the request path (`.claude/rules/nestjs-services.md`).

**Options:**

### Option A: Explicit status machine with a persisted upload state, enqueue after commit, idempotent worker, reconciliation sweep
- Statuses: `draft` (row created, upload not complete) -> `processing` (upload completed, job enqueued) -> `ready` | `error`. The API moves `draft -> processing` in one guarded transition (`UPDATE ... WHERE status = 'draft'` affecting one row) and only then calls `CompleteMultipartUpload`; a repeated complete request finds the status already advanced and returns the current state without touching storage. The enqueue uses `jobId = videoId`, so a duplicate is a no-op. The worker sets `ready` or `error` (with a stored failure reason) and only from `processing`. A periodic reconciliation finds videos stuck in `processing` with no active job and re-enqueues them, and finds expired `draft` uploads and aborts them (TD-02). Errors that retrying cannot fix (corrupt or unreadable media) are raised as `UnrecoverableError`; transient ones use limited attempts with exponential backoff; after the last attempt the video is `error` and the job stays in the failed set.
- **Pros:** Every transition is explicit and testable; a double click or retried request cannot double-complete; a lost job is recovered; the status in the database is the source of truth, independent of queue retention.
- **Cons:** More states and guards to implement and test, plus a scheduled job (and a scheduler dependency or a loop in the worker); the reconciliation interval is a policy that the plan must set.

### Option B: Minimal flow — API sets `processing` and enqueues, worker sets final status
- No persisted upload state beyond the status; completion and enqueue are called in sequence without guards.
- **Pros:** Least code.
- **Cons:** A repeated complete request errors or corrupts the flow on servers where it is not idempotent; if the process dies between the status update and the enqueue the video stays in `processing` forever; there is no recovery path and no abandoned-draft cleanup.

### Option C: Make the queue the source of truth for status
- Derive "processing/ready/error" from the job state instead of a column.
- **Pros:** No duplicated state.
- **Cons:** Contradicts the requirement that the cycle is reflected in the database; job retention (`removeOnComplete`) would erase history; status queries become queue lookups.

**Recommendation:** **Option A** — the spike's non-idempotent completion and the database/queue dual write make Option B incorrect in practice, and Option C violates a stated acceptance criterion. Keep the status transitions in a service (not the controller or the processor) per the layer rules.

**Decision:** A (explicit status machine, guarded transitions, idempotent enqueue, reconciliation)

**Revisions:**
- 2026-12-22 — Allowed transitions and who performs them: `draft -> processing` by the API once the upload is completed (one guarded update), `processing -> ready` and `processing -> error` by the worker, and `draft -> error` with the reason `upload_expired` by the reconciliation sweep after `VIDEO_DRAFT_EXPIRY_HOURS`; any other transition is rejected. The failure reason is stored in a nullable text column of the video row (its name is fixed in the plan's Data Model). Rationale: TD-09 introduced the `draft -> error` transition, which this TD did not list (validation issue IC-2).
- 2026-12-22 — The re-enqueue contract is the one in the first revision of TD-04: the sweep removes any job that still exists with the video id before adding it again, and failure history is kept in the database. Rationale: validation issue IC-1.

---

## TD-07: Unique Video URL Identifier

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** "Cada vídeo precisa de uma URL curta e única que nunca conflite com outro vídeo" (`project-plan.md` §4). The identifier appears in the public URL (the frontend will build `/watch/{id}`-style links), in the API path and in the storage key, so it is cross-layer. The `channels` table already uses UUID primary keys.

**Options:**

### Option A: Random short id (for example 11 characters, URL-safe alphabet) in a dedicated unique column, generated with retry on conflict
- The primary key stays a UUID; a separate `public_id` column (unique index) carries the short value; the API generates it with a cryptographically secure random source and retries on a unique-constraint violation. The same value is the `videoKey` used in storage paths.
- **Pros:** Short and shareable; not guessable or enumerable; uniqueness is guaranteed by the database constraint rather than by probability; the retry-on-conflict pattern already exists in the code base (`channels.service.ts` for nicknames).
- **Cons:** One extra column and index; a (tiny) retry loop to implement and test; the length is a policy: 11 characters over a 64-symbol alphabet is 66 bits, collisions are practically impossible but still handled.

### Option B: Use the UUID primary key in the URL
- `/videos/{uuid}`.
- **Pros:** No extra column, no generation code, uniqueness by construction.
- **Cons:** 36 characters — not "curta" as the plan asks.

### Option C: Sequential integer id or slug from the title
- **Pros:** Short and readable.
- **Cons:** Sequential ids are enumerable and leak volume; title slugs collide and change when the title is edited (Phase 04), which would break shared links.

**Recommendation:** **Option A (short random `public_id` with a unique index and retry on conflict)** — it is the only option that satisfies both "short" and "never conflicts", and a database unique constraint, not luck, enforces the second. Library choice (a `nanoid`-style helper versus `crypto.randomBytes`) is an implementation detail for `implement`; note that `nanoid` 6.x is ESM-only and declares `engines.node` as `^22 || ^24 || >=26`; the backend container runs `node:25.6.0-slim` (`nestjs-project/Dockerfile.dev`), which is **outside** that range, and the backend is CommonJS. Prefer `crypto.randomBytes` unless `plan-resolve` confirms otherwise.

**Decision:** A (short random `public_id`, unique index, retry on conflict)

**Revisions:**
- 2026-12-22 — The `public_id` is the only video identifier exposed outside the backend: it appears in every API path (wherever TD-02 writes `/videos/:id/...` for the owner endpoints, read `/videos/:publicId/...`, the same parameter that TD-08 uses for stream and download) and in the storage keys (`videos/{publicId}/...`). The UUID primary key stays internal: foreign keys, and the BullMQ `jobId` (the "video id" of TD-04 is this UUID). Rationale: user decision (AMB-5): one identifier outward and no mapping layer.
- 2026-12-22 — The `public_id` has 11 characters from a 64-symbol URL-safe alphabet (66 bits), is generated from a cryptographically secure random source, lives in a column with a unique index, and creation retries with a new value when the insert violates that index (the retry pattern of `nestjs-project/src/channels/channels.service.ts`). Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-08: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Playback must start without downloading the whole file, and the user must be able to download the video. The browser consumes either an API endpoint or a storage URL. Reads are private (TD-03), so the question is how the client obtains a readable URL and whether the API ever carries bytes.

**Facts verified (spike):** a presigned GET with `Range: bytes=...` returned `206` with `Content-Range` and `Accept-Ranges: bytes` on both servers; `response-content-disposition=attachment; filename="..."` was honored; an unsigned GET returned `403`. SigV4 presigned URLs are valid for at most 7 days (https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html). A `<video>` element issues `Range` requests by itself, so a redirect or URL that supports `Range` is enough for seeking. Whether a given browser follows a redirect with its `Range` header preserved was **not** tested here.

**Options:**

### Option A: API issues a short-lived presigned GET URL; the client plays and downloads from storage
- `GET /videos/:publicId/stream` (public for ready videos) returns `{ url, expiresAt }` or answers `302` to the presigned URL; `GET /videos/:publicId/download` returns a URL signed with `response-content-disposition=attachment`. The API checks that the video is `ready` and, in later phases, its visibility.
- **Pros:** No video bytes through the API; seeking and partial reads work through storage `Range` support (spike); a leaked URL expires; download uses the same mechanism.
- **Cons:** The URL is time-limited, so a player that stays paused past expiry needs a new URL; the `302` variant depends on browser redirect + `Range` behavior that was not tested here; the API must run a lookup per playback.

### Option B: API proxies the bytes and implements `Range` itself
- The controller streams from storage and answers `206`.
- **Pros:** Full control of headers and authorization per request.
- **Cons:** The API carries every playback byte, which the architecture avoids; Range handling and back-pressure must be written and tested by us.

### Option C: Public-read objects with plain URLs
- Same issue as TD-03 Option B (unlisted/draft visibility cannot be enforced).

**Recommendation:** **Option A, returning the presigned URL in a JSON body** (not a redirect) — it keeps bytes off the API, matches what the spike verified, and avoids depending on redirect semantics that were not tested. Exposure of the stream endpoint for non-`ready` or non-public videos is a Phase 04 concern (visibility); this phase serves only `ready` videos.

**Decision:** A (presigned GET URL returned as JSON; download via content-disposition)

**Revisions:**
- 2026-12-22 — The stream and download endpoints are `@Public()` and answer only for videos in `ready`; a video in any other status, and an unknown id, answers 404 so that existence is not leaked; the owner reads the status of their own videos in every state through a separate authenticated endpoint. Rationale: user decision (AMB-4); anonymous viewing matches `docs/project-plan.md` section 1 (anyone can watch videos without an account).
- 2026-12-22 — The authenticated owner endpoint that returns a video's status and details also returns `thumbnailUrl`: a presigned GET URL of the `thumb.jpg` object, valid for the stream URL lifetime, once the video is `ready`, and `null` before that; the public stream and download endpoints do not return the thumbnail in this phase, and public listings with thumbnails belong to Phases 04 and 07. Rationale: user decision (AMB-6): the delivery must show that the thumbnail was generated and stored, without building listings.
- 2026-12-22 — Public endpoints: `GET /videos/:publicId/stream` returns `{ url, expiresAt }` for a presigned GET of the source object, and `GET /videos/:publicId/download` returns `{ url, expiresAt }` for a presigned GET signed with `ResponseContentDisposition` set to `attachment` and the file name. The owner's status and details endpoint is `GET /videos/:publicId`. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-09: Operational Policy Values (size, part size, URL lifetimes, expiry, retries)

**Scope:** Backend

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados); Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** TD-02, TD-04, TD-06 and TD-08 name tunable policies but give no values, and the API Contracts, Events/Messages and Error Catalog cannot be written without them (validation issue MD-1). The values are cross-component: each one is read by the API, by the worker or by both, and each one is an environment key validated in `env.validation.ts` and listed in `.env.example` and `compose.yaml`.

**Facts verified (spike `bullmq_spike.js`, BullMQ 6.9.0 on Redis 7, 2026-12-21):** BullMQ worker defaults are `lockDuration` 30,000 ms, `stalledInterval` 30,000 ms, `maxStalledCount` 1, `concurrency` 1, lock renewed every 15,000 ms. A 7-second job with `lockDuration` 3,000 ms and a free event loop completed with no stalled event; a 6-second job that blocked the event loop with `lockDuration` 2,000 ms raised a stalled event and was never completed (lock lost). Adding a job whose `jobId` already exists while it is waiting leaves one job holding the first payload. The 10 GB limit is 10,000,000,000 bytes; at 64 MiB per part that is 150 parts, and at 16 MiB it would be 597 parts, both under the 10,000-part limit.

**Options:**

### Option A: Suggested values, every one overridable by environment
- Maximum size 10,000,000,000 bytes; part size 64 MiB (67,108,864 bytes); presigned part URL valid 15 minutes; stream URL valid 1 hour; download URL valid 15 minutes; a draft with no completed upload expires after 24 hours; reconciliation sweep every 5 minutes; 3 processing attempts with exponential backoff and a 30 s base delay; worker concurrency 1.
- **Pros:** Short-lived upload and download URLs limit the damage of a leaked link; 150 parts keep the number of presign calls low; a single concurrent job per worker bounds CPU and disk pressure, and more workers can be added later.
- **Cons:** A viewer who pauses a stream for more than an hour needs a new URL; concurrency 1 serializes processing per worker container.

### Option B: Smaller parts (16 MiB)
- Same as A but 16 MiB parts (597 parts at the limit).
- **Pros:** Less data re-sent when one part fails.
- **Cons:** About four times as many presign requests and PUTs per upload.

### Option C: Longer lifetimes
- Draft expiry 7 days and stream URL 6 hours, rest as A.
- **Pros:** Fewer renewals.
- **Cons:** Longer exposure of a leaked URL and longer-lived dangling multipart uploads in storage.

**Rules that follow from the values:**

- **Expired draft:** the sweep calls `AbortMultipartUpload` and moves the video to `error` with the reason `upload_expired` (user decision, 2026-12-21); the row is kept and no new status is introduced.
- **Stuck `processing`:** the sweep re-enqueues a video in `processing` whose job is not found in the queue in any state; no age threshold is used because a duplicate enqueue with the same `jobId` is a no-op while the job is waiting (measured), so racing the original enqueue is harmless. If the previous job is still retained (failed), the sweep removes it first (see the revision on TD-04).
- **Job retention (assistant proposal, not asked):** `removeOnComplete` true and `removeOnFail` bounded by a count; 1,000 is the initial value and is adjustable.
- **Blocking work:** the worker must not run CPU-bound code in the Node event loop; FFmpeg runs as a child process (TD-05), because the spike showed a blocked loop loses the job lock.

**Recommendation:** **Option A** — the values keep the 10 GB ceiling well inside the S3 limits, keep URL exposure short, and match what the spike measured for the worker; all of them are overridable, so tuning later is a configuration change.

**Decision:** A (suggested values, every one overridable by environment)

**Revisions:**
- 2026-12-22 — The stuck-`processing` rule is: the sweep re-enqueues a video in `processing` that has no job in the waiting, active or delayed states, and a retained completed or failed job with the same id is removed first (revision on TD-04). Rationale: the original wording ("job not found in the queue in any state") contradicted the next sentence, which removes a retained failed job (validation issue IC-5).
- 2026-12-22 — Rate limiting: the global limit of 10 requests per minute (`ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }])` in `nestjs-project/src/auth/auth.module.ts`, applied to every route by the global `ThrottlerGuard`) is skipped with `@SkipThrottle()` on the owner upload endpoints (part URL, upload status and complete), which still require the owner's JWT; the public stream and download endpoints get their own limit of 120 requests per minute per client IP, overridable by environment. Rationale: a 10 GB upload asks for 150 part URLs, which the global limit would stretch to about 15 minutes, and a player that renews its URL would be blocked (validation issue AMB-7).
- 2026-12-22 — Values (each one an environment key, see TD-10): `VIDEO_MAX_SIZE_BYTES` 10000000000; `VIDEO_PART_SIZE_BYTES` 67108864 (64 MiB, 150 parts at the limit); `VIDEO_PART_URL_TTL_SECONDS` 900; `VIDEO_STREAM_URL_TTL_SECONDS` 3600; `VIDEO_DOWNLOAD_URL_TTL_SECONDS` 900; `VIDEO_DRAFT_EXPIRY_HOURS` 24; `VIDEO_RECONCILE_INTERVAL_SECONDS` 300; `VIDEO_PROCESSING_ATTEMPTS` 3; `VIDEO_PROCESSING_BACKOFF_MS` 30000 (exponential, `2 ^ (attempts - 1) * delay`); `VIDEO_WORKER_CONCURRENCY` 1; and, for the 120 requests per minute per IP limit of the public endpoints, `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` 120 (a key added with this revision, not listed in TD-10). Job retention is `removeOnComplete: true` and `removeOnFail: { count: 1000 }`. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-10: Bucket and CORS Bootstrap, and the Canonical Storage/Queue Environment Keys

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Serviço de processamento em segundo plano (filas); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** TD-03 says bucket creation and CORS "belong to environment bootstrap" without saying how (validation issue MD-2). The mechanism fixes which files change and which environment keys exist, and the key set is a cross-component contract (Joi schema + `compose.yaml` + `.env.example`).

**Facts verified (spike `bucket_bootstrap.sh`, `pgsty/silo:RELEASE.2026-12-16T00-00-00Z`, 2026-12-21):** the image includes the `mcli` client with `alias`, `mb`, `cors set/get/remove` and `ready`; a sequence of `mcli alias set`, `mcli mb --ignore-existing`, `mcli cors set <alias>/<bucket> -` (XML on stdin) and `mcli cors get` ran twice with exit code 0 and returned the configured rule. The default image tag has `sh` (the script ran through `sh -c`); a `-distroless` variant is also published, was not tested, and is not expected to have a shell, so the default tag is the one to use. The CORS default differs between storage servers (TD-01), so the rule is always set explicitly. The upstream MinIO documentation lists `PutBucketCors` / `DeleteBucketCors` as unsupported and says CORS is enabled by default on all buckets for all HTTP verbs (https://minio.community/community/minio-object-store/reference/s3-api-compatibility.html, read 2026-12-22); the `silo` fork accepted and applied a bucket CORS rule in the spike, so this bootstrap relies on behavior of the fork that upstream MinIO does not document.

**Options:**

### Option A: One-shot `storage-init` service in `compose.yaml`
- A Compose service built from the same storage image runs the `mcli` sequence and exits; the API and the worker declare `depends_on: storage-init: condition: service_completed_successfully`. The CORS allowed origin comes from an environment variable.
- **Pros:** Bucket and CORS creation stay out of the application code; the bootstrap is idempotent and visible in the Compose graph; it works the same in tests and dev.
- **Cons:** One more Compose service; a production S3 deployment would create the bucket and CORS with its own tooling instead.

### Option B: Application code creates the bucket and CORS at startup
- The API and the worker call `CreateBucket` / `PutBucketCors` through the AWS SDK on boot.
- **Pros:** No extra service.
- **Cons:** Every start touches storage, the application credentials need bucket-administration rights, and API and worker race on the same call.

**Canonical environment keys (the cross-component contract; Compose service names are fixed by the plan):**

| Key | Meaning |
|---|---|
| `STORAGE_ENDPOINT` | Storage URL as seen from inside Compose (server-side calls) |
| `STORAGE_PUBLIC_ENDPOINT` | Storage URL as seen by the browser (signing of presigned URLs) |
| `STORAGE_REGION` | S3 region string (`us-east-1`) |
| `STORAGE_BUCKET` | Bucket name (`videos`) |
| `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` | Storage credentials (in local development, the root credentials of the storage server) |
| `STORAGE_CORS_ORIGIN` | Browser origin allowed by the bucket CORS rule |
| `REDIS_HOST`, `REDIS_PORT` | Queue connection (service name as host, never `localhost`) |
| `VIDEO_MAX_SIZE_BYTES`, `VIDEO_PART_SIZE_BYTES`, `VIDEO_PART_URL_TTL_SECONDS`, `VIDEO_STREAM_URL_TTL_SECONDS`, `VIDEO_DOWNLOAD_URL_TTL_SECONDS`, `VIDEO_DRAFT_EXPIRY_HOURS`, `VIDEO_RECONCILE_INTERVAL_SECONDS`, `VIDEO_PROCESSING_ATTEMPTS`, `VIDEO_PROCESSING_BACKOFF_MS`, `VIDEO_WORKER_CONCURRENCY` | Policy values of TD-09 |

**Recommendation:** **Option A** — it keeps bucket and CORS creation out of the application code, it was verified to be idempotent, and it makes the bucket and CORS part of the same Compose graph the tests use. The Redis service sets `maxmemory-policy noeviction` and AOF persistence, as the BullMQ production guide requires (https://docs.bullmq.io/guide/going-to-production).

**Decision:** A (one-shot `storage-init` service in `compose.yaml`)

**Revisions:**
- 2026-12-22 — In local development the application uses the storage server's root credentials (one pair in `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY`); the earlier claim that the application never has administration rights was removed from the text of this TD. The benefit of the `storage-init` service is an idempotent bootstrap visible in the Compose graph, not privilege reduction; production uses its own IAM credentials, and a restricted storage user created by `storage-init` was not tried in this research. Rationale: user decision (IC-4).
- 2026-12-22 — Canonical environment keys (the Joi schema, `compose.yaml` and `.env.example` must carry the same set): `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION` (`us-east-1`), `STORAGE_BUCKET` (`videos`), `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_CORS_ORIGIN`, `REDIS_HOST`, `REDIS_PORT`, `VIDEO_MAX_SIZE_BYTES`, `VIDEO_PART_SIZE_BYTES`, `VIDEO_PART_URL_TTL_SECONDS`, `VIDEO_STREAM_URL_TTL_SECONDS`, `VIDEO_DOWNLOAD_URL_TTL_SECONDS`, `VIDEO_DRAFT_EXPIRY_HOURS`, `VIDEO_RECONCILE_INTERVAL_SECONDS`, `VIDEO_PROCESSING_ATTEMPTS`, `VIDEO_PROCESSING_BACKOFF_MS`, `VIDEO_WORKER_CONCURRENCY`, plus `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` (added by the TD-09 revision). The `storage-init` service runs `mcli alias set`, `mcli mb --ignore-existing`, `mcli cors set <alias>/<bucket> -` and `mcli cors get`, uses the default (non-distroless) image tag because the script needs `sh`, and API and worker declare `depends_on` it with `condition: service_completed_successfully`. Shell scripts mounted into containers need LF line endings (`.gitattributes`). Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## TD-11: Test Strategy for Queue, Worker, Storage and FFmpeg

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo; Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** `## Testing Requirements` has no artifact type for queue processors, workers or FFmpeg, and `nestjs-project/Dockerfile.dev` installs only `procps` and `curl`, so a processor test that runs `ffprobe` cannot run where `npm test` runs today (validation issue MD-3). The challenge requires that queue, worker and storage be exercised by the tests against the real Compose infrastructure, not simulated.

**Facts verified:** the current API dev image is 386 MB; the spike image `node:25.6.0-slim` plus the Debian `ffmpeg` package was 976 MB (FFmpeg 5.1.9), so FFmpeg adds roughly 590 MB (indicative, two different builds on this machine). The spike generated MP4 and MOV test files of a few seconds with FFmpeg's `lavfi` sources (`format_probe.sh`), so fixtures do not need committed binaries.

**Options:**

### Option A: FFmpeg in the dev image; API, worker and tests share it; fixtures generated at test setup
- `Dockerfile.dev` installs `ffmpeg`; the API container, the worker container and `npm test` all run on that image. Redis and the storage server are real Compose services. Fixture videos (MP4, MOV, and an invalid file) are generated with FFmpeg in the test setup.
- **Pros:** One environment for everything; the processor is tested with the real `ffprobe`, Redis and storage, as the challenge requires; no binaries in git.
- **Cons:** A larger dev image; every container pays for FFmpeg even if it never uses it.

### Option B: Separate worker image; worker tests run in their own container
- The API image stays small; a second image with FFmpeg runs the worker and its tests.
- **Pros:** Smaller API image.
- **Cons:** Two test commands and two environments, and the Phase 02 convention of one `docker compose exec nestjs-api npm test` is lost.

**Layers per artifact (from `testing-guide-nestjs-project`, applied to the new artifacts):** entity `Video` — integration; storage service — integration against the real storage; queue producer and processor — integration with real Redis, real storage and real `ffprobe`; services with branching (status machine) — unit for the branches plus integration for the database contract; controllers and DTOs — e2e only; module — compilation unit test.

**Recommendation:** **Option A** — it is the only option that keeps a single test entry point while using the real infrastructure; the image size cost is accepted.

**Decision:** A (FFmpeg in the dev image, shared by API, worker and tests; fixtures generated at setup)

**Revisions:**
- 2026-12-22 — Layers per artifact: entity `Video` integration; `StorageService` integration against the real storage server; queue producer and processor integration with real Redis, real storage and real `ffprobe`; services with branching (the status machine) unit for the branches plus integration for the database contract; controllers and DTOs e2e only; module compilation unit test. Fixtures are generated with FFmpeg's `lavfi` sources at test setup: a valid MP4, a valid MOV, and a file that is not a video. Tests run in the `nestjs-api` container with `npm test` and `npm run test:e2e`. Rationale: the specifics below were already decided in the options and notes of this document, which `plan-build` does not read; only the Recommendation and the Revisions reach the plan.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Object storage server for local Docker | **A (`pgsty/silo` pinned tag)** — S3 interface, swap to RustFS is config-only | **A (`pgsty/silo`, pinned release tag)** |
| TD-02 | Cross-layer | Large-file upload protocol | **A (S3 multipart, presigned parts, API-driven handshake with resume)** | **A (S3 multipart with presigned part URLs, API-driven handshake with resume)** |
| TD-03 | Cross-layer | Storage access, layout, public vs presigned reads | **A (private bucket, internal + public endpoints, all presigned)** | **A (private bucket, internal + public endpoints, all reads and writes presigned)** |
| TD-04 | Backend | Processing queue technology | **A (BullMQ + Redis)**; pg-boss is the alternative if fewer containers matter more | **A (BullMQ + Redis)** |
| TD-05 | Backend | Worker runtime and FFmpeg usage | **A (second Nest entrypoint, spawned `ffmpeg`/`ffprobe`, read via presigned URL)** | **A (second Nest entrypoint, spawned `ffmpeg`/`ffprobe`, source read via presigned URL)** |
| TD-06 | Backend | Status lifecycle, completion and failure handling | **A (explicit state machine, guarded transitions, idempotent enqueue, reconciliation)** | **A (explicit status machine, guarded transitions, idempotent enqueue, reconciliation)** |
| TD-07 | Cross-layer | Unique video URL identifier | **A (short random `public_id`, unique index, retry on conflict)** | **A (short random `public_id`, unique index, retry on conflict)** |
| TD-08 | Cross-layer | Streaming and download delivery | **A (presigned GET URL returned as JSON; download via content-disposition)** | **A (presigned GET URL returned as JSON; download via content-disposition)** |
| TD-09 | Backend | Operational policy values | **A (suggested values, all overridable)** | **A (suggested values, every one overridable by environment)** |
| TD-10 | Backend | Bucket/CORS bootstrap and canonical env keys | **A (one-shot `storage-init` Compose service)** | **A (one-shot `storage-init` service in `compose.yaml`)** |
| TD-11 | Backend | Test strategy for queue, worker, storage, FFmpeg | **A (FFmpeg in the shared dev image, fixtures generated)** | **A (FFmpeg in the dev image, shared by API, worker and tests)** |

---

## Notes for downstream pipeline

- **Dependencies between TDs:** TD-02 depends on TD-01 (the verified CORS and completion behavior is per server) and on TD-03 (public endpoint and CORS); TD-06 depends on TD-02 and TD-04; TD-05 depends on TD-03 (presigned read by the worker) and TD-04; TD-09 sets the values read by TD-02, TD-04, TD-06 and TD-08; TD-10 defines the environment keys of TD-01, TD-03, TD-04 and TD-09; TD-11 shares the image of TD-05.
- **Resolved with the user on 2026-12-21 and 2026-12-22 (no longer open):** accepted formats (MOV and MP4, container check only), the 10 GB unit (10,000,000,000 bytes), who may upload (any authenticated user, to their own channel), policy values (TD-09), bucket and CORS bootstrap and the environment keys (TD-10), the test strategy (TD-11), and the validation issues IC-1 to IC-4 and AMB-1 to AMB-4 as revisions on TD-02, TD-04, TD-05, TD-06, TD-08 and TD-10. Revisions are the only part of a decision that `plan-build` receives besides its Recommendation, so anything decided here must be recorded as one.
- **Still open:**
  1. **Accepted `major_brand` set:** it must come from real MOV and MP4 files written by cameras and phones; only FFmpeg-generated files were measured (TD-05).
  2. **Large-file validation:** the FFmpeg read behavior was measured on a 120 MB file; a multi-gigabyte upload test belongs in the implementation plan, not in this research.
  3. **`@nestjs/bullmq` 12.x and ESM-only packages** were not exercised with Jest in this CommonJS backend; the plan pins `@nestjs/bullmq` 11.0.5.
- **Not decided here (out of the plan's capability list):** transcoding, adaptive streaming (HLS/DASH), multiple renditions, video visibility and editing (Phase 04), view counts and the player (Phase 05).
- **Docs to update at implementation time:** the root `CLAUDE.md` still lists the Message Queue as "TBD" and `docs/diagrams/software-arch.mermaid` shows it as `TBD`; both must be updated once TD-04 is decided.
