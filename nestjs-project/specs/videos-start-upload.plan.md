---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-start-upload.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

Starts a video upload for the authenticated user: it validates the request, creates a `draft` video in the user's channel, opens the S3 multipart upload and returns the identifiers and part layout the client needs to send the parts straight to storage. This route keeps the global rate limit of 10 requests per minute.

## Test Scenarios

### 1. Starting an upload

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. One confirmed owner with a valid access token. A request the test itself sends to a presigned URL goes to `STORAGE_ENDPOINT` with the `Host` header of the signed URL, because the public endpoint (`localhost:9000`) is not reachable from inside the container.

#### 1.1. start-upload-returns-the-handshake

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with the owner token and body `{ "fileName": "a.mp4", "sizeBytes": 1000, "contentType": "video/mp4" }`
    - expect: status 201
    - expect: body has exactly the keys `publicId`, `title`, `status`, `uploadId`, `partSizeBytes`, `totalParts`
    - expect: `publicId` is a string of 11 characters from `A-Z a-z 0-9 - _`
    - expect: `title` is `a`
    - expect: `status` is `draft`
    - expect: `uploadId` is a non-empty string
    - expect: `partSizeBytes` is 67108864
    - expect: `totalParts` is 1

#### 1.2. start-upload-persists-the-draft-and-opens-the-multipart-upload

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with `{ "fileName": "holiday.2026.mp4", "sizeBytes": 1000, "contentType": "video/mp4" }`
    - expect: status 201
  2. read the `videos` row whose `public_id` equals the returned `publicId`
    - expect: `status` is `draft`
    - expect: `upload_id` equals the returned `uploadId`
    - expect: `original_filename` is `holiday.2026.mp4` and `title` is `holiday.2026`
    - expect: `declared_size_bytes` is 1000 and `content_type` is `video/mp4`
    - expect: `storage_key` is `videos/{publicId}/source.mp4`
    - expect: `channel_id` is the id of the owner's channel
  3. list multipart uploads on the storage server with an S3 client built from the storage configuration, using the `storage_key` as `Prefix`
    - expect: the list contains the returned `uploadId`

#### 1.3. start-upload-at-the-10-gb-limit-returns-150-parts

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with `{ "fileName": "big.mp4", "sizeBytes": 10000000000, "contentType": "video/mp4" }`
    - expect: status 201
    - expect: `totalParts` is 150
    - expect: `partSizeBytes` is 67108864

### 2. Validation and domain rules

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. One confirmed owner with a valid access token.

#### 2.1. reject-an-invalid-body

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with an empty `fileName`
    - expect: status 400
    - expect: `error` is `VALIDATION_ERROR`
  2. POST /videos with `sizeBytes` equal to `"abc"`, then with `sizeBytes` equal to 1.5
    - expect: status 400 each time
    - expect: `error` is `VALIDATION_ERROR`
  3. POST /videos with a valid body plus an extra property `foo`
    - expect: status 400
    - expect: `error` is `VALIDATION_ERROR`
  4. count the rows of `videos`
    - expect: zero rows exist

#### 2.2. reject-a-file-above-the-size-limit

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with `{ "fileName": "a.mp4", "sizeBytes": 10000000001, "contentType": "video/mp4" }`
    - expect: status 413
    - expect: `error` is `VIDEO_TOO_LARGE`
  2. count the rows of `videos`
    - expect: zero rows exist

#### 2.3. reject-an-unsupported-content-type

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with `{ "fileName": "a.avi", "sizeBytes": 1000, "contentType": "video/avi" }`
    - expect: status 415
    - expect: `error` is `UNSUPPORTED_VIDEO_FORMAT`
  2. count the rows of `videos`
    - expect: zero rows exist

### 3. Authentication and rate limit

**Setup:** `beforeAll` boots `Test.createTestingModule({ imports: [AppModule] })` with the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and both exception filters, exactly as `test/auth.e2e-spec.ts` does; `beforeEach` calls `cleanAllTables(dataSource)` (it deletes `videos` before `channels`, SI-03.4) and `throttlerStorage.storage.clear()`. Users are registered, confirmed and logged in through HTTP with the pattern of `registerConfirmAndLogin` in `test/auth.e2e-spec.ts`. One confirmed owner with a valid access token.

#### 3.1. reject-a-request-without-a-token

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos with a valid body and no `Authorization` header
    - expect: status 401
  2. count the rows of `videos`
    - expect: zero rows exist

#### 3.2. the-eleventh-call-in-a-minute-is-rate-limited

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-22T16:53:49Z

**Steps:**
  1. POST /videos ten times in a row with the same token and a valid body
    - expect: every response is 201
  2. POST /videos an eleventh time
    - expect: status 429
