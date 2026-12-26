import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class StartUploadResponseDto {
  @ApiProperty({
    example: 'dQw4w9WgXcQ',
    description: '11-character public id',
  })
  publicId: string;

  @ApiProperty({ example: 'holiday' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ description: 'S3 multipart UploadId' })
  uploadId: string;

  @ApiProperty({ example: 67108864 })
  partSizeBytes: number;

  @ApiProperty({ example: 1 })
  totalParts: number;
}
