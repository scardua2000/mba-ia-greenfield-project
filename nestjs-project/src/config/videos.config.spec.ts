import queueConfig from './queue.config';
import storageConfig from './storage.config';
import videosConfig from './videos.config';

const ENV_KEYS = [
  'STORAGE_ENDPOINT',
  'STORAGE_PUBLIC_ENDPOINT',
  'STORAGE_REGION',
  'STORAGE_BUCKET',
  'STORAGE_ACCESS_KEY',
  'STORAGE_SECRET_KEY',
  'REDIS_HOST',
  'REDIS_PORT',
  'VIDEO_MAX_SIZE_BYTES',
  'VIDEO_PART_SIZE_BYTES',
  'VIDEO_PART_URL_TTL_SECONDS',
  'VIDEO_STREAM_URL_TTL_SECONDS',
  'VIDEO_DOWNLOAD_URL_TTL_SECONDS',
  'VIDEO_DRAFT_EXPIRY_HOURS',
  'VIDEO_RECONCILE_INTERVAL_SECONDS',
  'VIDEO_PROCESSING_ATTEMPTS',
  'VIDEO_PROCESSING_BACKOFF_MS',
  'VIDEO_WORKER_CONCURRENCY',
  'VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE',
];

describe('videos, storage and queue config', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  });

  describe('videosConfig', () => {
    it('should return numeric defaults when nothing is set', () => {
      expect(videosConfig()).toEqual({
        maxSizeBytes: 10000000000,
        partSizeBytes: 67108864,
        partUrlTtlSeconds: 900,
        streamUrlTtlSeconds: 3600,
        downloadUrlTtlSeconds: 900,
        draftExpiryHours: 24,
        reconcileIntervalSeconds: 300,
        processingAttempts: 3,
        processingBackoffMs: 30000,
        workerConcurrency: 1,
        publicRateLimitPerMinute: 120,
      });
    });

    it('should parse environment overrides as numbers', () => {
      process.env.VIDEO_MAX_SIZE_BYTES = '5000';
      process.env.VIDEO_WORKER_CONCURRENCY = '4';
      process.env.VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE = '60';

      const config = videosConfig();

      expect(config.maxSizeBytes).toBe(5000);
      expect(config.workerConcurrency).toBe(4);
      expect(config.publicRateLimitPerMinute).toBe(60);
    });
  });

  describe('storageConfig', () => {
    it('should return the documented defaults', () => {
      expect(storageConfig()).toEqual({
        endpoint: 'http://storage:9000',
        publicEndpoint: 'http://localhost:9000',
        region: 'us-east-1',
        bucket: 'videos',
        accessKey: 'streamtube',
        secretKey: 'streamtube',
      });
    });

    it('should read environment overrides', () => {
      process.env.STORAGE_ENDPOINT = 'http://other:9000';
      process.env.STORAGE_PUBLIC_ENDPOINT = 'http://public:9000';
      process.env.STORAGE_REGION = 'eu-west-1';
      process.env.STORAGE_BUCKET = 'clips';
      process.env.STORAGE_ACCESS_KEY = 'a';
      process.env.STORAGE_SECRET_KEY = 'b';

      expect(storageConfig()).toEqual({
        endpoint: 'http://other:9000',
        publicEndpoint: 'http://public:9000',
        region: 'eu-west-1',
        bucket: 'clips',
        accessKey: 'a',
        secretKey: 'b',
      });
    });
  });

  describe('queueConfig', () => {
    it('should default to localhost:6379 with a numeric port', () => {
      expect(queueConfig()).toEqual({ host: 'localhost', port: 6379 });
    });

    it('should parse the port override as a number', () => {
      process.env.REDIS_HOST = 'redis';
      process.env.REDIS_PORT = '6380';

      expect(queueConfig()).toEqual({ host: 'redis', port: 6380 });
    });
  });
});
