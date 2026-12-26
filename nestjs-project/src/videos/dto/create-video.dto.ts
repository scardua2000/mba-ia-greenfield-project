import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, MaxLength, Min, MinLength } from 'class-validator';

export class CreateVideoDto {
  /** Original file name, including its extension. Without the extension it becomes the initial title. */
  @ApiProperty({
    description:
      'Original file name, including its extension. Without the extension it becomes the initial title.',
    example: 'holiday.mp4',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  /** Size of the file in bytes. The upper bound is a domain rule, not a validation rule. */
  @ApiProperty({
    description:
      'Size of the file in bytes. A size above the configured maximum answers 413.',
    example: 104857600,
    type: 'integer',
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  sizeBytes: number;

  /** `video/mp4` or `video/quicktime`; it decides the stored extension. */
  @ApiProperty({
    description:
      'Container type; it decides the stored extension. Any other value answers 415.',
    enum: ['video/mp4', 'video/quicktime'],
    example: 'video/mp4',
  })
  @IsString()
  contentType: string;
}
