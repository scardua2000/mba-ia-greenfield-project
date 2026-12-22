---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: test/videos-upload-state.e2e-spec.ts
---

# GET /videos/:publicId/upload Test Plan

## Application Overview

Lets the owner list the parts already stored for an upload that is still open, so a client that lost its connection resumes by sending only the missing parts. The route skips the global rate limit.

## Test Scenarios

### 1. Reading the state of an open upload

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload with POST /videos declaring `sizeBytes` 67109864 (64 MiB plus 1000 bytes, so `totalParts` is 2) and keeps the `publicId`. Part URLs are obtained with `StorageService.presignUploadPart` (SI-03.5), not with the part-URL route, which is built in a later SI. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. a-new-upload-has-no-parts

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload with the owner token
    - expect: status 200
    - expect: `parts` is an empty array
    - expect: `uploadId`, `partSizeBytes` and `totalParts` equal the values returned by POST /videos

#### 1.2. uploaded-parts-are-listed-with-size-and-etag

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. send 100 bytes to the presigned URL of part 1 and 200 bytes to the presigned URL of part 2, keeping each `ETag` response header
    - expect: both responses are 200
  2. GET /videos/{publicId}/upload with the owner token
    - expect: status 200
    - expect: `parts` has two items
    - expect: the item with `partNumber` 1 has `sizeBytes` 100 and the `eTag` of part 1
    - expect: the item with `partNumber` 2 has `sizeBytes` 200 and the `eTag` of part 2

### 2. Ownership and state

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload with POST /videos declaring `sizeBytes` 67109864 (64 MiB plus 1000 bytes, so `totalParts` is 2) and keeps the `publicId`. Part URLs are obtained with `StorageService.presignUploadPart` (SI-03.5), not with the part-URL route, which is built in a later SI. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container. A second confirmed user, not the owner.

#### 2.1. a-user-who-is-not-the-owner-and-an-unknown-id-get-404

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload with the second user's token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`
  2. GET /videos/aaaaaaaaaaa/upload with the owner token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`

#### 2.2. a-video-that-is-not-a-draft-returns-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. for each status `processing`, `ready` and `error`: update the row's `status` directly in the database, then GET /videos/{publicId}/upload with the owner token
    - expect: status 409 each time
    - expect: `error` is `VIDEO_UPLOAD_NOT_ACTIVE`

### 3. Authentication and rate limit

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload with POST /videos declaring `sizeBytes` 67109864 (64 MiB plus 1000 bytes, so `totalParts` is 2) and keeps the `publicId`. Part URLs are obtained with `StorageService.presignUploadPart` (SI-03.5), not with the part-URL route, which is built in a later SI. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 3.1. reject-a-request-without-a-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload with no `Authorization` header
    - expect: status 401

#### 3.2. twelve-calls-in-a-minute-are-not-rate-limited

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload twelve times in a row with the owner token
    - expect: every response is 200
    - expect: no response is 429
