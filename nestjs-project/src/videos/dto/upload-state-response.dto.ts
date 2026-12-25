import { ApiProperty } from '@nestjs/swagger';

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ example: 67108864 })
  sizeBytes: number;

  @ApiProperty({ example: '"9b2cf535f27731c974343645a3985328"' })
  eTag: string;
}

export class UploadStateResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty()
  uploadId: string;

  @ApiProperty({ example: 67108864 })
  partSizeBytes: number;

  @ApiProperty({ example: 2 })
  totalParts: number;

  @ApiProperty({ type: [UploadedPartDto] })
  parts: UploadedPartDto[];
}
