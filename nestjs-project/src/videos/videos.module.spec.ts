import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { createTestDataSource } from '../test/create-test-data-source';
import { bullRootModule } from '../test/videos-fixtures';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoQueueService } from './video-queue.service';
import { VideoStatusService } from './video-status.service';
import { VideosController } from './videos.controller';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosModule', () => {
  it('should compile and wire the controller and its providers', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        bullRootModule(),
        VideosModule,
      ],
    }).compile();

    expect(module.get(VideosController)).toBeInstanceOf(VideosController);
    expect(module.get(VideosService)).toBeInstanceOf(VideosService);
    expect(module.get(VideoStatusService)).toBeInstanceOf(VideoStatusService);
    expect(module.get(VideoQueueService)).toBeInstanceOf(VideoQueueService);
    await module.close();
  }, 30000);
});
