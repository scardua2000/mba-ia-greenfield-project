import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class VideoDetailsDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({ example: 'holiday' })
  title: string;

  @ApiProperty({ enum: VideoStatus, enumName: 'VideoStatus' })
  status: VideoStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'unsupported_media',
    description: 'Why the video ended in error; null in every other status',
  })
  failureReason: string | null;

  @ApiProperty({ example: 'holiday.mp4' })
  originalFilename: string;

  @ApiProperty({ type: Number, nullable: true, example: 12.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'Container and stream details extracted by the worker',
  })
  metadata: Record<string, unknown> | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Short-lived presigned URL of the thumbnail; null until the video is ready',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: string;
}
