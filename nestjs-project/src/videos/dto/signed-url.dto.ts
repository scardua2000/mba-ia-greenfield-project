import { ApiProperty } from '@nestjs/swagger';

export class SignedUrlDto {
  @ApiProperty({
    description:
      'Short-lived presigned URL; no video byte passes through the API',
  })
  url: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: string;
}
