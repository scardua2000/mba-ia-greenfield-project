import request from 'supertest';
import videosConfig from '../src/config/videos.config';
import { sendToPresignedUrl } from '../src/test/presigned-http';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VideoQueueService } from '../src/videos/video-queue.service';
import { VideoStatusService } from '../src/videos/video-status.service';
import { ReconciliationService } from '../src/worker/reconciliation.service';
import {
  StartedUpload,
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  generatePaddedMp4,
  putPartBytes,
  registerConfirmAndLogin,
  resetVideosState,
  startUpload,
  waitForVideoStatus,
} from './videos-e2e.helpers';

jest.setTimeout(180000);

const MIB = 1024 * 1024;
const PART_SIZE = 5 * MIB;
const FILE_SIZE = 10 * MIB + 512 * 1024;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

describe('Video upload, processing and playback (e2e, real stack)', () => {
  let ctx: VideosE2eContext;
  let previousPartSize: string | undefined;
  let ownerToken: string;
  let otherToken: string;

  beforeAll(async () => {
    previousPartSize = process.env.VIDEO_PART_SIZE_BYTES;
    process.env.VIDEO_PART_SIZE_BYTES = String(PART_SIZE);
    ctx = await bootVideosApp();

    const workers = await ctx.queue.getWorkersCount();
    if (workers === 0) {
      throw new Error(
        'No worker is consuming the video-processing queue: start the video-worker service (docker compose up -d video-worker) and run this suite again',
      );
    }
  });

  afterAll(async () => {
    if (ctx) {
      await closeVideosApp(ctx);
    }
    if (previousPartSize === undefined) {
      delete process.env.VIDEO_PART_SIZE_BYTES;
    } else {
      process.env.VIDEO_PART_SIZE_BYTES = previousPartSize;
    }
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    ownerToken = await registerConfirmAndLogin(ctx, 'owner@example.com');
    otherToken = await registerConfirmAndLogin(ctx, 'other@example.com');
    ctx.throttlerStorage.storage.clear();
  });

  function api() {
    return request(ctx.app.getHttpServer());
  }

  function auth(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  /** Sends every part straight to storage through the URLs the API signs. */
  async function uploadInParts(
    token: string,
    started: StartedUpload,
    bytes: Buffer,
  ): Promise<{ partNumber: number; eTag: string }[]> {
    const parts: { partNumber: number; eTag: string }[] = [];
    for (let partNumber = 1; partNumber <= started.totalParts; partNumber++) {
      const signed = await api()
        .get(`/videos/${started.publicId}/upload/parts/${partNumber}`)
        .set(auth(token))
        .expect(200);
      const slice = bytes.subarray(
        (partNumber - 1) * started.partSizeBytes,
        partNumber * started.partSizeBytes,
      );
      const { status, eTag } = await putPartBytes(
        bodyOf<{ url: string }>(signed).url,
        slice,
      );
      expect(status).toBe(200);
      parts.push({ partNumber, eTag: eTag as string });
    }
    return parts;
  }

  function complete(
    token: string,
    publicId: string,
    parts: { partNumber: number; eTag: string }[],
  ) {
    return api()
      .post(`/videos/${publicId}/upload/complete`)
      .set(auth(token))
      .send({ parts });
  }

  it('uploads in parts, is processed by the worker, then streams and downloads', async () => {
    const file = await generatePaddedMp4(FILE_SIZE);
    try {
      const started = await startUpload(ctx, ownerToken, {
        fileName: 'flow.mp4',
        sizeBytes: file.bytes.length,
        contentType: 'video/mp4',
      });
      expect(started.partSizeBytes).toBe(PART_SIZE);
      expect(started.totalParts).toBe(3);

      const parts = await uploadInParts(ownerToken, started, file.bytes);

      const state = await api()
        .get(`/videos/${started.publicId}/upload`)
        .set(auth(ownerToken))
        .expect(200);
      expect(
        bodyOf<{ parts: { partNumber: number; sizeBytes: number }[] }>(
          state,
        ).parts.map(({ partNumber, sizeBytes }) => [partNumber, sizeBytes]),
      ).toEqual([
        [1, PART_SIZE],
        [2, PART_SIZE],
        [3, FILE_SIZE - 2 * PART_SIZE],
      ]);

      const completed = await complete(
        ownerToken,
        started.publicId,
        parts,
      ).expect(202);
      expect(bodyOf(completed)).toEqual({
        publicId: started.publicId,
        status: 'processing',
      });

      const details = (await waitForVideoStatus(
        ctx,
        ownerToken,
        started.publicId,
        ['ready', 'error'],
      )) as {
        status: string;
        failureReason: string | null;
        durationSeconds: number;
        width: number;
        height: number;
        videoCodec: string;
        thumbnailUrl: string;
      };
      expect({
        status: details.status,
        failureReason: details.failureReason,
      }).toEqual({ status: 'ready', failureReason: null });
      expect(details.durationSeconds).toBeGreaterThan(0);
      expect(details).toMatchObject({
        width: 160,
        height: 120,
        videoCodec: 'h264',
      });

      const thumbnail = await sendToPresignedUrl('GET', details.thumbnailUrl);
      expect(thumbnail.status).toBe(200);
      expect(thumbnail.body.subarray(0, 3)).toEqual(JPEG_MAGIC);

      const stream = await api()
        .get(`/videos/${started.publicId}/stream`)
        .expect(200);
      const ranged = await sendToPresignedUrl(
        'GET',
        bodyOf<{ url: string }>(stream).url,
        { headers: { Range: 'bytes=0-9' } },
      );
      expect(ranged.status).toBe(206);
      expect(ranged.headers['content-range']).toBe(
        `bytes 0-9/${file.bytes.length}`,
      );
      expect(ranged.body).toEqual(file.bytes.subarray(0, 10));

      const download = await api()
        .get(`/videos/${started.publicId}/download`)
        .expect(200);
      const saved = await sendToPresignedUrl(
        'GET',
        bodyOf<{ url: string }>(download).url,
      );
      expect(saved.status).toBe(200);
      expect(saved.headers['content-disposition']).toBe(
        'attachment; filename="flow.mp4"',
      );
      expect(Buffer.compare(saved.body, file.bytes)).toBe(0);
    } finally {
      await file.dispose();
    }
  });

  it('ends a text file named .mp4 in error with unsupported_media', async () => {
    const bytes = Buffer.from('this is not a video\n'.repeat(100));
    const started = await startUpload(ctx, ownerToken, {
      fileName: 'fake.mp4',
      sizeBytes: bytes.length,
      contentType: 'video/mp4',
    });
    const parts = await uploadInParts(ownerToken, started, bytes);

    await complete(ownerToken, started.publicId, parts).expect(202);

    const details = await waitForVideoStatus(
      ctx,
      ownerToken,
      started.publicId,
      ['ready', 'error'],
    );
    expect(details).toMatchObject({
      status: 'error',
      failureReason: 'unsupported_media',
      thumbnailUrl: null,
    });
  });

  it('expires an abandoned upload that is past the draft expiry', async () => {
    const started = await startUpload(ctx, ownerToken, {
      fileName: 'abandoned.mp4',
      sizeBytes: 2 * PART_SIZE,
      contentType: 'video/mp4',
    });
    const [{ storage_key: storageKey }] = await ctx.dataSource.query<
      { storage_key: string }[]
    >('SELECT storage_key FROM videos WHERE public_id = $1', [
      started.publicId,
    ]);
    await ctx.dataSource.query(
      `UPDATE videos SET created_at = now() - interval '25 hours' WHERE public_id = $1`,
      [started.publicId],
    );
    const sweep = new ReconciliationService(
      ctx.dataSource.getRepository(Video),
      ctx.app.get(StorageService),
      ctx.app.get(VideoStatusService),
      ctx.app.get(VideoQueueService),
      videosConfig(),
    );

    const summary = await sweep.runOnce();

    expect(summary.expiredDrafts).toBe(1);
    const details = await api()
      .get(`/videos/${started.publicId}`)
      .set(auth(ownerToken))
      .expect(200);
    expect(bodyOf(details)).toMatchObject({
      status: VideoStatus.ERROR,
      failureReason: 'upload_expired',
    });
    await expect(
      ctx.app.get(StorageService).listParts(storageKey, started.uploadId),
    ).rejects.toMatchObject({ name: 'NoSuchUpload' });
  });

  it('answers 404 to another user on every owner route of a video', async () => {
    const started = await startUpload(ctx, ownerToken, {
      fileName: 'private.mp4',
      sizeBytes: 1000,
      contentType: 'video/mp4',
    });
    const base = `/videos/${started.publicId}`;
    const responses = [
      await api().get(base).set(auth(otherToken)),
      await api().get(`${base}/upload`).set(auth(otherToken)),
      await api().get(`${base}/upload/parts/1`).set(auth(otherToken)),
      await api()
        .post(`${base}/upload/complete`)
        .set(auth(otherToken))
        .send({ parts: [{ partNumber: 1, eTag: 'abc' }] }),
    ];

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(bodyOf(response).error).toBe('VIDEO_NOT_FOUND');
    }
    await api().get(base).set(auth(ownerToken)).expect(200);
  });

  it('answers 404 on the public routes for a video that is not ready', async () => {
    const started = await startUpload(ctx, ownerToken, {
      fileName: 'draft.mp4',
      sizeBytes: 1000,
      contentType: 'video/mp4',
    });

    for (const route of ['stream', 'download']) {
      const response = await api()
        .get(`/videos/${started.publicId}/${route}`)
        .expect(404);
      expect(bodyOf(response).error).toBe('VIDEO_NOT_FOUND');
    }
  });
});
