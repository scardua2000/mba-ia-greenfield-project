import { ListMultipartUploadsCommand } from '@aws-sdk/client-s3';
import request from 'supertest';
import { Video } from '../src/videos/entities/video.entity';
import storageConfig from '../src/config/storage.config';
import {
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  registerConfirmAndLogin,
  resetVideosState,
} from './videos-e2e.helpers';

jest.setTimeout(60000);

const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

describe('POST /videos (e2e)', () => {
  let ctx: VideosE2eContext;
  let token: string;

  beforeAll(async () => {
    ctx = await bootVideosApp();
  });

  afterAll(async () => {
    await closeVideosApp(ctx);
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    token = await registerConfirmAndLogin(ctx, 'owner@example.com');
    ctx.throttlerStorage.storage.clear();
  });

  function post(body: unknown, authorization: string | null = token) {
    const call = request(ctx.app.getHttpServer()).post('/videos');
    if (authorization) {
      call.set('Authorization', `Bearer ${authorization}`);
    }
    return call.send(body as object);
  }

  const validBody = {
    fileName: 'a.mp4',
    sizeBytes: 1000,
    contentType: 'video/mp4',
  };

  describe('starting an upload', () => {
    it('returns the handshake', async () => {
      const res = await post(validBody).expect(201);

      const body = bodyOf<Record<string, unknown>>(res);
      expect(Object.keys(body).sort()).toEqual(
        [
          'partSizeBytes',
          'publicId',
          'status',
          'title',
          'totalParts',
          'uploadId',
        ].sort(),
      );
      expect(body.publicId).toMatch(PUBLIC_ID_PATTERN);
      expect(body.title).toBe('a');
      expect(body.status).toBe('draft');
      expect(typeof body.uploadId).toBe('string');
      expect((body.uploadId as string).length).toBeGreaterThan(0);
      expect(body.partSizeBytes).toBe(67108864);
      expect(body.totalParts).toBe(1);
    });

    it('persists the draft and opens the multipart upload on the storage server', async () => {
      const res = await post({
        fileName: 'holiday.2026.mp4',
        sizeBytes: 1000,
        contentType: 'video/mp4',
      }).expect(201);
      const { publicId, uploadId } = bodyOf<{
        publicId: string;
        uploadId: string;
      }>(res);

      const row = await ctx.dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: publicId });
      const channel = await ctx.dataSource.query<{ id: string }[]>(
        `SELECT c.id FROM channels c JOIN users u ON u.id = c.user_id WHERE u.email = $1`,
        ['owner@example.com'],
      );
      expect(row.status).toBe('draft');
      expect(row.upload_id).toBe(uploadId);
      expect(row.original_filename).toBe('holiday.2026.mp4');
      expect(row.title).toBe('holiday.2026');
      expect(row.declared_size_bytes).toBe(1000);
      expect(row.content_type).toBe('video/mp4');
      expect(row.storage_key).toBe(`videos/${publicId}/source.mp4`);
      expect(row.channel_id).toBe(channel[0].id);

      const { Uploads } = await ctx.s3.send(
        new ListMultipartUploadsCommand({
          Bucket: storageConfig().bucket,
          Prefix: row.storage_key,
        }),
      );
      expect((Uploads ?? []).map((u) => u.UploadId)).toContain(uploadId);
    });

    it('returns 150 parts at the 10 GB limit', async () => {
      const res = await post({
        fileName: 'big.mp4',
        sizeBytes: 10000000000,
        contentType: 'video/mp4',
      }).expect(201);

      expect(bodyOf(res).totalParts).toBe(150);
      expect(bodyOf(res).partSizeBytes).toBe(67108864);
    });

    it('stores a .mov key for video/quicktime', async () => {
      const res = await post({
        fileName: 'clip.mov',
        sizeBytes: 1000,
        contentType: 'video/quicktime',
      }).expect(201);

      const row = await ctx.dataSource.getRepository(Video).findOneByOrFail({
        public_id: bodyOf<{ publicId: string }>(res).publicId,
      });
      expect(row.storage_key).toMatch(/\/source\.mov$/);
    });
  });

  describe('validation and domain rules', () => {
    it('rejects an invalid body without creating a row', async () => {
      const invalidBodies = [
        { ...validBody, fileName: '' },
        { ...validBody, sizeBytes: 'abc' },
        { ...validBody, sizeBytes: 1.5 },
        { ...validBody, foo: 'bar' },
      ];

      for (const body of invalidBodies) {
        const res = await post(body).expect(400);
        expect(bodyOf(res).error).toBe('VALIDATION_ERROR');
      }

      expect(await ctx.dataSource.getRepository(Video).count()).toBe(0);
    });

    it('rejects a file above the size limit with 413', async () => {
      const res = await post({ ...validBody, sizeBytes: 10000000001 }).expect(
        413,
      );

      expect(bodyOf(res).error).toBe('VIDEO_TOO_LARGE');
      expect(await ctx.dataSource.getRepository(Video).count()).toBe(0);
    });

    it('rejects an unsupported content type with 415', async () => {
      const res = await post({
        fileName: 'a.avi',
        sizeBytes: 1000,
        contentType: 'video/avi',
      }).expect(415);

      expect(bodyOf(res).error).toBe('UNSUPPORTED_VIDEO_FORMAT');
      expect(await ctx.dataSource.getRepository(Video).count()).toBe(0);
    });
  });

  describe('authentication and rate limit', () => {
    it('rejects a request without a token', async () => {
      await post(validBody, null).expect(401);

      expect(await ctx.dataSource.getRepository(Video).count()).toBe(0);
    });

    it('rate limits the eleventh call in a minute', async () => {
      for (let call = 1; call <= 10; call++) {
        await post(validBody).expect(201);
      }

      await post(validBody).expect(429);
    });
  });
});
