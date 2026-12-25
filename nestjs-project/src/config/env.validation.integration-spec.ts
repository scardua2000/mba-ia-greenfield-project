import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  STORAGE_ENDPOINT: 'http://storage:9000',
  STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
  STORAGE_ACCESS_KEY: 'access',
  STORAGE_SECRET_KEY: 'secret-key',
};

const validate = (env: Record<string, string>, omit: string[] = []) => {
  const input: Record<string, string> = { ...requiredEnv, ...env };
  for (const key of omit) {
    delete input[key];
  }
  return envValidationSchema.validate(input, {
    allowUnknown: true,
    abortEarly: false,
  });
};

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const result = validate({});
    const value = result.value as { SWAGGER_ENABLED: string };
    expect(result.error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage, queue and video keys', () => {
  const STORAGE_REQUIRED = [
    'STORAGE_ENDPOINT',
    'STORAGE_PUBLIC_ENDPOINT',
    'STORAGE_ACCESS_KEY',
    'STORAGE_SECRET_KEY',
  ];

  it('should list every missing required storage key at once', () => {
    const { error } = validate({}, STORAGE_REQUIRED);
    expect(error).toBeDefined();
    for (const key of STORAGE_REQUIRED) {
      expect(error!.message).toContain(key);
    }
  });

  it('should name only STORAGE_ACCESS_KEY when just that key is missing', () => {
    const { error } = validate({}, ['STORAGE_ACCESS_KEY']);
    expect(error).toBeDefined();
    expect(error!.message).toContain('STORAGE_ACCESS_KEY');
    expect(error!.message).not.toContain('STORAGE_SECRET_KEY');
  });

  it('should reject a storage endpoint that is not a URI', () => {
    const { error } = validate({ STORAGE_ENDPOINT: 'storage' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('STORAGE_ENDPOINT');
  });

  it('should accept the required keys alone and apply every default', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({
      STORAGE_REGION: 'us-east-1',
      STORAGE_BUCKET: 'videos',
      STORAGE_CORS_ORIGIN: 'http://localhost:3001',
      REDIS_HOST: 'localhost',
      REDIS_PORT: 6379,
      VIDEO_MAX_SIZE_BYTES: 10000000000,
      VIDEO_PART_SIZE_BYTES: 67108864,
      VIDEO_PART_URL_TTL_SECONDS: 900,
      VIDEO_STREAM_URL_TTL_SECONDS: 3600,
      VIDEO_DOWNLOAD_URL_TTL_SECONDS: 900,
      VIDEO_DRAFT_EXPIRY_HOURS: 24,
      VIDEO_RECONCILE_INTERVAL_SECONDS: 300,
      VIDEO_PROCESSING_ATTEMPTS: 3,
      VIDEO_PROCESSING_BACKOFF_MS: 30000,
      VIDEO_WORKER_CONCURRENCY: 1,
      VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE: 120,
    });
  });

  it('should reject a part size below the S3 minimum of 5242880', () => {
    const { error } = validate({ VIDEO_PART_SIZE_BYTES: '1000' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('VIDEO_PART_SIZE_BYTES');
  });

  it('should accept a part size of exactly 5242880', () => {
    const { error } = validate({ VIDEO_PART_SIZE_BYTES: '5242880' });
    expect(error).toBeUndefined();
  });

  it('should reject a non-numeric video limit', () => {
    const { error } = validate({ VIDEO_MAX_SIZE_BYTES: 'big' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('VIDEO_MAX_SIZE_BYTES');
  });
});
