import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ListMultipartUploadsCommand, S3Client } from '@aws-sdk/client-s3';
import { Queue, Worker } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  cleanStorageOfVideos,
  createRawS3Client,
  createUserWithChannel,
  createVideoRow,
} from '../test/videos-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import {
  VIDEO_PROCESSING_QUEUE,
  VideoQueueService,
} from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';
import { ReconciliationService } from './reconciliation.service';

jest.setTimeout(60000);

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const HOUR_MS = 60 * 60 * 1000;

describe('ReconciliationService (integration: database, Redis and storage)', () => {
  // A queue name of its own keeps these jobs away from a running video-worker.
  const queueName = `video-processing-test-${randomUUID()}`;
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let service: ReconciliationService;
  let storage: StorageService;
  let queue: Queue;
  let s3: S3Client;
  let channelId: string;

  beforeAll(async () => {
    const settings = queueConfig();
    queue = new Queue(queueName, {
      connection: { host: settings.host, port: settings.port },
    });
    s3 = createRawS3Client();

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [
        ReconciliationService,
        VideoStatusService,
        VideoQueueService,
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();

    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    service = module.get(ReconciliationService);
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await cleanStorageOfVideos(dataSource, s3);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    await queue.close();
    s3.destroy();
    await module.close();
  });

  beforeEach(async () => {
    await cleanStorageOfVideos(dataSource, s3);
    await cleanAllTables(dataSource);
    await queue.drain(true);
    ({
      channel: { id: channelId },
    } = await createUserWithChannel(dataSource));
  });

  async function ageVideo(video: Video, hours: number): Promise<void> {
    await dataSource.query(
      'UPDATE "videos" SET "created_at" = $1 WHERE "id" = $2',
      [new Date(Date.now() - hours * HOUR_MS), video.id],
    );
  }

  async function openUploads(key: string): Promise<string[]> {
    const { Uploads } = await s3.send(
      new ListMultipartUploadsCommand({
        Bucket: storageConfig().bucket,
        Prefix: key,
      }),
    );
    return (Uploads ?? []).map((upload) => upload.UploadId ?? '');
  }

  async function draftWithOpenUpload(): Promise<Video> {
    const draft = await createVideoRow(dataSource, channelId);
    const uploadId = await storage.createMultipartUpload(
      draft.storage_key,
      'video/mp4',
    );
    await videoRepository.update({ id: draft.id }, { upload_id: uploadId });
    return videoRepository.findOneByOrFail({ id: draft.id });
  }

  async function reload(video: Video): Promise<Video> {
    return videoRepository.findOneByOrFail({ id: video.id });
  }

  async function failJob(videoId: string): Promise<void> {
    const settings = queueConfig();
    const worker = new Worker(
      queueName,
      () => Promise.reject(new Error('forced failure')),
      {
        connection: { host: settings.host, port: settings.port },
        autorun: false,
      },
    );
    const failed = new Promise<void>((resolve) => {
      worker.on('failed', (job) => {
        if (job?.id === videoId) {
          resolve();
        }
      });
    });
    void worker.run();
    await failed;
    await worker.close();
  }

  describe('expireDrafts', () => {
    it('should expire an old draft, abort its multipart upload and record upload_expired', async () => {
      const draft = await draftWithOpenUpload();
      expect(await openUploads(draft.storage_key)).toEqual([draft.upload_id]);
      await ageVideo(draft, 25);

      await expect(service.expireDrafts()).resolves.toBe(1);

      const stored = await reload(draft);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('upload_expired');
      expect(await openUploads(draft.storage_key)).toEqual([]);
    });

    it('should leave a draft younger than the limit untouched', async () => {
      const draft = await draftWithOpenUpload();
      await ageVideo(draft, 23);

      await expect(service.expireDrafts()).resolves.toBe(0);

      const stored = await reload(draft);
      expect(stored.status).toBe(VideoStatus.DRAFT);
      expect(stored.failure_reason).toBeNull();
      expect(await openUploads(draft.storage_key)).toEqual([draft.upload_id]);
    });

    it('should expire an old draft that never got an upload id', async () => {
      const draft = await createVideoRow(dataSource, channelId);
      await ageVideo(draft, 48);

      await expect(service.expireDrafts()).resolves.toBe(1);

      expect((await reload(draft)).failure_reason).toBe('upload_expired');
    });

    it('should tolerate an upload that no longer exists on the storage server', async () => {
      const draft = await draftWithOpenUpload();
      await storage.abortMultipartUpload(draft.storage_key, draft.upload_id!);
      await ageVideo(draft, 25);

      await expect(service.expireDrafts()).resolves.toBe(1);

      expect((await reload(draft)).status).toBe(VideoStatus.ERROR);
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should not touch an old video that is %s',
      async (current) => {
        const video = await createVideoRow(dataSource, channelId, {
          status: current,
        });
        await ageVideo(video, 100);

        await expect(service.expireDrafts()).resolves.toBe(0);

        const stored = await reload(video);
        expect(stored.status).toBe(current);
        expect(stored.failure_reason).toBeNull();
      },
    );

    it('should expire more drafts than one batch holds', async () => {
      const drafts: Video[] = [];
      for (let index = 0; index < 105; index++) {
        drafts.push(await createVideoRow(dataSource, channelId));
      }
      await dataSource.query(
        `UPDATE "videos" SET "created_at" = now() - interval '30 hours'`,
      );

      await expect(service.expireDrafts()).resolves.toBe(105);

      const remaining = await videoRepository.count({
        where: { status: VideoStatus.DRAFT },
      });
      expect(remaining).toBe(0);
    });
  });

  describe('requeueStuckProcessing', () => {
    it('should enqueue a processing video that has no job, with jobId equal to its UUID', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });

      await expect(service.requeueStuckProcessing()).resolves.toBe(1);

      const job = await queue.getJob(video.id);
      expect(job).toBeDefined();
      expect(job!.id).toBe(video.id);
      expect(job!.data).toEqual({ videoId: video.id });
      expect(await job!.getState()).toBe('waiting');
    });

    it('should remove a retained failed job before adding a new one', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });
      await queue.add(
        'process-video',
        { videoId: video.id },
        { jobId: video.id, attempts: 1, removeOnFail: { count: 1000 } },
      );
      await failJob(video.id);
      expect(await (await queue.getJob(video.id))!.getState()).toBe('failed');

      await expect(service.requeueStuckProcessing()).resolves.toBe(1);

      const job = await queue.getJob(video.id);
      expect(await job!.getState()).toBe('waiting');
      expect(job!.attemptsMade).toBe(0);
    });

    it('should leave a video that already has a waiting job with a single job', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });
      await module.get(VideoQueueService).enqueue(video.id);
      const original = await queue.getJob(video.id);

      await expect(service.requeueStuckProcessing()).resolves.toBe(0);

      const jobs = await queue.getJobs(['waiting']);
      expect(jobs.filter((job) => job.id === video.id)).toHaveLength(1);
      expect((await queue.getJob(video.id))!.timestamp).toBe(
        original!.timestamp,
      );
    });

    it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.ERROR])(
      'should ignore a video that is %s',
      async (current) => {
        const video = await createVideoRow(dataSource, channelId, {
          status: current,
        });

        await expect(service.requeueStuckProcessing()).resolves.toBe(0);

        expect(await queue.getJob(video.id)).toBeUndefined();
      },
    );

    it('should re-enqueue more videos than one batch holds', async () => {
      for (let index = 0; index < 105; index++) {
        await createVideoRow(dataSource, channelId, {
          status: VideoStatus.PROCESSING,
        });
      }

      await expect(service.requeueStuckProcessing()).resolves.toBe(105);

      expect(await queue.getWaitingCount()).toBe(105);
    });
  });

  describe('runOnce', () => {
    it('should run both passes and report the counts', async () => {
      const draft = await createVideoRow(dataSource, channelId);
      await ageVideo(draft, 30);
      const stuck = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });

      await expect(service.runOnce()).resolves.toEqual({
        expiredDrafts: 1,
        requeuedVideos: 1,
      });

      expect((await reload(draft)).failure_reason).toBe('upload_expired');
      expect(await queue.getJob(stuck.id)).toBeDefined();
    });

    it('should execute the work once for two overlapping calls', async () => {
      const draft = await createVideoRow(dataSource, channelId);
      await ageVideo(draft, 30);
      const expire = jest.spyOn(service, 'expireDrafts');

      const [first, second] = await Promise.all([
        service.runOnce(),
        service.runOnce(),
      ]);

      expect(expire).toHaveBeenCalledTimes(1);
      expect(first).toBe(second);
      expect(first.expiredDrafts).toBe(1);
      expire.mockRestore();
    });

    it('should be a no-op the second time (idempotent)', async () => {
      const draft = await createVideoRow(dataSource, channelId);
      await ageVideo(draft, 30);
      await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });

      await service.runOnce();
      const again = await service.runOnce();

      expect(again).toEqual({ expiredDrafts: 0, requeuedVideos: 0 });
    });
  });

  describe('module lifecycle', () => {
    it('should clear its interval when the module is destroyed', async () => {
      const probeModule = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            load: [queueConfig, storageConfig, videosConfig],
          }),
          TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
          TypeOrmModule.forFeature([Video]),
          StorageModule,
        ],
        providers: [
          ReconciliationService,
          VideoStatusService,
          VideoQueueService,
          { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
        ],
      }).compile();
      const clearSpy = jest.spyOn(global, 'clearInterval');
      await probeModule.init();

      await probeModule.close();

      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
    });
  });
});
