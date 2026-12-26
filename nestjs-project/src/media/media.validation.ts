import { UnsupportedMediaError } from './media.errors';

export const SUPPORTED_FORMAT_FAMILY = new Set([
  'mov',
  'mp4',
  'm4a',
  '3gp',
  '3g2',
  'mj2',
]);

export const QUICKTIME_BRAND = 'qt  ';

export interface VideoStreamInfo {
  codec: string | null;
  width: number | null;
  height: number | null;
  frameRate: string | null;
}

export interface ProbeResult {
  durationSeconds: number;
  formatName: string;
  majorBrand: string | null;
  sizeBytes: number | null;
  bitRate: number | null;
  video: VideoStreamInfo | null;
  metadata: Record<string, unknown>;
}

/**
 * A MOV and an MP4 share `format_name`; only `major_brand` tells them apart.
 * Only the brands measured in the research back the rule (`isom` for MP4,
 * `qt  ` for MOV): every brand other than `qt  ` is treated as MP4 until real
 * camera and phone files define the accepted list (TD-05, open point 1).
 */
export function validateContainer(
  probe: ProbeResult,
  contentType: string,
): void {
  const names = probe.formatName.split(',').map((name) => name.trim());
  if (!names.some((name) => SUPPORTED_FORMAT_FAMILY.has(name))) {
    throw new UnsupportedMediaError(
      'unsupported_media',
      `Container "${probe.formatName}" is not a MOV or MP4`,
    );
  }

  if (probe.video === null) {
    throw new UnsupportedMediaError(
      'no_video_stream',
      'The file has no video stream',
    );
  }

  const isQuickTime = probe.majorBrand === QUICKTIME_BRAND;
  if (
    (contentType === 'video/quicktime' && !isQuickTime) ||
    (contentType === 'video/mp4' && isQuickTime)
  ) {
    throw new UnsupportedMediaError(
      'content_type_mismatch',
      `Declared ${contentType} but the container brand is "${probe.majorBrand ?? ''}"`,
    );
  }
}

/** Roughly 10 % into the video, never before 1 s and never past the end. */
export function thumbnailInstant(durationSeconds: number): number {
  const lowerBound = Math.max(durationSeconds * 0.1, 1);
  const upperBound = Math.max(durationSeconds - 0.5, 0);
  return Math.min(lowerBound, upperBound);
}
