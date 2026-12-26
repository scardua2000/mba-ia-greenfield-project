# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 16/19 completed

### SI-03.1 — Install a Pinned FFmpeg in the Dev Image and Normalize Line Endings
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written and checked: `nestjs-project/Dockerfile.dev` pins `ffmpeg=7:5.1.9-0+deb12u1`; `.gitattributes` has `*.sh text eol=lf` (checked with `git check-attr` on a probe `.sh`: `text: set`, `eol: lf`).
  - Evidence (user's terminal): `docker compose build nestjs-api` passed with FFmpeg 5.1.9; `ffprobe -version` exit 0.
  - Evidence (`git ls-files --eol`, run from the repository root, path with the `nestjs-project/` prefix): `nestjs-project/docker/storage-init.sh` shows `i/lf  w/lf  attr/text eol=lf`. Run from inside `nestjs-project/` the path must be `docker/storage-init.sh`; with the prefix it prints nothing (this was the empty output the user saw).
  - Evidence (`npm test`, criterion 4): `docker compose exec nestjs-api npm test` => 23 suites, 144 tests passed, exit 0. `npx tsc --noEmit` exit 0; `eslint` clean on the new files.
  - Failure found on the first `npm test` in the user's terminal (2 suites, 6 tests: `auth.service.integration-spec` hook timeout of 5000 ms; `migrations.integration-spec` deadlock and `relation "channels" already exists`). Cause: the suite is not safe against two Jest processes at once. All suites share the database `streamtube` and Mailpit; the auth suites run `synchronize` and the migrations suite drops and recreates the tables, so a second concurrent run blocks DDL (timeout), deadlocks and collides on `CREATE TABLE`. The API was not the cause (the `nestjs-api` container only runs `tail -f /dev/null` and holds no DB connection). Reproduced on purpose with two simultaneous runs from an empty schema (same timeouts), and a single run, also from an empty schema, passed, which rules out a short timeout or a cold schema.
  - Fix (no test weakened): Jest `globalSetup`/`globalTeardown` (`src/test/global-setup.ts`, `src/test/global-teardown.ts`, wired in the `jest` block of `package.json`) take a Postgres session advisory lock (key 730301) for the whole run. A second `npm test` prints `Another test run is using the shared database; waiting for it to finish...` and waits (up to 15 min) instead of colliding; the lock is released when the first run ends or its process dies. If no database is reachable the setup skips the lock. Verified: two concurrent runs of the auth and migrations suites from an empty schema both passed 27/27, the second one waiting.
  - Procedure: run one `npm test` at a time per database; the API may stay up (it is a separate process and not used by these suites).

### SI-03.2 — Add Redis, the Storage Server and the Bucket Bootstrap to Docker Compose
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written and checked: `compose.yaml` (services `redis`, `storage`, `storage-init`, volumes `redis-data` and `storage-data`, `nestjs-api` depends on `redis` and `storage-init`), `docker/storage-init.sh`, `.env.example`; the compose file parses as YAML and every `${VAR}` it uses exists in `.env.example`.
  - Verified outside Compose with `docker run`: the script run from a separate container (alias `http://<storage>:9000`) exits 0 twice, creates the bucket and applies the CORS rule; a part `PUT` with `Origin: http://localhost:3001` returns `ETag` exposed, and another origin gets no `Access-Control-Allow-Origin`. This closes the open point of the research (it had only run inside the storage container).
  - The root credentials in `.env.example` are `streamtube` / `streamtube-secret` (17 characters; the plan only required more than 8).
  - Evidence (user's terminal): `docker compose up -d` started everything with `redis`, `storage` and `db` healthy and `storage-init` `Exited (0)`; `redis-cli config get maxmemory-policy` => `noeviction`, `appendonly` => `yes`; `curl http://localhost:9000/minio/health/live` => 200; `docker compose run --rm storage-init` exit 0 on the second run; after `docker compose down -v` + `up -d` the bucket and CORS were recreated and `storage-init` exited 0.
  - Bucket and CORS check: `mcli` inside the `storage` container has no alias, so the plain `mcli ls local` / `mcli cors get local/videos` answered `Access Denied`. Checked with the alias set in the same command: `docker compose exec storage sh -c 'mcli alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" && mcli ls local && mcli cors get local/videos'` => bucket `videos/` listed and CORS rule with `AllowedOrigin http://localhost:3001`, methods `PUT`, `GET`, `HEAD`, `AllowedHeader *`, `ExposeHeader ETag`. The acceptance criterion in `phase-03-videos.md` was rewritten to this command; the `storage-init` log (`mcli cors get` at the end of the script) and the second run with exit 0 are the complementary proof.

### SI-03.3 — Pin the New Dependencies and Add the Storage, Queue and Video Configuration
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/config/storage.config.ts`, `queue.config.ts`, `videos.config.ts` (`registerAs`, `parseInt`, defaults of the plan table), `src/config/env.validation.ts` (all keys of the table; `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` required, `VIDEO_PART_SIZE_BYTES` minimum 5242880), `src/app.module.ts` (three configs in `load`), `.env.example` (complete canonical set), `compose.yaml` (`nestjs-api` receives the new keys), `package.json` and `package-lock.json`. Tests: `src/config/videos.config.spec.ts` (new) and `src/config/env.validation.integration-spec.ts` (extended; its base fixture now carries the four required storage keys).
  - Evidence: `npm ls` => `@aws-sdk/client-s3@3.1195.0`, `@aws-sdk/s3-request-presigner@3.1195.0`, `bullmq@6.9.0`, `@nestjs/bullmq@11.0.5`, `ioredis@6.2.0`, and `package.json` holds the same exact versions. `npx jest src/config` => 3 suites, 20 tests passed. Missing `STORAGE_ACCESS_KEY` is named in the validation error; `VIDEO_PART_SIZE_BYTES=1000` is rejected; with only the required keys `videosConfig()` returns `10000000000`, `67108864` and `1` as numbers.
  - Divergence 1 (dependency): `npm install` of `ioredis@6.2.0` fails with `ERESOLVE` because `typeorm@0.3.28` declares `ioredis ^5.0.4` as an optional peer (only used by its Redis query cache, which this project does not use). Resolved with an `overrides` block in `package.json` (`"typeorm": { "ioredis": "$ioredis" }`) instead of `--legacy-peer-deps`, so the exact version of the plan stays and no other peer check is relaxed. `npm ls` shows `typeorm -> ioredis@6.2.0 deduped`.
  - Divergence 2 (`compose.yaml`): the plan lists `.env.example` only, but `phase-03-videos/TD-10` requires every new key to go through `compose.yaml`; the keys are passed to `nestjs-api` as `${KEY:-default}` (secrets without default). Consequence to know: values in the container environment win over `.env` for `docker compose exec`, so after editing one of these keys in `.env` run `docker compose up -d` to recreate `nestjs-api`.
  - The local, git-ignored `nestjs-project/.env` had none of the new keys; they were appended (values of `.env.example`) so `npm test` and the application boot validation keep working. Anyone with an older `.env` must do the same (copy the new block of `.env.example`).
  - Library docs: the `context7` MCP tool required by the project `CLAUDE.md` is not available in this session; the API usage follows `library-refs.md` (the source the plan names) and the published types.

### SI-03.4 — Video Entity, Migration and Module Skeleton
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/entities/video.entity.ts` (`VideoStatus`, every column of the Data Model, `@Index(['status', 'created_at'])`, many-to-one to `Channel`), `src/videos/entities/bigint-number.transformer.ts`, `src/channels/entities/channel.entity.ts` (inverse `videos`), `src/database/migrations/1798237738678-CreateVideos.ts` (generated by `npm run migration:generate`, only formatted by ESLint/Prettier), `src/videos/videos.module.ts` (+ `AppModule`), `src/test/create-test-data-source.ts` (`cleanAllTables` deletes `videos` before `channels`). Tests: `src/videos/entities/video.entity.integration-spec.ts`, `src/videos/videos.module.spec.ts`, `src/database/migrations.integration-spec.ts` (extended).
  - Evidence: against a database migrated with the two earlier migrations, `migration:run` created `videos` with all columns, the unique constraint on `public_id`, the index on `(status, created_at)` and the foreign key to `channels`; `migration:revert` dropped `videos` and `videos_status_enum`; `migration:run` created them again; `migration:generate` right after printed `No changes in database schema were found`. Entity suite covers unique `public_id`, default `draft`, invalid status rejected by the database (`22P02`), unknown `channel_id` rejected (`23503`), `10000000000` read back as a number, nullable columns, jsonb round trip, both relation sides and `cleanAllTables` with a video present.
  - Divergence 3 (entity): the first generated migration was correct, but a second `migration:generate` produced a spurious enum re-creation while the column had `enumName: 'videos_status_enum'`. That name is already the TypeORM default for table `videos`, column `status`, so the option was removed; the second `generate` then reported no changes. The throw-away migration was reverted and deleted; `CreateVideos` was not edited.
  - Divergence 4 (existing specs): because `Channel` now has the inverse side to `Video`, every test `DataSource` that lists `Channel` must also list `Video` or TypeORM fails with a missing metadata error. `Video` was added to the `ALL_ENTITIES` array of the ten existing specs that build one (auth, users and channels modules, services and entities).
  - Divergence 5 (migrations spec): extending the spec with `videos` exposed a deadlock in its own `beforeAll`: the `DROP TABLE ... CASCADE` statements ran in parallel (`Promise.all`) on a connection pool, and once `videos` references `channels` two drops lock each other. They now run one at a time, children before parents. The old second test (revert removes token tables) is kept as a third test, after the new revert test for `videos`.
  - The migration timestamp `1798237738678` comes from the container clock (the date of this environment), later than the previous two; order is preserved.

### SI-03.5 — Storage Module with Multipart, Presigning and Object Access
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/storage/storage.service.ts` (two `S3Client`, `forcePathStyle: true`: internal for server calls and `presignGetInternal`, public for `presignUploadPart` and `presignGet`; multipart create/list/complete/abort, `getObjectSize`, `putObject`; clients destroyed on module destroy), `src/storage/storage-keys.util.ts`, `src/storage/storage.module.ts`. Tests: `src/storage/storage.service.integration-spec.ts` (real storage server), `storage-keys.util.spec.ts`, `storage.module.spec.ts` and, beyond the plan, `storage.service.spec.ts` (unit, mocked client).
  - Evidence: `npx jest src/storage` => 4 suites, 30 tests passed. Against the real server: a two-part upload (5 MiB + 10 bytes) through presigned URLs, `listParts` returning both parts with sizes and ETags, completion (also with parts given out of order) and `getObjectSize` equal to the sum; `abortMultipartUpload` makes the upload disappear from `ListMultipartUploads` with the key as `Prefix`; the part URL host equals `STORAGE_PUBLIC_ENDPOINT` and `expiresAt` is `ttlSeconds` after the call; ranged GET returns `206` with `Content-Range`; the download name produces `attachment; filename="…"` and a name with `"`, backslash and a line break comes back cleaned with no injected header; the same URL with another `Host` returns `403`; `getObjectSize` is `null` for a missing key; `putObject` is found afterwards; `sourceKey('abc','video/quicktime')` is `videos/abc/source.mov`. The unit spec covers `listParts` pagination (`IsTruncated` / `NextPartNumberMarker`), which the integration test cannot reach (it needs more than 1,000 parts).
  - Divergences in the contract the plan left open: (a) `presignGetInternal` returns `{ url, expiresAt }`, like the two public ones, so the worker reads `.url`; (b) `presignGet` options also accept `contentType`; without it `ResponseContentType` is inferred from the download file name (`.mov` => `video/quicktime`, otherwise `video/mp4`), because `getDownloadUrl` (SI-03.16) passes only `downloadFileName`; a file name that is empty after cleaning becomes `video`; (c) `abortMultipartUpload` is idempotent: `NoSuchUpload` is swallowed (the sweep of SI-03.13 needs to ignore an upload that is already gone) and any other error is rethrown; (d) `sourceKey` throws for a content type other than `video/mp4` and `video/quicktime` instead of guessing an extension.
  - `StorageModule` reads `storageConfig` through the global `ConfigModule`; it is not imported anywhere yet (SI-03.6 adds it to `VideosModule`). The integration spec writes under `integration-tests/<uuid>/` in the real bucket and deletes what it created.

### SI-03.3 to SI-03.5 — suite results
- `npm test` (inside `nestjs-api`): 30 suites, 201 tests passed. `npx tsc --noEmit` exit 0. ESLint on `{src,apps,libs,test}/**/*.ts` without `--fix`: exit 0. `npm run test:e2e -- --runInBand`: 3 suites, 52 tests passed.
- `npm run test:e2e` without `--runInBand` (its jest-e2e config runs files in parallel) timed out in the `swagger.e2e-spec.ts` `beforeAll` (5 s, cold ts-jest compile with three workers); the project `CLAUDE.md` already says to always run it in band. `test/jest-e2e.json` does not have the advisory-lock `globalSetup` of SI-03.1, so an e2e run and `npm test` at the same time are still not serialized (not changed here).

### SI-03.6 — Domain Exceptions, Public Identifier and Draft Creation
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/common/exceptions/domain.exception.ts` (the eight exceptions of the Error Catalog with the catalog's code, status and a fixed message), `src/videos/public-id.util.ts` (11 characters, 6 bits per character from `crypto.randomBytes`, so the 64 symbols are equally likely), `src/channels/channels.service.ts` (`findByUserId`), `src/videos/videos.service.ts` (`resolveChannel`, `getOwnedVideoOrFail`, `createDraft`), `src/videos/videos.module.ts` (imports `ChannelsModule` and `StorageModule`).
  - Tests: `public-id.util.spec.ts` (length, alphabet, no duplicate in 10,000 values, every symbol reachable at every position), `videos.service.spec.ts` (mock repository: size and format rejections without inserting, title and key per content type, collision retry, exhaustion after five attempts as a plain `Error`, a unique violation on another column is not retried), `videos.service.integration-spec.ts` (persisted columns and defaults, `.mov` key, ownership lookup 404 for another channel and for an unknown id), `channels.service.integration-spec.ts` (`findByUserId` for a user with a channel, one without, and an unknown id).
  - Divergence: `getOwnedVideoOrFail` is one query joined through the channel (`where: { public_id, channel: { user_id } }`) instead of `resolveChannel` plus a comparison, so the owner is still the channel of the JWT user and a user without a channel gets `404 VIDEO_NOT_FOUND` on the owner routes; `CHANNEL_NOT_FOUND` comes only from `createDraft` (POST /videos). `createDraft` checks the size, then the format, then the channel, so a bad request is rejected before touching the database.

### SI-03.7 — Endpoint POST /videos
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/dto/create-video.dto.ts`, `src/videos/dto/start-upload-response.dto.ts`, `src/videos/videos.controller.ts` (`@Post()`, `@HttpCode(201)`, only delegates), `VideosService.startUpload`. The route has no `@SkipThrottle()`, so it keeps the global limit of 10 requests per minute.
  - Tests: `videos.service.spec.ts` and `videos.service.integration-spec.ts` (the row stores the `uploadId`, the multipart upload exists on the storage server, `totalParts` is 1 for a small file and 150 for the 10 GB limit, a storage failure leaves the draft without `upload_id`), and `test/videos-start-upload.e2e-spec.ts` (scenarios 1.1 to 3.2 of `specs/videos-start-upload.plan.md`, including 413, 415, the unknown-property 400 and the eleventh call answering 429).
  - Divergence: `@ApiBearerAuth('access-token')` is on each handler and not on the controller class as the plan says, because `GET /videos/:publicId/stream` and `/download` (SI-03.15, SI-03.16) are `@Public()` and the project rule forbids `@ApiBearerAuth` on a public route.

### SI-03.8 — Endpoint GET /videos/:publicId/upload
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/dto/upload-state-response.dto.ts`, `VideosService.getUploadState`, the `@SkipThrottle()` handler in `videos.controller.ts`. The `parts` come straight from `StorageService.listParts`, which follows every page.
  - Tests: `videos.service.integration-spec.ts` (no parts for a new upload, both parts with size and the eTag storage returned, 404 for another channel and an unknown id, 409 for `processing`, `ready` and `error`) and `test/videos-upload-state.e2e-spec.ts` (including twelve calls in a minute all answering 200).
  - Addition to the plan: when the upload disappears between reading the row and listing the parts (`NoSuchUpload`, a concurrent completion), the answer is `409 VIDEO_UPLOAD_NOT_ACTIVE` instead of a 500.

### SI-03.9 — Endpoint GET /videos/:publicId/upload/parts/:partNumber
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/dto/part-url-response.dto.ts`, `VideosService.getPartUrl`, the `@SkipThrottle()` handler with `@Param('partNumber', ParseIntPipe)` (a non-integer is a `BadRequestException`, which the existing filter turns into `VALIDATION_ERROR`). The API signs the URL and never receives the bytes.
  - Tests: `videos.service.integration-spec.ts` (host equals `STORAGE_PUBLIC_ENDPOINT`, expiry within 899 to 901 s, a part sent through the URL returns an eTag, part numbers 0, 2 and -3 rejected, 404 and 409) and `test/videos-upload-part-url.e2e-spec.ts` (expiry between 870 and 930 s, the PUT answering 200 with `ETag`, `abc` as `VALIDATION_ERROR`, twelve calls answering 200). The check order is ownership (404), then state (409), then range (400), so a non-draft video answers 409 even for a bad part number.

### SI-03.10 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/video-status.service.ts` (`VideoStatusService`, the only place that changes `status`, with the exported `isTransitionAllowed`), `src/videos/video-queue.service.ts` (`enqueue`, `hasLiveJob`, `removeFinishedJob`), `src/videos/dto/complete-upload.dto.ts`, `src/videos/dto/complete-upload-response.dto.ts`, `VideosService.completeUpload`, the `@SkipThrottle()` handler with `@HttpCode(202)` and a pass-through `@Res` that switches to 200 when nothing was accepted, `BullModule.forRootAsync` in `AppModule` and `BullModule.registerQueue({ name: 'video-processing' })` in `VideosModule`.
  - Tests: `video-status.service.spec.ts` (all 16 pairs of statuses: the 4 allowed pass, the other 12 are rejected), `video-status.service.integration-spec.ts` (one winner out of ten concurrent `startProcessing` calls; `markReady` and `markError` act only from the allowed status), `video-queue.service.integration-spec.ts` (real Redis: `jobId`, `attempts` 3, exponential backoff 30000 ms, `removeOnComplete` true, `removeOnFail` count 1000; a second `enqueue` is a no-op; after `removeFinishedJob` the id can be added again), `videos.service.spec.ts` and `videos.service.integration-spec.ts` (real database, storage and Redis: the full path, a repeated request with storage's complete called once and one job, six concurrent requests with exactly one accepted, invalid parts leaving a draft and no job, size mismatch to `error` / `upload_size_mismatch`, the injected `CompleteMultipartUpload` failure to `error` / `upload_complete_failed`, an enqueue failure leaving the video `processing`, 409 and 404), and `test/videos-complete-upload.e2e-spec.ts` (three concurrent requests answering `[200, 200, 202]`, twelve calls answering one 202 and eleven 200, no 429).
  - Order of the work follows the plan: list parts and compare, guarded `draft` to `processing`, complete, `HeadObject` size check, clear `upload_id`, enqueue with `jobId` equal to the video UUID. The guarded update is a single `UPDATE ... WHERE id AND status IN (...)` and a transition is won only when exactly one row changes.
  - Additions to the plan, all from the concurrency requirement: (a) when a concurrent request already completed the upload, `ListParts` answers `NoSuchUpload`; the loser reloads the row and answers 200 with the current status instead of a 500. This window exists by construction (a request can read the row as `draft` and call `ListParts` after the winner completed the upload); it is covered by a unit test that injects `NoSuchUpload`, and the real concurrent runs (six requests in the integration spec, three in the e2e) never needed to hit it, so it was not observed against the real server; (b) `CompleteMultipartUpload` receives the eTags storage listed, not the submitted ones, which were only used for the comparison; (c) the comparison also rejects a repeated part number and a number outside `1..totalParts`; (d) `markError` throws a plain `Error` when asked to leave from a status that cannot move to `error`, so a wrong caller fails loudly.
  - Integration tests replace the `video-processing` queue provider with a queue of a unique name on the same real Redis, so jobs of the test cannot be consumed by a `video-worker` that may be running later; the e2e specs use the real queue and remove the jobs of the videos they created. No Jest open-handle warning appeared in `npm test` or in `npm run test:e2e`, so no `onApplicationShutdown` hook was added to `VideoQueueService`.

### SI-03.6 to SI-03.10 — suite results and contract
- `npm test` (inside `nestjs-api`): 36 suites, 331 tests passed. `npx tsc --noEmit` exit 0. ESLint on `{src,apps,libs,test}/**/*.ts` without `--fix`: exit 0 (23 warnings that already existed in the auth specs). `npm run test:e2e -- --runInBand`: 7 suites, 84 tests passed (the four new route specs are 32 of them).
- Shared test helpers added: `src/test/presigned-http.ts` (sends to a presigned URL through `STORAGE_ENDPOINT` with the signed `Host`), `src/test/videos-fixtures.ts`, `test/videos-e2e.helpers.ts` (boot, login, MP4 generated with FFmpeg's `lavfi`, cleanup of rows, jobs and objects between tests; it does not match the e2e `testRegex`).
- `nestjs-project/openapi.json` was re-exported with `npm run openapi:export`: 500 added lines, none removed, with the four routes and their status codes as in the API Contracts (`POST /videos` 201/400/401/404/413/415; `GET .../upload` 200/401/404/409; `GET .../parts/{partNumber}` 200/400/401/404/409; `POST .../complete` 200/202/400/401/404/409/422). The request schemas in that file are empty objects, as the ones of the auth routes already were: the export runs under `ts-node`, which does not apply the `@nestjs/swagger` plugin. The response DTOs carry explicit `@ApiProperty` and are complete. `next-frontend/openapi.json` was not synced (the sync script is host-only and outside this scope).
- Not done here by design: the `video-worker` service and the processor (SI-03.12), so a completed video stays `processing` until then; the reconciliation sweep that re-enqueues a `processing` video without a job (SI-03.13).

### SI-03.11 — Media Service: ffprobe, Container Validation and Thumbnail
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/media/media.service.ts` (`probe`, `extractThumbnail`), `media.validation.ts` (`validateContainer`, `thumbnailInstant`), `media.errors.ts` (`UnsupportedMediaError` with a `reason`), `process.util.ts` (`runProcess`, no shell, the source is one argument), `media.module.ts`, `src/test/media-fixtures.ts` (files generated with FFmpeg). Tests: `media.validation.spec.ts`, `process.util.spec.ts`, `media.service.integration-spec.ts` (real ffprobe and ffmpeg).
  - Only an output ffprobe prints when it reached the bytes and they are not a MOV or MP4 (`Invalid data found when processing input`, `moov atom not found`) becomes `UnsupportedMediaError`. Any other failure (HTTP 403/404, connection refused, DNS, timeout) is rethrown so the job is retried and a good video is not condemned.
  - A MOV and an MP4 share `format_name`; only `major_brand` tells them apart: `qt  ` is MOV, every other brand is treated as MP4 until real camera and phone files define the list (TD-05, open point 1). The thumbnail is taken at about 10 % of the duration, never before 1 s and never past the end, scaled down to 1280 px wide at most.

### SI-03.12 — Worker Entrypoint, Compose Service and Video Processor
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/worker/main.ts` (standalone application context, no HTTP port), `worker.module.ts`, `video.processor.ts` (`@Processor('video-processing')`), `src/config/config-module.options.ts`, `src/database/typeorm-async.options.ts` and `src/videos/bull-async.options.ts` (extracted from `AppModule` so the API and the worker share one configuration), `VideosModule` now exports `VideoStatusService` and `VideoQueueService`, `package.json` scripts `start:worker` and `start:worker:dev`, `compose.yaml` (`video-worker` service on the same image as `nestjs-api`, and an `x-videos-environment` anchor shared by both so the keys are written once).
  - Flow: presigned internal GET, `probe`, `validateContainer`, thumbnail to a temporary directory, `putObject`, then `markReady` (guarded from `processing`). The temporary directory is always removed. A video that is not `processing` (or no longer exists) is ignored, so a duplicated job is harmless.
  - A file that can never be processed (`unsupported_media`, `no_video_stream`, `content_type_mismatch`) goes to `error` with that reason and the job fails with `UnrecoverableError` (one attempt). Any other failure is retried with the queue's backoff; when the attempts are exhausted the `failed` handler marks the video `error` / `processing_failed`. `VIDEO_WORKER_CONCURRENCY` is applied to the worker in `onModuleInit`.
  - Tests: `video.processor.spec.ts` (mocks), `video.processor.integration-spec.ts` (14 tests on real database, Redis, storage and FFmpeg: valid MP4 and MOV to `ready` with a JPEG thumbnail, a 1920 px video scaled to 1280, MP4 declared MOV and the reverse, text file, audio-only file, a deleted source retried until `processing_failed`, `ready`/`error`/`draft` videos untouched, unknown video, concurrency applied), `worker.module.spec.ts`.
  - Evidence: `docker compose up -d video-worker` compiles in watch mode (about 2 minutes cold) and logs `Consuming "video-processing" with concurrency 1` and `video-worker started; no HTTP port is open`. The log of an earlier run of the service shows videos reaching `ready` and the three rejection reasons. The exit status seen earlier in `docker compose ps` was a `SIGTERM` from a stop, not a crash. The service is left stopped after the checks so the e2e specs, which use the real queue, are not consumed by it.
  - Review fix: the integration spec built its `Worker` without the job type, which produced an `any` warning in ESLint; it is now `Worker<ProcessVideoJobData>` (no new warning).

### SI-03.13 — Reconciliation Sweep
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/worker/reconciliation.service.ts` (runs on a timer every `VIDEO_RECONCILE_INTERVAL_SECONDS` inside the worker), registered in `WorkerModule`.
  - Pass 1 (`expireDrafts`): drafts older than `VIDEO_DRAFT_EXPIRY_HOURS` get their multipart upload aborted (idempotent, see SI-03.5) and move to `error` / `upload_expired` through the guarded transition from `draft`. Pass 2 (`requeueStuckProcessing`): a `processing` video with no live job has its finished job removed and is enqueued again. Both read in batches of 100 with keyset pagination on the id, so a draft that lost its transition to a concurrent request is not read again and the loop cannot spin.
  - A pass called while another is running returns the running one; a failure in one pass is logged and does not stop the other nor crash the worker; `onModuleDestroy` clears the timer and waits for a pass in progress. Several workers sweeping at once is harmless because every transition is guarded and `enqueue` of an id that already has a job is a no-op.
  - Tests: `reconciliation.service.spec.ts` (including the failure paths: the `db down` / `redis down` ERROR lines in the suite output come from those tests) and `reconciliation.service.integration-spec.ts` (real database, Redis and storage). The log of the running service shows a first pass: `Reconciliation: 0 draft(s) expired, 0 video(s) re-enqueued`.

### SI-03.11 to SI-03.13 — suite results
- Run with the three SIs uncommitted (the media, worker and reconciliation files and the `AppModule` refactor were untracked or modified). `npm test` (inside `nestjs-api`, foreground, 198 s): 44 suites, 443 tests passed. `npm run test:e2e -- --runInBand` (98 s): 7 suites, 84 tests passed. `npx tsc --noEmit` exit 0. ESLint on `{src,apps,libs,test}/**/*.ts` without `--fix`: exit 0, 0 errors, 23 warnings, all in the auth specs as before.
- Helper change in `src/test/videos-fixtures.ts`: `cleanStorageOfVideos` also aborts multipart uploads left under fixture keys (`videos/t000000...`) by an interrupted run, which no row points to.
- Not done here by design: the read endpoints (SI-03.14 to SI-03.16), the OpenAPI export (SI-03.17), the end-to-end flow with the worker running and the 10 GB script (SI-03.18), and the documentation (SI-03.19).

### SI-03.14 — Endpoint GET /videos/:publicId
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/dto/video-details.dto.ts` (`VideoDetailsDto`, explicit `@ApiProperty` with `nullable` on the optional fields and on `metadata`), `VideosService.getOwnerDetails`, the `@SkipThrottle()` `@Get(':publicId')` handler in `videos.controller.ts` with `@ApiBearerAuth('access-token')`. The mapping is written field by field, so `id`, `upload_id`, `storage_key`, `channel_id` and `declared_size_bytes` can never leak by a later column addition. `thumbnailUrl` is `presignGet(thumbnail_key, VIDEO_STREAM_URL_TTL_SECONDS).url` only for a `ready` video with a `thumbnail_key`; an `error` video with a stale key still answers `null`.
  - Tests: `videos.service.integration-spec.ts` (`getOwnerDetails`, 6 tests on the real database and storage: draft with null details, ready video whose `thumbnailUrl` has the public host and serves JPEG bytes, error video with its reason and no URL, ready without a key, no internal key in the result, 404 for another channel and an unknown id) and `test/videos-owner-details.e2e-spec.ts` (7 tests, scenarios 1.1 to 2.3 of `specs/videos-owner-details.plan.md`, including 401 without a token and twelve calls answering 200).
  - Test hygiene: the tests that move a video to `ready` after `POST /videos` leave `upload_id` set on purpose, so `cleanStorageOfVideos` still aborts its multipart upload; nulling it would leave an orphan upload on the storage server.

### SI-03.15 — Endpoint GET /videos/:publicId/stream
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `src/videos/public-throttle.ts` (`PUBLIC_VIDEO_THROTTLE`, the limit is a function over `videosConfig()` so the environment is read on each request), `src/videos/dto/signed-url.dto.ts` (`SignedUrlDto`), `VideosService.getStreamUrl` and the private `getReadyOrFail` (one query by `public_id` and `status = ready`, so an unknown id and every other status give the same `VideoNotFoundException`), the `@Public() @Throttle(PUBLIC_VIDEO_THROTTLE)` handler with no `@ApiBearerAuth`. `auth.module.ts` was not touched. `JwtAuthGuard` returns before reading the header on a `@Public()` route, so an invalid token sent anyway is ignored.
  - Tests: `videos.service.integration-spec.ts` (`getStreamUrl`, 5 tests: a ranged GET returns `206` with `Content-Range: bytes 0-9/...` and the first 10 stored bytes, expiry about 3600 s, the same error for draft, processing, error and an unknown id) and `test/videos-stream.e2e-spec.ts` (6 tests: scenarios 1.1 to 3.1 of `specs/videos-stream.plan.md`; with `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE=5` the statuses are `[200, 200, 200, 200, 200, 429]`).
  - The 429 of the throttler does not go through the project's error envelope (no filter handles `ThrottlerException`), so the OpenAPI response for 429 has a description and no `ApiErrorEnvelope` schema.
  - Added `createReadyVideo` and `READY_OBJECT_BYTES` to `test/videos-e2e.helpers.ts` (shared by the stream and download specs): it starts an upload, aborts the multipart upload through `StorageService`, stores 2048 known bytes at the `storage_key` and moves the row to `ready`.

### SI-03.16 — Endpoint GET /videos/:publicId/download
- **Status:** completed
- **Tests:** passed
- **Observations:**
  - Files written: `VideosService.getDownloadUrl` and the `@Public() @Throttle(PUBLIC_VIDEO_THROTTLE)` handler. It reuses `getReadyOrFail`, `SignedUrlDto` and the public throttle of SI-03.15, with `VIDEO_DOWNLOAD_URL_TTL_SECONDS`.
  - Divergence from the plan text: besides `downloadFileName: original_filename`, the call also passes `contentType: video.content_type`, so `ResponseContentType` is the type stored at upload time instead of the one `StorageService` infers from the file extension (SI-03.5, divergence b). A MOV uploaded with a `.mp4` name keeps `video/quicktime`; the file-name inference stays as the fallback for callers that pass no type.
  - Tests: `videos.service.integration-spec.ts` (`getDownloadUrl`, 6 tests: `Content-Disposition: attachment; filename="holiday.mp4"` and the same bytes as the stored object, expiry about 900 s, `video/quicktime` kept for a MOV, a name with a quote and a line break answered as `filename="weirdname.mp4"` with no line break, the same 404 for the non-ready statuses and an unknown id) and `test/videos-download.e2e-spec.ts` (5 tests: scenarios 1.1 to 3.1 of `specs/videos-download.plan.md`; the 404 body equals the stream route's; the sixth call in a minute answers 429).

### SI-03.14 to SI-03.16 — suite results
- Run with SI-03.11 to SI-03.16 uncommitted. `npm test` (inside `nestjs-api`, foreground, 251 s): 44 suites, 460 tests passed (17 new: 6 + 5 + 6). `npm run test:e2e -- --runInBand` (161 s): 10 suites, 102 tests passed (18 new: 7 + 6 + 5). `npx tsc --noEmit` exit 0. ESLint on `{src,apps,libs,test}/**/*.ts` with `--quiet` (errors only): exit 0; the new files are also clean with warnings on.
- `video-worker` is stopped while the suites run (its `docker compose up -d video-worker` was checked in SI-03.12 and the service stopped afterwards), so the e2e specs that use the real queue are not consumed by it.
- `openapi.json` was not re-exported here: the new routes and `VideoDetailsDto` / `SignedUrlDto` enter the exported document in SI-03.17. `src/openapi-export.integration-spec.ts` still passes.
- Not done here by design: the end-to-end flow with the worker running and the 10 GB script (SI-03.18) and the documentation (SI-03.19).

### SI-03.17 — OpenAPI Document, Exported Spec and Manual Request Examples
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.18 — End-to-End Flow, Proportional Large Upload and the 10 GB Manual Script
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.19 — AI Documentation: CLAUDE.md Files and Architecture Diagram
- **Status:** pending
- **Tests:** pending
- **Observations:** none
