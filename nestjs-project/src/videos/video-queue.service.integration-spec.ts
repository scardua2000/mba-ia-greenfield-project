import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import queueConfig from '../config/queue.config';
import videosConfig from '../config/videos.config';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  VideoQueueService,
} from './video-queue.service';

describe('VideoQueueService (integration, real Redis)', () => {
  // A queue name of its own keeps these jobs away from a running video-worker.
  const queueName = `video-processing-test-${randomUUID()}`;
  let module: TestingModule;
  let service: VideoQueueService;
  let queue: Queue;
  let connection: { host: string; port: number };

  function newVideoId(): string {
    return randomUUID();
  }

  async function failJob(videoId: string): Promise<void> {
    const worker = new Worker(
      queueName,
      () => Promise.reject(new Error('forced failure')),
      { connection, autorun: false },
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

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, videosConfig],
        }),
      ],
      providers: [
        VideoQueueService,
        {
          provide: getQueueToken(VIDEO_PROCESSING_QUEUE),
          inject: [queueConfig.KEY],
          useFactory: (cfg: ConfigType<typeof queueConfig>) => {
            connection = { host: cfg.host, port: cfg.port };
            return new Queue(queueName, { connection });
          },
        },
      ],
    }).compile();
    service = module.get(VideoQueueService);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await module.close();
  });

  it('should add a job whose id is the video id with the configured options', async () => {
    const videoId = newVideoId();

    await service.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.id).toBe(videoId);
    expect(job!.name).toBe(PROCESS_VIDEO_JOB);
    expect(job!.data).toEqual({ videoId });
    expect(job!.opts.attempts).toBe(3);
    expect(job!.opts.backoff).toEqual({ type: 'exponential', delay: 30000 });
    expect(job!.opts.removeOnComplete).toBe(true);
    expect(job!.opts.removeOnFail).toEqual({ count: 1000 });
  });

  it('should make a second enqueue of the same video a no-op', async () => {
    const videoId = newVideoId();

    await service.enqueue(videoId);
    await service.enqueue(videoId);

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs.filter((job) => job.id === videoId)).toHaveLength(1);
  });

  describe('hasLiveJob', () => {
    it('should be false when no job exists', async () => {
      await expect(service.hasLiveJob(newVideoId())).resolves.toBe(false);
    });

    it('should be true for a waiting job', async () => {
      const videoId = newVideoId();
      await service.enqueue(videoId);

      await expect(service.hasLiveJob(videoId)).resolves.toBe(true);
    });

    it('should be false for a failed job', async () => {
      const videoId = newVideoId();
      await queue.add(
        PROCESS_VIDEO_JOB,
        { videoId },
        { jobId: videoId, attempts: 1, removeOnFail: { count: 1000 } },
      );
      await failJob(videoId);

      await expect(service.hasLiveJob(videoId)).resolves.toBe(false);
    });
  });

  describe('removeFinishedJob', () => {
    it('should remove a failed job so the same id can be added again', async () => {
      const videoId = newVideoId();
      await queue.add(
        PROCESS_VIDEO_JOB,
        { videoId },
        { jobId: videoId, attempts: 1, removeOnFail: { count: 1000 } },
      );
      await failJob(videoId);

      await service.enqueue(videoId);
      expect(await (await queue.getJob(videoId))!.getState()).toBe('failed');

      await service.removeFinishedJob(videoId);
      await service.enqueue(videoId);

      expect(await (await queue.getJob(videoId))!.getState()).toBe('waiting');
    });

    it('should keep a job that is still waiting', async () => {
      const videoId = newVideoId();
      await service.enqueue(videoId);

      await service.removeFinishedJob(videoId);

      await expect(service.hasLiveJob(videoId)).resolves.toBe(true);
    });

    it('should do nothing for an unknown job', async () => {
      await expect(
        service.removeFinishedJob(newVideoId()),
      ).resolves.toBeUndefined();
    });
  });
});
