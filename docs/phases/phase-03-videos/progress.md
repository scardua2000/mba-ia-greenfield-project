# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 0/19 completed

### SI-03.1 — Install a Pinned FFmpeg in the Dev Image and Normalize Line Endings
- **Status:** pending
- **Tests:** pending
- **Observations:**
  - Files written and checked: `nestjs-project/Dockerfile.dev` pins `ffmpeg=7:5.1.9-0+deb12u1`; `.gitattributes` has `*.sh text eol=lf` (checked with `git check-attr` on a probe `.sh`: `text: set`, `eol: lf`).
  - PENDING USER: criteria 1, 2 and 4 need the image rebuilt in the user's terminal (`docker compose build nestjs-api`); this SI stays `pending` until then.

### SI-03.2 — Add Redis, the Storage Server and the Bucket Bootstrap to Docker Compose
- **Status:** pending
- **Tests:** pending
- **Observations:**
  - Files written and checked: `compose.yaml` (services `redis`, `storage`, `storage-init`, volumes `redis-data` and `storage-data`, `nestjs-api` depends on `redis` and `storage-init`), `docker/storage-init.sh`, `.env.example`; the compose file parses as YAML and every `${VAR}` it uses exists in `.env.example`.
  - Verified outside Compose with `docker run`: the script run from a separate container (alias `http://<storage>:9000`) exits 0 twice, creates the bucket and applies the CORS rule; a part `PUT` with `Origin: http://localhost:3001` returns `ETag` exposed, and another origin gets no `Access-Control-Allow-Origin`. This closes the open point of the research (it had only run inside the storage container).
  - The root credentials in `.env.example` are `streamtube` / `streamtube-secret` (17 characters; the plan only required more than 8).
  - PENDING USER: criteria 1 to 6 need `docker compose up -d` in the user's terminal; this SI stays `pending` until then.

### SI-03.3 — Pin the New Dependencies and Add the Storage, Queue and Video Configuration
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.4 — Video Entity, Migration and Module Skeleton
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.5 — Storage Module with Multipart, Presigning and Object Access
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.6 — Domain Exceptions, Public Identifier and Draft Creation
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.7 — Endpoint POST /videos
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.8 — Endpoint GET /videos/:publicId/upload
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.9 — Endpoint GET /videos/:publicId/upload/parts/:partNumber
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.10 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.11 — Media Service: ffprobe, Container Validation and Thumbnail
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.12 — Worker Entrypoint, Compose Service and Video Processor
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.13 — Reconciliation Sweep
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.14 — Endpoint GET /videos/:publicId
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.15 — Endpoint GET /videos/:publicId/stream
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.16 — Endpoint GET /videos/:publicId/download
- **Status:** pending
- **Tests:** pending
- **Observations:** none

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
