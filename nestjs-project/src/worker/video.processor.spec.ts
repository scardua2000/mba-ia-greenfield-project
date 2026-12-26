import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import { getQueueToken } from '@nestjs/bullmq';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { Video } from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';
import { VideoProcessor } from './video.processor';

const repository = { findOneBy: jest.fn(), find: jest.fn() };
const status = { markError: jest.fn(), markReady: jest.fn() };

function failedJob(attemptsMade: number, attempts: number): Job {
  return {
    id: 'video-1',
    attemptsMade,
    opts: { attempts },
    data: { videoId: 'video-1' },
  } as unknown as Job;
}

describe('VideoProcessor (unit)', () => {
  let processor: VideoProcessor;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videosConfig],
        }),
        StorageModule,
        MediaModule,
      ],
      providers: [
        VideoProcessor,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: VideoStatusService, useValue: status },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: {} },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  describe('onFailed', () => {
    it('should mark processing_failed when the attempts are exhausted', async () => {
      await processor.onFailed(failedJob(3, 3), new Error('boom'));

      expect(status.markError).toHaveBeenCalledWith(
        'video-1',
        'processing_failed',
        ['processing'],
      );
    });

    it('should not mark the video while attempts remain', async () => {
      await processor.onFailed(failedJob(1, 3), new Error('boom'));

      expect(status.markError).not.toHaveBeenCalled();
    });

    it('should not touch the video of an UnrecoverableError (already marked)', async () => {
      await processor.onFailed(
        failedJob(1, 3),
        new UnrecoverableError('unsupported_media'),
      );

      expect(status.markError).not.toHaveBeenCalled();
    });

    it('should do nothing when the job is undefined', async () => {
      await processor.onFailed(undefined, new Error('boom'));

      expect(status.markError).not.toHaveBeenCalled();
    });

    it('should treat a job without attempts as a single attempt', async () => {
      const job = {
        id: 'video-1',
        attemptsMade: 1,
        opts: {},
        data: { videoId: 'video-1' },
      } as unknown as Job;

      await processor.onFailed(job, new Error('boom'));

      expect(status.markError).toHaveBeenCalledTimes(1);
    });
  });
});
