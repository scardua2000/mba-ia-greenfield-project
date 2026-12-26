---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.14
target_file: test/videos-owner-details.e2e-spec.ts
---

# GET /videos/:publicId Test Plan

## Application Overview

Lets the owner follow a video through `draft`, `processing`, `ready` and `error` and read its extracted details and a presigned thumbnail URL, without ever exposing the internal UUID or the storage keys. The route skips the global rate limit so a client can poll it.

## Test Scenarios

### 1. Reading the status and details

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. One confirmed owner; videos are created with POST /videos and then moved to the wanted status by updating the row directly in the database (no job is created). A tiny JPEG is generated with `execFile('ffmpeg', [...])` (`lavfi` `color` source, one frame) and stored with `StorageService.putObject` at `videos/{publicId}/thumb.jpg`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. a-draft-has-no-extracted-details

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with `{ "fileName": "clip.mp4", "sizeBytes": 1000, "contentType": "video/mp4" }`, then GET /videos/{publicId} with the owner token
    - expect: status 200
    - expect: `status` is `draft`
    - expect: `failureReason`, `durationSeconds`, `width`, `height`, `videoCodec`, `metadata` and `thumbnailUrl` are all null
    - expect: `originalFilename` is `clip.mp4` and `title` is `clip`

#### 1.2. a-ready-video-returns-its-details-and-a-working-thumbnail-url

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. update the row to `status` `ready` with `duration_seconds` 2.5, `width` 320, `height` 240, `video_codec` `h264`, `metadata` `{ "container": "mov,mp4" }` and `thumbnail_key` `videos/{publicId}/thumb.jpg`
  2. GET /videos/{publicId} with the owner token
    - expect: status 200
    - expect: `status` is `ready`
    - expect: `durationSeconds` is 2.5, `width` is 320, `height` is 240 and `videoCodec` is `h264`
    - expect: `metadata` is `{ "container": "mov,mp4" }`
    - expect: the host of `thumbnailUrl` equals the host of `STORAGE_PUBLIC_ENDPOINT`
  3. GET the `thumbnailUrl`
    - expect: status 200
    - expect: the body starts with the JPEG bytes `FF D8 FF`

#### 1.3. an-error-video-shows-its-failure-reason-and-no-thumbnail

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. update the row to `status` `error` with `failure_reason` `unsupported_media`, then GET /videos/{publicId} with the owner token
    - expect: status 200
    - expect: `status` is `error`
    - expect: `failureReason` is `unsupported_media`
    - expect: `thumbnailUrl` is null

#### 1.4. the-response-never-exposes-internal-fields

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId} for a `draft` and for a `ready` video with the owner token
    - expect: no response body contains the keys `id`, `uploadId`, `storageKey`, `channelId` or `declaredSizeBytes`

### 2. Ownership, authentication and rate limit

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. One confirmed owner with one `draft` video, and a second confirmed user who is not the owner.

#### 2.1. a-user-who-is-not-the-owner-and-an-unknown-id-get-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId} with the second user's token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`
  2. GET /videos/aaaaaaaaaaa with the owner token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`

#### 2.2. reject-a-request-without-a-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId} with no `Authorization` header
    - expect: status 401

#### 2.3. twelve-calls-in-a-minute-are-not-rate-limited

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId} twelve times in a row with the owner token
    - expect: every response is 200
    - expect: no response is 429
