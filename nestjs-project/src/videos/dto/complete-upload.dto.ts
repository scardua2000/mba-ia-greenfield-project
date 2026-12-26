import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class UploadPartDto {
  /** Part number, starting at 1. */
  @ApiProperty({
    description: 'Part number, starting at 1.',
    example: 1,
    type: 'integer',
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  partNumber: number;

  /** `ETag` response header that storage returned for the part. */
  @ApiProperty({
    description: '`ETag` response header that storage returned for the part.',
    example: '"9b2cf535f27731c974343645a3985328"',
  })
  @IsString()
  @IsNotEmpty()
  eTag: string;
}

export class CompleteUploadDto {
  /** Every part of the upload with the `ETag` storage returned for it. */
  @ApiProperty({
    description:
      'Every part of the upload with the `ETag` storage returned for it. It must match the parts storage holds.',
    type: [UploadPartDto],
    minItems: 1,
    maxItems: 10000,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => UploadPartDto)
  parts: UploadPartDto[];
}
