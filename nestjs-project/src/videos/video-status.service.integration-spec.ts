import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { createUserWithChannel, createVideoRow } from '../test/videos-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoStatusService } from './video-status.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoStatusService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoStatusService;
  let channelId: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
      ],
      providers: [VideoStatusService],
    }).compile();
    dataSource = module.get(DataSource);
    service = module.get(VideoStatusService);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    ({
      channel: { id: channelId },
    } = await createUserWithChannel(dataSource));
  });

  async function statusOf(id: string): Promise<Video> {
    return dataSource.getRepository(Video).findOneByOrFail({ id });
  }

  describe('startProcessing', () => {
    it('should move a draft to processing', async () => {
      const video = await createVideoRow(dataSource, channelId);

      await expect(service.startProcessing(video.id)).resolves.toBe(true);

      expect((await statusOf(video.id)).status).toBe(VideoStatus.PROCESSING);
    });

    it('should succeed only once for the same video', async () => {
      const video = await createVideoRow(dataSource, channelId);

      const first = await service.startProcessing(video.id);
      const second = await service.startProcessing(video.id);

      expect([first, second]).toEqual([true, false]);
    });

    it('should leave exactly one winner among concurrent calls', async () => {
      const video = await createVideoRow(dataSource, channelId);

      const results = await Promise.all(
        Array.from({ length: 10 }, () => service.startProcessing(video.id)),
      );

      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should not touch a video that is %s',
      async (current) => {
        const video = await createVideoRow(dataSource, channelId, {
          status: current,
        });

        await expect(service.startProcessing(video.id)).resolves.toBe(false);

        expect((await statusOf(video.id)).status).toBe(current);
      },
    );

    it('should return false for an unknown video', async () => {
      await expect(
        service.startProcessing('00000000-0000-4000-8000-000000000000'),
      ).resolves.toBe(false);
    });
  });

  describe('markReady', () => {
    const result = {
      duration_seconds: 12.5,
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      metadata: { format: { name: 'mov,mp4,m4a,3gp,3g2,mj2' } },
      thumbnail_key: 'videos/x/thumb.jpg',
    };

    it('should move processing to ready and store the probe result', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });

      await expect(service.markReady(video.id, result)).resolves.toBe(true);

      const stored = await statusOf(video.id);
      expect(stored.status).toBe(VideoStatus.READY);
      expect(stored.duration_seconds).toBe(12.5);
      expect(stored.width).toBe(1920);
      expect(stored.height).toBe(1080);
      expect(stored.video_codec).toBe('h264');
      expect(stored.thumbnail_key).toBe('videos/x/thumb.jpg');
      expect(stored.metadata).toEqual(result.metadata);
    });

    it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.ERROR])(
      'should not act on a video that is %s',
      async (current) => {
        const video = await createVideoRow(dataSource, channelId, {
          status: current,
        });

        await expect(service.markReady(video.id, result)).resolves.toBe(false);

        const stored = await statusOf(video.id);
        expect(stored.status).toBe(current);
        expect(stored.thumbnail_key).toBeNull();
      },
    );
  });

  describe('markError', () => {
    it('should move processing to error with the reason', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });

      await expect(
        service.markError(video.id, 'unsupported_media', [
          VideoStatus.PROCESSING,
        ]),
      ).resolves.toBe(true);

      const stored = await statusOf(video.id);
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_reason).toBe('unsupported_media');
    });

    it('should move a draft to error when draft is an allowed origin', async () => {
      const video = await createVideoRow(dataSource, channelId);

      await expect(
        service.markError(video.id, 'upload_expired', [VideoStatus.DRAFT]),
      ).resolves.toBe(true);

      expect((await statusOf(video.id)).failure_reason).toBe('upload_expired');
    });

    it('should not act when the video is outside the allowed origins', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.READY,
      });

      await expect(
        service.markError(video.id, 'processing_failed', [
          VideoStatus.PROCESSING,
        ]),
      ).resolves.toBe(false);

      const stored = await statusOf(video.id);
      expect(stored.status).toBe(VideoStatus.READY);
      expect(stored.failure_reason).toBeNull();
    });

    it('should keep the first reason when called twice', async () => {
      const video = await createVideoRow(dataSource, channelId, {
        status: VideoStatus.PROCESSING,
      });

      await service.markError(video.id, 'first', [VideoStatus.PROCESSING]);
      const second = await service.markError(video.id, 'second', [
        VideoStatus.PROCESSING,
      ]);

      expect(second).toBe(false);
      expect((await statusOf(video.id)).failure_reason).toBe('first');
    });

    it.each<[string, VideoStatus[]]>([
      ['ready', [VideoStatus.READY]],
      ['error', [VideoStatus.ERROR]],
      ['an empty list', []],
    ])('should refuse a transition to error from %s', async (_name, from) => {
      const video = await createVideoRow(dataSource, channelId);

      await expect(service.markError(video.id, 'x', from)).rejects.toThrow(
        'not allowed',
      );
    });
  });
});
