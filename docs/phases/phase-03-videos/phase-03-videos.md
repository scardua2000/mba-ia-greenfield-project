---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-22T11:48:11-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-22T11:48:11-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-22T11:48:11-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-21T14:01:08-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver direct-to-storage upload of videos up to 10 GB with automatic draft pre-registration, background processing through a queue and a separate FFmpeg worker (duration, metadata and thumbnail), a unique short URL identifier per video, and streaming and download through short-lived presigned URLs, with storage, queue and worker running as real services in Docker Compose.

---

## Step Implementations

### SI-03.1 — Install a Pinned FFmpeg in the Dev Image and Normalize Line Endings

**Description:** Give the shared dev image the `ffmpeg` and `ffprobe` binaries that the worker and the media tests need, and make Git keep shell scripts with LF line endings so that a script mounted into a Linux container does not break on a Windows checkout.

**Technical actions:**

1. Edit `nestjs-project/Dockerfile.dev` — extend the existing `apt install` line with `ffmpeg=7:5.1.9-0+deb12u1`, the Debian 12 package version available in the `node:25.6.0-slim` image (verified with `apt-cache policy ffmpeg`; FFmpeg 5.1.9 is the version the research measured). A Debian security update replaces this revision and then breaks the build, so bump the pin deliberately (per `phase-03-videos/TD-05`, `phase-03-videos/TD-11`)
2. Create `.gitattributes` at the repository root with `*.sh text eol=lf`, so shell scripts keep LF even with `core.autocrlf=true` (per `phase-03-videos/TD-10`)
3. Rebuild the image (`docker compose build nestjs-api`) and confirm both binaries run inside the container; Compose commands run in the developer's terminal

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose exec nestjs-api ffmpeg -version` prints a first line containing `5.1.9`
- `docker compose exec nestjs-api ffprobe -version` exits with code 0
- `git ls-files --eol` for a committed `.sh` file shows `attr/text eol=lf` and a working-tree line ending of `w/lf`
- `npm test` still passes inside `nestjs-api` after the image change (the existing suite is unaffected)

---

### SI-03.2 — Add Redis, the Storage Server and the Bucket Bootstrap to Docker Compose

**Description:** Bring the real queue backend and the real object storage into the Compose stack, and create the bucket and its CORS rule with an idempotent one-shot service, so that queue, storage and bootstrap exist as services before any application code uses them. The `video-worker` service is added later, in SI-03.12, because it needs the worker entrypoint that does not exist yet.

**Technical actions:**

1. Edit `nestjs-project/compose.yaml` — add the `redis` service: image `redis:7-alpine`, command `redis-server --maxmemory-policy noeviction --appendonly yes`, a named volume `redis-data` on `/data`, a `redis-cli ping` healthcheck and no published port (per `phase-03-videos/TD-04`, `phase-03-videos/TD-10`)
2. Edit `nestjs-project/compose.yaml` — add the `storage` service: image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (never `latest`), command `server /data`, environment `MINIO_ROOT_USER: ${STORAGE_ACCESS_KEY}` and `MINIO_ROOT_PASSWORD: ${STORAGE_SECRET_KEY}`, published port `9000:9000` (the browser reaches storage through it), a named volume `storage-data` on `/data`, and a healthcheck `curl -f http://localhost:9000/minio/health/live` (the path answered 200 on this image and `curl` exists in it) (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`)
3. Create `nestjs-project/docker/storage-init.sh` with LF endings — run `mcli alias set local "$STORAGE_ENDPOINT" "$STORAGE_ACCESS_KEY" "$STORAGE_SECRET_KEY"`, `mcli mb --ignore-existing local/"$STORAGE_BUCKET"`, `mcli cors set local/"$STORAGE_BUCKET" -` with an XML rule that allows the origin `$STORAGE_CORS_ORIGIN`, the methods `PUT`, `GET`, `HEAD`, all headers, and exposes `ETag`, then `mcli cors get local/"$STORAGE_BUCKET"`; the script exits non-zero on any failure (`set -e`). Based on the sequence verified in the research (`docs/decisions/evidence/phase-03-videos/bucket_bootstrap.sh`), which ran twice with exit code 0 inside the storage container (per `phase-03-videos/TD-10`)
4. Edit `nestjs-project/compose.yaml` — add the `storage-init` service: the same image as `storage` (the default tag, not a `-distroless` one, because the script needs `sh`), `entrypoint: ["sh", "/storage-init.sh"]`, the script mounted read-only, the five `STORAGE_*` variables passed through, `restart: "no"`, and `depends_on: storage: condition: service_healthy`. Add to `nestjs-api` a `depends_on` on `redis` (`service_healthy`) and on `storage-init` (`service_completed_successfully`), and the top-level `volumes` for `redis-data` and `storage-data`. Running the script from a separate container (alias pointing to `http://storage:9000`) instead of inside the storage container was not tried in the research and is verified by this SI
5. Edit `nestjs-project/.env.example` — add the keys that Compose substitutes: `STORAGE_ENDPOINT` (`http://storage:9000`), `STORAGE_ACCESS_KEY` and `STORAGE_SECRET_KEY` (`streamtube`, the root credentials of the local storage server; the secret has more than 8 characters), `STORAGE_BUCKET` (`videos`), and `STORAGE_CORS_ORIGIN` (`http://localhost:3001`, the published port of `next-frontend/compose.yaml`). SI-03.3 adds the remaining keys and the validation schema (per `phase-03-videos/TD-10`)

**Tests:** _(empty — Infra)_

**Dependencies:** SI-03.1 — the image rebuilt there is the one `nestjs-api` runs when this stack starts, and `.gitattributes` keeps `storage-init.sh` with LF endings

**Acceptance criteria:**

- `docker compose up -d` starts `redis`, `storage`, `storage-init`, `db`, `mailpit` and `nestjs-api`; `docker compose ps -a` shows `redis` and `storage` as healthy and `storage-init` exited with code 0
- `docker compose exec redis redis-cli config get maxmemory-policy` returns `noeviction` and `config get appendonly` returns `yes`
- `curl -s -o /dev/null -w "%{http_code}" http://localhost:9000/minio/health/live` run on the host returns `200`
- `docker compose exec storage sh -c 'mcli alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" && mcli ls local && mcli cors get local/videos'` lists the bucket named in `STORAGE_BUCKET` and shows the rule with the origin from `STORAGE_CORS_ORIGIN`, the methods `PUT`, `GET`, `HEAD` and `ExposeHeader` `ETag` (the `mcli` inside the `storage` container has no alias configured, so the check sets one first; the `storage-init` log shows the same rule)
- Running `docker compose run --rm storage-init` a second time exits with code 0 and leaves the same bucket and CORS rule
- `docker compose up -d` after deleting `redis-data` and `storage-data` (`docker compose down -v`) recreates the bucket and CORS rule without manual steps

---

### SI-03.3 — Pin the New Dependencies and Add the Storage, Queue and Video Configuration

**Description:** Install the exact library versions the research validated and add the environment keys, the Joi validation and the three config namespaces (`storage`, `queue`, `videos`) that every later SI reads, following the `registerAs` pattern of Phase 01.

**Technical actions:**

1. Install the five libraries with exact versions inside `nestjs-api` (`npm install --save-exact`): `@aws-sdk/client-s3@3.1195.0`, `@aws-sdk/s3-request-presigner@3.1195.0`, `bullmq@6.9.0`, `@nestjs/bullmq@11.0.5` (the CommonJS release; 12.x is ESM-only and was not exercised with this backend) and `ioredis@6.2.0` (an optional peer of `bullmq`, so it must be installed explicitly) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-04`). If `npm` fails with `ENOTEMPTY` on the bind mount, clear `node_modules` and rerun with `--maxsockets=2`
2. Create `src/config/storage.config.ts` (`registerAs('storage', …)`: `endpoint`, `publicEndpoint`, `region`, `bucket`, `accessKey`, `secretKey`), `src/config/queue.config.ts` (`registerAs('queue', …)`: `host`, `port`) and `src/config/videos.config.ts` (`registerAs('videos', …)`: `maxSizeBytes`, `partSizeBytes`, `partUrlTtlSeconds`, `streamUrlTtlSeconds`, `downloadUrlTtlSeconds`, `draftExpiryHours`, `reconcileIntervalSeconds`, `processingAttempts`, `processingBackoffMs`, `workerConcurrency`, `publicRateLimitPerMinute`), each value read from the environment key of the same name with the default of the table below and converted with `parseInt` where numeric, like `database.config.ts` (per `phase-03-videos/TD-10`)
3. Edit `src/config/env.validation.ts` — add every key of the table below to the Joi schema; `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT` (URIs), `STORAGE_ACCESS_KEY` and `STORAGE_SECRET_KEY` are required, `VIDEO_PART_SIZE_BYTES` has a minimum of 5,242,880 (the S3 minimum part size), and all other keys carry the default shown (per `phase-03-videos/TD-09`, `phase-03-videos/TD-10`)
4. Edit `nestjs-project/.env.example` — add the keys not yet present (SI-03.2 added the five Compose keys) with the values of the table, so that the file lists the complete canonical set
5. Edit `src/app.module.ts` — add `storageConfig`, `queueConfig` and `videosConfig` to the `load` array of `ConfigModule.forRoot`

Canonical keys and defaults *(per phase-03-videos/TD-09, TD-10)*:

| Key | Default / example | Notes |
|-----|-------------------|-------|
| STORAGE_ENDPOINT | `http://storage:9000` | Required; server-side calls, the Compose service name |
| STORAGE_PUBLIC_ENDPOINT | `http://localhost:9000` | Required; used only to presign URLs the browser will call |
| STORAGE_REGION | `us-east-1` | |
| STORAGE_BUCKET | `videos` | |
| STORAGE_ACCESS_KEY, STORAGE_SECRET_KEY | `streamtube` | Required; root credentials of the local storage server |
| STORAGE_CORS_ORIGIN | `http://localhost:3001` | Read by `storage-init`; kept in the schema as part of the canonical set |
| REDIS_HOST, REDIS_PORT | `redis`, `6379` (example); schema default `localhost`, `6379` | Same pattern as `DB_HOST` |
| VIDEO_MAX_SIZE_BYTES | `10000000000` | 10 GB |
| VIDEO_PART_SIZE_BYTES | `67108864` | 64 MiB; at least 5,242,880 |
| VIDEO_PART_URL_TTL_SECONDS | `900` | |
| VIDEO_STREAM_URL_TTL_SECONDS | `3600` | Also the lifetime of `thumbnailUrl` |
| VIDEO_DOWNLOAD_URL_TTL_SECONDS | `900` | |
| VIDEO_DRAFT_EXPIRY_HOURS | `24` | |
| VIDEO_RECONCILE_INTERVAL_SECONDS | `300` | |
| VIDEO_PROCESSING_ATTEMPTS | `3` | |
| VIDEO_PROCESSING_BACKOFF_MS | `30000` | Exponential base delay |
| VIDEO_WORKER_CONCURRENCY | `1` | |
| VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE | `120` | Per client IP, public endpoints only |

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Joi schema (new keys) | Integration: missing required keys fail the boot validation with every missing key listed, defaults are applied, a part size below 5,242,880 is rejected | `src/config/env.validation.integration-spec.ts` (extended) |
| `videosConfig`, `storageConfig`, `queueConfig` | Unit: defaults are numbers, environment overrides are parsed | `src/config/videos.config.spec.ts` |

**Dependencies:** SI-03.2 — the storage and Redis services and the Compose keys exist before the application reads them

**Acceptance criteria:**

- `npm ls bullmq @nestjs/bullmq ioredis @aws-sdk/client-s3 @aws-sdk/s3-request-presigner` lists exactly `6.9.0`, `11.0.5`, `6.2.0`, `3.1195.0` and `3.1195.0`, and `package.json` holds the same exact versions
- Starting the application without `STORAGE_ACCESS_KEY` fails the configuration validation and the error names `STORAGE_ACCESS_KEY`
- Starting with `VIDEO_PART_SIZE_BYTES=1000` fails the configuration validation
- With only the required keys set, `videosConfig()` returns `maxSizeBytes` `10000000000`, `partSizeBytes` `67108864` and `workerConcurrency` `1`, all as numbers
- `.env.example` contains every key of the table, and copying it to `.env` lets `docker compose up -d` and `npm test` run unchanged
- `npm test` and `npx tsc --noEmit` pass

