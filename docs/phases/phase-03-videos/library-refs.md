---
libs:
  "@aws-sdk/client-s3":
    version: "3.1195.0"
    source: "https://unpkg.com/@aws-sdk/client-s3@3.1195.0/dist-types/commands/ (published type definitions); https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html"
    fetched_at: "2026-12-22T11:48:11-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "3.1195.0"
    source: "https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-s3-request-presigner/; https://unpkg.com/@aws-sdk/s3-request-presigner@3.1195.0/dist-types/getSignedUrl.d.ts"
    fetched_at: "2026-12-22T11:48:11-03:00"
  bullmq:
    version: "6.9.0"
    source: "https://docs.bullmq.io/ (guide/retrying-failing-jobs, patterns/stop-retrying-jobs, guide/queues/auto-removal-of-jobs, guide/workers/stalled-jobs, guide/going-to-production, guide/postgresql)"
    fetched_at: "2026-12-22T11:48:11-03:00"
  "@nestjs/bullmq":
    version: "11.0.5"
    source: "https://docs.bullmq.io/guide/nestjs; https://docs.bullmq.io/guide/nestjs/producers"
    fetched_at: "2026-12-22T11:48:11-03:00"
  ioredis:
    version: "6.2.0"
    source: "https://docs.bullmq.io/guide/connections; https://registry.npmjs.org/ioredis/latest"
    fetched_at: "2026-12-22T11:48:11-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-22T11:48:11-03:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries decided in this phase (`phase-03-videos/TD-02` and `phase-03-videos/TD-04`). Every item says where it comes from: **doc** (quoted from the official page, URL in the frontmatter), **types** (read from the published `.d.ts` of the pinned package) or **spike** (run on 2026-12-21/22 in `docs/decisions/evidence/phase-03-videos/`, Node 25.6.0). Nothing here was verified inside `nestjs-project/` itself: no package of this phase is installed there yet. Re-fetch when the lib set in `## Decisions Index` of `context.md` changes.

## @aws-sdk/client-s3

### @aws-sdk/client-s3 — two clients, one per endpoint (TD-02, TD-03)

Version 3.1195.0, CommonJS, `engines.node >=20`, Apache-2.0 (npm registry); it loaded under Node 25.6.0 (spike `module_load_spike.js`). The signature binds the host, so the server-side calls use the internal endpoint and a second client with the browser-reachable endpoint is used **only to presign** (TD-03).

```typescript
import { S3Client } from '@aws-sdk/client-s3';

const credentials = { accessKeyId: STORAGE_ACCESS_KEY, secretAccessKey: STORAGE_SECRET_KEY };
export const internalS3 = new S3Client({ region: STORAGE_REGION, endpoint: STORAGE_ENDPOINT, forcePathStyle: true, credentials });
export const publicS3 = new S3Client({ region: STORAGE_REGION, endpoint: STORAGE_PUBLIC_ENDPOINT, forcePathStyle: true, credentials });
```

`forcePathStyle: true` is what the spike used against `silo` (path-style URLs, `http://host:port/bucket/key`).

### @aws-sdk/client-s3 — multipart commands and their fields (TD-02)

From the published type definitions (**types**): required inputs are `Bucket` and `Key` for `CreateMultipartUploadCommand`; `Bucket`, `Key`, `PartNumber` and `UploadId` for `UploadPartCommand`; `Bucket`, `Key` and `UploadId` for `CompleteMultipartUploadCommand` (with `MultipartUpload: { Parts: [{ ETag, PartNumber }] }`), `ListPartsCommand` and `AbortMultipartUploadCommand`. `ListPartsCommand` also takes `MaxParts` and `PartNumberMarker` and returns `Parts` (`PartNumber`, `Size`, `ETag`), `IsTruncated` and `NextPartNumberMarker`, which is the pagination needed to resume an upload.

S3 limits (**doc**, https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html): part numbers 1 to 10,000; every part except the last at least 5 MiB and at most 5 GiB; `ListParts` returns at most 1,000 parts per page. The 10 GB limit with 64 MiB parts is 150 parts (TD-09).

Handshake sequence that ran end to end against `silo` (**spike** `aws_sdk_v3_spike.js`):

```typescript
const { UploadId } = await internalS3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType }));
// per part, the client asks the API for a URL signed with publicS3 (see @aws-sdk/s3-request-presigner) and PUTs the bytes there
const { Parts } = await internalS3.send(new ListPartsCommand({ Bucket, Key, UploadId }));   // resume: send only the missing parts
await internalS3.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: etags } })); // etags: [{ PartNumber, ETag }]
const { ContentLength } = await internalS3.send(new HeadObjectCommand({ Bucket, Key }));      // re-check the size against the declared one
```

