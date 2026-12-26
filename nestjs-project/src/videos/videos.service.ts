import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  InvalidUploadPartsException,
  UnsupportedVideoFormatException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoTooLargeException,
  VideoUploadNotActiveException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { sourceKey } from '../storage/storage-keys.util';
import { StoragePart, StorageService } from '../storage/storage.service';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { PartUrlResponseDto } from './dto/part-url-response.dto';
import { SignedUrlDto } from './dto/signed-url.dto';
import { StartUploadResponseDto } from './dto/start-upload-response.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { VideoDetailsDto } from './dto/video-details.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoQueueService } from './video-queue.service';
import { VideoStatusService } from './video-status.service';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_PUBLIC_ID_ATTEMPTS = 5;
const MAX_TITLE_LENGTH = 255;
const ALLOWED_CONTENT_TYPES = new Set(['video/mp4', 'video/quicktime']);

export interface CreateDraftInput {
  fileName: string;
  sizeBytes: number;
  contentType: string;
}

export interface SubmittedPart {
  partNumber: number;
  eTag: string;
}

export interface CompleteUploadResult extends CompleteUploadResponseDto {
  accepted: boolean;
}

function titleFromFileName(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  const base = lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
  return base.slice(0, MAX_TITLE_LENGTH);
}

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const { code, detail } = error as QueryFailedError & {
    code?: string;
    detail?: string;
  };
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes('public_id')
  );
}

function isNoSuchUpload(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'NoSuchUpload';
}

