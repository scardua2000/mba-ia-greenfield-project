# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps -a   # every service must show "running" (or "healthy"), except storage-init, which must show "Exited (0)"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **Storage:** `curl http://localhost:9000/minio/health/live` — expect HTTP 200
- **Bucket bootstrap:** `docker compose ps -a storage-init` — expect `Exited (0)` (it creates the `videos` bucket and its CORS rule, then stops)

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `redis` — Redis 7 (BullMQ queue), no published port, health check `redis-cli ping`
- `storage` — `pgsty/silo` S3-compatible object storage, port `9000`, health check on `/minio/health/live`
- `storage-init` — one-shot job that creates the bucket and CORS rule (`docker/storage-init.sh`), then exits
- `video-worker` — same image as `nestjs-api`, runs `npm run start:worker:dev`, no published port
- `mailpit` — SMTP `1025`, web UI `8025`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Verify Redis and the storage server
docker compose exec redis redis-cli ping
curl http://localhost:9000/minio/health/live

# Check container logs
docker compose logs nestjs-api
docker compose logs db
docker compose logs video-worker

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e -- --runInBand         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand   # the script does not set it; pass the flag
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Videos

Upload, processing and playback of videos. Clients send the file in parts straight to object storage through presigned URLs; the API never receives the bytes. A separate worker process validates and processes the file.

### Layout

- `src/videos/` — `VideosController` (seven routes), `VideosService`, `VideoStatusService` (the only place that changes `status`), `VideoQueueService` (enqueue on the `video-processing` queue), `entities/video.entity.ts`, `dto/`
- `src/storage/` — `StorageService`: S3 multipart (create, list, complete, abort), presigned PUT/GET URLs, `getObjectSize`, `putObject`
- `src/media/` — `MediaService`: `ffprobe` metadata, container validation, thumbnail extraction
- `src/worker/` — `main.ts` (standalone application context, no HTTP port), `WorkerModule`, `VideoProcessor` (BullMQ consumer), `ReconciliationService` (periodic sweep)

### Endpoints

| Method and path | Auth | Success |
|-----------------|------|---------|
| `POST /videos` | Bearer access token | `201` |
| `GET /videos/:publicId` | Bearer, owner only | `200` |
| `GET /videos/:publicId/upload` | Bearer, owner only | `200` |
| `GET /videos/:publicId/upload/parts/:partNumber` | Bearer, owner only | `200` |
| `POST /videos/:publicId/upload/complete` | Bearer, owner only | `202` (first call), `200` (repeated call, no side effect) |
| `GET /videos/:publicId/stream` | Public | `200` with a presigned URL |
| `GET /videos/:publicId/download` | Public | `200` with a presigned URL |

Every owner route answers `404 VIDEO_NOT_FOUND` for a video of another channel. The public routes answer `404 VIDEO_NOT_FOUND` for an unknown id and for every status other than `ready`, with the same body. `POST /videos` keeps the global rate limit (10 requests a minute); the owner routes that a client polls are not limited; the two public routes are limited per client by `VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` (the `429` does not use the error envelope). Request examples are in `api.http`; the exported contract is `openapi.json` (`npm run openapi:export`).

### Status cycle

| Transition | Done by |
|------------|---------|
| `draft` → `processing` | API, when the upload is completed (one guarded `UPDATE`) |
| `processing` → `error` | API, when completing the multipart upload or the size check fails (`upload_complete_failed`, `upload_size_mismatch`); worker, for a file that cannot be processed (`unsupported_media`, `no_video_stream`, `content_type_mismatch`) or after the attempts are exhausted (`processing_failed`) |
| `processing` → `ready` | Worker |
| `draft` → `error` (`upload_expired`) | Reconciliation sweep, after `VIDEO_DRAFT_EXPIRY_HOURS` |

Every other transition is rejected. The sweep also re-enqueues a `processing` video that has no live job.

### Worker

```bash
docker compose up -d video-worker        # start (watch mode; the first compile takes about 2 minutes)
docker compose logs --tail 3 video-worker # wait for: video-worker started; no HTTP port is open
docker compose stop video-worker         # stop
```

Scripts: `npm run start:worker` (compiled entrypoint run through `nest start --entryFile worker/main`) and `npm run start:worker:dev` (same, in watch mode; used by Compose). The `video-worker` service must be running for a video to leave `processing` and for `test/videos.e2e-spec.ts` to pass.

### Configuration

The storage, Redis and `VIDEO_*` keys are listed and documented in `.env.example`; `compose.yaml` passes them to `nestjs-api` and `video-worker` through one shared block, so after editing one of them in `.env` run `docker compose up -d` to recreate the containers.

### Tests and manual checks

- `test/videos.e2e-spec.ts` — full flow over the real stack (needs the worker); `test/videos-large-upload.e2e-spec.ts` — 600 MiB multipart upload, run only with `RUN_LARGE_UPLOAD_TEST=true`; `scripts/upload-10gb.sh` — manual 10 GB upload from the host. How to run each one: `test/README.md`.
- The e2e specs use the real `video-processing` queue, so run the whole `npm run test:e2e -- --runInBand` with `video-worker` up (checked: all suites pass with it running). Integration specs build their own queue with a unique name on the same Redis, so a running worker never consumes their jobs.

### FFmpeg policy

FFmpeg and `ffprobe` run only as child processes started with an argument array and no shell (`src/media/process.util.ts`); the source is always a single argument (a presigned URL), never interpolated into a command string.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
