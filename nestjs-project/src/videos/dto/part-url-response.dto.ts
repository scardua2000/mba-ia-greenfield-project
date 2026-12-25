import { ApiProperty } from '@nestjs/swagger';

export class PartUrlResponseDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({
    description: 'Presigned PUT URL; the browser sends the part bytes to it',
  })
  url: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-25T12:00:00.000Z' })
  expiresAt: string;
}
