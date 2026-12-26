import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { MediaService } from '../media/media.service';
import { StorageService } from '../storage/storage.service';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-queue.service';
import { ReconciliationService } from './reconciliation.service';
import { VideoProcessor } from './video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the processor, the sweep and their collaborators and open no HTTP server', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    expect(module.get(ReconciliationService)).toBeInstanceOf(
      ReconciliationService,
    );
    expect(module.get(MediaService)).toBeInstanceOf(MediaService);
    expect(module.get(StorageService)).toBeInstanceOf(StorageService);
    expect(
      module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE), {
        strict: false,
      }),
    ).toBeDefined();

    // createApplicationContext-style modules have no HTTP adapter.
    expect(() => module.createNestApplication()).not.toThrow();
    await module.close();
  }, 30000);
});
