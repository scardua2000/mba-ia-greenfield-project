import { randomUUID } from 'node:crypto';
import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { BullModule } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';

export function bullRootModule() {
  return BullModule.forRootAsync({
    inject: [queueConfig.KEY],
    useFactory: (queue: ConfigType<typeof queueConfig>) => ({
      connection: { host: queue.host, port: queue.port },
    }),
  });
}

export async function createUserWithChannel(
  dataSource: DataSource,
  label = 'owner',
): Promise<{ user: User; channel: Channel }> {
  const suffix = randomUUID().slice(0, 8);
  const userRepository = dataSource.getRepository(User);
  const channelRepository = dataSource.getRepository(Channel);

  const user = await userRepository.save(
    userRepository.create({
      email: `${label}-${suffix}@example.com`,
      password: 'hashed',
      is_confirmed: true,
    }),
  );
  const channel = await channelRepository.save(
    channelRepository.create({
      name: label,
      nickname: `${label}-${suffix}`,
      user_id: user.id,
    }),
  );
  return { user, channel };
}

let publicIdCounter = 0;

export function nextPublicId(): string {
  publicIdCounter += 1;
  return `t${String(publicIdCounter).padStart(10, '0')}`;
}

export async function createVideoRow(
  dataSource: DataSource,
  channelId: string,
  overrides: Partial<Video> = {},
): Promise<Video> {
  const repository = dataSource.getRepository(Video);
  const publicId = overrides.public_id ?? nextPublicId();
  return repository.save(
    repository.create({
      public_id: publicId,
      channel_id: channelId,
      title: 'fixture',
      status: VideoStatus.DRAFT,
      original_filename: 'fixture.mp4',
      declared_size_bytes: 1000,
      content_type: 'video/mp4',
      storage_key: `videos/${publicId}/source.mp4`,
      ...overrides,
    }),
  );
}

export async function removeJobsOfAllVideos(
  dataSource: DataSource,
  queue: Queue,
): Promise<void> {
  const rows = await dataSource.query<{ id: string }[]>(
    'SELECT id FROM "videos"',
  );
  for (const { id } of rows) {
    const job = await queue.getJob(id);
    if (job) {
      await job.remove().catch(() => undefined);
    }
  }
}

export function createRawS3Client(): S3Client {
  const settings = storageConfig();
  return new S3Client({
    region: settings.region,
    endpoint: settings.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: settings.accessKey,
      secretAccessKey: settings.secretKey,
    },
  });
}

/** Aborts open multipart uploads and deletes the objects of every video row. */
export async function cleanStorageOfVideos(
  dataSource: DataSource,
  s3: S3Client,
): Promise<void> {
  const { bucket } = storageConfig();
  const rows = await dataSource.query<
    { storage_key: string; upload_id: string | null }[]
  >('SELECT storage_key, upload_id FROM "videos"');
  for (const { storage_key, upload_id } of rows) {
    if (upload_id) {
      await s3
        .send(
          new AbortMultipartUploadCommand({
            Bucket: bucket,
            Key: storage_key,
            UploadId: upload_id,
          }),
        )
        .catch(() => undefined);
    }
    await s3.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: storage_key }),
    );
  }
}