---

### SI-03.4 — Video Entity, Migration and Module Skeleton

**Description:** Create the `Video` entity with the Data Model of this phase, generate the `CreateVideos` migration with the TypeORM CLI, keep the shared test cleanup working with the new foreign key, and register an empty `VideosModule` so that later SIs add providers to it.

**Technical actions:**

1. Create `src/videos/entities/video.entity.ts` — `@Entity('videos')` with the exported enum `VideoStatus` (`draft`, `processing`, `ready`, `error`) and the columns of `### Data Model → Video` with their exact names and types (`public_id` unique `varchar(11)`, `status` enum default `draft`, `declared_size_bytes` `bigint`, `duration_seconds` `double precision`, `metadata` `jsonb`, and the timestamp columns `created_at` (`@CreateDateColumn`) and `updated_at` (`@UpdateDateColumn`)), a `@ManyToOne(() => Channel, (channel) => channel.videos)` with `@JoinColumn({ name: 'channel_id' })`, and `@Index(['status', 'created_at'])`. Create `src/videos/entities/bigint-number.transformer.ts` and apply it to `declared_size_bytes`, because the driver returns `bigint` as a string (per `phase-03-videos/TD-06`, `phase-03-videos/TD-07`)
2. Edit `src/channels/entities/channel.entity.ts` — add the inverse side `@OneToMany(() => Video, (video) => video.channel) videos: Video[]`, as `.claude/rules/nestjs-entities.md` requires both sides of a relationship; it changes no column
3. Generate the migration with `npm run migration:generate -- src/database/migrations/CreateVideos` against a database that is already migrated, review the generated SQL (enum `videos_status_enum`, table, unique index on `public_id`, index on `(status, created_at)`, foreign key to `channels`) and do not edit it by hand. Extend `src/database/migrations.integration-spec.ts`: import `CreateVideos…`, add `videos` to `MANAGED_TABLES`, drop `videos_status_enum` before the run, expect three migrations, and keep the `afterAll` that re-applies them
4. Edit `src/test/create-test-data-source.ts` — make `cleanAllTables` delete from `videos` before `channels`, so no suite fails on the foreign key once a video exists
5. Create `src/videos/videos.module.ts` — `VideosModule` with `imports: [TypeOrmModule.forFeature([Video])]` and `exports: [TypeOrmModule]` (per `.claude/rules/nestjs-modules.md`), and add `VideosModule` to the `imports` of `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `public_id`, `status` default `draft`, an invalid status is rejected, `declared_size_bytes` of `10000000000` round-trips as a number, nullable columns, foreign key to `channels` | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: the three migrations apply, `videos` and `videos_status_enum` exist, the revert removes them | `src/database/migrations.integration-spec.ts` (extended) |
| `VideosModule` | Unit: module compiles | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.3 — the configuration namespaces and the validated environment exist before the module is registered

**Acceptance criteria:**

- `npm run migration:run` creates `videos` with every column of the Data Model, the unique index on `public_id`, the index on `(status, created_at)` and the foreign key to `channels`
- Inserting two videos with the same `public_id` fails with a unique constraint violation
- A new video has `status` `draft`, and inserting any other status value fails in the database
- Inserting a video with an unknown `channel_id` fails with a foreign key violation
- `declared_size_bytes` of `10000000000` is read back as the number `10000000000`
- `npm run migration:revert` drops `videos` and `videos_status_enum`, and `npm run migration:run` creates them again
- `npm run migration:generate` run right after the migration produces no new schema change
- `npm test` passes, including the suites that call `cleanAllTables` after a video was created

---

### SI-03.5 — Storage Module with Multipart, Presigning and Object Access

**Description:** Wrap the S3 API behind a `StorageService` with two clients, one for server-side calls and one that presigns the URLs the browser will call, so that no other module touches the AWS SDK directly.

**Technical actions:**

1. Create `src/storage/storage.service.ts` — `StorageService` injecting `storageConfig.KEY`; build two `S3Client` instances with `forcePathStyle: true`, region and credentials from the configuration: one on `endpoint` (server-side calls) and one on `publicEndpoint` (presigning for the browser), as in `library-refs.md → @aws-sdk/client-s3` (per `phase-03-videos/TD-03`)
2. In `StorageService`, implement the multipart operations on the internal client: `createMultipartUpload(key, contentType)` returning the `UploadId`, `listParts(key, uploadId)` that follows `IsTruncated` / `NextPartNumberMarker` until every part is read and returns `{ partNumber, sizeBytes, eTag }[]`, `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)` and `getObjectSize(key)` (a `HeadObject` that returns `null` when the object does not exist) (per `phase-03-videos/TD-02`)
3. In `StorageService`, implement presigning with `getSignedUrl`: `presignUploadPart(key, uploadId, partNumber, ttlSeconds)` and `presignGet(key, ttlSeconds, options?)` on the **public** client, each returning `{ url, expiresAt }`, where `options` carries `downloadFileName` (sets `ResponseContentDisposition` to `attachment; filename="…"` and `ResponseContentType`) and the file name is cleaned of `"`, `\`, CR, LF and control characters; and `presignGetInternal(key, ttlSeconds)` on the **internal** client for the worker, because the worker runs inside Compose where the public endpoint (`localhost:9000`) is not reachable and the signature binds the host (plan-level detail that TD-05 and TD-03 imply but do not state) (per `phase-03-videos/TD-03`, `phase-03-videos/TD-05`, `phase-03-videos/TD-08`)
4. In `StorageService`, implement `putObject(key, body, contentType)` on the internal client for the thumbnail. Create `src/storage/storage-keys.util.ts` with `sourceKey(publicId, contentType)` returning `videos/{publicId}/source.mp4` or `.mov` and `thumbnailKey(publicId)` returning `videos/{publicId}/thumb.jpg` (per `phase-03-videos/TD-03`)
5. Create `src/storage/storage.module.ts` — provide and export `StorageService`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration against the real storage server: a two-part multipart round trip (create, upload parts through the presigned URL, `listParts`, complete, `getObjectSize`), `abortMultipartUpload`, a ranged GET of a presigned URL, the download disposition, `putObject`, the signature rejecting another host | `src/storage/storage.service.integration-spec.ts` |
| `sourceKey`, `thumbnailKey` | Unit: key shapes for both content types | `src/storage/storage-keys.util.spec.ts` |
| `StorageModule` | Unit: module compiles | `src/storage/storage.module.spec.ts` |

Inside the container the public endpoint (`localhost:9000`) is not reachable, so the integration test sends the part and ranged requests with `node:http` to `storage:9000` while setting the `Host` header to the signed host, exactly as the research spike did (`docs/decisions/evidence/phase-03-videos/aws_sdk_v3_spike.js`).

**Dependencies:** SI-03.3 — the storage configuration namespace and the SDK packages exist; SI-03.2 provides the running storage and bucket the integration test uses

**Acceptance criteria:**

- A two-part upload (the first part 5 MiB, the last smaller) completes and `getObjectSize` returns the sum of both sizes
- `listParts` after uploading both parts returns both with their sizes and `eTag`, and `abortMultipartUpload` makes the upload disappear from `ListMultipartUploads` (queried with the exact object key as `Prefix`, which the MinIO-based server requires: https://minio.community/community/minio-object-store/reference/s3-api-compatibility.html)
- `presignUploadPart` returns a URL whose host equals `STORAGE_PUBLIC_ENDPOINT` and whose `expiresAt` is `ttlSeconds` after the call
- A request to a URL from `presignGet` with `Range: bytes=0-9` returns `206` with a `Content-Range` header
- A URL from `presignGet` with `downloadFileName` returns `Content-Disposition` starting with `attachment`, and a name containing `"` or a line break does not appear unescaped in the header
- The same presigned URL sent with a different `Host` returns `403`
- `getObjectSize` returns `null` for a key that does not exist
- `putObject` stores a thumbnail that `getObjectSize` then finds
- `sourceKey('abc', 'video/quicktime')` is `videos/abc/source.mov` and `thumbnailKey('abc')` is `videos/abc/thumb.jpg`

---

### SI-03.6 — Domain Exceptions, Public Identifier and Draft Creation

**Description:** Add the video domain errors of the Error Catalog, the generator of the short public identifier, the channel lookup by user, and the service method that validates an upload request and persists the `draft` row, so the upload endpoints built next stay thin.

**Technical actions:**

1. Edit `src/common/exceptions/domain.exception.ts` — add eight `DomainException` subclasses with the `errorCode`, HTTP status and a fixed message as in `### Error Catalog`: `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `ChannelNotFoundException` (`CHANNEL_NOT_FOUND`, 404), `VideoTooLargeException` (`VIDEO_TOO_LARGE`, 413), `UnsupportedVideoFormatException` (`UNSUPPORTED_VIDEO_FORMAT`, 415), `VideoUploadNotActiveException` (`VIDEO_UPLOAD_NOT_ACTIVE`, 409), `InvalidPartNumberException` (`INVALID_PART_NUMBER`, 400), `InvalidUploadPartsException` (`INVALID_UPLOAD_PARTS`, 400) and `UploadSizeMismatchException` (`UPLOAD_SIZE_MISMATCH`, 422); the existing `DomainExceptionFilter` already maps them (per `phase-02-auth/TD-07`)
2. Create `src/videos/public-id.util.ts` — `generatePublicId()` returns 11 characters from the 64-symbol URL-safe alphabet (`A-Z`, `a-z`, `0-9`, `-`, `_`), taking 6 bits per character from `crypto.randomBytes` so every symbol is equally likely (per `phase-03-videos/TD-07`)
3. Edit `src/channels/channels.service.ts` — add `findByUserId(userId: string): Promise<Channel | null>` using `this.dataSource.getRepository(Channel)`, which leaves the constructor and the existing unit tests untouched
4. Create `src/videos/videos.service.ts` — `VideosService` injecting `Repository<Video>`, `ChannelsService` and `videosConfig.KEY`. Implement `resolveChannel(userId)` (throws `ChannelNotFoundException`), `getOwnedVideoOrFail(publicId, userId)` (throws `VideoNotFoundException` for an unknown id and for a video of another channel), and `createDraft(userId, { fileName, sizeBytes, contentType })`: reject a size above `maxSizeBytes` with `VideoTooLargeException` and a content type other than `video/mp4` or `video/quicktime` with `UnsupportedVideoFormatException`; then insert the row with `status` `draft`, `title` equal to the file name without its extension (at most 255 characters), `original_filename`, `declared_size_bytes`, `content_type` and `storage_key` from `sourceKey`, retrying with a new `public_id` when the insert violates the unique index on `public_id` (`QueryFailedError` with code `23505`, the pattern of `channels.service.ts`) up to five times, then throwing a plain `Error` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-07`)
5. Edit `src/videos/videos.module.ts` — import `ChannelsModule` and `StorageModule`, add `VideosService` to `providers`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: length, alphabet, no duplicate in 10,000 values | `src/videos/public-id.util.spec.ts` |
| `VideosService` (branches) | Unit: size and format rejections, retry on a `public_id` collision, exhaustion of the retries (mock repository) | `src/videos/videos.service.spec.ts` |
| `VideosService` (database contract) | Integration: persisted columns and defaults, title and storage key per content type, ownership lookup returns 404 for another channel | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: finds the channel of a user and returns `null` for an unknown user | `src/channels/channels.service.integration-spec.ts` |

**Dependencies:** SI-03.4 — the entity, the migration and the module exist; SI-03.5 — `sourceKey` is used to build `storage_key`

**Acceptance criteria:**

