# Phase 03 research evidence

Throwaway spikes behind the measurements cited in `docs/decisions/technical-decisions-phase-03-videos.md`. They are not part of the application and are not run by `npm test`.

Measured on 2026-12-21 (Docker Desktop, Windows host).

## S3 compatibility (`s3_compat_spike.py`)

Exercises multipart upload with presigned part URLs, CORS, `ListParts`, `Range` reads, download disposition, host binding of the signature and lifecycle/abort calls against one S3-compatible server.

```bash
docker run -d --name spike-silo -p 19000:9000 -e MINIO_ROOT_USER=spikeadmin -e MINIO_ROOT_PASSWORD=spikeadmin123 pgsty/silo:RELEASE.2026-12-16T00-00-00Z server /data
docker run -d --name spike-rustfs -p 19100:9000 -e RUSTFS_ACCESS_KEY=spikeadmin -e RUSTFS_SECRET_KEY=spikeadmin123 rustfs/rustfs:1.1.0 /data
python -m venv venv && venv/bin/pip install boto3
venv/bin/python s3_compat_spike.py silo 19000 spikeadmin spikeadmin123
```

Run it once per server (`venv/bin/python s3_compat_spike.py rustfs 19100 spikeadmin spikeadmin123`). `s3_cors_spike.py <port> <key> <secret>` then applies an explicit bucket CORS configuration and repeats the preflight and the part upload, to separate the server default from the configured behavior.

Header lookups use the case-insensitive `http.client` message object; an earlier draft used a plain `dict` and reported false `null` values for servers that send lowercase header names.

## FFmpeg reading through a presigned URL (`ffmpeg_presigned_spike.py`, `ffmpeg_range_spike.py`)

Generates an MP4 whose `moov` atom is at the end of the file, uploads it to the storage server, and runs `ffprobe` / `ffmpeg` against a presigned GET URL, reading the HTTP protocol statistics (`bytes read`, `seeks`) from the `-v debug` log.

```bash
docker network create spike-net && docker network connect spike-net spike-silo
docker build -t spike-ffmpeg -f Dockerfile.ffmpeg .
printf 'FROM spike-ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends python3-boto3 && rm -rf /var/lib/apt/lists/*
' | docker build -t spike-ffpy -f - .
docker run --rm --network spike-net -v "$PWD":/spike -v "$PWD/out":/out spike-ffpy python3 /spike/ffmpeg_presigned_spike.py
docker run --rm --network spike-net -v "$PWD":/spike -v "$PWD/out":/out spike-ffpy python3 /spike/ffmpeg_range_spike.py
```

`ffmpeg_range_spike.py` reuses the object uploaded by `ffmpeg_presigned_spike.py`.

## Container identification (`format_probe.sh`)

Generates an MP4, an H.264 MOV and an HEVC MOV and prints `format_name`, `major_brand` and stream codecs from `ffprobe`.

```bash
docker run --rm --entrypoint sh -v "$PWD":/spike jrottenberg/ffmpeg:7-alpine -c "apk add --no-cache python3 >/dev/null 2>&1; sh /spike/format_probe.sh"
```

Result (2026-12-21): MP4 -> `format_name=mov,mp4,m4a,3gp,3g2,mj2`, `major_brand=isom`; MOV (H.264) and MOV (HEVC) -> same `format_name`, `major_brand=qt  `.

## BullMQ, module loading and AWS SDK v3 (`bullmq_spike.js`, `module_load_spike.js`, `aws_sdk_v3_spike.js`)

Run on 2026-12-21 in `node:25.6.0-slim` (the same Node as `nestjs-project/Dockerfile.dev`) with `redis:7-alpine` (`--maxmemory-policy noeviction --appendonly yes`) and the `pgsty/silo` container from above, on one Docker network.

```bash
docker network create spike-net
docker run -d --name spike-redis --network spike-net redis:7-alpine redis-server --maxmemory-policy noeviction --appendonly yes
docker run -d --name spike-pg    --network spike-net -e POSTGRES_PASSWORD=spike postgres:17
docker run -d --name spike-silo  --network spike-net -p 19000:9000 -e MINIO_ROOT_USER=spikeadmin -e MINIO_ROOT_PASSWORD=spikeadmin123 pgsty/silo:RELEASE.2026-12-16T00-00-00Z server /data
docker run -it --rm --network spike-net -v "$PWD":/src-js node:25.6.0-slim sh -c "mkdir /work && cp /src-js/*.js /work && cd /work && npm init -y && npm i bullmq@6.9.0 ioredis @nestjs/bullmq@11.0.5 @nestjs/common@11.1.16 @nestjs/core@11.1.16 reflect-metadata rxjs @aws-sdk/client-s3 @aws-sdk/s3-request-presigner && node module_load_spike.js && node bullmq_spike.js && node aws_sdk_v3_spike.js"
```

Installed versions: `bullmq` 6.9.0, `@nestjs/bullmq` 11.0.5 (CommonJS), `ioredis` 6.2.0, `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` 3.1195.0.

## Bucket and CORS bootstrap (`bucket_bootstrap.sh`)

`mcli --help` in `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` lists `cors` (`set`, `get`, `remove`), `mb`, `alias` and `ready`. The script was run twice inside the storage container: both runs exited 0 and `mcli cors get` returned the configured rule. Note: with `--ignore-existing` the second run still prints "Bucket created successfully"; only the exit code is reliable. The `-` argument reads the CORS XML from stdin. Only the `localhost:3001` origin was used; the real origin comes from configuration.

## BullMQ backends: Redis vs PostgreSQL (`bullmq_spike.js`, `bullmq_results_*.txt`)

`bullmq_spike.js` takes `BACKEND=redis` (default) or `BACKEND=pg`. The PostgreSQL run uses `createPostgresBackend` and `runMigrations` from `bullmq` 6.9.0 against `postgres:17` (17.12) with the `pg` package; the Redis run uses the `redis:7-alpine` container above. The two result files are the captured output (2026-12-22).

Both backends gave the same result for: re-adding a `jobId` that is retained as completed (ignored) or failed (ignored), `removeOnComplete: true` (re-add runs again), `job.remove()` then re-add (runs again), a duplicate add while waiting (first payload kept), `UnrecoverableError` (one attempt), default worker options, and a 7 s job with a 3 s lock and a free event loop (completes, no stalled event). They differed only in the last check: a 6 s job that blocks the event loop with a 2 s lock raised a `stalled` event on Redis (job not completed) and completed without a `stalled` event on PostgreSQL.

```bash
docker run -d --name spike-pg --network spike-net -e POSTGRES_PASSWORD=spike postgres:17
docker exec -e BACKEND=pg    spike-node sh -c "cd /work && npm i pg && node bullmq_spike.js"
docker exec -e BACKEND=redis spike-node sh -c "cd /work && node bullmq_spike.js"
```
