---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-22T11:48:11-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-22T11:48:11-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "Re-enqueue with the same jobId is ignored while the old job is retained"
    resolved_by: phase-03-videos/TD-04
  - id: IC-2
    status: resolved
    summary: "TD-09 adds draft -> error (upload_expired), missing from TD-06 transitions"
    resolved_by: phase-03-videos/TD-06
  - id: IC-3
    status: resolved
    summary: "TD-05 says "worker Dockerfile"; TD-11 decides one shared dev image"
    resolved_by: phase-03-videos/TD-05
  - id: IC-4
    status: resolved
    summary: "TD-10 claims no admin rights but the app uses the root storage credentials"
    resolved_by: phase-03-videos/TD-10
  - id: IC-5
    status: resolved
    summary: "TD-09 stuck-processing rule contradicts the retained-failed-job removal"
    resolved_by: phase-03-videos/TD-09
  - id: AMB-1
    status: resolved
    summary: "10GB unit, accepted formats and who may upload are absent from context.md"
    resolved_by: phase-03-videos/TD-02
  - id: AMB-2
    status: resolved
    summary: "Draft pre-registration: request fields and title policy are undefined"
    resolved_by: phase-03-videos/TD-02
  - id: AMB-3
    status: resolved
    summary: "Which extracted metadata is persisted, and in what shape, is undefined"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-4
    status: resolved
    summary: "Who may stream, download and read video status is undefined"
    resolved_by: phase-03-videos/TD-08
  - id: AMB-5
    status: resolved
    summary: "Video identifier in API paths, storage keys and jobId is unspecified"
    resolved_by: phase-03-videos/TD-07
  - id: AMB-6
    status: resolved
    summary: "How the client obtains the generated thumbnail is unspecified"
    resolved_by: phase-03-videos/TD-08
  - id: AMB-7
    status: resolved
    summary: "Global 10/min rate limit would block the 150-call upload and public stream"
    resolved_by: phase-03-videos/TD-09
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

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ `## UI Inventory` is absent (no UI scope), so Check 7 does not apply. Check 8 (cross-slice) does not apply: the phase has a single slice.

## Resolved Issues

- **IC-1** _(resolved_by phase-03-videos/TD-04)_ — Re-enqueue with the same jobId is ignored while the old job is retained. Revision on TD-04 (removeOnComplete true, bounded removeOnFail, failure history in the database, sweep removes the old job first) and on TD-06. Measured on Redis and PostgreSQL backends.
- **IC-2** _(resolved_by phase-03-videos/TD-06)_ — TD-09 adds draft -> error (upload_expired), missing from TD-06 transitions. Revision on TD-06 lists every allowed transition and who performs it, and stores the failure reason in a column of the video row.
- **IC-3** _(resolved_by phase-03-videos/TD-05)_ — TD-05 says "worker Dockerfile"; TD-11 decides one shared dev image. Revision on TD-05: FFmpeg is installed and pinned in `Dockerfile.dev`; the worker service reuses that image.
- **IC-4** _(resolved_by phase-03-videos/TD-10)_ — TD-10 claims no admin rights but the app uses the root storage credentials. User chose root credentials in development; the claim was removed from the TD-10 text and recorded as a revision.
- **IC-5** _(resolved_by phase-03-videos/TD-09)_ — TD-09 stuck-processing rule contradicts the retained-failed-job removal. Found on the second validation run. Revision on TD-09: re-enqueue a video with no job in waiting, active or delayed, removing any retained job first.
- **AMB-1** _(resolved_by phase-03-videos/TD-02)_ — 10GB unit, accepted formats and who may upload are absent from context.md. Revisions on TD-02 (size in bytes, uploader, content types) and TD-05 (MOV and MP4, container check).
- **AMB-2** _(resolved_by phase-03-videos/TD-02)_ — Draft pre-registration: request fields and title policy are undefined. Revision on TD-02: request carries file name, declared size and content type; title defaults to the file name without extension.
- **AMB-3** _(resolved_by phase-03-videos/TD-05)_ — Which extracted metadata is persisted, and in what shape, is undefined. Revision on TD-05: duration, width, height and codec as columns, the rest as one JSONB column.
- **AMB-4** _(resolved_by phase-03-videos/TD-08)_ — Who may stream, download and read video status is undefined. Revision on TD-08: public for ready videos, 404 otherwise, owner reads status through an authenticated endpoint.
- **AMB-5** _(resolved_by phase-03-videos/TD-07)_ — Video identifier in API paths, storage keys and jobId is unspecified. Found on the second validation run. Revision on TD-07: `public_id` everywhere outward; the UUID primary key stays internal and is the jobId.
- **AMB-6** _(resolved_by phase-03-videos/TD-08)_ — How the client obtains the generated thumbnail is unspecified. Found on the second validation run. Revision on TD-08: `thumbnailUrl` (presigned) in the owner detail endpoint once ready, null before.
- **AMB-7** _(resolved_by phase-03-videos/TD-09)_ — Global 10/min rate limit would block the 150-call upload and public stream. Found while building the plan (plan-build A1). Revision on TD-09: @SkipThrottle on owner upload endpoints, own limit of 120/min per IP on public stream and download.
- **MD-1** _(resolved_by phase-03-videos/TD-09)_ — Policy values not fixed: part size, URL TTLs, draft expiry, retries. New TD-09.
- **MD-2** _(resolved_by phase-03-videos/TD-10)_ — Bucket and CORS bootstrap mechanism is not decided. New TD-10.
- **MD-3** _(resolved_by phase-03-videos/TD-11)_ — Test layers for queue/worker/FFmpeg and where they run are undecided. New TD-11.
