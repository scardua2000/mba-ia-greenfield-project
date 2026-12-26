import request from 'supertest';
import { sendToPresignedUrl } from '../src/test/presigned-http';
import { VideoStatus, Video } from '../src/videos/entities/video.entity';
import {
  READY_OBJECT_BYTES,
  StartedUpload,
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  createReadyVideo,
  registerConfirmAndLogin,
  resetVideosState,
  startUpload,
} from './videos-e2e.helpers';

jest.setTimeout(60000);

describe('GET /videos/:publicId/stream (e2e)', () => {
  let ctx: VideosE2eContext;
  let ownerToken: string;

  beforeAll(async () => {
    ctx = await bootVideosApp();
  });

  afterAll(async () => {
    await closeVideosApp(ctx);
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    ownerToken = await registerConfirmAndLogin(ctx, 'owner@example.com');
    ctx.throttlerStorage.storage.clear();
  });

  function getStream(publicId: string, authorization?: string) {
    const call = request(ctx.app.getHttpServer()).get(
      `/videos/${publicId}/stream`,
    );
    return authorization ? call.set('Authorization', authorization) : call;
  }

  describe('streaming a ready video', () => {
    let ready: StartedUpload;

    beforeEach(async () => {
      ready = await createReadyVideo(ctx, ownerToken);
    });

    it('gives an anonymous caller a stream URL', async () => {
      const before = Date.now();

      const res = await getStream(ready.publicId).expect(200);

      const body = bodyOf<{ url: string; expiresAt: string }>(res);
      expect(body.url.length).toBeGreaterThan(0);
      const seconds = (Date.parse(body.expiresAt) - before) / 1000;
      expect(seconds).toBeGreaterThanOrEqual(3570);
      expect(seconds).toBeLessThanOrEqual(3630);
    });

    it('serves ranged reads from the URL', async () => {
      const res = await getStream(ready.publicId).expect(200);

      const ranged = await sendToPresignedUrl(
        'GET',
        bodyOf<{ url: string }>(res).url,
        { headers: { Range: 'bytes=0-9' } },
      );

      expect(ranged.status).toBe(206);
      expect(ranged.headers['content-range']).toMatch(/^bytes 0-9\//);
      expect(ranged.body).toEqual(READY_OBJECT_BYTES.subarray(0, 10));
    });

    it('has only url and expiresAt in the body', async () => {
      const res = await getStream(ready.publicId).expect(200);

      expect(Object.keys(bodyOf(res)).sort()).toEqual(['expiresAt', 'url']);
    });

    it('does not require authentication and ignores an invalid token', async () => {
      await getStream(ready.publicId, 'Bearer not-a-valid-token').expect(200);
    });
  });

  describe('videos that are not ready', () => {
    it('answers every non-ready video and an unknown id with the same 404', async () => {
      const started = await startUpload(ctx, ownerToken, {
        fileName: 'clip.mp4',
        sizeBytes: 1000,
        contentType: 'video/mp4',
      });
      const bodies: unknown[] = [];

      for (const status of [
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        VideoStatus.ERROR,
      ]) {
        await ctx.dataSource
          .getRepository(Video)
          .update({ public_id: started.publicId }, { status });
        const res = await getStream(started.publicId).expect(404);
        expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
        bodies.push(res.body);
      }
      const unknown = await getStream('aaaaaaaaaaa').expect(404);

      for (const body of bodies) {
        expect(unknown.body).toEqual(body);
      }
    });
  });
});

describe('GET /videos/:publicId/stream public rate limit (e2e)', () => {
  let ctx: VideosE2eContext;
  let previousLimit: string | undefined;
  let ready: StartedUpload;

  beforeAll(async () => {
    previousLimit = process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE;
    process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE = '5';
    ctx = await bootVideosApp();
  });

  afterAll(async () => {
    await closeVideosApp(ctx);
    if (previousLimit === undefined) {
      delete process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE;
    } else {
      process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE = previousLimit;
    }
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    const token = await registerConfirmAndLogin(ctx, 'owner@example.com');
    ready = await createReadyVideo(ctx, token);
    ctx.throttlerStorage.storage.clear();
  });

  it('rate limits the sixth request in a minute', async () => {
    const statuses: number[] = [];

    for (let call = 1; call <= 6; call++) {
      const res = await request(ctx.app.getHttpServer()).get(
        `/videos/${ready.publicId}/stream`,
      );
      statuses.push(res.status);
    }

    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
