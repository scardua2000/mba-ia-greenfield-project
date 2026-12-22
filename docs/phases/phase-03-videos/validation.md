---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 8
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-22T11:32:22-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-22T11:32:22-03:00"
issues:
  - id: IC-1
    status: open
    summary: "Re-enqueue with the same jobId is ignored while the old job is retained"
  - id: IC-2
    status: open
    summary: "TD-09 adds draft -> error (upload_expired), missing from TD-06 transitions"
  - id: IC-3
    status: open
    summary: "TD-05 says "worker Dockerfile"; TD-11 decides one shared dev image"
  - id: IC-4
    status: open
    summary: "TD-10 claims no admin rights but the app uses the root storage credentials"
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
    status: resolved
    summary: "Policy values not fixed: part size, URL TTLs, draft expiry, retries"
    resolved_by: phase-03-videos/TD-09
  - id: MD-2
    status: resolved
    summary: "Bucket and CORS bootstrap mechanism is not decided"
    resolved_by: phase-03-videos/TD-10
  - id: MD-3
    status: resolved
    summary: "Test layers for queue/worker/FFmpeg and where they run are undecided"
    resolved_by: phase-03-videos/TD-11
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `phase-03-videos/TD-04` chooses a deterministic `jobId` so that enqueuing the same video twice is a no-op, and `phase-03-videos/TD-06` relies on a reconciliation sweep that re-enqueues videos stuck in `processing`. Measured on 2026-12-21 (BullMQ 6.9.0, Redis 7; `docs/decisions/evidence/phase-03-videos/bullmq_spike.js`): with default retention, adding a job with the `jobId` of a retained **completed** job creates nothing (the stored payload stays the old one), and the same happens for a retained **failed** job; with `removeOnComplete: true` the same `jobId` can be added and runs again; calling `job.remove()` and then adding again also works. So as the TDs stand, a video left in `processing` with a retained job would never be re-enqueued. Explicit choice: record in a Revision on `TD-04` and `TD-06` that the queue uses `removeOnComplete: true` and a bounded `removeOnFail`, that failure history lives in the database (error reason on the video row), and that the sweep removes any remaining job with that id before re-adding.
- **IC-2** — `phase-03-videos/TD-06` defines the statuses and says the worker sets `ready` or `error` only from `processing`, with the transitions `draft -> processing -> ready | error`. `phase-03-videos/TD-09` (decided afterwards) says an expired draft is moved to `error` with the reason `upload_expired`, which is a `draft -> error` transition performed by the sweep, not by the worker, and TD-06 also does not say where the failure reason is stored. Explicit choice: add a Revision on `TD-06` listing every allowed transition (including `draft -> error` for `upload_expired`, and who performs each) and stating that the failure reason is a column on the video row.
- **IC-3** — `phase-03-videos/TD-05` ends with "Pin the FFmpeg source ... in the worker Dockerfile" and describes the worker as running from an image that has the `ffmpeg` package, while `phase-03-videos/TD-11` decides that API, worker and tests share the single dev image (`nestjs-project/Dockerfile.dev`), so there is no separate worker Dockerfile. Explicit choice: add a Revision on `TD-05` that the FFmpeg package is installed and pinned in `Dockerfile.dev` and that the worker Compose service reuses that image with its own command.
- **IC-4** — `phase-03-videos/TD-10` argues for the one-shot bootstrap because "the application never needs bucket-administration rights", but its key table says `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` are "also the root credentials of the local server", and an application using the root credentials can administer buckets. Explicit choice: (a) accept root credentials in local development and rewrite the TD-10 claim accordingly (production uses its own IAM); or (b) have `storage-init` create a restricted storage user for the application (more commands in the bootstrap, not verified in this research).

### Ambiguities

- **AMB-1** — The Scope bullet says "arquivos de até 10GB", and `TD-02` / `TD-05` do not state three things that were already answered by the user on 2026-12-21 and are recorded only in `docs/decisions/technical-decisions-phase-03-videos.md` (`## Notes for downstream pipeline`, "Resolved with the user"): (i) the unit, 10 GB = 10,000,000,000 bytes; (ii) accepted formats, MOV and MP4 only, container check only with no codec restriction and the playback limitation accepted; (iii) who may upload, any authenticated user, to their own channel. `plan-build` reads only `context.md`, so none of these would reach the plan. Explicit choice: have `/plan-resolve` record them as Revisions (size and uploader on `TD-02`, formats on `TD-05`) so the context carries them. The `major_brand` brand set to accept still has to come from real sample files (open point in the decisions doc).
- **AMB-2** — "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload": no TD says what the client sends when it starts an upload (original file name, declared size, content type, title?) or what the draft's title is before Phase 04 lets the owner edit it. This decides the request DTO and whether `title` is nullable in the Data Model. Explicit choice: (a) title required in the request; (b) title optional, defaulting to the original file name without extension; (c) title nullable until edited. Also confirm which of file name, declared size and content type are persisted on the row.
- **AMB-3** — "Extração de duração e metadados": `TD-05` fixes how `ffprobe` is run but not which fields are stored. The spike showed the available fields (duration, container, size, bit rate, video codec, width, height, frame rate). Duration is clearly persisted; the rest is open and drives the Data Model and migration. Explicit choice: (a) dedicated columns for duration, width, height and codec; (b) duration as a column plus the remaining fields as one JSONB document; (c) duration only.
- **AMB-4** — `TD-08` returns a presigned GET URL and states that this phase serves only `ready` videos, and `TD-03` keeps the bucket private, but nothing says: whether the stream and download endpoints are `@Public()` (the project overview says anonymous users watch freely) or owner-only; whether the owner can read the status of a `draft`, `processing` or `error` video (needed to observe the cycle that the delivery must show in the database and the API); and what a caller gets for a video that is not `ready` (404 or 403, which also decides whether existence is leaked). This is required for the Authorization Matrix and the Error Catalog. Explicit choice: decide each of the three points in a Revision on `TD-08`.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ `## UI Inventory` is absent (no UI scope), so Check 7 does not apply.

## Resolved Issues

- **MD-1** _(resolved_by phase-03-videos/TD-09)_ — Policy values not fixed: part size, URL TTLs, draft expiry, retries.
- **MD-2** _(resolved_by phase-03-videos/TD-10)_ — Bucket and CORS bootstrap mechanism is not decided.
- **MD-3** _(resolved_by phase-03-videos/TD-11)_ — Test layers for queue/worker/FFmpeg and where they run are undecided.
