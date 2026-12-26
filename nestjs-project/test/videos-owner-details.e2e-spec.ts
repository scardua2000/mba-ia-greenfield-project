import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { sendToPresignedUrl } from '../src/test/presigned-http';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  StartedUpload,
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  registerConfirmAndLogin,
  resetVideosState,
  startUpload,
} from './videos-e2e.helpers';

jest.setTimeout(60000);

const execFileAsync = promisify(execFile);
const INTERNAL_KEYS = [
  'id',
  'uploadId',
  'storageKey',
  'channelId',
  'declaredSizeBytes',
];

async function generateJpeg(): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'owner-details-e2e-'));
  try {
    const file = join(directory, 'thumb.jpg');
    await execFileAsync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=64x48',
      '-frames:v',
      '1',
      file,
    ]);
    return await readFile(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('GET /videos/:publicId (e2e)', () => {
  let ctx: VideosE2eContext;
  let ownerToken: string;
  let otherToken: string;
  let started: StartedUpload;
  let jpeg: Buffer;

  beforeAll(async () => {
    ctx = await bootVideosApp();
    jpeg = await generateJpeg();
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

  function getDetails(publicId: string, token: string | null = ownerToken) {
    const call = request(ctx.app.getHttpServer()).get(`/videos/${publicId}`);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  }

  function updateRow(changes: QueryDeepPartialEntity<Video>) {
    return ctx.dataSource
      .getRepository(Video)
      .update({ public_id: started.publicId }, changes);
  }

  describe('reading the status and details', () => {
    it('a draft has no extracted details', async () => {
      const res = await getDetails(started.publicId).expect(200);

      expect(bodyOf(res)).toMatchObject({
        status: 'draft',
        failureReason: null,
        durationSeconds: null,
        width: null,
        height: null,
        videoCodec: null,
        metadata: null,
        thumbnailUrl: null,
        originalFilename: 'clip.mp4',
        title: 'clip',
      });
    });

    it('a ready video returns its details and a working thumbnail URL', async () => {
      const thumbnailKey = `videos/${started.publicId}/thumb.jpg`;
      await ctx.app
        .get(StorageService)
        .putObject(thumbnailKey, jpeg, 'image/jpeg');
      await updateRow({
        status: VideoStatus.READY,
        duration_seconds: 2.5,
        width: 320,
        height: 240,
        video_codec: 'h264',
        metadata: { container: 'mov,mp4' },
        thumbnail_key: thumbnailKey,
      });

      const res = await getDetails(started.publicId).expect(200);

      const body = bodyOf<{
        status: string;
        durationSeconds: number;
        width: number;
        height: number;
        videoCodec: string;
        metadata: unknown;
        thumbnailUrl: string;
      }>(res);
      expect(body).toMatchObject({
        status: 'ready',
        durationSeconds: 2.5,
        width: 320,
        height: 240,
        videoCodec: 'h264',
        metadata: { container: 'mov,mp4' },
      });
      expect(new URL(body.thumbnailUrl).host).toBe(
        new URL(process.env.STORAGE_PUBLIC_ENDPOINT as string).host,
      );

      const thumbnail = await sendToPresignedUrl('GET', body.thumbnailUrl);
      expect(thumbnail.status).toBe(200);
      expect(thumbnail.body.subarray(0, 3)).toEqual(
        Buffer.from([0xff, 0xd8, 0xff]),
      );
    });

    it('an error video shows its failure reason and no thumbnail', async () => {
      await updateRow({
        status: VideoStatus.ERROR,
        failure_reason: 'unsupported_media',
      });

      const res = await getDetails(started.publicId).expect(200);

      expect(bodyOf(res)).toMatchObject({
        status: 'error',
        failureReason: 'unsupported_media',
        thumbnailUrl: null,
      });
    });

    it('never exposes an internal field', async () => {
      const draft = await getDetails(started.publicId).expect(200);
      await updateRow({
        status: VideoStatus.READY,
        thumbnail_key: `videos/${started.publicId}/thumb.jpg`,
      });
      const ready = await getDetails(started.publicId).expect(200);

      for (const res of [draft, ready]) {
        const keys = Object.keys(bodyOf(res));
        for (const internal of INTERNAL_KEYS) {
          expect(keys).not.toContain(internal);
        }
      }
    });
  });

  describe('ownership, authentication and rate limit', () => {
    it('returns 404 to a user who is not the owner and for an unknown id', async () => {
      const notOwner = await getDetails(started.publicId, otherToken).expect(
        404,
      );
      const unknown = await getDetails('aaaaaaaaaaa').expect(404);

      expect(bodyOf(notOwner).error).toBe('VIDEO_NOT_FOUND');
      expect(bodyOf(unknown).error).toBe('VIDEO_NOT_FOUND');
    });

    it('rejects a request without a token', async () => {
      await getDetails(started.publicId, null).expect(401);
    });

    it('does not rate limit twelve calls in a minute', async () => {
      for (let call = 1; call <= 12; call++) {
        const res = await getDetails(started.publicId);
        expect(res.status).toBe(200);
      }
    });
  });
});
