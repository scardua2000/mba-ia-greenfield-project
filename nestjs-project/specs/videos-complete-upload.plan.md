---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-complete-upload.e2e-spec.ts
---

# POST /videos/:publicId/upload/complete Test Plan

## Application Overview

Completes the multipart upload of an owner's draft and hands the video to the processing queue, moving it from `draft` to `processing` through one guarded transition so a repeated or concurrent request cannot complete the upload twice. The route skips the global rate limit.

## Test Scenarios

### 1. Completing an upload

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload declaring `sizeBytes` equal to the size of the generated MP4 and `contentType` `video/mp4`, requests the URL of part 1 with GET /videos/{publicId}/upload/parts/1, and sends the MP4 bytes to it, keeping the `ETag`. A valid MP4 of about one second is generated once in `beforeAll` with `execFile('ffmpeg', [...])` and the `lavfi` `testsrc2` source (FFmpeg is in the image since SI-03.1); it is uploaded as part 1 of a one-part upload (the last part may be smaller than 5 MiB). The `video-worker` service may or may not be running while this suite runs (`npm run test:e2e` also runs `test/videos.e2e-spec.ts`, which needs it), so no scenario here asserts an intermediate status of a video that has a job in the queue. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. complete-moves-the-video-out-of-draft-and-enqueues-it

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete with the owner token and body `{ "parts": [{ "partNumber": 1, "eTag": "<ETag of part 1>" }] }`
    - expect: status 202
    - expect: body is `{ "publicId": "<publicId>", "status": "processing" }`
  2. read the `videos` row
    - expect: `upload_id` is null
    - expect: `status` is not `draft`

#### 1.2. a-repeated-or-concurrent-complete-is-accepted-once

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. send three POST /videos/{publicId}/upload/complete requests at the same time with the owner token and the same body
    - expect: exactly one response is 202
    - expect: the other two are 200
  2. send the same request once more, after the three have returned
    - expect: status 200
    - expect: body has `status` equal to `processing` or `ready` (the worker may already have finished a valid MP4) and the same `publicId`

### 2. Rejected completions

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload declaring `sizeBytes` equal to the size of the generated MP4 and `contentType` `video/mp4`, requests the URL of part 1 with GET /videos/{publicId}/upload/parts/1, and sends the MP4 bytes to it, keeping the `ETag`. A valid MP4 of about one second is generated once in `beforeAll` with `execFile('ffmpeg', [...])` and the `lavfi` `testsrc2` source (FFmpeg is in the image since SI-03.1); it is uploaded as part 1 of a one-part upload (the last part may be smaller than 5 MiB). The `video-worker` service may or may not be running while this suite runs (`npm run test:e2e` also runs `test/videos.e2e-spec.ts`, which needs it), so no scenario here asserts an intermediate status of a video that has a job in the queue. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 2.1. reject-parts-that-do-not-match-storage

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete with a wrong `eTag` for part 1
    - expect: status 400
    - expect: `error` is `INVALID_UPLOAD_PARTS`
  2. POST /videos/{publicId}/upload/complete with `parts` containing part 1 and a part 2 that storage does not hold
    - expect: status 400
    - expect: `error` is `INVALID_UPLOAD_PARTS`
  3. read the `videos` row and look the video up in the `video-processing` queue by its internal id
    - expect: `status` is `draft`
    - expect: the queue has no job for it

#### 2.2. a-stored-size-that-differs-from-the-declared-size-is-rejected

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. start a second upload declaring `sizeBytes` 999 and send the MP4 bytes (a different size) to part 1
    - expect: status 200 from storage with an `ETag`
  2. POST /videos/{publicId}/upload/complete with that part
    - expect: status 422
    - expect: `error` is `UPLOAD_SIZE_MISMATCH`
  3. read the `videos` row
    - expect: `status` is `error`
    - expect: `failure_reason` is `upload_size_mismatch`

#### 2.3. a-video-in-error-and-unknown-videos-are-not-completable

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. update the row's `status` to `error` directly in the database, then POST /videos/{publicId}/upload/complete with the owner token and a valid body
    - expect: status 409
    - expect: `error` is `VIDEO_UPLOAD_NOT_ACTIVE`
  2. POST /videos/{publicId}/upload/complete with a second confirmed user's token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`
  3. POST /videos/aaaaaaaaaaa/upload/complete with the owner token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`

### 3. Validation, authentication and rate limit

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload declaring `sizeBytes` equal to the size of the generated MP4 and `contentType` `video/mp4`, requests the URL of part 1 with GET /videos/{publicId}/upload/parts/1, and sends the MP4 bytes to it, keeping the `ETag`. A valid MP4 of about one second is generated once in `beforeAll` with `execFile('ffmpeg', [...])` and the `lavfi` `testsrc2` source (FFmpeg is in the image since SI-03.1); it is uploaded as part 1 of a one-part upload (the last part may be smaller than 5 MiB). The `video-worker` service may or may not be running while this suite runs (`npm run test:e2e` also runs `test/videos.e2e-spec.ts`, which needs it), so no scenario here asserts an intermediate status of a video that has a job in the queue. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 3.1. reject-an-empty-parts-array-and-a-request-without-a-token

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete with the owner token and body `{ "parts": [] }`
    - expect: status 400
    - expect: `error` is `VALIDATION_ERROR`
  2. POST /videos/{publicId}/upload/complete with a valid body and no `Authorization` header
    - expect: status 401

#### 3.2. twelve-calls-in-a-minute-are-not-rate-limited

**Covers AC:** #9
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete twelve times in a row with the owner token and a valid body
    - expect: no response is 429
    - expect: the first response is 202
