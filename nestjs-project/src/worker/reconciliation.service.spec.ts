import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoQueueService } from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';
import { ReconciliationService } from './reconciliation.service';

describe('ReconciliationService (unit, fake timers)', () => {
  let service: ReconciliationService;
  const intervalSeconds = 7;
  let release: () => void;
  let sweeps: number;

  beforeEach(async () => {
    jest.useFakeTimers();
    sweeps = 0;
    const module = await Test.createTestingModule({
      providers: [
        ReconciliationService,
        { provide: getRepositoryToken(Video), useValue: {} },
        { provide: StorageService, useValue: {} },
        { provide: VideoStatusService, useValue: {} },
        { provide: VideoQueueService, useValue: {} },
        {
          provide: videosConfig.KEY,
          useValue: {
            ...videosConfig(),
            reconcileIntervalSeconds: intervalSeconds,
          },
        },
      ],
    }).compile();
    service = module.get(ReconciliationService);

    // Replace the two passes with a controllable one so only the timer and
    // the overlap guard are exercised.
    jest.spyOn(service, 'expireDrafts').mockImplementation(async () => {
      sweeps += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return 0;
    });
    jest.spyOn(service, 'requeueStuckProcessing').mockResolvedValue(0);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should not start a timer before the module initialises', async () => {
    await jest.advanceTimersByTimeAsync(intervalSeconds * 5000);

    expect(sweeps).toBe(0);
  });

  it('should run a pass every interval once the module is initialised', async () => {
    service.onModuleInit();

    await jest.advanceTimersByTimeAsync(intervalSeconds * 1000);
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(sweeps).toBe(1);

    await jest.advanceTimersByTimeAsync(intervalSeconds * 1000);
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(sweeps).toBe(2);

    await service.onModuleDestroy();
  });

  it('should not run before the interval has elapsed', async () => {
    service.onModuleInit();

    await jest.advanceTimersByTimeAsync(intervalSeconds * 1000 - 1);

    expect(sweeps).toBe(0);
    await service.onModuleDestroy();
  });

  it('should stop the timer when the module is destroyed', async () => {
    service.onModuleInit();
    expect(jest.getTimerCount()).toBe(1);

    await service.onModuleDestroy();

    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(intervalSeconds * 10000);
    expect(sweeps).toBe(0);
  });

  it('should be safe to destroy a module that never initialised', async () => {
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('should skip a run while the previous one is still executing', async () => {
    service.onModuleInit();

    await jest.advanceTimersByTimeAsync(intervalSeconds * 1000);
    expect(sweeps).toBe(1);
    // The first pass has not finished (release was not called) and two more
    // ticks fire: neither may start a second pass.
    await jest.advanceTimersByTimeAsync(intervalSeconds * 2000);
    expect(sweeps).toBe(1);

    release();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(intervalSeconds * 1000);
    expect(sweeps).toBe(2);

    release();
    await service.onModuleDestroy();
  });

  it('should return the running pass to a second runOnce() call', async () => {
    const first = service.runOnce();
    const second = service.runOnce();

    expect(second).toBe(first);
    expect(sweeps).toBe(1);

    release();
    await expect(first).resolves.toEqual({
      expiredDrafts: 0,
      requeuedVideos: 0,
    });
  });

  it('should allow a new pass once the previous one finished', async () => {
    const first = service.runOnce();
    release();
    await first;

    const second = service.runOnce();
    release();
    await second;

    expect(sweeps).toBe(2);
  });

  it('should keep running the second pass when the first one throws', async () => {
    jest.spyOn(service, 'expireDrafts').mockRejectedValue(new Error('db down'));
    jest.spyOn(service, 'requeueStuckProcessing').mockResolvedValue(3);

    await expect(service.runOnce()).resolves.toEqual({
      expiredDrafts: 0,
      requeuedVideos: 3,
    });
  });

  it('should keep the first pass result when the second one throws', async () => {
    jest.spyOn(service, 'expireDrafts').mockResolvedValue(2);
    jest
      .spyOn(service, 'requeueStuckProcessing')
      .mockRejectedValue(new Error('redis down'));

    await expect(service.runOnce()).resolves.toEqual({
      expiredDrafts: 2,
      requeuedVideos: 0,
    });
  });

  it('should not crash the timer when a pass fails', async () => {
    jest.spyOn(service, 'expireDrafts').mockRejectedValue(new Error('db down'));
    service.onModuleInit();

    await jest.advanceTimersByTimeAsync(intervalSeconds * 3000);

    await service.onModuleDestroy();
  });
});
