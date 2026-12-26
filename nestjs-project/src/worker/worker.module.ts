import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { configModuleOptions } from '../config/config-module.options';
import { typeOrmAsyncOptions } from '../database/typeorm-async.options';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { bullAsyncOptions } from '../videos/bull-async.options';
import { Video } from '../videos/entities/video.entity';
import { VideosModule } from '../videos/videos.module';
import { ReconciliationService } from './reconciliation.service';
import { VideoProcessor } from './video.processor';

@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmModule.forRootAsync(typeOrmAsyncOptions),
    TypeOrmModule.forFeature([User, Video]),
    BullModule.forRootAsync(bullAsyncOptions),
    StorageModule,
    MediaModule,
    VideosModule,
  ],
  providers: [VideoProcessor, ReconciliationService],
})
export class WorkerModule {}
