---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.15
target_file: test/videos-stream.e2e-spec.ts
---

# GET /videos/:publicId/stream Test Plan

## Application Overview

Gives anyone, signed in or not, a short-lived URL from which a player reads a `ready` video with `Range` requests, so playback starts without downloading the file and no video byte passes through the API. The route has its own rate limit per client IP.

## Test Scenarios

### 1. Streaming a ready video

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. A `ready` video is created with POST /videos and moved to `ready` by updating the row directly in the database; 2048 known bytes are stored with `StorageService.putObject` at its `storage_key`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. an-anonymous-caller-gets-a-stream-url

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/stream with no `Authorization` header
    - expect: status 200
    - expect: `url` is a non-empty string
    - expect: `expiresAt` is an ISO 8601 timestamp between 3570 and 3630 seconds after the request

#### 1.2. the-stream-url-serves-ranged-reads

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/stream, then GET the returned `url` with the header `Range: bytes=0-9`
    - expect: status 206
    - expect: the response has a `Content-Range` header starting with `bytes 0-9/`
    - expect: the body is the first 10 of the 2048 stored bytes

#### 1.3. the-body-has-only-url-and-expires-at

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/stream with no `Authorization` header
    - expect: the body has exactly the keys `url` and `expiresAt`

#### 1.4. the-route-does-not-require-authentication

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/stream with the header `Authorization: Bearer not-a-valid-token`
    - expect: status 200, not 401

### 2. Videos that are not ready

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. Videos created with POST /videos and moved to the wanted status by updating the row directly in the database.

#### 2.1. every-non-ready-video-and-unknown-id-answer-the-same-404

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. for each status `draft`, `processing` and `error`: GET /videos/{publicId}/stream with no `Authorization` header
    - expect: status 404
    - expect: `error` is `VIDEO_NOT_FOUND`
  2. GET /videos/aaaaaaaaaaa/stream
    - expect: status 404
    - expect: the body is identical to the body returned for the non-ready videos

### 3. Public rate limit

**Setup:** Before the application is created, the test sets `process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE` to `5` and restores the previous value in `afterAll`. `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. A `ready` video is created with POST /videos and moved to `ready` by updating the row directly in the database; 2048 known bytes are stored with `StorageService.putObject` at its `storage_key`. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 3.1. the-sixth-request-in-a-minute-is-rate-limited

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. GET /videos/{publicId}/stream six times in a row from the same client
    - expect: the first five responses are 200
    - expect: the sixth response is 429
