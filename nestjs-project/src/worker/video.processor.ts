import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import videosConfig from '../config/videos.config';
import { UnsupportedMediaError } from '../media/media.errors';
import { MediaService } from '../media/media.service';
import { validateContainer } from '../media/media.validation';
import { StorageService } from '../storage/storage.service';
import { thumbnailKey } from '../storage/storage-keys.util';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/video-queue.service';
import { VideoStatusService } from '../videos/video-status.service';

export const PROCESSING_FAILED = 'processing_failed';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly media: MediaService,
    private readonly videoStatus: VideoStatusService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {
    super();
  }

  onModuleInit(): void {
    this.worker.concurrency = this.config.workerConcurrency;
    this.logger.log(
      `Consuming "${VIDEO_PROCESSING_QUEUE}" with concurrency ${this.worker.concurrency}`,
    );
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const video = await this.videoRepository.findOneBy({
      id: job.data.videoId,
    });
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Ignoring job ${job.id}: video is ${video ? video.status : 'missing'}`,
      );
      return;
    }

    try {
      await this.processVideo(video);
    } catch (error) {
      if (error instanceof UnsupportedMediaError) {
        await this.videoStatus.markError(video.id, error.reason, [
          VideoStatus.PROCESSING,
        ]);
        this.logger.warn(`Video ${video.public_id} rejected: ${error.reason}`);
        throw new UnrecoverableError(error.reason);
      }
      throw error;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job || error instanceof UnrecoverableError) {
      return;
    }
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) {
      this.logger.warn(
        `Job ${job.id} failed (attempt ${job.attemptsMade}/${attempts}): ${error.message}`,
      );
      return;
    }

    this.logger.error(
      `Job ${job.id} exhausted ${attempts} attempts: ${error.message}`,
    );
    await this.videoStatus.markError(job.data.videoId, PROCESSING_FAILED, [
      VideoStatus.PROCESSING,
    ]);
  }

  private async processVideo(video: Video): Promise<void> {
    const { url } = await this.storage.presignGetInternal(
      video.storage_key,
      this.config.streamUrlTtlSeconds,
    );

    const probe = await this.media.probe(url);
    validateContainer(probe, video.content_type);

    const key = thumbnailKey(video.public_id);
    const directory = await mkdtemp(join(tmpdir(), 'video-thumb-'));
    try {
      const outputPath = join(directory, 'thumb.jpg');
      await this.media.extractThumbnail(url, probe.durationSeconds, outputPath);
      await this.storage.putObject(
        key,
        await readFile(outputPath),
        'image/jpeg',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    const marked = await this.videoStatus.markReady(video.id, {
      duration_seconds: probe.durationSeconds,
      width: probe.video?.width ?? null,
      height: probe.video?.height ?? null,
      video_codec: probe.video?.codec ?? null,
      metadata: probe.metadata,
      thumbnail_key: key,
    });
    this.logger.log(
      marked
        ? `Video ${video.public_id} is ready`
        : `Video ${video.public_id} was no longer processing; result discarded`,
    );
  }
}
