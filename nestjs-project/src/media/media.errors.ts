export type UnsupportedMediaReason =
  | 'unsupported_media'
  | 'no_video_stream'
  | 'content_type_mismatch';

/**
 * The file can never be processed, however many times it is retried. The
 * processor maps it to `UnrecoverableError` and stores `reason` as the
 * `failure_reason` of the video.
 */
export class UnsupportedMediaError extends Error {
  constructor(
    readonly reason: UnsupportedMediaReason,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'UnsupportedMediaError';
  }
}
