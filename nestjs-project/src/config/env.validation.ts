import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),
  STORAGE_ENDPOINT: Joi.string().uri().required(),
  STORAGE_PUBLIC_ENDPOINT: Joi.string().uri().required(),
  STORAGE_REGION: Joi.string().default('us-east-1'),
  STORAGE_BUCKET: Joi.string().default('videos'),
  STORAGE_ACCESS_KEY: Joi.string().required(),
  STORAGE_SECRET_KEY: Joi.string().required(),
  STORAGE_CORS_ORIGIN: Joi.string().uri().default('http://localhost:3001'),
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().port().default(6379),
  VIDEO_MAX_SIZE_BYTES: Joi.number().integer().min(1).default(10000000000),
  VIDEO_PART_SIZE_BYTES: Joi.number().integer().min(5242880).default(67108864),
  VIDEO_PART_URL_TTL_SECONDS: Joi.number().integer().min(1).default(900),
  VIDEO_STREAM_URL_TTL_SECONDS: Joi.number().integer().min(1).default(3600),
  VIDEO_DOWNLOAD_URL_TTL_SECONDS: Joi.number().integer().min(1).default(900),
  VIDEO_DRAFT_EXPIRY_HOURS: Joi.number().integer().min(1).default(24),
  VIDEO_RECONCILE_INTERVAL_SECONDS: Joi.number().integer().min(1).default(300),
  VIDEO_PROCESSING_ATTEMPTS: Joi.number().integer().min(1).default(3),
  VIDEO_PROCESSING_BACKOFF_MS: Joi.number().integer().min(0).default(30000),
  VIDEO_WORKER_CONCURRENCY: Joi.number().integer().min(1).default(1),
  VIDEO_PUBLIC_RATE_LIMIT_PER_MINUTE: Joi.number()
    .integer()
    .min(1)
    .default(120),
});
