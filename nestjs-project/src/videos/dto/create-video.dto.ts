import { IsInt, IsString, MaxLength, Min, MinLength } from 'class-validator';

export class CreateVideoDto {
  /** Original file name, including its extension. Without the extension it becomes the initial title. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  /** Size of the file in bytes. The upper bound is a domain rule, not a validation rule. */
  @IsInt()
  @Min(1)
  sizeBytes: number;

  /** `video/mp4` or `video/quicktime`; it decides the stored extension. */
  @IsString()
  contentType: string;
}
