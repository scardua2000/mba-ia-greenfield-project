import request from 'supertest';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  GeneratedMp4,
  StartedUpload,
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  generateMp4,
  putPartBytes,
  registerConfirmAndLogin,
  resetVideosState,
  startUpload,
} from './videos-e2e.helpers';

jest.setTimeout(60000);

describe('POST /videos/:publicId/upload/complete (e2e)', () => {
  let ctx: VideosE2eContext;
  let mp4: GeneratedMp4;
  let ownerToken: string;
  let otherToken: string;
  let started: StartedUpload;
  let eTag: string;

  beforeAll(async () => {
    ctx = await bootVideosApp();
    mp4 = await generateMp4();
  });

  afterAll(async () => {
    await mp4.dispose();
    await closeVideosApp(ctx);
  });

  async function uploadPartOne(declaredSize: number): Promise<{
    upload: StartedUpload;
    eTag: string;
  }> {
    const upload = await startUpload(ctx, ownerToken, {
      fileName: 'one-second.mp4',
      sizeBytes: declaredSize,
      contentType: 'video/mp4',
    });
    const urlResponse = await request(ctx.app.getHttpServer())
      .get(`/videos/${upload.publicId}/upload/parts/1`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const { status, eTag: partETag } = await putPartBytes(
      bodyOf<{ url: string }>(urlResponse).url,
      mp4.bytes,
    );
    expect(status).toBe(200);
    return { upload, eTag: partETag as string };
  }

  beforeEach(async () => {
    await resetVideosState(ctx);
    ownerToken = await registerConfirmAndLogin(ctx, 'owner@example.com');
    otherToken = await registerConfirmAndLogin(ctx, 'other@example.com');
    ({ upload: started, eTag } = await uploadPartOne(mp4.bytes.length));
    ctx.throttlerStorage.storage.clear();
  });

  function complete(
    publicId: string,
    body: unknown,
    token: string | null = ownerToken,
  ) {
    const call = request(ctx.app.getHttpServer()).post(
      `/videos/${publicId}/upload/complete`,
    );
    if (token) {
      call.set('Authorization', `Bearer ${token}`);
    }
    return call.send(body as object);
  }

  const validParts = () => ({ parts: [{ partNumber: 1, eTag }] });

  async function rowOf(publicId: string): Promise<Video> {
    return ctx.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: publicId });
  }

  describe('completing an upload', () => {
    it('moves the video out of draft and clears the upload id', async () => {
      const res = await complete(started.publicId, validParts()).expect(202);

      expect(bodyOf(res)).toEqual({
        publicId: started.publicId,
        status: 'processing',
      });
      const row = await rowOf(started.publicId);
      expect(row.upload_id).toBeNull();
      expect(row.status).not.toBe(VideoStatus.DRAFT);
    });

    it('accepts one of three concurrent requests and answers 200 to the others', async () => {
      const responses = await Promise.all(
        [1, 2, 3].map(() => complete(started.publicId, validParts())),
      );

      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 200, 202]);

      const repeat = await complete(started.publicId, validParts()).expect(200);
      const body = bodyOf<{ publicId: string; status: string }>(repeat);
      expect(body.publicId).toBe(started.publicId);
      expect(['processing', 'ready']).toContain(body.status);
    });
  });

  describe('rejected completions', () => {
    it('rejects parts that do not match storage and leaves the video a draft with no job', async () => {
      const wrongETag = await complete(started.publicId, {
        parts: [{ partNumber: 1, eTag: '"not-the-etag"' }],
      }).expect(400);
      const missingPart = await complete(started.publicId, {
        parts: [
          { partNumber: 1, eTag },
          { partNumber: 2, eTag: '"x"' },
        ],
      }).expect(400);

      expect(bodyOf(wrongETag).error).toBe('INVALID_UPLOAD_PARTS');
      expect(bodyOf(missingPart).error).toBe('INVALID_UPLOAD_PARTS');
      const row = await rowOf(started.publicId);
      expect(row.status).toBe(VideoStatus.DRAFT);
      expect(await ctx.queue.getJob(row.id)).toBeUndefined();
    });

    it('rejects a stored size that differs from the declared size with 422', async () => {
      const mismatch = await uploadPartOne(999);

      const res = await complete(mismatch.upload.publicId, {
        parts: [{ partNumber: 1, eTag: mismatch.eTag }],
      }).expect(422);

      expect(bodyOf(res).error).toBe('UPLOAD_SIZE_MISMATCH');
      const row = await rowOf(mismatch.upload.publicId);
      expect(row.status).toBe(VideoStatus.ERROR);
      expect(row.failure_reason).toBe('upload_size_mismatch');
    });

    it('answers 409 for a video in error and 404 for another user or an unknown video', async () => {
      await ctx.dataSource
        .getRepository(Video)
        .update({ public_id: started.publicId }, { status: VideoStatus.ERROR });

      const inError = await complete(started.publicId, validParts()).expect(
        409,
      );
      const notOwner = await complete(
        started.publicId,
        validParts(),
        otherToken,
      ).expect(404);
      const unknown = await complete('aaaaaaaaaaa', validParts()).expect(404);

      expect(bodyOf(inError).error).toBe('VIDEO_UPLOAD_NOT_ACTIVE');
      expect(bodyOf(notOwner).error).toBe('VIDEO_NOT_FOUND');
      expect(bodyOf(unknown).error).toBe('VIDEO_NOT_FOUND');
    });
  });

  describe('validation, authentication and rate limit', () => {
    it('rejects an empty parts array with 400 and a request without a token with 401', async () => {
      const empty = await complete(started.publicId, { parts: [] }).expect(400);
      await complete(started.publicId, validParts(), null).expect(401);

      expect(bodyOf(empty).error).toBe('VALIDATION_ERROR');
    });

    it('rejects malformed parts with VALIDATION_ERROR', async () => {
      const bodies = [
        {},
        { parts: [{ partNumber: 0, eTag: 'x' }] },
        { parts: [{ partNumber: 1, eTag: '' }] },
        { parts: [{ partNumber: 1.5, eTag: 'x' }] },
        { parts: [{ partNumber: 1, eTag: 'x', extra: true }] },
      ];

      for (const body of bodies) {
        const res = await complete(started.publicId, body).expect(400);
        expect(bodyOf(res).error).toBe('VALIDATION_ERROR');
      }
    });

    it('does not rate limit twelve calls in a minute', async () => {
      const statuses: number[] = [];
      for (let call = 1; call <= 12; call++) {
        const res = await complete(started.publicId, validParts());
        statuses.push(res.status);
      }

      expect(statuses[0]).toBe(202);
      expect(statuses).not.toContain(429);
      expect(statuses.slice(1).every((status) => status === 200)).toBe(true);
    });
  });
});
