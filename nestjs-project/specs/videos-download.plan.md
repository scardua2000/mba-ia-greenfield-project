---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.16
target_file: test/videos-download.e2e-spec.ts
---

# GET /videos/:publicId/download Test Plan

## Application Overview

Gives anyone a short-lived URL that makes the browser save the original file under its original name, using the same public rules and the same per-IP rate limit as streaming.

## Test Scenarios

### 1. Downloading a ready video

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. A `ready` video is created with POST /videos with `fileName` `a.mp4` and moved to `ready` by updating the row directly in the database; 2048 known bytes are stored with `StorageService.putObject` at its `storage_key`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. an-anonymous-caller-gets-a-download-url

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/download with no `Authorization` header
    - expect: status 200
    - expect: `url` is a non-empty string
    - expect: `expiresAt` is an ISO 8601 timestamp between 870 and 930 seconds after the request

#### 1.2. the-download-url-forces-a-save-with-the-original-name

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/download, then GET the returned `url` with no `Range` header
    - expect: status 200
    - expect: the `Content-Disposition` header starts with `attachment` and contains `filename="a.mp4"`
    - expect: the body equals the 2048 stored bytes

#### 1.3. a-hostile-file-name-cannot-break-the-header

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. update the row's `original_filename` directly in the database to a value containing a double quote and a line break (`we"ird\r\nname.mp4`), then GET /videos/{publicId}/download and GET the returned `url`
    - expect: status 200
    - expect: the `Content-Disposition` header contains `filename="weirdname.mp4"`
    - expect: the header value has no line break and no unescaped double quote inside the file name

### 2. Videos that are not ready

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. Videos created with POST /videos and moved to the wanted status by updating the row directly in the database.

#### 2.1. every-non-ready-video-and-unknown-id-answer-the-same-404-as-stream

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. for each status `draft`, `processing` and `error`: GET /videos/{publicId}/download with no `Authorization` header
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`
  2. GET /videos/aaaaaaaaaaa/download and GET /videos/aaaaaaaaaaa/stream
    - expect: both answer 404 with identical bodies

### 3. Public rate limit

**Setup:** Before the application is created, the test sets `process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` to `5` and restores the previous value in `afterAll`. `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. A `ready` video is created with POST /videos with `fileName` `a.mp4` and moved to `ready` by updating the row directly in the database; 2048 known bytes are stored with `StorageService.putObject` at its `storage_key`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 3.1. the-sixth-request-in-a-minute-is-rate-limited

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/download six times in a row from the same client
    - expect: the first five responses are 200
    - expect: the sixth response is 429
