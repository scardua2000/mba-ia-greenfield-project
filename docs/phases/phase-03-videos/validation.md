---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 8
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-22T11:12:01-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-22T11:10:05-03:00"
issues:
  - id: IC-1
    status: open
    summary: "TD-04 jobId dedupe vs TD-06 reconciliation re-enqueue is unspecified"
  - id: AMB-1
    status: open
    summary: "10GB unit, accepted formats and who may upload are absent from context.md"
  - id: AMB-2
    status: open
    summary: "Draft pre-registration: request fields and title policy are undefined"
  - id: AMB-3
    status: open
    summary: "Which extracted metadata is persisted, and in what shape, is undefined"
  - id: AMB-4
    status: open
    summary: "Who may stream, download and read video status is undefined"
  - id: MD-1
    status: open
    summary: "Policy values not fixed: part size, URL TTLs, draft expiry, retries"
  - id: MD-2
    status: open
    summary: "Bucket and CORS bootstrap mechanism is not decided"
  - id: MD-3
    status: open
    summary: "Test layers for queue/worker/FFmpeg and where they run are undecided"
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `phase-03-videos/TD-04` chooses a deterministic `jobId` so that enqueuing the same video twice is a no-op, and `phase-03-videos/TD-06` relies on a reconciliation sweep that re-enqueues videos stuck in `processing`. BullMQ keeps finished jobs by default ("kept forever" unless `removeOnComplete` / `removeOnFail` is set, per the BullMQ production guide), and an `add` with a `jobId` that already exists is expected to be ignored; if so, a retained completed or failed job with the same id would silently block the re-enqueue and the video would stay in `processing`. Neither TD says which way it goes. This behavior was not tested in this repository and `plan-resolve` must confirm it against the BullMQ documentation. Explicit choice: fix the re-enqueue contract in a Revision on TD-04 or TD-06: (a) remove the previous job before re-adding; (b) make the job id carry a generation suffix with the video id as stable prefix; (c) set `removeOnComplete` / `removeOnFail` and keep failure history only in the database (error reason on the video row).

### Ambiguities

- **AMB-1** — The Scope bullet says "arquivos de até 10GB", and `TD-02` / `TD-05` do not state three things that were already answered by the user on 2026-12-21 and are recorded only in `docs/decisions/technical-decisions-phase-03-videos.md` (`## Notes for downstream pipeline`, "Resolved with the user"): (i) the unit, 10 GB = 10,000,000,000 bytes; (ii) accepted formats, MOV and MP4 only, container check only with no codec restriction and the playback limitation accepted; (iii) who may upload, any authenticated user, to their own channel. `plan-build` reads only `context.md`, so none of these would reach the plan. Explicit choice: have `/plan-resolve` record them as Revisions (size and uploader on `TD-02`, formats on `TD-05`) so the context carries them. The `major_brand` brand set to accept still has to come from real sample files (open point in the decisions doc).
- **AMB-2** — "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload": no TD says what the client sends when it starts an upload (original file name, declared size, content type, title?) or what the draft's title is before Phase 04 lets the owner edit it. This decides the request DTO and whether `title` is nullable in the Data Model. Explicit choice: (a) title required in the request; (b) title optional, defaulting to the original file name without extension; (c) title nullable until edited. Also confirm which of file name, declared size and content type are persisted on the row.
- **AMB-3** — "Extração de duração e metadados": `TD-05` fixes how `ffprobe` is run but not which fields are stored. The spike showed the available fields (duration, container, size, bit rate, video codec, width, height, frame rate). Duration is clearly persisted; the rest is open and drives the Data Model and migration. Explicit choice: (a) dedicated columns for duration, width, height and codec; (b) duration as a column plus the remaining fields as one JSONB document; (c) duration only.
- **AMB-4** — `TD-08` returns a presigned GET URL and states that this phase serves only `ready` videos, and `TD-03` keeps the bucket private, but nothing says: whether the stream and download endpoints are `@Public()` (the project overview says anonymous users watch freely) or owner-only; whether the owner can read the status of a `draft`, `processing` or `error` video (needed to observe the cycle that the delivery must show in the database and the API); and what a caller gets for a video that is not `ready` (404 or 403, which also decides whether existence is leaked). This is required for the Authorization Matrix and the Error Catalog. Explicit choice: decide each of the three points in a Revision on `TD-08`.

### Missing Decisions

- **MD-1** — The decided TDs name several tunable policies but give no values: multipart part size, lifetime of presigned part, stream and download URLs, how long a draft may stay without a completed upload before it is aborted, reconciliation sweep interval, job attempts and backoff, worker concurrency. The Technical Specifications (API Contracts, Events/Messages, Error Catalog) cannot be written without them. Explicit choice: run `/plan-resolve phase-03-videos` to fix the values; the decisions doc suggests 64 MiB for the part size (150 parts at the 10 GB limit).
- **MD-2** — `TD-03` says bucket creation and CORS "belong to environment bootstrap" but not how. The two realistic mechanisms differ in files touched (a one-shot Compose service using the storage image's `mcli`, versus code that runs at API or worker startup) and both need env keys validated in `env.validation.ts` and listed in `.env.example` and `compose.yaml`, and the CORS allowed origin has to be fixed. Explicit choice: decide the mechanism and the CORS origin source in a Revision on `TD-03`.
- **MD-3** — `## Testing Requirements` has no artifact type for queue processors, workers or FFmpeg, and its storage row only says "real capture service or local adapter". `TD-05` puts FFmpeg in "the worker Dockerfile", while the API dev image (`nestjs-project/Dockerfile.dev`) installs only `procps` and `curl`, so a processor test that runs `ffprobe` cannot run where `npm test` runs today. Explicit choice: decide (a) FFmpeg also in the dev image (one image for API, worker and tests) or (b) worker tests run in the worker container; and where fixture videos come from (generated with FFmpeg in test setup, or small committed files). Run `/research` for a TD, or settle it inline in `/plan-resolve`.

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ `## UI Inventory` is absent (no UI scope), so Check 7 does not apply.

## Resolved Issues

_No issues resolved yet._
