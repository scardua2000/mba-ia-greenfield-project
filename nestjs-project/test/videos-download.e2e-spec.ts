import request from 'supertest';
import { sendToPresignedUrl } from '../src/test/presigned-http';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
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

describe('GET /videos/:publicId/download (e2e)', () => {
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

  function getDownload(publicId: string) {
    return request(ctx.app.getHttpServer()).get(`/videos/${publicId}/download`);
  }

  describe('downloading a ready video', () => {
    let ready: StartedUpload;

    beforeEach(async () => {
      ready = await createReadyVideo(ctx, ownerToken, 'a.mp4');
    });

    it('gives an anonymous caller a download URL', async () => {
      const before = Date.now();

      const res = await getDownload(ready.publicId).expect(200);

      const body = bodyOf<{ url: string; expiresAt: string }>(res);
      expect(body.url.length).toBeGreaterThan(0);
      const seconds = (Date.parse(body.expiresAt) - before) / 1000;
      expect(seconds).toBeGreaterThanOrEqual(870);
      expect(seconds).toBeLessThanOrEqual(930);
    });

    it('forces a save with the original name', async () => {
      const res = await getDownload(ready.publicId).expect(200);

      const file = await sendToPresignedUrl(
        'GET',
        bodyOf<{ url: string }>(res).url,
      );

      expect(file.status).toBe(200);
      const disposition = file.headers['content-disposition'] as string;
      expect(disposition.startsWith('attachment')).toBe(true);
      expect(disposition).toContain('filename="a.mp4"');
      expect(file.body).toEqual(READY_OBJECT_BYTES);
    });

    it('cannot be broken by a hostile file name', async () => {
      await ctx.dataSource
        .getRepository(Video)
        .update(
          { public_id: ready.publicId },
          { original_filename: 'we"ird\r\nname.mp4' },
        );

      const res = await getDownload(ready.publicId).expect(200);
      const file = await sendToPresignedUrl(
        'GET',
        bodyOf<{ url: string }>(res).url,
      );

      expect(file.status).toBe(200);
      const disposition = file.headers['content-disposition'] as string;
      expect(disposition).toContain('filename="weirdname.mp4"');
      expect(disposition).not.toMatch(/[\r\n]/);
      expect(
        disposition.slice(disposition.indexOf('filename="') + 10, -1),
      ).not.toContain('"');
    });
  });

  describe('videos that are not ready', () => {
    it('answers every non-ready video and an unknown id with the same 404 as stream', async () => {
      const started = await startUpload(ctx, ownerToken, {
        fileName: 'clip.mp4',
        sizeBytes: 1000,
        contentType: 'video/mp4',
      });

      for (const status of [
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        VideoStatus.ERROR,
      ]) {
        await ctx.dataSource
          .getRepository(Video)
          .update({ public_id: started.publicId }, { status });
        const res = await getDownload(started.publicId).expect(404);
        expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
      }
      const download = await getDownload('aaaaaaaaaaa').expect(404);
      const stream = await request(ctx.app.getHttpServer())
        .get('/videos/aaaaaaaaaaa/stream')
        .expect(404);

      expect(download.body).toEqual(stream.body);
    });
  });
});

describe('GET /videos/:publicId/download public rate limit (e2e)', () => {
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
    ready = await createReadyVideo(ctx, token, 'a.mp4');
    ctx.throttlerStorage.storage.clear();
  });

  it('rate limits the sixth request in a minute', async () => {
    const statuses: number[] = [];

    for (let call = 1; call <= 6; call++) {
      const res = await request(ctx.app.getHttpServer()).get(
        `/videos/${ready.publicId}/download`,
      );
      statuses.push(res.status);
    }

    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
