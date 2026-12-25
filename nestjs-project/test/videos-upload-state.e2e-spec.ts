import request from 'supertest';
import { VideoStatus } from '../src/videos/entities/video.entity';
import { StorageService } from '../src/storage/storage.service';
import { Video } from '../src/videos/entities/video.entity';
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

const TWO_PART_SIZE = 67109864;

describe('GET /videos/:publicId/upload (e2e)', () => {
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
      sizeBytes: TWO_PART_SIZE,
      contentType: 'video/mp4',
    });
    ctx.throttlerStorage.storage.clear();
  });

  function getState(publicId: string, token: string | null = ownerToken) {
    const call = request(ctx.app.getHttpServer()).get(
      `/videos/${publicId}/upload`,
    );
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  }

  async function sendPart(partNumber: number, size: number): Promise<string> {
    const { url } = await ctx.app
      .get(StorageService)
      .presignUploadPart(
        await storageKeyOf(started.publicId),
        started.uploadId,
        partNumber,
        300,
      );
    const { status, eTag } = await putPartBytes(url, Buffer.alloc(size, 97));
    expect(status).toBe(200);
    return eTag as string;
  }

  async function storageKeyOf(publicId: string): Promise<string> {
    const row = await ctx.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: publicId });
    return row.storage_key;
  }

  describe('reading the state of an open upload', () => {
    it('has no parts for a new upload', async () => {
      const res = await getState(started.publicId).expect(200);

      const body = bodyOf<{
        parts: unknown[];
        uploadId: string;
        partSizeBytes: number;
        totalParts: number;
      }>(res);
      expect(body.parts).toEqual([]);
      expect(body.uploadId).toBe(started.uploadId);
      expect(body.partSizeBytes).toBe(started.partSizeBytes);
      expect(body.totalParts).toBe(started.totalParts);
      expect(body.totalParts).toBe(2);
    });

    it('lists uploaded parts with size and eTag', async () => {
      const firstETag = await sendPart(1, 100);
      const secondETag = await sendPart(2, 200);

      const res = await getState(started.publicId).expect(200);

      const parts = bodyOf<{
        parts: { partNumber: number; sizeBytes: number; eTag: string }[];
      }>(res).parts;
      expect(parts).toHaveLength(2);
      expect(parts.find((p) => p.partNumber === 1)).toEqual({
        partNumber: 1,
        sizeBytes: 100,
        eTag: firstETag,
      });
      expect(parts.find((p) => p.partNumber === 2)).toEqual({
        partNumber: 2,
        sizeBytes: 200,
        eTag: secondETag,
      });
    });
  });

  describe('ownership and state', () => {
    it('returns 404 to a user who is not the owner and for an unknown id', async () => {
      const notOwner = await getState(started.publicId, otherToken).expect(404);
      const unknown = await getState('aaaaaaaaaaa').expect(404);

      expect(bodyOf(notOwner).error).toBe('VIDEO_NOT_FOUND');
      expect(bodyOf(unknown).error).toBe('VIDEO_NOT_FOUND');
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'returns 409 for a %s video',
      async (current) => {
        await ctx.dataSource
          .getRepository(Video)
          .update({ public_id: started.publicId }, { status: current });

        const res = await getState(started.publicId).expect(409);

        expect(bodyOf(res).error).toBe('VIDEO_UPLOAD_NOT_ACTIVE');
      },
    );
  });

  describe('authentication and rate limit', () => {
    it('rejects a request without a token', async () => {
      await getState(started.publicId, null).expect(401);
    });

    it('does not rate limit twelve calls in a minute', async () => {
      for (let call = 1; call <= 12; call++) {
        const res = await getState(started.publicId);
        expect(res.status).toBe(200);
      }
    });
  });
});
