import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const INVALID_ENUM_VALUE = '22P02';

function driverErrorCode(error: unknown): string | undefined {
  if (error instanceof QueryFailedError) {
    return (error.driverError as { code?: string }).code;
  }
  return undefined;
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_owner_${n}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Channel ${n}`,
        nickname: `video-owner-${n}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(
    channelId: string,
    overrides: Partial<Video> = {},
  ): Partial<Video> {
    return {
      public_id: 'abcDEF12345',
      channel_id: channelId,
      title: 'holiday',
      original_filename: 'holiday.mp4',
      declared_size_bytes: 1000,
      content_type: 'video/mp4',
      storage_key: 'videos/abcDEF12345/source.mp4',
      ...overrides,
    };
  }

  it('should persist a video with status draft and null optional columns', async () => {
    const channel = await createChannel();

    const saved = await videoRepository.save(
      videoRepository.create(buildVideo(channel.id)),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.id).toBeDefined();
    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.created_at).toBeInstanceOf(Date);
    expect(found.updated_at).toBeInstanceOf(Date);
    expect(found.upload_id).toBeNull();
    expect(found.failure_reason).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.duration_seconds).toBeNull();
    expect(found.width).toBeNull();
    expect(found.height).toBeNull();
    expect(found.video_codec).toBeNull();
    expect(found.metadata).toBeNull();
  });

  it('should reject two videos with the same public_id', async () => {
    const channel = await createChannel();
    await videoRepository.save(videoRepository.create(buildVideo(channel.id)));

    const duplicate = videoRepository.create(buildVideo(channel.id));

    const error = await errorOf(videoRepository.save(duplicate));
    expect(driverErrorCode(error)).toBe(UNIQUE_VIOLATION);
  });

  it('should reject a status outside the enum', async () => {
    const channel = await createChannel();
    const video = videoRepository.create(
      buildVideo(channel.id, { status: 'published' as VideoStatus }),
    );

    const error = await errorOf(videoRepository.save(video));
    expect(driverErrorCode(error)).toBe(INVALID_ENUM_VALUE);
  });

  it.each([
    VideoStatus.DRAFT,
    VideoStatus.PROCESSING,
    VideoStatus.READY,
    VideoStatus.ERROR,
  ])('should accept the status %s', async (status) => {
    const channel = await createChannel();

    const saved = await videoRepository.save(
      videoRepository.create(buildVideo(channel.id, { status })),
    );

    expect(saved.status).toBe(status);
  });

  it('should reject a video whose channel_id does not exist', async () => {
    const video = videoRepository.create(
      buildVideo('00000000-0000-4000-8000-000000000000'),
    );

    const error = await errorOf(videoRepository.save(video));
    expect(driverErrorCode(error)).toBe(FOREIGN_KEY_VIOLATION);
  });

  it('should read declared_size_bytes of 10000000000 back as a number', async () => {
    const channel = await createChannel();
    const saved = await videoRepository.save(
      videoRepository.create(
        buildVideo(channel.id, { declared_size_bytes: 10000000000 }),
      ),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.declared_size_bytes).toBe(10000000000);
    expect(typeof found.declared_size_bytes).toBe('number');
  });

  it('should round-trip the worker columns including jsonb metadata', async () => {
    const channel = await createChannel();
    const metadata = { format: { name: 'mov,mp4', bit_rate: 1234 } };
    const saved = await videoRepository.save(
      videoRepository.create(
        buildVideo(channel.id, {
          duration_seconds: 12.345,
          width: 1920,
          height: 1080,
          video_codec: 'h264',
          thumbnail_key: 'videos/abcDEF12345/thumb.jpg',
          failure_reason: 'upload_expired',
          upload_id: 'upload-1',
          metadata,
        }),
      ),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.duration_seconds).toBe(12.345);
    expect(found.width).toBe(1920);
    expect(found.height).toBe(1080);
    expect(found.video_codec).toBe('h264');
    expect(found.thumbnail_key).toBe('videos/abcDEF12345/thumb.jpg');
    expect(found.failure_reason).toBe('upload_expired');
    expect(found.upload_id).toBe('upload-1');
    expect(found.metadata).toEqual(metadata);
  });

  it('should load the owning channel and the inverse videos of a channel', async () => {
    const channel = await createChannel();
    await videoRepository.save(videoRepository.create(buildVideo(channel.id)));

    const video = await videoRepository.findOneOrFail({
      where: { public_id: 'abcDEF12345' },
      relations: ['channel'],
    });
    const loadedChannel = await channelRepository.findOneOrFail({
      where: { id: channel.id },
      relations: ['videos'],
    });

    expect(video.channel.id).toBe(channel.id);
    expect(loadedChannel.videos.map((v) => v.public_id)).toEqual([
      'abcDEF12345',
    ]);
  });

  it('should keep cleanAllTables working once a video exists', async () => {
    const channel = await createChannel();
    await videoRepository.save(videoRepository.create(buildVideo(channel.id)));

    await expect(cleanAllTables(dataSource)).resolves.toBeUndefined();

    expect(await videoRepository.count()).toBe(0);
    expect(await channelRepository.count()).toBe(0);
  });
});
