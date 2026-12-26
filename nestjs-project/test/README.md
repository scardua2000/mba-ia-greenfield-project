# End-to-end tests

The suites in this folder (`*.e2e-spec.ts`) boot the application and talk to the real Compose services: PostgreSQL, Redis, the storage server, Mailpit and, for the video flow, the `video-worker` service with FFmpeg.

Run everything inside the `nestjs-api` container and always in band: the suites share one database.

## Video flow (`videos.e2e-spec.ts`)

Needs the `video-worker` service running. The first check of the suite asks the queue for its workers and fails at once with "No worker is consuming the video-processing queue: start the video-worker service" when there is none.

```bash
# from nestjs-project/
docker compose up -d video-worker
docker compose logs --tail 3 video-worker   # wait for: video-worker started; no HTTP port is open

docker compose exec nestjs-api npm run test:e2e -- --runInBand
# only the flow:
docker compose exec nestjs-api npx jest --config ./test/jest-e2e.json --runInBand test/videos.e2e-spec.ts
```

The suite uploads a generated MP4 in three parts, waits for the worker to mark it `ready` (up to 90 s), then reads the stream URL with a `Range` request and the download URL as an anonymous caller. It also covers a text file named `.mp4` (`unsupported_media`), an aged draft (`upload_expired`), another user getting `404` on every owner route and the public routes answering `404` for a video that is not `ready`. It removes the rows, jobs and storage objects it created.

## Large upload (`videos-large-upload.e2e-spec.ts`, opt-in)

Sends a 600 MiB file (10 parts of 64 MiB) straight to the presigned part URLs and checks that the API process resident memory grows by less than 200 MiB. It is skipped unless `RUN_LARGE_UPLOAD_TEST=true`, so the default run stays fast. It needs about 600 MiB of free space in the container temporary directory and in the `storage-data` volume.

```bash
docker compose exec -e RUN_LARGE_UPLOAD_TEST=true nestjs-api \
  npx jest --config ./test/jest-e2e.json --runInBand test/videos-large-upload.e2e-spec.ts
```

## 10 GB manual script (`scripts/upload-10gb.sh`)

Not part of any Jest run. It runs on the host, against `http://localhost:3000`, so the API must be serving (`docker compose exec nestjs-api npm run start:dev`) together with the `video-worker` service. It needs `bash`, `curl`, GNU `dd` and `docker`, and a registered user with a confirmed email.

```bash
# from the repository root
USER_EMAIL=user@example.com USER_PASSWORD='password123' ./scripts/upload-10gb.sh
```

It creates a sparse 10,000,000,000-byte file in a temporary directory, uploads it in 150 parts, completes it and polls until `ready` or `error`, probing `GET /` every two seconds, and prints the elapsed times and the API container memory (`docker stats --no-stream`) before and after. Optional variables: `API_URL`, `SIZE_BYTES`, `POLL_TIMEOUT`, `KEEP_FILE`. The video ends in `error` because the file has no real media in it; that is an accepted result.
