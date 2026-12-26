---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: test/videos-upload-part-url.e2e-spec.ts
---

# GET /videos/:publicId/upload/parts/:partNumber Test Plan

## Application Overview

Hands the owner a short-lived presigned URL for one part of an open upload, so the browser sends that part's bytes straight to storage without going through the API. The route skips the global rate limit.

## Test Scenarios

### 1. Getting a part URL

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload with POST /videos declaring `sizeBytes` 1000 (so `totalParts` is 1) and keeps the `publicId`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. the-part-url-points-at-the-public-storage-host

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts/1 with the owner token
    - expect: status 200
    - expect: `partNumber` is 1
    - expect: the host of `url` equals the host of `STORAGE_PUBLIC_ENDPOINT`
    - expect: `expiresAt` is an ISO 8601 timestamp between 870 and 930 seconds after the request

#### 1.2. the-part-url-accepts-bytes-and-returns-an-etag

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts/1 with the owner token
    - expect: status 200
  2. PUT 100 bytes to the returned `url`
    - expect: status 200
    - expect: the response has an `ETag` header

### 2. Validation, ownership and state

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload with POST /videos declaring `sizeBytes` 1000 (so `totalParts` is 1) and keeps the `publicId`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container. A second confirmed user, not the owner.

#### 2.1. reject-a-part-number-outside-the-range

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts/0 with the owner token
    - expect: status 400
    - expect: `error` is `INVALID_PART_NUMBER`
  2. GET /videos/{publicId}/upload/parts/2 with the owner token (`totalParts` is 1)
    - expect: status 400
    - expect: `error` is `INVALID_PART_NUMBER`
  3. GET /videos/{publicId}/upload/parts/abc with the owner token
    - expect: status 400
    - expect: `error` is `VALIDATION_ERROR`

#### 2.2. a-user-who-is-not-the-owner-and-an-unknown-id-get-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts/1 with the second user's token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`
  2. GET /videos/aaaaaaaaaaa/upload/parts/1 with the owner token
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`

#### 2.3. a-video-that-is-not-a-draft-returns-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. update the row's `status` to `processing` directly in the database, then GET /videos/{publicId}/upload/parts/1 with the owner token
    - expect: status 409
    - expect: `error` is `VIDEO_UPLOAD_NOT_ACTIVE`

### 3. Authentication and rate limit

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. The owner starts an upload with POST /videos declaring `sizeBytes` 1000 (so `totalParts` is 1) and keeps the `publicId`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 3.1. reject-a-request-without-a-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts/1 with no `Authorization` header
    - expect: status 401

#### 3.2. twelve-calls-in-a-minute-are-not-rate-limited

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/upload/parts/1 twelve times in a row with the owner token
    - expect: every response is 200
    - expect: no response is 429
