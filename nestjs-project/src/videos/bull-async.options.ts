import type { SharedBullAsyncConfiguration } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';

/** One definition of the Redis connection, shared by the API and the worker. */
export const bullAsyncOptions: SharedBullAsyncConfiguration = {
  inject: [queueConfig.KEY],
  useFactory: (queue: ConfigType<typeof queueConfig>) => ({
    connection: { host: queue.host, port: queue.port },
  }),
};