Measured caveats: a repeated `CompleteMultipartUpload` fails on `silo` with `NoSuchUpload` (TD-01, TD-06); the `ETag` of a part is read from the response header of the `PUT` the browser makes, so the bucket CORS must expose `ETag` (`ExposeHeaders`).

## @aws-sdk/s3-request-presigner

### @aws-sdk/s3-request-presigner — getSignedUrl for part, stream and download URLs (TD-02, TD-08)

Version 3.1195.0 (same release train as `client-s3`). **types** — signature: `getSignedUrl(client, command, options?: RequestPresigningArguments): Promise<string>`. **doc** — the canonical use, verbatim from the package page:

```js
const createPresignedUrlWithClient = ({ region, bucket, key }) => {
  const client = new S3Client({ region });
  const command = new PutObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(client, command, { expiresIn: 3600 });
};
```

Pattern verified against `silo` (**spike** `aws_sdk_v3_spike.js`), always signing with `publicS3`:

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { UploadPartCommand, GetObjectCommand } from '@aws-sdk/client-s3';

const partUrl = await getSignedUrl(publicS3, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn: VIDEO_PART_URL_TTL_SECONDS });
const streamUrl = await getSignedUrl(publicS3, new GetObjectCommand({ Bucket, Key }), { expiresIn: VIDEO_STREAM_URL_TTL_SECONDS });
const downloadUrl = await getSignedUrl(publicS3, new GetObjectCommand({
  Bucket, Key, ResponseContentDisposition: 'attachment; filename="video.mp4"', ResponseContentType: 'video/mp4',
}), { expiresIn: VIDEO_DOWNLOAD_URL_TTL_SECONDS });
```

Measured outcomes (**spike**): a part `PUT` through the public-host URL returned `200` with `ETag` and CORS headers; a GET with `Range: bytes=0-9` returned `206`, `Content-Range` and the requested `Content-Disposition`; the same URL sent with another host returned `403`; an expired URL returned `403`; `expiresIn: 604800` (7 days) was accepted by the signer. The page text that could be retrieved does not mention the host being part of the signature; that fact comes from the spike (a changed host returned 403) and from the S3 documentation read in the research.

## bullmq

### bullmq — job options the design relies on (TD-04, TD-06, TD-09)

Version 6.9.0, CommonJS, Node `>=14.18`. `ioredis` (`>=5.0.0`), `pg`, `redis` and `bullmq-otel` are **optional** peer dependencies, so `ioredis` has to be installed explicitly for the Redis backend (**types**: npm registry metadata).

**doc** (https://docs.bullmq.io/guide/retrying-failing-jobs) — `attempts` and `backoff`; the exponential delay is `2 ^ (attempts - 1) * delay` milliseconds, so a 30 s base delay gives 30 s and then 60 s between the three attempts of TD-09:

```typescript
await queue.add('process', data, {
  jobId: videoId,
  attempts: 3,
  backoff: { type: 'exponential', delay: 30000 },
  removeOnComplete: true,
  removeOnFail: { count: 1000 },
});
```

**doc** (https://docs.bullmq.io/guide/queues/auto-removal-of-jobs) — `removeOnComplete` / `removeOnFail` accept `true`, a number, or an object with `age` (seconds) and `count`; "The auto removal of jobs works lazily. This means that jobs are not removed unless a new job completes or fails".

**spike** (`bullmq_spike.js`, Redis 7 and PostgreSQL 17, identical results) — what `jobId` does:

| Situation | Result |
|---|---|
| `add` with the id of a job that is still waiting | One job, the **first** payload is kept |
| `add` with the id of a retained **completed** job | Ignored; the old job stays |
| `add` with the id of a retained **failed** job | Ignored; the old job stays |
| `add` after `removeOnComplete: true` finished the job | Accepted and processed again |
| `add` after `job.remove()` | Accepted and processed again |

This is why the reconciliation sweep removes any job with the video id before re-adding it (TD-04 revision, TD-06).

### bullmq — unrecoverable failures and workers (TD-05, TD-06)

**doc** (https://docs.bullmq.io/patterns/stop-retrying-jobs) — "BullMQ will just move the job to the failed set without performing any retries, overriding any `attempts` settings":

```typescript
import { Worker, UnrecoverableError } from 'bullmq';
// inside the processor, for a file that can never be processed (invalid container, no video stream):
throw new UnrecoverableError('invalid media');
```

**spike** — with `attempts: 3`, a job that throws `UnrecoverableError` ends `failed` after `attemptsMade = 1`. Worker defaults printed by `new Worker(...).opts`: `lockDuration` 30,000 ms, `stalledInterval` 30,000 ms, `maxStalledCount` 1, `concurrency` 1, lock renewed every 15,000 ms. **doc** (https://docs.bullmq.io/guide/workers/stalled-jobs) — a stalled job "is moved back to the waiting status and will be processed again by another worker, or if it has reached its maximum number of stalls, it will be moved to the _failed_ set", and a busy CPU may leave the worker no time to renew the lock. **spike** — a 7 s job with a 3 s lock and a free event loop completed with no `stalled` event; a 6 s job that blocked the event loop raised `stalled` on Redis and left the job uncompleted, which is why FFmpeg runs as a child process (TD-05).

### bullmq — Redis in production and the PostgreSQL alternative (TD-04, TD-10)

**doc** (https://docs.bullmq.io/guide/going-to-production) — "Therefore is very important to configure the `maxmemory-policy` setting to `noeviction`"; AOF persistence is recommended ("1 second per write is enough for most applications"); by default finished jobs "are kept forever" unless auto-removal is configured. The Redis service of the Compose file sets `--maxmemory-policy noeviction --appendonly yes` (used in the spike).

Option D of TD-04 (not chosen): `new Queue(name, { connection: 'postgres://...' }, createPostgresBackend)` with `runMigrations(client)` creating a `bullmq` schema; **doc**: "The Redis backend remains the default and the most battle-tested option." Measured parity with Redis on 12 of 13 checks; it raised no `stalled` event for a blocked event loop.

## @nestjs/bullmq

### @nestjs/bullmq — module, producer and processor (TD-04, TD-05)

Version **11.0.5**: CommonJS, peers `bullmq` `^3 || ^4 || ^5 || ^6` and `@nestjs/core` / `@nestjs/common` `^10 || ^11`; it loaded under Node 25.6.0 together with `bullmq` 6.9.0 (**spike** `module_load_spike.js`). 12.x is ESM-only and was not exercised with this backend's CommonJS/Jest setup, so it is not used. Install: `npm i @nestjs/bullmq bullmq` plus `ioredis` (**doc**, https://docs.bullmq.io/guide/nestjs; the page names no NestJS or BullMQ version).

**doc** — module registration and queue, verbatim:

```typescript
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: 'localhost',
        port: 6379,
      },
    }),
  ],
})
export class AppModule {}
```

```typescript
BullModule.registerQueue({
  name: 'queueName',
});
```

In this project the host is never `localhost` but the Compose service name from `REDIS_HOST` / `REDIS_PORT` (TD-10), and `forRootAsync` with the namespaced config is the established pattern (inherited conventions of `phase-01-configuracao-base`).

**doc** — processor with a worker event listener, verbatim:

```typescript
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('queueName')
class TestProcessor extends WorkerHost {
  async process(job: Job<any, any, string>): Promise<any> {
    // do some stuff
  }