- `generatePublicId()` returns a string of 11 characters, every one inside the alphabet, and 10,000 consecutive calls produce no duplicate
- `createDraft` with a size above `VIDEO_MAX_SIZE_BYTES` throws `VIDEO_TOO_LARGE` (413) and with the content type `video/avi` throws `UNSUPPORTED_VIDEO_FORMAT` (415), without inserting a row
- `createDraft` for `holiday.2026.mp4` with `video/mp4` stores `status` `draft`, `title` `holiday.2026`, `original_filename` `holiday.2026.mp4`, the declared size and `storage_key` `videos/{publicId}/source.mp4`; for `video/quicktime` the key ends in `.mov`
- When the first generated `public_id` already exists, `createDraft` retries and succeeds with a different one; after five collisions it throws a plain `Error`, not a domain exception
- `getOwnedVideoOrFail` returns the video to its owner and throws `VIDEO_NOT_FOUND` for a video of another channel and for an unknown `publicId`
- `resolveChannel` throws `CHANNEL_NOT_FOUND` for a user with no channel
- `findByUserId` returns the channel of an existing user and `null` otherwise, and the existing `channels.service.spec.ts` still passes

---

### SI-03.7 — Endpoint POST /videos

**Description:** Start an upload: validate the request, create the `draft` video, open the S3 multipart upload, persist its `UploadId` and return the handshake the client needs to send the parts.

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-start-upload.plan.md`
**Authorization:** Authenticated — any user with a valid access token; the video is created in the channel of that user

**Technical actions:**

1. Create `src/videos/dto/create-video.dto.ts` — `CreateVideoDto` with `fileName` (`@IsString() @MinLength(1) @MaxLength(255)`), `sizeBytes` (`@IsInt() @Min(1)`) and `contentType` (`@IsString()`); the size ceiling and the allowed content types are domain rules checked by the service, not by the DTO (per `### API Contracts → POST /videos`)
2. Edit `src/videos/videos.service.ts` — add `startUpload(userId, dto)`: call `createDraft` (SI-03.6), then `storage.createMultipartUpload(video.storage_key, video.content_type)`, save the returned `UploadId` in `upload_id`, and return `{ publicId, title, status, uploadId, partSizeBytes, totalParts }` with `partSizeBytes` from `videosConfig` and `totalParts` equal to `ceil(sizeBytes / partSizeBytes)`. When the storage call fails, the error propagates and the draft stays without `upload_id`; the reconciliation sweep (SI-03.13) expires it (per `phase-03-videos/TD-02`, `phase-03-videos/TD-06`)
3. Create `src/videos/videos.controller.ts` — `@Controller('videos')`, `@ApiTags('videos')`, `@ApiBearerAuth('access-token')` (the scheme name registered in `src/swagger/swagger-document.ts`; a bare `@ApiBearerAuth()` would point to a scheme that does not exist in the document), and `@Post()` with `@HttpCode(201)` that takes `@CurrentUser()` (the `sub` is the user id) and `@Body() dto`, and only delegates to `startUpload` (per `.claude/rules/nestjs-layer-separation.md`)
4. Add the OpenAPI decorators of the route (`@ApiOperation`, and `@ApiResponse` for 201, 400, 401, 404, 413 and 415, the error ones with `ApiErrorEnvelope`) as `auth.controller.ts` does; the route keeps the global rate limit of 10 requests per minute (per `phase-03-videos/TD-09`, `openapi-docs-nestjs/TD-01`)
5. Edit `src/videos/videos.module.ts` — add `VideosController` to `controllers`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.startUpload` | Integration against the real database and storage: the row stores the returned `uploadId`, the multipart upload exists on the storage server, `totalParts` is 1 for a small file and 150 for the 10 GB limit | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.6 — `createDraft`, the domain exceptions and `VideosModule` with `StorageModule` exist

**Acceptance criteria:**

- `POST /videos` with a valid token and `{ "fileName": "a.mp4", "sizeBytes": 1000, "contentType": "video/mp4" }` returns `201` with `publicId` (11 characters), `title` `a`, `status` `draft`, a non-empty `uploadId`, `partSizeBytes` `67108864` and `totalParts` `1`
- With `sizeBytes` `10000000000` the response has `totalParts` `150`
- The same request without an `Authorization` header returns `401`
- An empty `fileName`, a non-integer `sizeBytes` or an extra property returns `400` with `error` `VALIDATION_ERROR`
- `sizeBytes` `10000000001` returns `413` `VIDEO_TOO_LARGE` and `contentType` `video/avi` returns `415` `UNSUPPORTED_VIDEO_FORMAT`; neither creates a row
- The stored row has `upload_id` equal to the returned `uploadId`, and `ListMultipartUploads` on the storage server (with the object key as `Prefix`) lists that upload
- The eleventh call inside one minute with the same token returns `429` (the global rate limit still applies)

---

### SI-03.8 — Endpoint GET /videos/:publicId/upload

**Description:** Let the owner list the parts already stored for an upload that is still open, so a client that lost its connection resumes by sending only the missing parts.

**Route:** GET /videos/:publicId/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-state.plan.md`
**Authorization:** Owner — the authenticated user whose channel owns the video; any other user gets `404 VIDEO_NOT_FOUND`

**Technical actions:**

1. Edit `src/videos/videos.service.ts` — add `getUploadState(publicId, userId)`: load the video with `getOwnedVideoOrFail`; throw `VideoUploadNotActiveException` when `status` is not `draft` or `upload_id` is null (a draft whose storage call failed at the handshake cannot be resumed); read `storage.listParts(storage_key, upload_id)` and return `{ publicId, uploadId, partSizeBytes, totalParts, parts }` where `parts` is `{ partNumber, sizeBytes, eTag }[]` (per `phase-03-videos/TD-02`)
2. Edit `src/videos/videos.controller.ts` — add `@Get(':publicId/upload')` with `@SkipThrottle()` (the upload endpoints are not subject to the global limit, per the revision of `phase-03-videos/TD-09`) taking `@Param('publicId')` and `@CurrentUser()`, delegating to `getUploadState`
3. Add the OpenAPI decorators of the route (`@ApiOperation`, `@ApiResponse` for 200, 401, 404 and 409)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getUploadState` | Integration against the real database and storage: no parts for a new upload, both parts after two are uploaded, a 404 for another channel's video, a 409 for a video that is not `draft` | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.7 — an open upload (a draft with its `upload_id`) can be created

**Acceptance criteria:**

- Right after `POST /videos`, `GET /videos/{publicId}/upload` by the owner returns `200` with `parts` empty and the same `uploadId`, `partSizeBytes` and `totalParts` as the handshake
- After two parts are uploaded straight to storage, the response lists both with `partNumber`, `sizeBytes` and the `eTag` storage returned
- A user who is not the owner, and an unknown `publicId`, both get `404` `VIDEO_NOT_FOUND`
- A video that is `processing`, `ready` or `error` returns `409` `VIDEO_UPLOAD_NOT_ACTIVE`
- A request without a token returns `401`
- Twelve calls inside one minute all return `200` (the route skips the global limit)

---

### SI-03.9 — Endpoint GET /videos/:publicId/upload/parts/:partNumber

**Description:** Hand the owner a short-lived presigned URL for one part, so the browser sends that part's bytes straight to storage without going through the API.

**Route:** GET /videos/:publicId/upload/parts/:partNumber
**Test Specs:** see `nestjs-project/specs/videos-upload-part-url.plan.md`
**Authorization:** Owner — the authenticated user whose channel owns the video; any other user gets `404 VIDEO_NOT_FOUND`

**Technical actions:**

1. Edit `src/videos/videos.service.ts` — add `getPartUrl(publicId, userId, partNumber)`: load the video with `getOwnedVideoOrFail`; throw `VideoUploadNotActiveException` when `status` is not `draft` or `upload_id` is null; throw `InvalidPartNumberException` when `partNumber` is outside `1..totalParts` (with `totalParts` from the declared size and `VIDEO_PART_SIZE_BYTES`); otherwise return `{ partNumber, url, expiresAt }` from `storage.presignUploadPart(storage_key, upload_id, partNumber, partUrlTtlSeconds)` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-09`)
2. Edit `src/videos/videos.controller.ts` — add `@Get(':publicId/upload/parts/:partNumber')` with `@SkipThrottle()`, `@Param('partNumber', ParseIntPipe)` so a non-integer becomes the existing `VALIDATION_ERROR`, and `@CurrentUser()`, delegating to `getPartUrl`
3. Add the OpenAPI decorators of the route (`@ApiOperation`, `@ApiResponse` for 200, 400, 401, 404 and 409)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getPartUrl` | Integration against the real database and storage: the URL host and expiry, a part uploaded through the URL returns an `eTag`, part numbers outside the range are rejected, a 404 and a 409 | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.7 — an open upload exists to ask URLs for

**Acceptance criteria:**

- `GET /videos/{publicId}/upload/parts/1` by the owner returns `200` with `partNumber` `1`, a `url` whose host is the host of `STORAGE_PUBLIC_ENDPOINT` and an `expiresAt` about 900 seconds ahead
- A `PUT` of bytes to that URL (sent as the integration test does, with the signed `Host`) returns `200` and an `ETag` header
- `partNumber` `0` and `totalParts + 1` return `400` `INVALID_PART_NUMBER`; `abc` returns `400` `VALIDATION_ERROR`
- A user who is not the owner, and an unknown `publicId`, get `404` `VIDEO_NOT_FOUND`; a video that is not `draft` gets `409` `VIDEO_UPLOAD_NOT_ACTIVE`
- A request without a token returns `401`
- Twelve calls inside one minute all return `200` (the route skips the global limit)

---

### SI-03.10 — Endpoint POST /videos/:publicId/upload/complete

**Description:** Complete the multipart upload and hand the video to the processing queue, moving it from `draft` to `processing` through one guarded transition so a repeated or concurrent request cannot complete the upload twice.

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-complete-upload.plan.md`
**Authorization:** Owner — the authenticated user whose channel owns the video; any other user gets `404 VIDEO_NOT_FOUND`

**Technical actions:**

