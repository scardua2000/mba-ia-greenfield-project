import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue, Worker } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { MediaFixtures, createMediaFixtures } from '../test/media-fixtures';
import {
  cleanStorageOfVideos,
  createRawS3Client,
  createUserWithChannel,
  createVideoRow,
} from '../test/videos-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';
import { VideoProcessor } from './video.processor';

jest.setTimeout(120000);

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const JOB_NAME = 'process-video';

function readJpegWidth(bytes: Buffer): number {
  expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      return bytes.readUInt16BE(offset + 7);
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  throw new Error('JPEG frame header not found');
}

describe('VideoProcessor (integration: database, Redis, storage and FFmpeg)', () => {
  // Two attempts and a short backoff keep the retry case fast.
  const ATTEMPTS = 2;
  const BACKOFF_MS = 100;
  const queueName = `video-processing-test-${randomUUID()}`;
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let queue: Queue;
  let worker: Worker;
  let s3: S3Client;
  let fixtures: MediaFixtures;
  let channelId: string;
  let processor: VideoProcessor;

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
    const queueSettings = queueConfig();
    const connection = { host: queueSettings.host, port: queueSettings.port };
    queue = new Queue(queueName, { connection });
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
        MediaModule,
      ],
      providers: [
        VideoStatusService,
        VideoProcessor,
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
        {
          provide: videosConfig.KEY,
          inject: [],
          useFactory: (): ConfigType<typeof videosConfig> => ({
            ...videosConfig(),
            processingAttempts: ATTEMPTS,
            processingBackoffMs: BACKOFF_MS,
            workerConcurrency: 3,
          }),
        },
      ],
    }).compile();

    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    processor = module.get(VideoProcessor);

    // The same wiring @nestjs/bullmq does for a @Processor: a Worker whose
    // callback is the processor, plus its failed-event handler.
    worker = new Worker<ProcessVideoJobData>(
      queueName,
      (job) => processor.process(job),
      { connection },
    );
    worker.on('failed', (job, error) => {
      void processor.onFailed(job, error);
    });
    Object.defineProperty(processor, 'worker', { get: () => worker });
  });

  afterAll(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await cleanStorageOfVideos(dataSource, s3);
    await cleanAllTables(dataSource);
    s3.destroy();
    await module.close();
    await fixtures.dispose();
  });

  beforeEach(async () => {
    await cleanStorageOfVideos(dataSource, s3);
    await cleanAllTables(dataSource);
    await queue.drain(true);
    ({
      channel: { id: channelId },
    } = await createUserWithChannel(dataSource));
  });

  async function storeProcessingVideo(
    body: Buffer,
    contentType: string,
  ): Promise<Video> {
    const video = await createVideoRow(dataSource, channelId, {
      status: VideoStatus.PROCESSING,
      content_type: contentType,
      original_filename: 'source',
      declared_size_bytes: body.length,
    });
    await storage.putObject(video.storage_key, body, contentType);
    return video;
  }

  async function enqueueAndWaitFinished(
    video: Video,
  ): Promise<'completed' | 'failed'> {
    const finished = new Promise<'completed' | 'failed'>((resolve) => {
      const onCompleted = (job: { id?: string }) => {
        if (job.id === video.id) {
          cleanup();
          resolve('completed');
        }
      };
      const onFailed = (
        job:
          | { id?: string; attemptsMade: number; opts: { attempts?: number } }
          | undefined,
        error: Error,
      ) => {
        // An UnrecoverableError ends the job after one attempt, whatever
        // `attempts` says; any other error ends it when attempts run out.
        const final =
          error.name === 'UnrecoverableError' ||
          (job?.attemptsMade ?? 0) >= (job?.opts.attempts ?? 1);
        if (job?.id === video.id && final) {
          cleanup();
          resolve('failed');
        }
      };
      const cleanup = () => {
        worker.off('completed', onCompleted);
        worker.off('failed', onFailed);
      };
      worker.on('completed', onCompleted);
      worker.on('failed', onFailed);
    });

    await queue.add(
      JOB_NAME,
      { videoId: video.id },
      {
        jobId: video.id,
        attempts: ATTEMPTS,
        backoff: { type: 'exponential', delay: BACKOFF_MS },
        removeOnComplete: true,
        removeOnFail: { count: 1000 },
      },
    );
    return finished;
  }

  async function reload(video: Video): Promise<Video> {
    return videoRepository.findOneByOrFail({ id: video.id });
  }

  async function settleFailedHandler(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  async function fetchObject(key: string): Promise<Buffer> {
    const { Body } = await s3.send(
      new GetObjectCommand({ Bucket: storageConfig().bucket, Key: key }),
    );
    return Buffer.from(await Body!.transformToByteArray());
  }

  describe('a valid file', () => {
    it('should turn a valid MP4 into ready with its details and a JPEG thumbnail in storage', async () => {
      const video = await storeProcessingVideo(fixtures.mp4, 'video/mp4');

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('completed');

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.READY);
      expect(stored.failure_reason).toBeNull();
      expect(stored.duration_seconds).toBeCloseTo(2, 0);
      expect(stored.width).toBe(160);
      expect(stored.height).toBe(120);
      expect(stored.video_codec).toBe('h264');
      expect(stored.metadata).toMatchObject({
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        majorBrand: 'isom',
      });
      expect(stored.thumbnail_key).toBe(`videos/${video.public_id}/thumb.jpg`);

      const thumbnail = await fetchObject(stored.thumbnail_key!);
      expect(thumbnail.length).toBeGreaterThan(0);
      expect(readJpegWidth(thumbnail)).toBe(160);
    });

    it('should scale the thumbnail of a 1920 px wide video down to 1280 px', async () => {
      const video = await storeProcessingVideo(
        await readFile(fixtures.longMp4Path),
        'video/mp4',
      );

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('completed');

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.READY);
      expect(stored.width).toBe(1920);
      expect(readJpegWidth(await fetchObject(stored.thumbnail_key!))).toBe(
        1280,
      );
    });

    it('should turn a valid MOV declared video/quicktime into ready', async () => {
      const video = await storeProcessingVideo(fixtures.mov, 'video/quicktime');

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('completed');

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.READY);
      expect(stored.metadata).toMatchObject({ majorBrand: 'qt  ' });
    });

    it('should leave no temporary thumbnail directory behind', async () => {
      const before = (await readdir(tmpdir())).filter((n) =>
        n.startsWith('video-thumb-'),
      );
      const video = await storeProcessingVideo(fixtures.mp4, 'video/mp4');

      await enqueueAndWaitFinished(video);

      const after = (await readdir(tmpdir())).filter((n) =>
        n.startsWith('video-thumb-'),
      );
      expect(after).toEqual(before);
    });
  });

  describe('files that can never be processed', () => {
    it('should end an MP4 declared as MOV in error with content_type_mismatch after one attempt', async () => {
      const video = await storeProcessingVideo(fixtures.mp4, 'video/quicktime');

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('failed');
      await settleFailedHandler();

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('content_type_mismatch');
      expect(stored.thumbnail_key).toBeNull();
      const job = await queue.getJob(video.id);
      expect(job!.attemptsMade).toBe(1);
      expect(await job!.getState()).toBe('failed');
    });

    it('should end a MOV declared as MP4 in error with content_type_mismatch', async () => {
      const video = await storeProcessingVideo(fixtures.mov, 'video/mp4');

      await enqueueAndWaitFinished(video);
      await settleFailedHandler();

      expect((await reload(video)).failure_reason).toBe(
        'content_type_mismatch',
      );
    });

    it('should end a text file in error with unsupported_media after one attempt', async () => {
      const video = await storeProcessingVideo(fixtures.textAsMp4, 'video/mp4');

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('failed');
      await settleFailedHandler();

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('unsupported_media');
      expect((await queue.getJob(video.id))!.attemptsMade).toBe(1);
    });

    it('should end an audio-only file in error with no_video_stream after one attempt', async () => {
      const video = await storeProcessingVideo(fixtures.audioOnly, 'video/mp4');

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('failed');
      await settleFailedHandler();

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('no_video_stream');
      expect((await queue.getJob(video.id))!.attemptsMade).toBe(1);
    });
  });

  describe('transient failures', () => {
    it('should retry a deleted source and end in error with processing_failed', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
        content_type: 'video/mp4',
      });

      await expect(enqueueAndWaitFinished(video)).resolves.toBe('failed');
      await settleFailedHandler();

      const stored = await reload(video);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('processing_failed');
      const job = await queue.getJob(video.id);
      expect(job!.attemptsMade).toBe(ATTEMPTS);
    });
  });

  describe('idempotency', () => {
    it.each([VideoStatus.READY, VideoStatus.ERROR, VideoStatus.DRAFT])(
      'should leave a video that is %s untouched',
      async (current) => {
        const video = await createVideoRow(dataSource, channelId, {
          status: current,
          failure_reason:
            current === VideoStatus.ERROR ? 'upload_expired' : null,
        });
        await storage.putObject(video.storage_key, fixtures.mp4, 'video/mp4');
        const before = await reload(video);

        await expect(enqueueAndWaitFinished(video)).resolves.toBe('completed');

        const after = await reload(video);
        expect(after.status).toBe(current);
        expect(after.failure_reason).toBe(before.failure_reason);
        expect(after.thumbnail_key).toBeNull();
        expect(after.duration_seconds).toBeNull();
      },
    );

    it('should ignore a job whose video does not exist', async () => {
      const ghost = { id: randomUUID() } as Video;

      await expect(enqueueAndWaitFinished(ghost)).resolves.toBe('completed');
    });
  });

  describe('worker settings', () => {
    it('should apply VIDEO_WORKER_CONCURRENCY to the worker on module init', () => {
      processor.onModuleInit();

      expect(worker.concurrency).toBe(3);
    });
  });
});
