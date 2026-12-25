import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Queue } from 'bullmq';
import videosConfig from '../config/videos.config';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export interface ProcessVideoJobData {
  videoId: string;
}

const LIVE_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized']);
const FINISHED_STATES = new Set(['completed', 'failed']);

@Injectable()
export class VideoQueueService {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      {
        jobId: videoId,
        attempts: this.config.processingAttempts,
        backoff: {
          type: 'exponential',
          delay: this.config.processingBackoffMs,
        },
        removeOnComplete: true,
        removeOnFail: { count: 1000 },
      },
    );
  }

  async hasLiveJob(videoId: string): Promise<boolean> {
    const job = await this.queue.getJob(videoId);
    if (!job) {
      return false;
    }
    return LIVE_STATES.has(await job.getState());
  }

  async removeFinishedJob(videoId: string): Promise<void> {
    const job = await this.queue.getJob(videoId);
    if (!job) {
      return;
    }
    if (FINISHED_STATES.has(await job.getState())) {
      await job.remove();
    }
  }
}