  @OnWorkerEvent('completed')
  onCompleted() {
    // do some stuff
  }
}
```

**doc** (https://docs.bullmq.io/guide/nestjs/producers) — producer, verbatim; the page shows no `jobId`, `attempts` or retention options, those come from the `bullmq` section above:

```typescript
import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

@Injectable()
export class AudioService {
  constructor(@InjectQueue('audio') private audioQueue: Queue) {}
}
```

```typescript
const job = await this.audioQueue.add('sample', {
  foo: 'bar',
});
```

## ioredis

### ioredis — connections for queues and workers (TD-04, TD-10)

Version 6.2.0 in the spike (`engines.node >=20`); it is the client `bullmq` 6.9.0 was run with. **doc** (https://docs.bullmq.io/guide/connections): "Normally the operations performed using the `Queue` class should fail quickly if there is a temporal disconnection, whereas for `Worker`s we want to wait indefinitely without raising any exception"; for a `Queue`, `maxRetriesPerRequest` stays at its default (20) or is set to a small value such as 1 so an API request fails quickly; for a `Worker` it must be `null` ("BullMQ will throw an exception if this setting is not set to null when it is passed into worker instances"), and BullMQ sets it to `null` itself when it builds the worker connection.

```typescript
import IORedis from 'ioredis';
const workerConnection = new IORedis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: null });
```

Even when a connection is reused, "the worker will create a duplicated connection that it needs internally to make blocking connections" (**doc**).
