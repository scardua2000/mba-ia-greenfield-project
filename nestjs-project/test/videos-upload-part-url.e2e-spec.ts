import request from 'supertest';
import storageConfig from '../src/config/storage.config';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  StartedUpload,
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  putPartBytes,
  registerConfirmAndLogin,
  resetVideosState,
  startUpload,
} from './videos-e2e.helpers';

jest.setTimeout(60000);

describe('GET /videos/:publicId/upload/parts/:partNumber (e2e)', () => {
  let ctx: VideosE2eContext;
  let ownerToken: string;
  let otherToken: string;
  let started: StartedUpload;

  beforeAll(async () => {
    ctx = await bootVideosApp();
  });

  afterAll(async () => {
    await closeVideosApp(ctx);
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    ownerToken = await registerConfirmAndLogin(ctx, 'owner@example.com');
    otherToken = await registerConfirmAndLogin(ctx, 'other@example.com');
    started = await startUpload(ctx, ownerToken, {
      fileName: 'clip.mp4',
      sizeBytes: 1000,
      contentType: 'video/mp4',
    });
    ctx.throttlerStorage.storage.clear();
  });

  function getPartUrl(
    publicId: string,
    partNumber: number | string,
    token: string | null = ownerToken,
  ) {
    const call = request(ctx.app.getHttpServer()).get(
      `/videos/${publicId}/upload/parts/${partNumber}`,
    );
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  }

  describe('getting a part URL', () => {
    it('points at the public storage host and expires in about 900 seconds', async () => {
      const before = Date.now();

      const res = await getPartUrl(started.publicId, 1).expect(200);

      const body = bodyOf<{
        partNumber: number;
        url: string;
        expiresAt: string;
      }>(res);
      expect(body.partNumber).toBe(1);
      expect(new URL(body.url).host).toBe(
        new URL(storageConfig().publicEndpoint).host,
      );
      expect(new Date(body.expiresAt).toISOString()).toBe(body.expiresAt);
      const secondsAhead = (new Date(body.expiresAt).getTime() - before) / 1000;
      expect(secondsAhead).toBeGreaterThanOrEqual(870);
      expect(secondsAhead).toBeLessThanOrEqual(930);
    });

    it('returns a URL that accepts bytes and answers with an ETag', async () => {
      const res = await getPartUrl(started.publicId, 1).expect(200);

      const { status, eTag } = await putPartBytes(
        bodyOf<{ url: string }>(res).url,
        Buffer.alloc(100, 97),
      );

      expect(status).toBe(200);
      expect(eTag).toBeDefined();
    });
  });

  describe('validation, ownership and state', () => {
    it('rejects a part number outside the range or that is not an integer', async () => {
      const zero = await getPartUrl(started.publicId, 0).expect(400);
      const beyond = await getPartUrl(started.publicId, 2).expect(400);
      const text = await getPartUrl(started.publicId, 'abc').expect(400);

      expect(bodyOf(zero).error).toBe('INVALID_PART_NUMBER');
      expect(bodyOf(beyond).error).toBe('INVALID_PART_NUMBER');
      expect(bodyOf(text).error).toBe('VALIDATION_ERROR');
    });

    it('returns 404 to a user who is not the owner and for an unknown id', async () => {
      const notOwner = await getPartUrl(started.publicId, 1, otherToken).expect(
        404,
      );
      const unknown = await getPartUrl('aaaaaaaaaaa', 1).expect(404);

      expect(bodyOf(notOwner).error).toBe('VIDEO_NOT_FOUND');
      expect(bodyOf(unknown).error).toBe('VIDEO_NOT_FOUND');
    });

    it('returns 409 for a video that is not a draft', async () => {
      await ctx.dataSource
        .getRepository(Video)
        .update(
          { public_id: started.publicId },
          { status: VideoStatus.PROCESSING },
        );

      const res = await getPartUrl(started.publicId, 1).expect(409);

      expect(bodyOf(res).error).toBe('VIDEO_UPLOAD_NOT_ACTIVE');
    });
  });

  describe('authentication and rate limit', () => {
    it('rejects a request without a token', async () => {
      await getPartUrl(started.publicId, 1, null).expect(401);
    });

    it('does not rate limit twelve calls in a minute', async () => {
      for (let call = 1; call <= 12; call++) {
        const res = await getPartUrl(started.publicId, 1);
        expect(res.status).toBe(200);
      }
    });
  });
});