1. Register the queue — edit `src/app.module.ts` to import `BullModule.forRootAsync` with `inject: [queueConfig.KEY]` and a connection of `{ host, port }` from the `queue` namespace, and add `BullModule.registerQueue({ name: 'video-processing' })` to `VideosModule`, as in `library-refs.md → @nestjs/bullmq`; that page shows only the synchronous `forRoot`, but `forRootAsync(asyncBullConfig: SharedBullAsyncConfiguration)` exists in the published type definitions of `@nestjs/bullmq` 11.0.5. Create `src/videos/video-queue.service.ts` — `VideoQueueService` with `@InjectQueue('video-processing')` and three methods: `enqueue(videoId)` calls `queue.add('process-video', { videoId }, { jobId: videoId, attempts: VIDEO_PROCESSING_ATTEMPTS, backoff: { type: 'exponential', delay: VIDEO_PROCESSING_BACKOFF_MS }, removeOnComplete: true, removeOnFail: { count: 1000 } })`; `hasLiveJob(videoId)` is true when the job exists in the waiting, active or delayed state; `removeFinishedJob(videoId)` removes the job when it is completed or failed, because a retained job with the same id makes `add` a no-op (per `phase-03-videos/TD-04`, `phase-03-videos/TD-09`)
2. Create `src/videos/dto/complete-upload.dto.ts` — `CompleteUploadDto` with `parts`: `@IsArray() @ArrayMinSize(1) @ArrayMaxSize(10000) @ValidateNested({ each: true }) @Type(() => UploadPartDto)`, and `UploadPartDto` with `partNumber` (`@IsInt() @Min(1)`) and `eTag` (`@IsString() @IsNotEmpty()`), as in `### API Contracts → Validation Rules` (per `phase-03-videos/TD-02`)
3. Create `src/videos/video-status.service.ts` — `VideoStatusService`, the only place that changes `status` (per `phase-03-videos/TD-06`): `startProcessing(videoId)` runs `UPDATE videos SET status = 'processing' WHERE id = :id AND status = 'draft'` and returns `true` only when exactly one row changed; `markReady(videoId, result)` and `markError(videoId, reason, from)` run guarded updates the same way (`processing → ready`; `processing → error` or `draft → error`), and an exported `isTransitionAllowed(from, to)` encodes the transition table of `### Data Model → Video`, rejecting every other pair. The worker (SI-03.12) and the sweep (SI-03.13) reuse it
4. Edit `src/videos/videos.service.ts` — add `completeUpload(publicId, userId, parts)` in this order: (a) `getOwnedVideoOrFail`; a video already `processing` or `ready` returns `{ publicId, status, accepted: false }` with no side effect; any other status except `draft`, or a null `upload_id`, throws `VideoUploadNotActiveException`; (b) read `storage.listParts` and compare it with the submitted parts (same count as `totalParts`, same numbers, equal `eTag` ignoring surrounding quotes), throwing `InvalidUploadPartsException` with no state change; (c) `startProcessing`, and when it returns `false` (a concurrent request won) reload and answer as in (a); (d) `storage.completeMultipartUpload`, and on failure `markError(..., 'upload_complete_failed', ['processing'])` and rethrow; (e) `storage.getObjectSize` must equal `declared_size_bytes`, otherwise `markError(..., 'upload_size_mismatch', ['processing'])` and `UploadSizeMismatchException`; (f) clear `upload_id`, call `queue.enqueue(video.id)` and return `{ publicId, status: 'processing', accepted: true }`. When `enqueue` fails the video stays `processing` and the sweep (SI-03.13) re-enqueues it (per `phase-03-videos/TD-02`, `phase-03-videos/TD-06`)
5. Edit `src/videos/videos.controller.ts` — add `@Post(':publicId/upload/complete')` with `@SkipThrottle()`, `@HttpCode(202)` and a pass-through `@Res` that switches the status to `200` when `accepted` is `false`, delegating to `completeUpload`; add its OpenAPI decorators (200, 202, 400, 401, 404, 409 and 422). Add `VideoQueueService` and `VideoStatusService` to the providers of `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `isTransitionAllowed` | Unit: every allowed pair of the Data Model table passes and every other pair is rejected | `src/videos/video-status.service.spec.ts` |
| `VideoStatusService` | Integration against the real database: `startProcessing` succeeds once, two concurrent calls leave exactly one winner, `markReady` and `markError` only act from the allowed status | `src/videos/video-status.service.integration-spec.ts` |
| `VideoQueueService` | Integration against the real Redis: the job carries `jobId`, attempts, exponential backoff and the retention options; a second `enqueue` is a no-op; after `removeFinishedJob` the same id can be added again | `src/videos/video-queue.service.integration-spec.ts` |
| `VideosService.completeUpload` | Integration against the real database, storage and Redis: the full path, the repeated request, the invalid parts, the size mismatch; the failure of `CompleteMultipartUpload` is injected with a test double because real storage cannot be made to fail on demand | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.7 — an open upload with parts stored exists; SI-03.5 provides `listParts`, `completeMultipartUpload` and `getObjectSize`; SI-03.3 provides the queue configuration

**Acceptance criteria:**

- After the parts are uploaded, `POST /videos/{publicId}/upload/complete` with the listed `{ partNumber, eTag }` returns `202` with `{ publicId, status: "processing" }`; the row is `processing` with `upload_id` null, and the queue `video-processing` holds a job whose id is the video's UUID with `attempts` 3, an exponential backoff of 30000 ms, `removeOnComplete` true and `removeOnFail` with count 1000
- Repeating the request, one after the other or as two concurrent requests, produces exactly one `202`; every repeat returns `200` with the same body, storage's complete operation is called once and exactly one job exists
- A missing part or a wrong `eTag` returns `400` `INVALID_UPLOAD_PARTS`, leaves the video `draft` and enqueues nothing
- A stored object whose size differs from `declared_size_bytes` returns `422` `UPLOAD_SIZE_MISMATCH` and leaves the video `error` with `failure_reason` `upload_size_mismatch`
- A failing `CompleteMultipartUpload` (injected) leaves the video `error` with `failure_reason` `upload_complete_failed`
- A video in `error` returns `409` `VIDEO_UPLOAD_NOT_ACTIVE`, and another user's video or an unknown `publicId` returns `404` `VIDEO_NOT_FOUND`
- An empty `parts` array returns `400` `VALIDATION_ERROR` and a request without a token returns `401`
- After `removeFinishedJob` on a retained completed job, `enqueue` adds the job again
- Twelve calls inside one minute are not answered with `429` (the route skips the global limit)
- `npm test` and `npm run test:e2e` finish without Jest open-handle warnings now that every `AppModule` opens a queue connection; if one appears, close the queue in an `onApplicationShutdown` hook of `VideoQueueService`

---

### SI-03.11 — Media Service: ffprobe, Container Validation and Thumbnail

**Description:** Give the worker a service that reads a video through a URL, extracts duration and metadata with `ffprobe`, checks that the container is a MOV or MP4 consistent with the declared content type, and produces one JPEG thumbnail, running FFmpeg only as a child process with an argument array.

**Technical actions:**

1. Create `src/media/process.util.ts` — `runProcess(command, args, { timeoutMs })` built on `execFile` with an argument array and no shell, a bounded output buffer, and a kill on timeout; the timeout is a code constant of 10 minutes per process (plan-level value: TD-05 sets none, and the research read 36 MB in 0.55 s from a local server) (per `phase-03-videos/TD-05`)
2. Create `src/media/media.service.ts` — `MediaService.probe(source)` runs `ffprobe -v error -print_format json -show_format -show_streams` with `-rw_timeout 30000000` before the input, which may be a presigned URL or a local path, and returns `{ durationSeconds, formatName, majorBrand, sizeBytes, bitRate, video: { codec, width, height, frameRate } | null, metadata }` where `durationSeconds` comes from `format.duration`, `majorBrand` from `format.tags.major_brand`, the video fields from the first video stream and `metadata` holds the remaining fields (container name, `major_brand`, bit rate, frame rate, size, audio stream data) for the JSONB column; an `ffprobe` failure or unparseable output raises `UnsupportedMediaError('unsupported_media')` (per `phase-03-videos/TD-05`)
3. Create `src/media/media.validation.ts` — `validateContainer(probe, contentType)` throws `UnsupportedMediaError` with reason `unsupported_media` when `formatName` is outside the `mov,mp4,m4a,3gp,3g2,mj2` family, `no_video_stream` when `probe.video` is `null`, and `content_type_mismatch` when `video/quicktime` is declared and `majorBrand` is not `qt  `, or `video/mp4` is declared and `majorBrand` is `qt  `. Only the two brands measured in the research (`isom` for MP4, `qt  ` for MOV) back this rule, so the explicit list of accepted MP4 brands is deferred until real camera and phone files are tested (open point 1 of `phase-03-videos/TD-05`). Also export `thumbnailInstant(durationSeconds)` returning `min(max(duration * 0.10, 1), max(duration - 0.5, 0))`. Define `UnsupportedMediaError` (with a `reason` of `unsupported_media`, `no_video_stream` or `content_type_mismatch`) in `src/media/media.errors.ts`
4. In `MediaService`, add `extractThumbnail(source, durationSeconds, outputPath)` running `ffmpeg -y -v error -rw_timeout 30000000 -ss {thumbnailInstant} -i {source} -frames:v 1 -vf "scale='min(1280,iw)':-2" -q:v 3 {outputPath}` (the `-ss` before `-i`, as measured), and failing when the output file is missing or empty. Create `src/media/media.module.ts` providing and exporting `MediaService`
5. Create `src/test/media-fixtures.ts` — helpers that generate, with FFmpeg's `lavfi` sources, a valid MP4, a valid MOV, an audio-only file and a text file renamed `.mp4` in a temporary directory, so no binary lives in Git (per `phase-03-videos/TD-11`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaService` | Integration with the real `ffprobe` and `ffmpeg`: probe of the generated MP4 and MOV, probe through a presigned URL served by the real storage, the thumbnail of a short and of a longer clip, a path containing spaces and `&` | `src/media/media.service.integration-spec.ts` |
| `validateContainer`, `thumbnailInstant` | Unit: every accepted and rejected combination of container, brand and content type, and the thumbnail instant at the boundaries | `src/media/media.validation.spec.ts` |
| `runProcess` | Unit: a process that exceeds the timeout is killed and rejects, and arguments are passed without shell interpretation | `src/media/process.util.spec.ts` |

**Dependencies:** SI-03.1 — `ffmpeg` and `ffprobe` exist in the image; SI-03.5 — the storage service issues the presigned URL used by the URL-reading test

**Acceptance criteria:**

- `probe` of a generated 2-second MP4 returns `durationSeconds` close to 2, `formatName` `mov,mp4,m4a,3gp,3g2,mj2`, `majorBrand` `isom`, a video codec `h264` and the generated width and height; for the generated MOV `majorBrand` is `qt  `
- `probe` of the same file through a presigned URL of the real storage returns the same duration and codec
- `validateContainer` accepts the MP4 declared `video/mp4` and the MOV declared `video/quicktime`, and rejects the MOV declared `video/mp4` with `content_type_mismatch`
- `probe` of a text file named `.mp4` raises `unsupported_media`, and an audio-only file is rejected with `no_video_stream`
- `thumbnailInstant(60)` is `6`, `thumbnailInstant(5)` is `1`, `thumbnailInstant(1.2)` is `0.7` and `thumbnailInstant(0.5)` is `0`
- `extractThumbnail` writes a non-empty JPEG no wider than 1280 px for both the short clip and a clip longer than 10 seconds
- A source path containing spaces and an `&` is read correctly, because no shell interprets the arguments
- A child process that exceeds its timeout is killed and `runProcess` rejects

---

### SI-03.12 — Worker Entrypoint, Compose Service and Video Processor

**Description:** Run the processing as a separate process: a second Nest entrypoint that consumes the `video-processing` queue, probes and validates each video, generates the thumbnail, and moves the video to `ready` or `error`, started by its own Compose service.

**Technical actions:**

1. Extract the options of `ConfigModule.forRoot` (the `load` array, `validationSchema` and `validationOptions`) into `src/config/config-module.options.ts` and the `TypeOrmModule.forRootAsync` options into `src/database/typeorm-async.options.ts`, and make `AppModule` use both, so the worker does not duplicate the database configuration (the Phase 01 convention that connection parameters live in one place; behavior of the API does not change)
2. Create `src/worker/worker.module.ts` — imports the two shared options, `BullModule.forRootAsync` with the `queue` namespace, `StorageModule`, `MediaModule` and `VideosModule`; edit `src/videos/videos.module.ts` to export `VideoStatusService` and `VideoQueueService`. Create `src/worker/main.ts` — `NestFactory.createApplicationContext(WorkerModule)` with `enableShutdownHooks()`, opening no HTTP port. Add the scripts `start:worker` (`nest start --entryFile worker/main`) and `start:worker:dev` (the same with `--watch`) to `package.json`; `nest start` supports `--entryFile` (checked with `nest start --help`) (per `phase-03-videos/TD-05`)
3. Create `src/worker/video.processor.ts` — `VideoProcessor extends WorkerHost` with `@Processor('video-processing')`; in `onModuleInit` set `this.worker.concurrency` to `VIDEO_WORKER_CONCURRENCY` (the `Worker.concurrency` setter exists in `bullmq` 6.9.0 and the value is only known at runtime). `process(job)`: load the video by `job.data.videoId` and return without any change when it is missing or not `processing` (idempotent redelivery); sign the source with `storage.presignGetInternal(storage_key, VIDEO_STREAM_URL_TTL_SECONDS)`; `media.probe`; `validateContainer`; write the thumbnail with `media.extractThumbnail` into a temporary file, upload it with `storage.putObject(thumbnailKey(publicId), …)` and delete the file in a `finally`; then `markReady` with `duration_seconds`, `width`, `height`, `video_codec`, `metadata` and `thumbnail_key` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`, `phase-03-videos/TD-06`)
4. In `VideoProcessor`, handle failures: an `UnsupportedMediaError` calls `markError(video.id, error.reason, ['processing'])` and throws `UnrecoverableError` so the job ends after one attempt; any other error is rethrown so BullMQ retries it; and an `@OnWorkerEvent('failed')` handler calls `markError(videoId, 'processing_failed', ['processing'])` when `job.attemptsMade` has reached `job.opts.attempts`. `markError` is guarded, so a video already in `error` is untouched (per `phase-03-videos/TD-06`, `phase-03-videos/TD-09`)
5. Edit `nestjs-project/compose.yaml` — add the `video-worker` service: the same build as `nestjs-api` (`Dockerfile.dev`), the project directory mounted, `command: npm run start:worker:dev`, and `depends_on` `db` and `redis` (`service_healthy`) and `storage-init` (`service_completed_successfully`) (per `phase-03-videos/TD-04`, `phase-03-videos/TD-10`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor` | Integration with the real database, Redis, storage and FFmpeg: a valid MP4 becomes `ready` with its metadata and a thumbnail in storage, an MP4 container declared as MOV and the reverse become `content_type_mismatch`, a text file becomes `unsupported_media`, an audio-only file becomes `no_video_stream`, a deleted source is retried and ends as `processing_failed`, a job for a video that is not `processing` changes nothing | `src/worker/video.processor.integration-spec.ts` |
| `WorkerModule` | Unit: module compiles | `src/worker/worker.module.spec.ts` |

