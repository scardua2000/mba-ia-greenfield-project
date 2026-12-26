import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoQueueService } from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';

export const UPLOAD_EXPIRED = 'upload_expired';
const BATCH_SIZE = 100;
const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;

export interface ReconciliationSummary {
  expiredDrafts: number;
  requeuedVideos: number;
}

/**
 * Recovers from the two failures the design accepts: a draft whose upload
 * never completed, and a `processing` video that has no job. It runs on a
 * timer inside the worker. Several workers running it at once is harmless:
 * every transition is guarded and enqueueing a video that already has a
 * waiting job is a no-op.
 */
@Injectable()
export class ReconciliationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReconciliationService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<ReconciliationSummary> | null = null;

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly videoStatus: VideoStatusService,
    private readonly videoQueue: VideoQueueService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.config.reconcileIntervalSeconds * 1000);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.running?.catch(() => undefined);
  }

  /**
   * One pass of the sweep. A call made while another pass is still running
   * returns the running pass instead of starting a second one.
   */
  runOnce(): Promise<ReconciliationSummary> {
    if (this.running) {
      return this.running;
    }

    this.running = this.sweep().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async expireDrafts(): Promise<number> {
    const cutoff = new Date(
      Date.now() - this.config.draftExpiryHours * MILLISECONDS_PER_HOUR,
    );
    let expired = 0;
    let lastId: string | null = null;

    for (;;) {
      // Keyset pagination on the id: a draft that lost its transition to a
      // concurrent request stays a draft and must not be read again.
      const query = this.videoRepository
        .createQueryBuilder('video')
        .where('video.status = :status', { status: VideoStatus.DRAFT })
        .andWhere('video.created_at < :cutoff', { cutoff })
        .orderBy('video.id', 'ASC')
        .take(BATCH_SIZE);
      if (lastId) {
        query.andWhere('video.id > :lastId', { lastId });
      }
      const drafts = await query.getMany();
      if (drafts.length === 0) {
        break;
      }

      for (const draft of drafts) {
        if (await this.expireDraft(draft)) {
          expired += 1;
        }
      }

      lastId = drafts[drafts.length - 1].id;
      if (drafts.length < BATCH_SIZE) {
        break;
      }
    }

    return expired;
  }

  async requeueStuckProcessing(): Promise<number> {
    let requeued = 0;
    let lastId: string | null = null;

    for (;;) {
      const query = this.videoRepository
        .createQueryBuilder('video')
        .where('video.status = :status', { status: VideoStatus.PROCESSING })
        .orderBy('video.id', 'ASC')
        .take(BATCH_SIZE);
      if (lastId) {
        query.andWhere('video.id > :lastId', { lastId });
      }
      const videos = await query.getMany();
      if (videos.length === 0) {
        break;
      }

      for (const video of videos) {
        if (await this.videoQueue.hasLiveJob(video.id)) {
          continue;
        }
        await this.videoQueue.removeFinishedJob(video.id);
        await this.videoQueue.enqueue(video.id);
        requeued += 1;
      }

      lastId = videos[videos.length - 1].id;
      if (videos.length < BATCH_SIZE) {
        break;
      }
    }

    return requeued;
  }

  private async expireDraft(draft: Video): Promise<boolean> {
    if (draft.upload_id) {
      await this.storage.abortMultipartUpload(
        draft.storage_key,
        draft.upload_id,
      );
    }
    return this.videoStatus.markError(draft.id, UPLOAD_EXPIRED, [
      VideoStatus.DRAFT,
    ]);
  }

  private async sweep(): Promise<ReconciliationSummary> {
    const summary: ReconciliationSummary = {
      expiredDrafts: 0,
      requeuedVideos: 0,
    };

    // The two passes are independent: a failure in one must not stop the
    // other, and a background task must not crash the worker.
    try {
      summary.expiredDrafts = await this.expireDrafts();
    } catch (error) {
      this.logger.error(`Expiring drafts failed: ${this.describe(error)}`);
    }
    try {
      summary.requeuedVideos = await this.requeueStuckProcessing();
    } catch (error) {
      this.logger.error(
        `Re-enqueueing processing videos failed: ${this.describe(error)}`,
      );
    }

    this.logger.log(
      `Reconciliation: ${summary.expiredDrafts} draft(s) expired, ${summary.requeuedVideos} video(s) re-enqueued`,
    );
    return summary;
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
