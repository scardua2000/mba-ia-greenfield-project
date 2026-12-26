import { randomUUID } from 'node:crypto';
import { ListMultipartUploadsCommand, S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  InvalidPartNumberException,
  InvalidUploadPartsException,
  UnsupportedVideoFormatException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoTooLargeException,
  VideoUploadNotActiveException,
} from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { sendToPresignedUrl } from '../test/presigned-http';
import {
  bullRootModule,
  cleanStorageOfVideos,
  createRawS3Client,
  createUserWithChannel,
  createVideoRow,
} from '../test/videos-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './video-queue.service';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TWO_PART_SIZE = 67109864;
const STORED_BYTES = Buffer.from(
  Array.from({ length: 2048 }, (_, index) => index % 251),
);

describe('VideosService (integration: database, storage and Redis)', () => {
  const storageSettings = storageConfig();
  // A queue name of its own keeps these jobs away from a running video-worker.
  const queueName = `video-processing-test-${randomUUID()}`;
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue;
  let rawS3: S3Client;
  let ownerId: string;
  let ownerChannelId: string;
  let otherUserId: string;

  beforeAll(async () => {
    const queueSettings = queueConfig();
    queue = new Queue(queueName, {
      connection: { host: queueSettings.host, port: queueSettings.port },
    });

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        bullRootModule(),
        VideosModule,
      ],
    })
      .overrideProvider(getQueueToken(VIDEO_PROCESSING_QUEUE))
      .useValue(queue)
      .compile();

    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    rawS3 = createRawS3Client();
  });

  afterAll(async () => {
    await cleanStorageOfVideos(dataSource, rawS3);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    await queue.close();
    rawS3.destroy();
    await module.close();
  });

  beforeEach(async () => {
    await cleanStorageOfVideos(dataSource, rawS3);
    await cleanAllTables(dataSource);
    await queue.drain(true);
    const owner = await createUserWithChannel(dataSource, 'owner');
    const other = await createUserWithChannel(dataSource, 'other');
    ownerId = owner.user.id;
    ownerChannelId = owner.channel.id;
    otherUserId = other.user.id;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function openUploads(key: string): Promise<string[]> {
    const { Uploads } = await rawS3.send(
      new ListMultipartUploadsCommand({
        Bucket: storageSettings.bucket,
        Prefix: key,
      }),
    );
    return (Uploads ?? []).map((upload) => upload.UploadId ?? '');
  }

  async function startUpload(sizeBytes = 1000, contentType = 'video/mp4') {
    return service.startUpload(ownerId, {
      fileName: 'clip.mp4',
      sizeBytes,
      contentType,
    });
  }

  async function sendPart(
    publicId: string,
    partNumber: number,
    size: number,
    userId = ownerId,
  ): Promise<string> {
    const { url } = await service.getPartUrl(publicId, userId, partNumber);
    const response = await sendToPresignedUrl('PUT', url, {
      body: Buffer.alloc(size, 97),
    });
    expect(response.status).toBe(200);
    return response.headers.etag as string;
  }

  async function rowOf(publicId: string): Promise<Video> {
    return videoRepository.findOneByOrFail({ public_id: publicId });
  }

  describe('createDraft', () => {
    it('should persist the columns and defaults of a draft', async () => {
      const video = await service.createDraft(ownerId, {
        fileName: 'holiday.2026.mp4',
        sizeBytes: 1234,
        contentType: 'video/mp4',
      });

      const stored = await videoRepository.findOneByOrFail({ id: video.id });
      expect(stored).toMatchObject({
        channel_id: ownerChannelId,
        title: 'holiday.2026',
        status: VideoStatus.DRAFT,
        original_filename: 'holiday.2026.mp4',
        declared_size_bytes: 1234,
        content_type: 'video/mp4',
        upload_id: null,
        failure_reason: null,
      });
      expect(stored.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(stored.storage_key).toBe(`videos/${stored.public_id}/source.mp4`);
    });

    it('should store a .mov key for video/quicktime whatever the file name says', async () => {
      const video = await service.createDraft(ownerId, {
        fileName: 'clip.mp4',
        sizeBytes: 10,
        contentType: 'video/quicktime',
      });

      expect(video.storage_key).toBe(`videos/${video.public_id}/source.mov`);
    });

    it('should not insert a row when the size or the format is rejected', async () => {
      await expect(
        service.createDraft(ownerId, {
          fileName: 'a.mp4',
          sizeBytes: 10000000001,
          contentType: 'video/mp4',
        }),
      ).rejects.toBeInstanceOf(VideoTooLargeException);
      await expect(
        service.createDraft(ownerId, {
          fileName: 'a.avi',
          sizeBytes: 10,
          contentType: 'video/avi',
        }),
      ).rejects.toBeInstanceOf(UnsupportedVideoFormatException);

      expect(await videoRepository.count()).toBe(0);
    });
  });

  describe('getOwnedVideoOrFail', () => {
    it('should return the video to its owner and 404 to another user', async () => {
      const { publicId } = await startUpload();

      await expect(
        service.getOwnedVideoOrFail(publicId, ownerId),
      ).resolves.toMatchObject({ public_id: publicId });
      await expect(
        service.getOwnedVideoOrFail(publicId, otherUserId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should 404 for an unknown public id', async () => {
      await expect(
        service.getOwnedVideoOrFail('aaaaaaaaaaa', ownerId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('startUpload', () => {
    it('should store the upload id and open the multipart upload on the storage server', async () => {
      const result = await startUpload();

      const stored = await rowOf(result.publicId);
      expect(stored.upload_id).toBe(result.uploadId);
      expect(result.uploadId).not.toBe('');
      expect(await openUploads(stored.storage_key)).toContain(result.uploadId);
    });

    it('should return one part for a small file and 150 for the 10 GB limit', async () => {
      const small = await startUpload(1000);
      const large = await startUpload(10000000000);

      expect(small).toMatchObject({
        title: 'clip',
        status: VideoStatus.DRAFT,
        partSizeBytes: 67108864,
        totalParts: 1,
      });
      expect(large.totalParts).toBe(150);
    });

    it('should leave the draft without upload_id when storage fails', async () => {
      jest
        .spyOn(storage, 'createMultipartUpload')
        .mockRejectedValueOnce(new Error('storage down'));

      await expect(startUpload()).rejects.toThrow('storage down');

      const rows = await videoRepository.find();
      expect(rows).toHaveLength(1);
      expect(rows[0].upload_id).toBeNull();
      expect(rows[0].status).toBe(VideoStatus.DRAFT);
    });
  });

  describe('getUploadState', () => {
    it('should list no parts for a new upload', async () => {
      const started = await startUpload(TWO_PART_SIZE);

      await expect(
        service.getUploadState(started.publicId, ownerId),
      ).resolves.toEqual({
        publicId: started.publicId,
        uploadId: started.uploadId,
        partSizeBytes: 67108864,
        totalParts: 2,
        parts: [],
      });
    });

    it('should list both parts with size and eTag after two are uploaded', async () => {
      const started = await startUpload(TWO_PART_SIZE);
      const firstETag = await sendPart(started.publicId, 1, 100);
      const secondETag = await sendPart(started.publicId, 2, 200);

      const state = await service.getUploadState(started.publicId, ownerId);

      expect(state.parts).toEqual([
        { partNumber: 1, sizeBytes: 100, eTag: firstETag },
        { partNumber: 2, sizeBytes: 200, eTag: secondETag },
      ]);
    });

    it('should 404 for another channel and for an unknown id', async () => {
      const started = await startUpload();

      await expect(
        service.getUploadState(started.publicId, otherUserId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.getUploadState('aaaaaaaaaaa', ownerId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should answer 409 for a %s video',
      async (current) => {
        const started = await startUpload();
        await videoRepository.update(
          { public_id: started.publicId },
          { status: current },
        );

        await expect(
          service.getUploadState(started.publicId, ownerId),
        ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
      },
    );
  });

  describe('getPartUrl', () => {
    it('should sign with the public host and expire after the configured TTL', async () => {
      const started = await startUpload();

      const before = Date.now();
      const result = await service.getPartUrl(started.publicId, ownerId, 1);

      expect(result.partNumber).toBe(1);
      expect(new URL(result.url).host).toBe(
        new URL(storageSettings.publicEndpoint).host,
      );
      const ttlMs = new Date(result.expiresAt).getTime() - before;
      expect(ttlMs).toBeGreaterThanOrEqual(899000);
      expect(ttlMs).toBeLessThanOrEqual(901000);
    });

    it('should hand out a URL that accepts bytes and returns an eTag', async () => {
      const started = await startUpload();

      const eTag = await sendPart(started.publicId, 1, 100);

      expect(eTag).toEqual(expect.any(String));
      expect(eTag.length).toBeGreaterThan(0);
    });

    it.each([0, 2, -3])('should reject part number %d', async (partNumber) => {
      const started = await startUpload();

      await expect(
        service.getPartUrl(started.publicId, ownerId, partNumber),
      ).rejects.toBeInstanceOf(InvalidPartNumberException);
    });

    it('should 404 for another channel and 409 for a video that is not a draft', async () => {
      const started = await startUpload();

      await expect(
        service.getPartUrl(started.publicId, otherUserId, 1),
      ).rejects.toBeInstanceOf(VideoNotFoundException);

      await videoRepository.update(
        { public_id: started.publicId },
        { status: VideoStatus.PROCESSING },
      );
      await expect(
        service.getPartUrl(started.publicId, ownerId, 1),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
    });
  });

  describe('completeUpload', () => {
    async function readyToComplete(declaredSize = 1000, uploadedSize = 1000) {
      const started = await startUpload(declaredSize);
      const eTag = await sendPart(started.publicId, 1, uploadedSize);
      return { started, parts: [{ partNumber: 1, eTag }] };
    }

    it('should complete, store the object, clear the upload id and enqueue one job', async () => {
      const { started, parts } = await readyToComplete();

      const result = await service.completeUpload(
        started.publicId,
        ownerId,
        parts,
      );

      expect(result).toEqual({
        publicId: started.publicId,
        status: VideoStatus.PROCESSING,
        accepted: true,
      });
      const stored = await rowOf(started.publicId);
      expect(stored.status).toBe(VideoStatus.PROCESSING);
      expect(stored.upload_id).toBeNull();
      expect(await storage.getObjectSize(stored.storage_key)).toBe(1000);
      expect(await openUploads(stored.storage_key)).toHaveLength(0);

      const job = await queue.getJob(stored.id);
      expect(job).toBeDefined();
      expect(job!.id).toBe(stored.id);
      expect(job!.data).toEqual({ videoId: stored.id });
      expect(job!.opts.attempts).toBe(3);
      expect(job!.opts.backoff).toEqual({ type: 'exponential', delay: 30000 });
      expect(job!.opts.removeOnComplete).toBe(true);
      expect(job!.opts.removeOnFail).toEqual({ count: 1000 });
    });

    it('should accept the eTag with or without quotes', async () => {
      const { started, parts } = await readyToComplete();
      const unquoted = parts.map((p) => ({
        ...p,
        eTag: p.eTag.replace(/"/g, ''),
      }));

      await expect(
        service.completeUpload(started.publicId, ownerId, unquoted),
      ).resolves.toMatchObject({ accepted: true });
    });

    it('should answer a repeated request without touching storage or the queue again', async () => {
      const { started, parts } = await readyToComplete();
      const completeSpy = jest.spyOn(storage, 'completeMultipartUpload');

      const first = await service.completeUpload(
        started.publicId,
        ownerId,
        parts,
      );
      const second = await service.completeUpload(
        started.publicId,
        ownerId,
        parts,
      );

      expect(first.accepted).toBe(true);
      expect(second).toEqual({
        publicId: started.publicId,
        status: VideoStatus.PROCESSING,
        accepted: false,
      });
      expect(completeSpy).toHaveBeenCalledTimes(1);
      const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs).toHaveLength(1);
    });

    it('should accept exactly one of several concurrent requests', async () => {
      const { started, parts } = await readyToComplete();
      const completeSpy = jest.spyOn(storage, 'completeMultipartUpload');

      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          service.completeUpload(started.publicId, ownerId, parts),
        ),
      );

      expect(results.filter((r) => r.accepted)).toHaveLength(1);
      for (const result of results) {
        expect(result.publicId).toBe(started.publicId);
        expect(result.status).toBe(VideoStatus.PROCESSING);
      }
      expect(completeSpy).toHaveBeenCalledTimes(1);
      const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs).toHaveLength(1);
    });

    it('should reject a wrong eTag and a part storage does not hold, leaving the draft untouched', async () => {
      const { started } = await readyToComplete();

      await expect(
        service.completeUpload(started.publicId, ownerId, [
          { partNumber: 1, eTag: '"not-the-etag"' },
        ]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      await expect(
        service.completeUpload(started.publicId, ownerId, [
          { partNumber: 1, eTag: '"x"' },
          { partNumber: 2, eTag: '"y"' },
        ]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);

      const stored = await rowOf(started.publicId);
      expect(stored.status).toBe(VideoStatus.DRAFT);
      expect(stored.upload_id).toBe(started.uploadId);
      expect(await queue.getJob(stored.id)).toBeUndefined();
    });

    it('should move the video to error when the stored size differs from the declared one', async () => {
      const { started, parts } = await readyToComplete(999, 1000);

      await expect(
        service.completeUpload(started.publicId, ownerId, parts),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);

      const stored = await rowOf(started.publicId);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('upload_size_mismatch');
      expect(await queue.getJob(stored.id)).toBeUndefined();
    });

    it('should move the video to error when CompleteMultipartUpload fails (injected)', async () => {
      const { started, parts } = await readyToComplete();
      jest
        .spyOn(storage, 'completeMultipartUpload')
        .mockRejectedValueOnce(new Error('storage rejected the completion'));

      await expect(
        service.completeUpload(started.publicId, ownerId, parts),
      ).rejects.toThrow('storage rejected the completion');

      const stored = await rowOf(started.publicId);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('upload_complete_failed');
      expect(await queue.getJob(stored.id)).toBeUndefined();
    });

    it('should keep the video processing without a job when the enqueue fails', async () => {
      const { started, parts } = await readyToComplete();
      jest
        .spyOn(queue, 'add')
        .mockRejectedValueOnce(new Error('redis unavailable'));

      await expect(
        service.completeUpload(started.publicId, ownerId, parts),
      ).rejects.toThrow('redis unavailable');

      const stored = await rowOf(started.publicId);
      expect(stored.status).toBe(VideoStatus.PROCESSING);
      expect(stored.upload_id).toBeNull();
    });

    it('should answer 409 for a video in error, 404 for another user and for an unknown id', async () => {
      const { started, parts } = await readyToComplete();
      await videoRepository.update(
        { public_id: started.publicId },
        { status: VideoStatus.ERROR },
      );

      await expect(
        service.completeUpload(started.publicId, ownerId, parts),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
      await expect(
        service.completeUpload(started.publicId, otherUserId, parts),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.completeUpload('aaaaaaaaaaa', ownerId, parts),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should accept a repeated request for a video that is already ready', async () => {
      const { started, parts } = await readyToComplete();
      await videoRepository.update(
        { public_id: started.publicId },
        { status: VideoStatus.READY, upload_id: null },
      );

      await expect(
        service.completeUpload(started.publicId, ownerId, parts),
      ).resolves.toEqual({
        publicId: started.publicId,
        status: VideoStatus.READY,
        accepted: false,
      });
    });
  });

  describe('getOwnerDetails', () => {
    const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a]);
    const INTERNAL_KEYS = [
      'id',
      'uploadId',
      'upload_id',
      'storageKey',
      'storage_key',
      'channelId',
      'channel_id',
      'declaredSizeBytes',
      'declared_size_bytes',
    ];

    it('should return a draft with every extracted detail null', async () => {
      const started = await startUpload();

      const details = await service.getOwnerDetails(started.publicId, ownerId);

      expect(details).toMatchObject({
        publicId: started.publicId,
        title: 'clip',
        status: VideoStatus.DRAFT,
        originalFilename: 'clip.mp4',
        failureReason: null,
        durationSeconds: null,
        width: null,
        height: null,
        videoCodec: null,
        metadata: null,
        thumbnailUrl: null,
      });
      expect(Date.parse(details.createdAt)).not.toBeNaN();
      expect(Date.parse(details.updatedAt)).not.toBeNaN();
    });

    it('should return the details of a ready video with a thumbnail URL that serves the image', async () => {
      const started = await startUpload();
      const thumbnailKey = `videos/${started.publicId}/thumb.jpg`;
      await storage.putObject(thumbnailKey, JPEG_BYTES, 'image/jpeg');
      await videoRepository.update(
        { public_id: started.publicId },
        {
          status: VideoStatus.READY,
          duration_seconds: 2.5,
          width: 320,
          height: 240,
          video_codec: 'h264',
          metadata: { container: 'mov,mp4' },
          thumbnail_key: thumbnailKey,
        },
      );

      const details = await service.getOwnerDetails(started.publicId, ownerId);

      expect(details).toMatchObject({
        status: VideoStatus.READY,
        durationSeconds: 2.5,
        width: 320,
        height: 240,
        videoCodec: 'h264',
        metadata: { container: 'mov,mp4' },
      });
      expect(new URL(details.thumbnailUrl as string).host).toBe(
        new URL(storageSettings.publicEndpoint).host,
      );
      const response = await sendToPresignedUrl(
        'GET',
        details.thumbnailUrl as string,
      );
      expect(response.status).toBe(200);
      expect(response.body.subarray(0, 3)).toEqual(
        Buffer.from([0xff, 0xd8, 0xff]),
      );
    });

    it('should return the failure reason of an error video and no thumbnail URL', async () => {
      const started = await startUpload();
      await videoRepository.update(
        { public_id: started.publicId },
        {
          status: VideoStatus.ERROR,
          failure_reason: 'unsupported_media',
          thumbnail_key: `videos/${started.publicId}/thumb.jpg`,
        },
      );

      const details = await service.getOwnerDetails(started.publicId, ownerId);

      expect(details.status).toBe(VideoStatus.ERROR);
      expect(details.failureReason).toBe('unsupported_media');
      expect(details.thumbnailUrl).toBeNull();
    });

    it('should not return a thumbnail URL for a ready video without a thumbnail key', async () => {
      const started = await startUpload();
      await videoRepository.update(
        { public_id: started.publicId },
        { status: VideoStatus.READY, thumbnail_key: null },
      );

      const details = await service.getOwnerDetails(started.publicId, ownerId);

      expect(details.thumbnailUrl).toBeNull();
    });

    it('should never expose an internal field', async () => {
      const started = await startUpload();
      await videoRepository.update(
        { public_id: started.publicId },
        {
          status: VideoStatus.READY,
          thumbnail_key: `videos/${started.publicId}/thumb.jpg`,
        },
      );

      const draftKeys = Object.keys(
        await service.getOwnerDetails(started.publicId, ownerId),
      );

      for (const internal of INTERNAL_KEYS) {
        expect(draftKeys).not.toContain(internal);
      }
    });

    it('should throw not found for another channel and for an unknown id', async () => {
      const started = await startUpload();

      await expect(
        service.getOwnerDetails(started.publicId, otherUserId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.getOwnerDetails('aaaaaaaaaaa', ownerId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  async function readyVideoWithObject(
    overrides: Partial<Video> = {},
  ): Promise<Video> {
    const video = await createVideoRow(dataSource, ownerChannelId, {
      status: VideoStatus.READY,
      ...overrides,
    });
    await storage.putObject(video.storage_key, STORED_BYTES, 'video/mp4');
    return video;
  }

  describe('getStreamUrl', () => {
    it('should return a URL that serves ranged reads of the stored object', async () => {
      const video = await readyVideoWithObject();

      const { url, expiresAt } = await service.getStreamUrl(video.public_id);

      expect(new URL(url).host).toBe(
        new URL(storageSettings.publicEndpoint).host,
      );
      const remaining = Date.parse(expiresAt) - Date.now();
      expect(remaining).toBeGreaterThan(3570 * 1000);
      expect(remaining).toBeLessThanOrEqual(3600 * 1000);
      const response = await sendToPresignedUrl('GET', url, {
        headers: { Range: 'bytes=0-9' },
      });
      expect(response.status).toBe(206);
      expect(response.headers['content-range']).toMatch(/^bytes 0-9\//);
      expect(response.body).toEqual(STORED_BYTES.subarray(0, 10));
    });

    it('should not need an owner: any caller gets the URL', async () => {
      const video = await readyVideoWithObject();

      await expect(service.getStreamUrl(video.public_id)).resolves.toEqual({
        url: expect.any(String) as string,
        expiresAt: expect.any(String) as string,
      });
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
      'should throw the same not found for a %s video as for an unknown id',
      async (status) => {
        const video = await createVideoRow(dataSource, ownerChannelId, {
          status,
        });

        const notReady = await service
          .getStreamUrl(video.public_id)
          .catch((error: unknown) => error);
        const unknown = await service
          .getStreamUrl('aaaaaaaaaaa')
          .catch((error: unknown) => error);

        expect(notReady).toBeInstanceOf(VideoNotFoundException);
        expect(unknown).toBeInstanceOf(VideoNotFoundException);
        const describeError = (error: unknown) => {
          const { errorCode, httpStatus, message } =
            error as VideoNotFoundException;
          return { errorCode, httpStatus, message };
        };
        expect(describeError(notReady)).toEqual(describeError(unknown));
      },
    );
  });
  describe('getDownloadUrl', () => {
    it('should return a URL that answers with an attachment and the stored bytes', async () => {
      const video = await readyVideoWithObject({
        original_filename: 'holiday.mp4',
      });

      const { url, expiresAt } = await service.getDownloadUrl(video.public_id);

      const remaining = Date.parse(expiresAt) - Date.now();
      expect(remaining).toBeGreaterThan(870 * 1000);
      expect(remaining).toBeLessThanOrEqual(900 * 1000);
      const response = await sendToPresignedUrl('GET', url);
      expect(response.status).toBe(200);
      expect(response.headers['content-disposition']).toMatch(
        /^attachment; filename="holiday\.mp4"$/,
      );
      expect(response.headers['content-type']).toBe('video/mp4');
      expect(response.body).toEqual(STORED_BYTES);
    });

    it('should keep video/quicktime for a MOV whatever its file name says', async () => {
      const video = await readyVideoWithObject({
        original_filename: 'clip.mp4',
        content_type: 'video/quicktime',
      });

      const { url } = await service.getDownloadUrl(video.public_id);

      const response = await sendToPresignedUrl('GET', url);
      expect(response.headers['content-type']).toBe('video/quicktime');
    });

    it('should clean a file name with a quote and a line break', async () => {
      const video = await readyVideoWithObject({
        original_filename: 'we"ird\r\nname.mp4',
      });

      const { url } = await service.getDownloadUrl(video.public_id);

      const response = await sendToPresignedUrl('GET', url);
      expect(response.status).toBe(200);
      const disposition = response.headers['content-disposition'] as string;
      expect(disposition).toBe('attachment; filename="weirdname.mp4"');
      expect(disposition).not.toMatch(/[\r\n]/);
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
      'should throw not found for a %s video and for an unknown id',
      async (status) => {
        const video = await createVideoRow(dataSource, ownerChannelId, {
          status,
        });

        await expect(
          service.getDownloadUrl(video.public_id),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
        await expect(
          service.getDownloadUrl('aaaaaaaaaaa'),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
      },
    );
  });
});