For the retry case the test sets a short backoff and two attempts through the environment keys of `videosConfig`, so it does not wait 30 seconds.

**Dependencies:** SI-03.10 — the queue, the producer and `VideoStatusService` exist; SI-03.11 — the media service exists

**Acceptance criteria:**

- `docker compose up -d` starts `video-worker` and it stays running, logging that it consumes `video-processing`, and it opens no HTTP port
- A `processing` video whose source in storage is a valid MP4 becomes `ready` with `duration_seconds`, `width`, `height`, `video_codec`, `metadata` and `thumbnail_key` filled, and the thumbnail object exists in storage as a JPEG no wider than 1280 px
- A valid MOV declared `video/quicktime` becomes `ready`; a MOV declared `video/mp4` ends `error` with `failure_reason` `content_type_mismatch`
- A text file stored as the source ends `error` with `unsupported_media`, and an audio-only file ends `error` with `no_video_stream`; both jobs end in the failed set after one attempt
- When the source object is missing, the job is retried `VIDEO_PROCESSING_ATTEMPTS` times and the video ends `error` with `processing_failed`
- A job for a video that is already `ready` leaves the row untouched
- The worker's concurrency equals `VIDEO_WORKER_CONCURRENCY`
- After the options extraction, the API still boots and `npm test` and `npm run test:e2e` pass

---

### SI-03.13 — Reconciliation Sweep

**Description:** Recover from the two failures the design accepts: a draft whose upload never completed, and a video left in `processing` with no job in the queue, running on a timer inside the worker so no scheduler dependency is added.

**Technical actions:**

1. Create `src/worker/reconciliation.service.ts` — `ReconciliationService` that starts a `setInterval` every `VIDEO_RECONCILE_INTERVAL_SECONDS` in `onModuleInit` and clears it in `onModuleDestroy`, exposes `runOnce()` so tests call it directly, and skips a run while the previous one is still executing (plan-level choice: an in-process timer; several workers running it at once is harmless because every transition is guarded and a duplicate enqueue with the same `jobId` is a no-op while the job waits) (per `phase-03-videos/TD-06`, `phase-03-videos/TD-09`)
2. In `ReconciliationService`, implement `expireDrafts()`: select `draft` videos with `created_at` older than `VIDEO_DRAFT_EXPIRY_HOURS` in bounded batches (served by the index on `(status, created_at)`); for each one call `storage.abortMultipartUpload` when `upload_id` is set (ignoring an upload that no longer exists) and then `markError(id, 'upload_expired', ['draft'])` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-09`)
3. In `ReconciliationService`, implement `requeueStuckProcessing()`: select `processing` videos in bounded batches; for each one with no live job (`queue.hasLiveJob` is false) call `queue.removeFinishedJob(id)` and then `queue.enqueue(id)`, with no age threshold because a duplicate enqueue is harmless (per `phase-03-videos/TD-04`, `phase-03-videos/TD-09`)
4. Add `ReconciliationService` to the providers of `WorkerModule` and log one summary line per run (counts of expired drafts and re-enqueued videos) with the Nest `Logger`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `ReconciliationService` | Integration with the real database, Redis and storage: expiry of an old draft with an open multipart upload, a recent draft left alone, a `processing` video without a job re-enqueued, a retained failed job removed before re-enqueueing, a live job left alone; row ages are moved with an `UPDATE` instead of waiting | `src/worker/reconciliation.service.integration-spec.ts` |
| Timer and overlap guard | Unit with fake timers: the timer starts and stops with the module, and a run is skipped while another is executing | `src/worker/reconciliation.service.spec.ts` |

**Dependencies:** SI-03.12 — the worker module, the queue service and `VideoStatusService` are wired in the worker

**Acceptance criteria:**

- A `draft` older than `VIDEO_DRAFT_EXPIRY_HOURS` with an open multipart upload ends `error` with `failure_reason` `upload_expired`, and the upload no longer appears in `ListMultipartUploads` (queried with the object key as `Prefix`)
- A `draft` younger than the limit is untouched
- A `processing` video with no job is enqueued with `jobId` equal to its UUID and is then processed by the worker
- A `processing` video whose previous job is retained as failed has that job removed and a new one added
- A `processing` video with a job that is waiting or active gets no second job
- Two overlapping `runOnce()` calls execute the work once
- The interval is cleared when the module is destroyed, so Jest does not hang on an open handle

---

### SI-03.14 — Endpoint GET /videos/:publicId

**Description:** Let the owner follow a video through `draft → processing → ready | error` and read its extracted details and thumbnail URL, without ever exposing the internal UUID or the storage keys.

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-owner-details.plan.md`
**Authorization:** Owner — the authenticated user whose channel owns the video; any other user gets `404 VIDEO_NOT_FOUND`

**Technical actions:**

1. Create `src/videos/dto/video-details.dto.ts` — `VideoDetailsDto`, the response class with the fields of `### API Contracts → GET /videos/:publicId` in camelCase (`publicId`, `title`, `status`, `failureReason`, `originalFilename`, `durationSeconds`, `width`, `height`, `videoCodec`, `metadata`, `thumbnailUrl`, `createdAt`, `updatedAt`), with explicit `@ApiProperty` on the nullable fields and on `metadata`, which the CLI plugin cannot infer; the `.dto.ts` suffix is what makes the plugin read the file (per `nest-cli.json`)
2. Edit `src/videos/videos.service.ts` — add `getOwnerDetails(publicId, userId)`: load with `getOwnedVideoOrFail` and map the row to `VideoDetailsDto`; `thumbnailUrl` is `storage.presignGet(thumbnail_key, VIDEO_STREAM_URL_TTL_SECONDS).url` only when `status` is `ready` and `thumbnail_key` is set, otherwise `null`; the mapping never copies `id`, `upload_id`, `storage_key`, `channel_id` or `declared_size_bytes` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-08`)
3. Edit `src/videos/videos.controller.ts` — add `@Get(':publicId')` with `@SkipThrottle()` so a client can poll the status (a plan-level extension of the TD-09 revision, which names only the three upload routes), taking `@Param('publicId')` and `@CurrentUser()`; add its OpenAPI decorators (`@ApiOperation`, `@ApiResponse` for 200 with `VideoDetailsDto`, 401 and 404) and keep `@ApiBearerAuth('access-token')`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getOwnerDetails` | Integration against the real database and storage: a `draft` with null details, a `ready` video whose `thumbnailUrl` serves a JPEG, an `error` video with its `failureReason`, the absence of internal fields, a 404 for another channel | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.10 — the status machine and the stored details exist to be read

**Acceptance criteria:**

- For a `draft` the response has `status` `draft`, `failureReason`, `durationSeconds`, `width`, `height`, `videoCodec`, `metadata` and `thumbnailUrl` all `null`, and `originalFilename` and `title` set
- For a `ready` video the details are filled and `thumbnailUrl` is a URL whose host is `STORAGE_PUBLIC_ENDPOINT`; fetching it (with the signed `Host`) returns `200` with JPEG bytes
- For an `error` video `failureReason` carries the stored reason (for example `unsupported_media`) and `thumbnailUrl` is `null`
- The response body contains none of the keys `id`, `uploadId`, `storageKey`, `channelId` or `declaredSizeBytes`
- A user who is not the owner, and an unknown `publicId`, get `404` `VIDEO_NOT_FOUND`; a request without a token returns `401`
- Twelve calls inside one minute all return `200` (the route skips the global limit)

---

### SI-03.15 — Endpoint GET /videos/:publicId/stream

**Description:** Give anyone, signed in or not, a short-lived URL from which a player reads a `ready` video with `Range` requests, so playback starts without downloading the file and no video byte passes through the API.

**Route:** GET /videos/:publicId/stream
**Test Specs:** see `nestjs-project/specs/videos-stream.plan.md`
**Authorization:** Anonymous — public, no token needed; only a video in `ready` is served

**Technical actions:**

