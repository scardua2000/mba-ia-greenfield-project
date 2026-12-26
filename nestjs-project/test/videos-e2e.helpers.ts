import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { sendToPresignedUrl } from '../src/test/presigned-http';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  cleanStorageOfVideos,
  createRawS3Client,
  removeJobsOfAllVideos,
} from '../src/test/videos-fixtures';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-queue.service';

const execFileAsync = promisify(execFile);

export interface VideosE2eContext {
  app: INestApplication<App>;
  moduleFixture: TestingModule;
  dataSource: DataSource;
  throttlerStorage: ThrottlerStorageService;
  queue: Queue;
  s3: S3Client;
}

export function bodyOf<T = Record<string, unknown>>(res: { body: unknown }): T {
  return res.body as T;
}

export async function bootVideosApp(): Promise<VideosE2eContext> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  return {
    app,
    moduleFixture,
    dataSource: moduleFixture.get(DataSource),
    throttlerStorage:
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage),
    queue: moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE)),
    s3: createRawS3Client(),
  };
}

export async function closeVideosApp(ctx: VideosE2eContext): Promise<void> {
  await resetVideosState(ctx);
  ctx.s3.destroy();
  await ctx.app.close();
}

/** Removes the jobs, objects and rows left by the previous test. */
export async function resetVideosState(ctx: VideosE2eContext): Promise<void> {
  await removeJobsOfAllVideos(ctx.dataSource, ctx.queue);
  await cleanStorageOfVideos(ctx.dataSource, ctx.s3);
  await cleanAllTables(ctx.dataSource);
  ctx.throttlerStorage.storage.clear();
}

export async function registerConfirmAndLogin(
  ctx: VideosE2eContext,
  email: string,
  password = 'password123',
): Promise<string> {
  const authService = ctx.app.get(AuthService);
  const mailService = (authService as unknown as { mailService: MailService })
    .mailService;
  let confirmationToken = '';
  jest
    .spyOn(mailService, 'sendConfirmationEmail')
    .mockImplementationOnce((_email: string, _name: string, token: string) => {
      confirmationToken = token;
      return Promise.resolve();
    });

  await request(ctx.app.getHttpServer())
    .post('/auth/register')
    .send({ email, password });
  await request(ctx.app.getHttpServer())
    .get('/auth/confirm-email')
    .query({ token: confirmationToken });
  const login = await request(ctx.app.getHttpServer())
    .post('/auth/login')
    .send({ email, password });

  return bodyOf<{ access_token: string }>(login).access_token;
}

export interface StartedUpload {
  publicId: string;
  title: string;
  status: string;
  uploadId: string;
  partSizeBytes: number;
  totalParts: number;
}

export async function startUpload(
  ctx: VideosE2eContext,
  token: string,
  body: { fileName: string; sizeBytes: number; contentType: string },
): Promise<StartedUpload> {
  const response = await request(ctx.app.getHttpServer())
    .post('/videos')
    .set('Authorization', `Bearer ${token}`)
    .send(body)
    .expect(201);
  return bodyOf<StartedUpload>(response);
}

export async function putPartBytes(
  url: string,
  bytes: Buffer,
): Promise<{ status: number; eTag: string | undefined }> {
  const response = await sendToPresignedUrl('PUT', url, { body: bytes });
  return { status: response.status, eTag: response.headers.etag };
}

export const READY_OBJECT_BYTES = Buffer.from(
  Array.from({ length: 2048 }, (_, index) => index % 251),
);

/**
 * Creates a video through POST /videos, aborts its open multipart upload and
 * moves the row to `ready` with a stored object of known bytes.
 */
export async function createReadyVideo(
  ctx: VideosE2eContext,
  token: string,
  fileName = 'a.mp4',
): Promise<StartedUpload> {
  const started = await startUpload(ctx, token, {
    fileName,
    sizeBytes: READY_OBJECT_BYTES.length,
    contentType: 'video/mp4',
  });
  const repository = ctx.dataSource.getRepository(Video);
  const row = await repository.findOneByOrFail({ public_id: started.publicId });
  const storage = ctx.app.get(StorageService);
  await storage.abortMultipartUpload(row.storage_key, started.uploadId);
  await storage.putObject(row.storage_key, READY_OBJECT_BYTES, 'video/mp4');
  await repository.update(
    { id: row.id },
    { status: VideoStatus.READY, upload_id: null },
  );
  return started;
}

export interface GeneratedMp4 {
  bytes: Buffer;
  dispose: () => Promise<void>;
}

export async function generateMp4(): Promise<GeneratedMp4> {
  const directory = await mkdtemp(join(tmpdir(), 'videos-e2e-'));
  const file = join(directory, 'one-second.mp4');
  await execFileAsync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x120:rate=10',
    '-t',
    '1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    file,
  ]);
  return {
    bytes: await readFile(file),
    dispose: () => rm(directory, { recursive: true, force: true }),
  };
}

/**
 * A valid MP4 grown to exactly `totalBytes` with a trailing `free` box, which
 * every demuxer skips. It lets a test upload a multi-part file that FFmpeg
 * still accepts, without generating megabytes of incompressible video.
 */
export async function generatePaddedMp4(
  totalBytes: number,
): Promise<GeneratedMp4> {
  const base = await generateMp4();
  const paddingBytes = totalBytes - base.bytes.length;
  if (paddingBytes < 8) {
    await base.dispose();
    throw new Error(`totalBytes ${totalBytes} is smaller than the base MP4`);
  }
  const header = Buffer.alloc(8);
  header.writeUInt32BE(paddingBytes, 0);
  header.write('free', 4, 'ascii');
  return {
    bytes: Buffer.concat([base.bytes, header, Buffer.alloc(paddingBytes - 8)]),
    dispose: base.dispose,
  };
}

/** Polls GET /videos/:publicId until the status is one of `statuses`. */
export async function waitForVideoStatus(
  ctx: VideosE2eContext,
  token: string,
  publicId: string,
  statuses: string[],
  timeoutMs = 90000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    const response = await request(ctx.app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    last = bodyOf(response);
    if (statuses.includes(last.status as string)) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `Video ${publicId} did not reach ${statuses.join(' or ')} in ${timeoutMs} ms; last status ${String(last.status)}`,
  );
}