function normalizeETag(eTag: string): string {
  return eTag.replace(/^"+|"+$/g, '');
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    private readonly videoStatus: VideoStatusService,
    private readonly videoQueue: VideoQueueService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  async resolveChannel(userId: string): Promise<Channel> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new ChannelNotFoundException();
    }
    return channel;
  }

  async getOwnedVideoOrFail(publicId: string, userId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async createDraft(userId: string, input: CreateDraftInput): Promise<Video> {
    if (input.sizeBytes > this.config.maxSizeBytes) {
      throw new VideoTooLargeException();
    }
    if (!ALLOWED_CONTENT_TYPES.has(input.contentType)) {
      throw new UnsupportedVideoFormatException();
    }

    const channel = await this.resolveChannel(userId);

    for (let attempt = 0; attempt < MAX_PUBLIC_ID_ATTEMPTS; attempt++) {
      const publicId = generatePublicId();
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            public_id: publicId,
            channel_id: channel.id,
            title: titleFromFileName(input.fileName),
            status: VideoStatus.DRAFT,
            original_filename: input.fileName,
            declared_size_bytes: input.sizeBytes,
            content_type: input.contentType,
            storage_key: sourceKey(publicId, input.contentType),
          }),
        );
      } catch (error) {
        if (!isPublicIdCollision(error)) {
          throw error;
        }
      }
    }

    throw new Error(
      `Could not generate a unique public id after ${MAX_PUBLIC_ID_ATTEMPTS} attempts`,
    );
  }

  async startUpload(
    userId: string,
    input: CreateDraftInput,
  ): Promise<StartUploadResponseDto> {
    const video = await this.createDraft(userId, input);

    const uploadId = await this.storage.createMultipartUpload(
      video.storage_key,
      video.content_type,
    );
    await this.videoRepository.update(
      { id: video.id },
      { upload_id: uploadId },
    );

    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      uploadId,
      partSizeBytes: this.config.partSizeBytes,
      totalParts: this.totalPartsOf(video),
    };
  }

  async getUploadState(
    publicId: string,
    userId: string,
  ): Promise<UploadStateResponseDto> {
    const video = await this.getOwnedVideoOrFail(publicId, userId);
    const uploadId = this.requireOpenUpload(video);

    let parts: StoragePart[];
    try {
      parts = await this.storage.listParts(video.storage_key, uploadId);
    } catch (error) {
      if (isNoSuchUpload(error)) {
        // The upload was completed or aborted between the read and this call.
        throw new VideoUploadNotActiveException();
      }
      throw error;
    }

    return {
      publicId: video.public_id,
      uploadId,
      partSizeBytes: this.config.partSizeBytes,
      totalParts: this.totalPartsOf(video),
      parts,
    };
  }

  async getPartUrl(
    publicId: string,
    userId: string,
    partNumber: number,
  ): Promise<PartUrlResponseDto> {
    const video = await this.getOwnedVideoOrFail(publicId, userId);
    const uploadId = this.requireOpenUpload(video);

    if (partNumber < 1 || partNumber > this.totalPartsOf(video)) {
      throw new InvalidPartNumberException();
    }

    const { url, expiresAt } = await this.storage.presignUploadPart(
      video.storage_key,
      uploadId,
      partNumber,
      this.config.partUrlTtlSeconds,
    );

    return { partNumber, url, expiresAt: expiresAt.toISOString() };
  }

  async completeUpload(
    publicId: string,
    userId: string,
    submittedParts: SubmittedPart[],
  ): Promise<CompleteUploadResult> {
    const video = await this.getOwnedVideoOrFail(publicId, userId);

    const alreadyAccepted = this.answerIfAccepted(video);
    if (alreadyAccepted) {
      return alreadyAccepted;
    }
    const uploadId = this.requireOpenUpload(video);

    let storedParts: StoragePart[];
    try {
      storedParts = await this.storage.listParts(video.storage_key, uploadId);
    } catch (error) {
      if (isNoSuchUpload(error)) {
        // A concurrent request completed the upload after this one read the row.
        const concurrent = await this.answerFromCurrentState(publicId, userId);
        if (concurrent) {
          return concurrent;
        }
      }
      throw error;
    }

    this.assertPartsMatch(video, storedParts, submittedParts);

    const won = await this.videoStatus.startProcessing(video.id);
    if (!won) {
      const concurrent = await this.answerFromCurrentState(publicId, userId);
      if (concurrent) {
        return concurrent;
      }
      throw new VideoUploadNotActiveException();
    }

    try {
      await this.storage.completeMultipartUpload(
        video.storage_key,
        uploadId,
        storedParts.map(({ partNumber, eTag }) => ({ partNumber, eTag })),
      );
    } catch (error) {
      await this.videoStatus.markError(video.id, 'upload_complete_failed', [
        VideoStatus.PROCESSING,
      ]);
      throw error;
    }

    const storedSize = await this.storage.getObjectSize(video.storage_key);
    if (storedSize !== video.declared_size_bytes) {
      await this.videoStatus.markError(video.id, 'upload_size_mismatch', [
        VideoStatus.PROCESSING,
      ]);
      throw new UploadSizeMismatchException();
    }

    await this.videoRepository.update({ id: video.id }, { upload_id: null });
    await this.videoQueue.enqueue(video.id);

    return {
      publicId: video.public_id,
      status: VideoStatus.PROCESSING,
      accepted: true,
    };
  }

  async getOwnerDetails(
    publicId: string,
    userId: string,
  ): Promise<VideoDetailsDto> {
    const video = await this.getOwnedVideoOrFail(publicId, userId);

    let thumbnailUrl: string | null = null;
    if (video.status === VideoStatus.READY && video.thumbnail_key) {
      ({ url: thumbnailUrl } = await this.storage.presignGet(
        video.thumbnail_key,
        this.config.streamUrlTtlSeconds,
      ));
    }

    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      failureReason: video.failure_reason,
      originalFilename: video.original_filename,
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      videoCodec: video.video_codec,
      metadata: video.metadata,
      thumbnailUrl,
      createdAt: video.created_at.toISOString(),
      updatedAt: video.updated_at.toISOString(),
    };
  }

  async getStreamUrl(publicId: string): Promise<SignedUrlDto> {
    const video = await this.getReadyOrFail(publicId);
    const { url, expiresAt } = await this.storage.presignGet(
      video.storage_key,
      this.config.streamUrlTtlSeconds,
    );
    return { url, expiresAt: expiresAt.toISOString() };
  }

  async getDownloadUrl(publicId: string): Promise<SignedUrlDto> {
    const video = await this.getReadyOrFail(publicId);
    const { url, expiresAt } = await this.storage.presignGet(
      video.storage_key,
      this.config.downloadUrlTtlSeconds,
      {
        downloadFileName: video.original_filename,
        contentType: video.content_type,
      },
    );
    return { url, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Public lookup with no ownership check. An unknown id and every status
   * other than `ready` answer the same way, so existence is not leaked.
   */
  private async getReadyOrFail(publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOneBy({
      public_id: publicId,
      status: VideoStatus.READY,
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private totalPartsOf(video: Video): number {
    return Math.ceil(video.declared_size_bytes / this.config.partSizeBytes);
  }

  private requireOpenUpload(video: Video): string {
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadNotActiveException();
    }
    return video.upload_id;
  }

  private answerIfAccepted(video: Video): CompleteUploadResult | null {
    if (
      video.status === VideoStatus.PROCESSING ||
      video.status === VideoStatus.READY
    ) {
      return {
        publicId: video.public_id,
        status: video.status,
        accepted: false,
      };
    }
    return null;
  }

  private async answerFromCurrentState(
    publicId: string,
    userId: string,
  ): Promise<CompleteUploadResult | null> {
    const current = await this.getOwnedVideoOrFail(publicId, userId);
    return this.answerIfAccepted(current);
  }

  private assertPartsMatch(
    video: Video,
    storedParts: StoragePart[],
    submittedParts: SubmittedPart[],
  ): void {
    const totalParts = this.totalPartsOf(video);
    const submittedNumbers = new Set(submittedParts.map((p) => p.partNumber));
    const storedByNumber = new Map(storedParts.map((p) => [p.partNumber, p]));

    const sameCount =
      submittedParts.length === totalParts &&
      storedParts.length === totalParts &&
      submittedNumbers.size === totalParts;

    const everyPartMatches = submittedParts.every((submitted) => {
      const stored = storedByNumber.get(submitted.partNumber);
      return (
        submitted.partNumber >= 1 &&
        submitted.partNumber <= totalParts &&
        stored !== undefined &&
        normalizeETag(stored.eTag) === normalizeETag(submitted.eTag)
      );
    });

    if (!sameCount || !everyPartMatches) {
      throw new InvalidUploadPartsException();
    }
  }
}