1. Create `src/videos/public-throttle.ts` — export `PUBLIC_VIDEO_THROTTLE = { default: { limit: () => videosConfig().publicRateLimitPerMinute, ttl: 60000 } }`, using the config factory as a plain function (the Phase 01 convention for non-DI contexts) so the value is read from the environment on each request; `@Throttle` replaces the limit of the existing `default` throttler for the route, which the guard resolves at request time (checked in `@nestjs/throttler` 6.5.0: a route limit overrides the named throttler's, and a function limit is called with the execution context), so `auth.module.ts` of Phase 02 stays untouched (per `phase-03-videos/TD-09`)
2. Create `src/videos/dto/signed-url.dto.ts` — `SignedUrlDto` with `url` and `expiresAt` (ISO 8601), shared by the stream and download routes. Edit `src/videos/videos.service.ts` — add the private `getReadyOrFail(publicId)` that looks the video up by `public_id` with no ownership check and throws `VideoNotFoundException` for an unknown id and for any status other than `ready`, so all those cases answer identically and existence is not leaked; add `getStreamUrl(publicId)` returning `storage.presignGet(storage_key, VIDEO_STREAM_URL_TTL_SECONDS)` (per `phase-03-videos/TD-08`)
3. Edit `src/videos/videos.controller.ts` — add `@Public() @Get(':publicId/stream') @Throttle(PUBLIC_VIDEO_THROTTLE)` taking only `@Param('publicId')` and delegating to `getStreamUrl`; add its OpenAPI decorators (200 with `SignedUrlDto`, 404 with `ApiErrorEnvelope`, 429) and no `@ApiBearerAuth`, because the route is public

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStreamUrl` | Integration against the real database and storage: a `ready` video returns a URL that serves ranged reads of the stored object, and `draft`, `processing`, `error` and unknown ids all throw the same `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.10 — videos reach `ready` through the status machine; the stored source object is what the URL points to

**Acceptance criteria:**

- An anonymous `GET /videos/{publicId}/stream` for a `ready` video returns `200` with `url` and `expiresAt`, the expiry about 3600 seconds ahead
- A request to that URL with `Range: bytes=0-9` returns `206` with a `Content-Range` header and 10 bytes of the stored object
- A video in `draft`, `processing` or `error`, and an unknown `publicId`, all return `404` `VIDEO_NOT_FOUND` with identical bodies
- The route needs no `Authorization` header, and an invalid token sent anyway does not turn the response into `401`
- With `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` set to `5`, the sixth request inside one minute from the same client returns `429` and the first five return `200`
- `GET /videos/{publicId}/stream` exposes no internal field: the body has only `url` and `expiresAt`

---

### SI-03.16 — Endpoint GET /videos/:publicId/download

**Description:** Give anyone a short-lived URL that makes the browser save the original file under its original name, using the same public rules as streaming.

**Route:** GET /videos/:publicId/download
**Test Specs:** see `nestjs-project/specs/videos-download.plan.md`
**Authorization:** Anonymous — public, no token needed; only a video in `ready` is served

**Technical actions:**

1. Edit `src/videos/videos.service.ts` — add `getDownloadUrl(publicId)`: `getReadyOrFail` (SI-03.15), then `storage.presignGet(storage_key, VIDEO_DOWNLOAD_URL_TTL_SECONDS, { downloadFileName: original_filename })`, which signs `ResponseContentDisposition` as `attachment` with the cleaned file name (`StorageService`, SI-03.5) (per `phase-03-videos/TD-08`)
2. Edit `src/videos/videos.controller.ts` — add `@Public() @Get(':publicId/download') @Throttle(PUBLIC_VIDEO_THROTTLE)` delegating to `getDownloadUrl`; add its OpenAPI decorators (200 with `SignedUrlDto`, 404 with `ApiErrorEnvelope`, 429) and no `@ApiBearerAuth`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getDownloadUrl` | Integration against the real database and storage: the URL answers with `Content-Disposition: attachment`, a file name with quotes and a line break is cleaned, non-`ready` and unknown ids throw `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` (extended) |

The HTTP behavior (status codes, validation wiring, authentication, rate limit) is covered by the E2E spec that `/plan-test-specs` authors for this route (see `**Test Specs:**`); no E2E row is listed here.

**Dependencies:** SI-03.15 — it reuses `getReadyOrFail`, `SignedUrlDto` and the public throttle definition

**Acceptance criteria:**

- An anonymous `GET /videos/{publicId}/download` for a `ready` video returns `200` with `url` and `expiresAt`, the expiry about 900 seconds ahead
- A request to that URL returns `Content-Disposition` starting with `attachment` and `filename="` followed by the original file name, and the same bytes as the stored object
- For a video whose `original_filename` contains a `"` or a line break, the header carries no unescaped quote and no line break
- A video in `draft`, `processing` or `error`, and an unknown `publicId`, all return `404` `VIDEO_NOT_FOUND` with the same body as the stream route
- With `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` set to `5`, the sixth request inside one minute from the same client returns `429`

---

### SI-03.17 — OpenAPI Document, Exported Spec and Manual Request Examples

**Description:** Make the seven video endpoints appear correctly in the generated OpenAPI document and in the committed `openapi.json`, so the frontend can regenerate its types later, and add request examples to `api.http` so the flow can be tried by hand.

**Technical actions:**

1. Edit `src/openapi-export.integration-spec.ts` and add a new `src/videos/videos.openapi.integration-spec.ts` that build the document with `buildSwaggerDocument` and assert: the seven paths and methods exist; every owner route lists the `access-token` security requirement; `stream` and `download` list none; the error responses reference the `ApiErrorEnvelope` schema; and the response schemas carry the field names of `### API Contracts` byte for byte (`publicId`, `uploadId`, `partSizeBytes`, `totalParts`, `thumbnailUrl`, `expiresAt`) (per `openapi-docs-nestjs/TD-01`)
2. Review the decorators written in SI-03.7 to SI-03.16 against that test and correct what it flags — request bodies of `POST /videos` and `POST …/complete`, the path parameters, `@ApiResponse` types for 200/202 — using `@ApiExtraModels` for any class the CLI plugin does not reach (the `.dto.ts` suffix is already in the plugin options)
3. Regenerate the committed spec with `npm run openapi:export` inside `nestjs-api` and commit the updated `nestjs-project/openapi.json`; the existing `src/openapi-export.integration-spec.ts` stays green
4. Add a `# VIDEOS` section to `nestjs-project/api.http` with one request per route in flow order (start, state, part URL, complete, details, stream, download), using the `@accessToken` variable the file already defines and placeholders for `publicId` and `partNumber`
5. Do not run `scripts/sync-openapi.sh` and do not touch `next-frontend/`: copying the spec and regenerating `lib/api/types.gen.ts` belongs to the frontend work of a later phase, and the repository has no CI check that compares the two

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| OpenAPI document | Integration: the seven routes, their security requirements, the error envelope and the response field names | `src/videos/videos.openapi.integration-spec.ts` |
| Exported spec | Integration: the exported file contains the seven paths | `src/openapi-export.integration-spec.ts` (extended) |

**Dependencies:** SI-03.14 and SI-03.16 — all seven routes and their decorators exist

**Acceptance criteria:**

- `GET /api/docs-json` with `SWAGGER_ENABLED=true` lists `POST /videos`, `GET /videos/{publicId}`, `GET /videos/{publicId}/upload`, `GET /videos/{publicId}/upload/parts/{partNumber}`, `POST /videos/{publicId}/upload/complete`, `GET /videos/{publicId}/stream` and `GET /videos/{publicId}/download`
- The five owner routes declare the `access-token` bearer requirement and the two public routes declare none
- Each documented error response of the seven routes references `ApiErrorEnvelope`
- `nestjs-project/openapi.json` was regenerated by `npm run openapi:export` and contains the seven paths, and `git diff --stat` shows `nestjs-project/openapi.json` and no change under `next-frontend/`
- `npm test` and `npm run test:e2e`, including `swagger.e2e-spec.ts`, pass
- The `api.http` requests cover all seven routes in flow order

---

### SI-03.18 — End-to-End Flow, Proportional Large Upload and the 10 GB Manual Script

**Description:** Prove the whole feature against the real Compose services: a user registers, uploads a video in parts straight to storage, completes it, the worker processes it, and the video is streamed and downloaded; add a multipart test with many parts and a manual script that exercises the 10 GB ceiling, because a 10 GB file does not belong in the automated suite.

**Technical actions:**

1. Create `test/videos.e2e-spec.ts` — boots the application like `test/auth.e2e-spec.ts` (global pipe and both filters), registers and confirms a user, logs in, and runs the full flow with `supertest` for the API calls and `node:http` for the storage calls (sending the signed `Host`): `POST /videos`, three parts of 5 MiB, 5 MiB and a smaller last one (the multipart minimum), `GET …/upload`, `POST …/complete`, then polling `GET /videos/:publicId` until `ready` or a 90-second limit, then `stream` and `download` as an anonymous caller, ending with a ranged read of the stream URL. A first check calls `queue.getWorkersCount()` and fails with the message "start the video-worker service" when it is zero, instead of timing out (per `phase-03-videos/TD-04`, `phase-03-videos/TD-11`)
2. In the same file add the negative flows that need the whole stack: a text file named `.mp4` ends `error` with `unsupported_media`; an upload abandoned and then aged past the expiry (an `UPDATE` of `created_at`, then `ReconciliationService.runOnce()`) ends `error` with `upload_expired`; another user gets `404` on every owner route; the public routes answer `404` for a video that is not `ready` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-08`)
3. Create `test/videos-large-upload.e2e-spec.ts` — a multipart test with a real 600 MiB sparse-content file generated on disk in a temporary directory (10 parts of 64 MiB, `VIDEO_PART_SIZE_BYTES` default) streamed in `Readable` chunks to the presigned part URLs, then completed and checked with `getObjectSize`; it asserts that the API process memory (`process.memoryUsage().rss`) grows by less than 200 MiB during the upload, which shows the bytes do not pass through the API (the 200 MiB threshold is a plan-level value to calibrate on first run); the file is deleted in `afterAll`. The test is skipped unless `RUN_LARGE_UPLOAD_TEST=true` so the default suite stays fast
4. Create `scripts/upload-10gb.sh` at the repository root (LF endings through `.gitattributes`, SI-03.1) — a manual script that creates a 10,000,000,000-byte file, logs in with the credentials of a confirmed test user, performs the handshake, uploads the 150 parts with `curl` against the presigned URLs, completes the upload and polls the status; run on the host against `http://localhost:3000`, it prints the elapsed time and the API container's memory (`docker stats --no-stream`) before and after. Its result is recorded in `progress.md` and the script is not part of `npm test`
5. Document in `nestjs-project/test/README.md` how to run the three suites (`npm run test:e2e`, with `RUN_LARGE_UPLOAD_TEST=true`, and the script) and that the `video-worker` service must be running for the first two

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Full upload flow, negative flows | E2E over the real stack (database, Redis, storage, worker, FFmpeg) | `test/videos.e2e-spec.ts` |
| Large multipart upload | E2E, opt-in through `RUN_LARGE_UPLOAD_TEST` | `test/videos-large-upload.e2e-spec.ts` |

**Dependencies:** SI-03.13 — the worker and the sweep run; SI-03.17 — the document and the routes are final

**Acceptance criteria:**

- With the `video-worker` service running, `test/videos.e2e-spec.ts` passes: a generated MP4 reaches `ready` with `durationSeconds` greater than 0 and a thumbnail URL that serves a JPEG, `stream` answers a ranged read with `206`, and `download` answers with `Content-Disposition: attachment`
- With the worker stopped, the suite fails at its first check with the message "start the video-worker service" and not with a timeout
- The text file named `.mp4` ends `error` with `unsupported_media`; the aged draft ends `error` with `upload_expired`; another user gets `404` on every owner route
- With `RUN_LARGE_UPLOAD_TEST=true`, the 600 MiB upload completes with `getObjectSize` equal to the file size and the API's resident memory grows by less than 200 MiB
- `scripts/upload-10gb.sh` completes a 10,000,000,000-byte upload through 150 parts, the video reaches `ready` or `error` as the worker decides, and the API container stays responsive (`GET /` answers during the upload); its measured times and memory are written to `progress.md`
- `npm run test:e2e` (without the opt-in) passes and leaves no object, row or temporary file behind

---

### SI-03.19 — AI Documentation: CLAUDE.md Files and Architecture Diagram

**Description:** Update the AI instruction files and the architecture diagram so they describe what the code now contains — the videos module, its endpoints, the queue, the worker and the storage — and nothing it does not.

**Technical actions:**

1. Edit `CLAUDE.md` at the repository root — in `## Architecture`, replace `Message Queue (TBD)` with the chosen queue (BullMQ on Redis), name the object storage server (`pgsty/silo`, S3-compatible) and the worker entrypoint, and in `## Repository Structure` state that the backend now has the `videos`, `storage` and `media` modules and a `worker` entrypoint (per `phase-03-videos/TD-01`, `phase-03-videos/TD-04`)
2. Edit `nestjs-project/CLAUDE.md` — add a `## Videos` section covering: the module layout (`src/videos/`, `src/storage/`, `src/media/`, `src/worker/`), the seven endpoints with their authentication, the status cycle and who performs each transition, the Compose services (`redis`, `storage`, `storage-init`, `video-worker`) and their health checks, the environment keys by reference to `.env.example`, how to start and stop the worker, the scripts `start:worker` and `start:worker:dev`, how to run the large-upload test and `scripts/upload-10gb.sh`, and the policy that FFmpeg runs only as a child process with an argument array
3. Edit `nestjs-project/CLAUDE.md` — in `Services:` add `redis`, `storage`, `storage-init` and `video-worker` with their ports and roles, and in the verification commands add the health checks used in SI-03.2 (`redis-cli ping`, the storage `live` endpoint)
4. Edit `docs/diagrams/software-arch.mermaid` — change the `ContainerQueue` technology from `TBD` to `BullMQ (Redis)` and the storage technology from `S3 or MinIO` to the chosen server, keeping the diagram's relations
5. Verify every path, command, endpoint, environment key and service name written in these files against the code and `compose.yaml`; remove anything the repository does not contain (per the requirement that documentation citing files or behavior that do not exist fails the delivery)

**Tests:** _(empty — documentation)_

**Dependencies:** SI-03.18 — the documented behavior exists and has been exercised

**Acceptance criteria:**

- The root `CLAUDE.md` no longer contains `TBD` for the message queue and names BullMQ and Redis
- `nestjs-project/CLAUDE.md` has a `## Videos` section listing the seven routes exactly as in `### API Contracts`
- Every file path written in the changed sections exists, and every `npm run` script and `docker compose` service written there exists in `package.json` and `compose.yaml`
- Every environment key written in the changed sections appears in `.env.example`
- `docs/diagrams/software-arch.mermaid` shows `BullMQ (Redis)` as the queue technology and still renders (the file keeps its relations)
- `git grep -n "TBD" -- CLAUDE.md docs/diagrams` returns nothing for the queue

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Internal identifier: foreign keys and the queue `jobId`; never exposed outside the backend *(per phase-03-videos/TD-07)* |
| public_id | varchar(11) | unique, not null | 11 characters from a 64-symbol URL-safe alphabet, random; the only identifier in API paths and storage keys; creation retries on a unique violation *(per phase-03-videos/TD-07)* |
| channel_id | uuid | FK → channels.id, not null | Owner: videos belong to the channel of the uploading user *(per phase-03-videos/TD-02)* |
| title | varchar(255) | not null | Starts as the original file name without its extension; editable in Phase 04 *(per phase-03-videos/TD-02)* |
| status | enum `videos_status_enum` | not null, default `draft` | `draft`, `processing`, `ready`, `error` *(per phase-03-videos/TD-06)* |
| failure_reason | text | nullable | Reason when `status = error`; values listed in the Error Catalog *(per phase-03-videos/TD-06)* |
| original_filename | varchar(255) | not null | Name sent at the upload handshake *(per phase-03-videos/TD-02)* |
| declared_size_bytes | bigint | not null | Size declared at the handshake, at most `VIDEO_MAX_SIZE_BYTES`; re-checked against the storage object at completion *(per phase-03-videos/TD-02)* |
| content_type | varchar(100) | not null | `video/mp4` or `video/quicktime` *(per phase-03-videos/TD-02)* |
| upload_id | varchar(255) | nullable | S3 `UploadId` of the multipart upload; kept while the upload is active so a later request can list parts and complete it *(per phase-03-videos/TD-02, TD-06)* |
| storage_key | varchar(255) | not null | `videos/{public_id}/source.<extension>` *(per phase-03-videos/TD-03)* |
| thumbnail_key | varchar(255) | nullable | `videos/{public_id}/thumb.jpg`, set by the worker *(per phase-03-videos/TD-03, TD-05)* |
| duration_seconds | double precision | nullable | `format.duration` from `ffprobe`, set by the worker *(per phase-03-videos/TD-05)* |
| width | integer | nullable | First video stream *(per phase-03-videos/TD-05)* |
| height | integer | nullable | First video stream *(per phase-03-videos/TD-05)* |
| video_codec | varchar(50) | nullable | First video stream codec name *(per phase-03-videos/TD-05)* |
| metadata | jsonb | nullable | Remaining `ffprobe` fields: container name, `major_brand`, bit rate, frame rate, size, audio stream data *(per phase-03-videos/TD-05)* |
| created_at | timestamp | not null, auto-generated | `@CreateDateColumn`; the draft expiry is measured from it *(per phase-03-videos/TD-09)* |
| updated_at | timestamp | not null, auto-generated | `@UpdateDateColumn` |

**Relations:** Video → Channel (many-to-one, owning side via `channel_id`); Channel → Video (one-to-many, inverse side added to the `Channel` entity because the project rule `.claude/rules/nestjs-entities.md` requires both sides of every relationship; it changes no column or table)
**Indexes:** `(public_id)` — unique; `(status, created_at)` — serves the reconciliation sweep (expired drafts, stuck `processing`) *(plan-level choice)*
**Status transitions** *(per phase-03-videos/TD-06 revisions)*: `draft → processing` (API, one guarded `UPDATE … WHERE status = 'draft'` affecting one row); `processing → ready` and `processing → error` (worker); `draft → error` with reason `upload_expired` (sweep, after `VIDEO_DRAFT_EXPIRY_HOURS`); `processing → error` by the API when completing the multipart upload or the size check fails (plan-level extension of TD-06, which lists only the worker for this transition). Every other transition is rejected.
**Implementation notes:** `bigint` columns arrive from the driver as strings, so `declared_size_bytes` needs a numeric transformer (10,000,000,000 is well below 2^53); the migration is generated with `npm run migration:generate`, named `CreateVideos`, and `nestjs-project/src/database/migrations.integration-spec.ts` must list `videos` among its managed tables, drop `videos_status_enum` before the run and expect three migrations; `cleanAllTables` in `nestjs-project/src/test/create-test-data-source.ts` must delete `videos` before `channels`, otherwise every suite that cleans the database fails on the foreign key once a video exists.

### API Contracts

> Error responses follow the envelope `{ statusCode, error, message }` of `phase-02-auth/TD-07`. A missing or invalid access token is rejected by the global JWT guard with NestJS's default body (`{ "message": "Unauthorized", "statusCode": 401 }`, not a domain error). Field names that a TD does not spell out are plan-level choices in camelCase, matching the names `thumbnailUrl` and `expiresAt` fixed by `phase-03-videos/TD-08`. "Owner" means the authenticated user whose channel owns the video; every owner endpoint answers `404 VIDEO_NOT_FOUND` for a video of another channel, so existence is not leaked (the stance of `phase-03-videos/TD-08`, extended here to owner endpoints).

#### POST /videos (SI-03.7)

Starts an upload: creates the draft row and the S3 multipart upload *(per phase-03-videos/TD-02, TD-06)*. Keeps the global rate limit of 10 requests per minute (one call per upload).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer {access_token}

**Request body:**
- fileName: string, required — 1 to 255 characters; becomes `original_filename` and, without its extension, the initial `title`
- sizeBytes: integer, required — greater than 0; the upper bound is a domain rule (`VIDEO_TOO_LARGE`), not a DTO rule
- contentType: string, required — must be `video/mp4` or `video/quicktime` (domain rule `UNSUPPORTED_VIDEO_FORMAT`); it also decides the stored extension (`.mp4` or `.mov`), the file name never does

**Response 201:**
- publicId: string — 11 characters
- title: string
- status: string — always `draft`
- uploadId: string — the S3 multipart `UploadId`
- partSizeBytes: integer — `VIDEO_PART_SIZE_BYTES` (67,108,864), chosen by the server
- totalParts: integer — `ceil(sizeBytes / partSizeBytes)`, at most 150 at the 10 GB limit

**Error responses:**
- 400 VALIDATION_ERROR: body fails schema validation
- 401: missing or invalid access token
- 404 CHANNEL_NOT_FOUND: the authenticated user has no channel
- 413 VIDEO_TOO_LARGE: `sizeBytes` is greater than `VIDEO_MAX_SIZE_BYTES`
- 415 UNSUPPORTED_VIDEO_FORMAT: `contentType` is neither `video/mp4` nor `video/quicktime`

---

#### GET /videos/:publicId/upload (SI-03.8)

Returns the parts already stored, so a client can resume by sending only the missing ones *(per phase-03-videos/TD-02)*. Skips the global rate limit *(per phase-03-videos/TD-09)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- publicId: string
- uploadId: string
- partSizeBytes: integer
- totalParts: integer
- parts: array of `{ partNumber: integer, sizeBytes: integer, eTag: string }` — every page of S3 `ListParts` (at most 1,000 parts per page; `IsTruncated` and `NextPartNumberMarker` are followed)

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner
- 409 VIDEO_UPLOAD_NOT_ACTIVE: the video is not in `draft`

---

#### GET /videos/:publicId/upload/parts/:partNumber (SI-03.9)

Returns one presigned `UploadPart` URL, signed with the public storage endpoint and valid for `VIDEO_PART_URL_TTL_SECONDS` (900) *(per phase-03-videos/TD-02, TD-03, TD-09)*. A batch form is not part of this phase. Skips the global rate limit *(per phase-03-videos/TD-09)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Request path parameters:**
- partNumber: integer — 1 to `totalParts` of the video

**Response 200:**
- partNumber: integer
- url: string — presigned `PUT` URL; the browser sends the part bytes to it and reads the `ETag` response header
- expiresAt: string — ISO 8601 timestamp

**Error responses:**
- 400 VALIDATION_ERROR: `partNumber` is not an integer
- 400 INVALID_PART_NUMBER: `partNumber` is outside 1 to `totalParts`
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner
- 409 VIDEO_UPLOAD_NOT_ACTIVE: the video is not in `draft`

---

#### POST /videos/:publicId/upload/complete (SI-03.10)

Completes the multipart upload and hands the video to the queue *(per phase-03-videos/TD-02, TD-04, TD-06)*. Skips the global rate limit *(per phase-03-videos/TD-09)*.

Order of work (plan-level, built on the guarded transition of TD-06): (1) read `ListParts` and check the submitted list against it, with no state change; (2) guarded update `draft → processing`; (3) `CompleteMultipartUpload`; (4) `HeadObject` and compare its size with `declared_size_bytes`; (5) enqueue the job with `jobId` equal to the internal id. A failure in step 3 or 4 moves the video to `error` (`upload_complete_failed` or `upload_size_mismatch`).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer {access_token}

**Request body:**
- parts: array, required — 1 to 10,000 items of `{ partNumber: integer, eTag: string }`, both required; `partNumber` at least 1

**Response 202:**
- publicId: string
- status: string — `processing`

**Response 200:** same body, returned without any side effect when the video is already `processing` or `ready` (a repeated request does not touch storage)

**Error responses:**
- 400 VALIDATION_ERROR: body fails schema validation
- 400 INVALID_UPLOAD_PARTS: the submitted parts do not match what storage lists (missing part, wrong `eTag`, or a part count different from `totalParts`)
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner
- 409 VIDEO_UPLOAD_NOT_ACTIVE: the video is in `error`
- 422 UPLOAD_SIZE_MISMATCH: the stored object size differs from `declared_size_bytes`; the video is moved to `error`

---

#### GET /videos/:publicId (SI-03.14)

The owner's status and details; it is how a client follows `draft → processing → ready | error` *(per phase-03-videos/TD-06, TD-08)*. Skips the global rate limit so that polling is possible (plan-level extension of the TD-09 revision, which lists only the three upload endpoints).

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- publicId: string
- title: string
- status: string — `draft`, `processing`, `ready` or `error`
- failureReason: string or null — set only when `status` is `error`
- originalFilename: string
- durationSeconds: number or null
- width: integer or null
- height: integer or null
- videoCodec: string or null
- metadata: object or null — the remaining `ffprobe` fields
- thumbnailUrl: string or null — presigned GET URL of `thumb.jpg`, valid for `VIDEO_STREAM_URL_TTL_SECONDS`, present only when `status` is `ready` *(per phase-03-videos/TD-08)*
- createdAt: string — ISO 8601
- updatedAt: string — ISO 8601

**Error responses:**
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner

---

#### GET /videos/:publicId/stream (SI-03.15)

Public. Returns a presigned GET URL of the source object; the player reads it with `Range` requests and storage answers `206` *(per phase-03-videos/TD-08)*. Limited to `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` (120) requests per minute per client IP *(per phase-03-videos/TD-09)*.

**Request headers:** none required.

**Response 200:**
- url: string — valid for `VIDEO_STREAM_URL_TTL_SECONDS` (3600)
- expiresAt: string — ISO 8601

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown `publicId`, or the video is not `ready`
- 429: the public rate limit is exceeded (NestJS throttler default body)

---

#### GET /videos/:publicId/download (SI-03.16)

Public. Same as `stream`, but the URL is signed with `ResponseContentDisposition` set to `attachment` and the file name, so the browser saves the file *(per phase-03-videos/TD-08)*. Same public rate limit.

**Request headers:** none required.

**Response 200:**
- url: string — valid for `VIDEO_DOWNLOAD_URL_TTL_SECONDS` (900)
- expiresAt: string — ISO 8601

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown `publicId`, or the video is not `ready`
- 429: the public rate limit is exceeded

---

#### Validation Rules — Videos

- `fileName`: required string, 1 to 255 characters; when it goes into the `Content-Disposition` header, the characters `"`, `\`, CR, LF and other control characters are removed from the header copy while `original_filename` keeps the value as sent (plan-level hardening against header injection)
- `sizeBytes`: required integer, greater than 0; greater than `VIDEO_MAX_SIZE_BYTES` is `VIDEO_TOO_LARGE`
- `contentType`: required string; anything other than `video/mp4` and `video/quicktime` is `UNSUPPORTED_VIDEO_FORMAT`
- `partNumber` (path): integer; outside 1 to `totalParts` is `INVALID_PART_NUMBER`
- `parts` (body): array of 1 to 10,000 objects, each with integer `partNumber` of at least 1 and non-empty string `eTag`

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (not the owner) | Owner |
|----------|-----------|-------------------------------|-------|
| POST /videos | ✗ | ✓ (creates in their own channel) | ✓ |
| GET /videos/:publicId/upload | ✗ | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId/upload/parts/:partNumber | ✗ | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| POST /videos/:publicId/upload/complete | ✗ | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId | ✗ | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId/stream | ✓ (video `ready` only) | ✓ (video `ready` only) | ✓ (video `ready` only) |
| GET /videos/:publicId/download | ✓ (video `ready` only) | ✓ (video `ready` only) | ✓ (video `ready` only) |

The authenticated column needs a valid access token; a user who has one has a confirmed email, because the login of Phase 02 rejects unconfirmed accounts *(per phase-03-videos/TD-02)*. `stream` and `download` are `@Public()` *(per phase-03-videos/TD-08)*. The owner is resolved through the channel: `sub` of the JWT is the user id, and the channel is the row of `channels` whose `user_id` equals it.

### Error Catalog

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | Unknown `publicId`; owner endpoint called by a user who is not the owner; `stream` or `download` for a video that is not `ready` |
| CHANNEL_NOT_FOUND | 404 | The authenticated user has no channel (should not happen: the channel is created at registration) |
| VIDEO_TOO_LARGE | 413 | `sizeBytes` greater than `VIDEO_MAX_SIZE_BYTES` at the upload handshake |
| UNSUPPORTED_VIDEO_FORMAT | 415 | `contentType` is neither `video/mp4` nor `video/quicktime` |
| VIDEO_UPLOAD_NOT_ACTIVE | 409 | Upload status, part URL or completion requested for a video that is not in the state the operation needs (`draft`; completion also accepts `processing` and `ready` as a no-op) |
| INVALID_PART_NUMBER | 400 | `partNumber` outside 1 to `totalParts` |
| INVALID_UPLOAD_PARTS | 400 | The parts submitted at completion do not match what storage lists |
| UPLOAD_SIZE_MISMATCH | 422 | The stored object size differs from `declared_size_bytes` after `CompleteMultipartUpload` |

Validation failures of DTOs keep the existing `VALIDATION_ERROR` (400) of `phase-02-auth/TD-07`. Unexpected storage or queue failures are not mapped to a domain error and surface as NestJS's default 500, the same as every other unexpected error in the project today.

#### Failure reasons stored in `videos.failure_reason`

These are values of a column, not HTTP codes; `error` is a status of the video, not a response.

| Value | Set by | Meaning |
|-------|--------|---------|
| upload_expired | sweep | A `draft` stayed `VIDEO_DRAFT_EXPIRY_HOURS` without a completed upload; the multipart upload was aborted *(per phase-03-videos/TD-06, TD-09)* |
| upload_complete_failed | API | `CompleteMultipartUpload` failed after the video moved to `processing` *(plan-level)* |
| upload_size_mismatch | API | The stored object size differs from the declared size *(plan-level)* |
| unsupported_media | worker | `ffprobe` cannot read the file, or its `format_name` is outside the `mov,mp4,m4a,3gp,3g2,mj2` family; raised as `UnrecoverableError` *(per phase-03-videos/TD-05)* |
| no_video_stream | worker | The file has no video stream; `UnrecoverableError` *(per phase-03-videos/TD-05)* |
| content_type_mismatch | worker | `major_brand` is inconsistent with the declared content type; `UnrecoverableError` *(per phase-03-videos/TD-05)* |
| processing_failed | worker | A transient error persisted through `VIDEO_PROCESSING_ATTEMPTS` attempts *(per phase-03-videos/TD-09)* |

### Events/Messages

#### video-processing / process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

`videoId` is the video's internal UUID (`videos.id`), never the `public_id`; it is also the BullMQ `jobId` *(per phase-03-videos/TD-04, TD-07)*. The queue is `video-processing` and the job name `process-video`; both names are plan-level choices.

**Producer:** `VideosService` when an upload completes (`POST /videos/:publicId/upload/complete`) and the reconciliation sweep when it re-enqueues (per `phase-03-videos/TD-04`, `TD-06`)
**Consumer:** `VideoProcessor` in the worker entrypoint `src/worker/`, started by the `video-worker` Compose service (per `phase-03-videos/TD-04`, `TD-05`)
**Trigger:** the video has just moved `draft → processing`, or the sweep found a `processing` video with no job in the waiting, active or delayed states
**Delivery semantics:** at-least-once (a stalled job is redelivered); the consumer is idempotent because it only applies `processing → ready | error` and does nothing when the video is no longer `processing` (per `phase-03-videos/TD-06`)

**Job options** *(per phase-03-videos/TD-04, TD-09)*: `jobId` = `videoId`; `attempts` = `VIDEO_PROCESSING_ATTEMPTS` (3); `backoff` = `{ type: 'exponential', delay: VIDEO_PROCESSING_BACKOFF_MS }` (30,000 ms, so 30 s and then 60 s); `removeOnComplete: true`; `removeOnFail: { count: 1000 }`. Worker `concurrency` = `VIDEO_WORKER_CONCURRENCY` (1). A job that cannot succeed (`unsupported_media`, `no_video_stream`, `content_type_mismatch`) throws `UnrecoverableError` and moves to the failed set after one attempt.

**Outcomes the processor applies:**

| Outcome | Database effect |
|---------|-----------------|
| `ffprobe` and thumbnail succeed | `processing → ready`; sets `duration_seconds`, `width`, `height`, `video_codec`, `metadata`, `thumbnail_key` |
| `UnrecoverableError` | `processing → error` with the matching `failure_reason` |
| Attempts exhausted on a transient error (the worker `failed` event with no attempts left) | `processing → error` with `processing_failed` |

#### Reconciliation sweep (scheduled task, not a queue message)

Runs in the worker process every `VIDEO_RECONCILE_INTERVAL_SECONDS` (300) with an in-process timer, so no scheduler dependency is added (plan-level choice; several workers running it at once is harmless because every transition is guarded and a duplicate enqueue with the same `jobId` is a no-op while the job waits). Two duties *(per phase-03-videos/TD-06, TD-09)*:

- **Expired drafts:** a `draft` older than `VIDEO_DRAFT_EXPIRY_HOURS` (24) gets `AbortMultipartUpload` and moves to `error` with `upload_expired`.
- **Stuck `processing`:** a `processing` video with no job in the waiting, active or delayed states has any retained completed or failed job with its id removed, and is enqueued again.

---

<!-- phase-a-complete -->

## Dependency Map

```
SI-03.1 (root)
└── SI-03.2 — depends on SI-03.1 (the rebuilt image is the one the new services run next to)
    └── SI-03.3 — depends on SI-03.2 (the Compose services and keys exist before the application reads them)
        ├── SI-03.4 — depends on SI-03.3 (configuration namespaces exist before the module and entity)
        └── SI-03.5 — depends on SI-03.3 and also SI-03.2 (the storage namespace and SDK packages exist; the real storage runs for its tests)
            ├── SI-03.6 — depends on SI-03.5 and also SI-03.4 (entity and module exist; `sourceKey` builds `storage_key`)
            │   └── SI-03.7 — depends on SI-03.6 (draft creation and domain exceptions exist)
            │       ├── SI-03.8 — depends on SI-03.7 (an open upload can be created)
            │       ├── SI-03.9 — depends on SI-03.7 (an open upload can be created)
            │       └── SI-03.10 — depends on SI-03.7 and also SI-03.5, SI-03.3 (an open upload with stored parts exists; queue configuration and storage methods exist)
            │           ├── SI-03.14 — depends on SI-03.10 (the status machine and stored details exist to be read)
            │           └── SI-03.15 — depends on SI-03.10 (videos reach `ready` through the status machine)
            │               └── SI-03.16 — depends on SI-03.15 (it reuses `getReadyOrFail`, `SignedUrlDto` and the public throttle)
            │                   └── SI-03.17 — depends on SI-03.16 and also SI-03.14 (all seven routes and their decorators exist)
            │                       └── SI-03.18 — depends on SI-03.17 and also SI-03.13 (the worker and the sweep run; the document and routes are final)
            │                           └── SI-03.19 — depends on SI-03.18 (the documented behavior exists and has been exercised)
            └── SI-03.11 — depends on SI-03.5 and also SI-03.1 (FFmpeg is in the image; the storage service issues the URL the URL-reading test uses)
                └── SI-03.12 — depends on SI-03.11 and also SI-03.10 (the queue, producer and status service exist; the media service exists)
                    └── SI-03.13 — depends on SI-03.12 (the worker module and queue service are wired in the worker)
```

Every dependency of an SI is listed on its own line; the tree parent is its latest prerequisite. SI-03.1 to SI-03.6 are infrastructure, configuration, data and storage; SI-03.7 to SI-03.10 are the upload endpoints; SI-03.11 to SI-03.13 are the media service, the worker and the sweep; SI-03.14 to SI-03.16 are the read endpoints; SI-03.17 to SI-03.19 close the phase with the OpenAPI document, the end-to-end proof and the AI documentation. SI-03.11 can be built in parallel with SI-03.7 to SI-03.10 once SI-03.5 exists.

---

## Deliverables

- [ ] SI-03.1 — Install a Pinned FFmpeg in the Dev Image and Normalize Line Endings
- [ ] SI-03.2 — Add Redis, the Storage Server and the Bucket Bootstrap to Docker Compose
- [ ] SI-03.3 — Pin the New Dependencies and Add the Storage, Queue and Video Configuration
- [ ] SI-03.4 — Video Entity, Migration and Module Skeleton
- [ ] SI-03.5 — Storage Module with Multipart, Presigning and Object Access
- [ ] SI-03.6 — Domain Exceptions, Public Identifier and Draft Creation
- [ ] SI-03.7 — Endpoint POST /videos
- [ ] SI-03.8 — Endpoint GET /videos/:publicId/upload
- [ ] SI-03.9 — Endpoint GET /videos/:publicId/upload/parts/:partNumber
- [ ] SI-03.10 — Endpoint POST /videos/:publicId/upload/complete
- [ ] SI-03.11 — Media Service: ffprobe, Container Validation and Thumbnail
- [ ] SI-03.12 — Worker Entrypoint, Compose Service and Video Processor
- [ ] SI-03.13 — Reconciliation Sweep
- [ ] SI-03.14 — Endpoint GET /videos/:publicId
- [ ] SI-03.15 — Endpoint GET /videos/:publicId/stream
- [ ] SI-03.16 — Endpoint GET /videos/:publicId/download
- [ ] SI-03.17 — OpenAPI Document, Exported Spec and Manual Request Examples
- [ ] SI-03.18 — End-to-End Flow, Proportional Large Upload and the 10 GB Manual Script
- [ ] SI-03.19 — AI Documentation: CLAUDE.md Files and Architecture Diagram

**Full test suites:**

- [ ] Backend tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass with the `video-worker` service running (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`docker compose exec nestjs-api npx tsc --noEmit`, exit code 0)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] The opt-in large upload test passes (`docker compose exec -e RUN_LARGE_UPLOAD_TEST=true nestjs-api npm run test:e2e -- videos-large-upload`)
- [ ] `docker compose up -d` starts `db`, `mailpit`, `redis`, `storage`, `storage-init`, `nestjs-api` and `video-worker`, and `docker compose ps -a` shows `storage-init` exited with code 0
- [ ] The 10 GB manual script completes and its measurements are recorded in `progress.md` (`scripts/upload-10gb.sh`, run on the host)
