import { registerAs } from '@nestjs/config';

export default registerAs('videos', () => ({
  maxSizeBytes: parseInt(process.env.VIDEO_MAX_SIZE_BYTES || '10000000000', 10),
  partSizeBytes: parseInt(process.env.VIDEO_PART_SIZE_BYTES || '67108864', 10),
  partUrlTtlSeconds: parseInt(
    process.env.VIDEO_PART_URL_TTL_SECONDS || '900',
    10,
  ),
  streamUrlTtlSeconds: parseInt(
    process.env.VIDEO_STREAM_URL_TTL_SECONDS || '3600',
    10,
  ),
  downloadUrlTtlSeconds: parseInt(
    process.env.VIDEO_DOWNLOAD_URL_TTL_SECONDS || '900',
    10,
  ),
  draftExpiryHours: parseInt(process.env.VIDEO_DRAFT_EXPIRY_HOURS || '24', 10),
  reconcileIntervalSeconds: parseInt(
    process.env.VIDEO_RECONCILE_INTERVAL_SECONDS || '300',
    10,
  ),
  processingAttempts: parseInt(
    process.env.VIDEO_PROCESSING_ATTEMPTS || '3',
    10,
  ),
  processingBackoffMs: parseInt(
    process.env.VIDEO_PROCESSING_BACKOFF_MS || '30000',
    10,
  ),
  workerConcurrency: parseInt(process.env.VIDEO_WORKER_CONCURRENCY || '1', 10),
  publicRateLimitPerMinute: parseInt(
    process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE || '120',
    10,
  ),
}));
