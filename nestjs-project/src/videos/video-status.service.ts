import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Video, VideoStatus } from './entities/video.entity';

const ALLOWED_TRANSITIONS: ReadonlyArray<readonly [VideoStatus, VideoStatus]> =
  [
    [VideoStatus.DRAFT, VideoStatus.PROCESSING],
    [VideoStatus.DRAFT, VideoStatus.ERROR],
    [VideoStatus.PROCESSING, VideoStatus.READY],
    [VideoStatus.PROCESSING, VideoStatus.ERROR],
  ];

export function isTransitionAllowed(
  from: VideoStatus,
  to: VideoStatus,
): boolean {
  return ALLOWED_TRANSITIONS.some(
    ([allowedFrom, allowedTo]) => allowedFrom === from && allowedTo === to,
  );
}

export interface ReadyResult {
  duration_seconds: number;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  metadata: Record<string, unknown>;
  thumbnail_key: string;
}

/**
 * The only place that changes `videos.status`. Every change is a single
 * guarded UPDATE (`WHERE status IN (...)`) that reports whether it won, so
 * concurrent or repeated callers cannot apply a transition twice.
 */
@Injectable()
export class VideoStatusService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  async startProcessing(videoId: string): Promise<boolean> {
    return this.guardedUpdate(
      videoId,
      [VideoStatus.DRAFT],
      VideoStatus.PROCESSING,
      {},
    );
  }

  async markReady(videoId: string, result: ReadyResult): Promise<boolean> {
    return this.guardedUpdate(
      videoId,
      [VideoStatus.PROCESSING],
      VideoStatus.READY,
      { ...result, failure_reason: null } as QueryDeepPartialEntity<Video>,
    );
  }

  async markError(
    videoId: string,
    reason: string,
    from: VideoStatus[],
  ): Promise<boolean> {
    return this.guardedUpdate(videoId, from, VideoStatus.ERROR, {
      failure_reason: reason,
    });
  }

  private async guardedUpdate(
    videoId: string,
    from: VideoStatus[],
    to: VideoStatus,
    values: QueryDeepPartialEntity<Video>,
  ): Promise<boolean> {
    const forbidden = from.filter((status) => !isTransitionAllowed(status, to));
    if (from.length === 0 || forbidden.length > 0) {
      throw new Error(
        `Transition to "${to}" is not allowed from: ${forbidden.join(', ') || '(none)'}`,
      );
    }

    const result = await this.videoRepository
      .createQueryBuilder()
      .update(Video)
      .set({ ...values, status: to })
      .where('id = :videoId', { videoId })
      .andWhere('status IN (:...from)', { from })
      .execute();

    return result.affected === 1;
  }
}
