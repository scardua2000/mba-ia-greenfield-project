import videosConfig from '../config/videos.config';

/**
 * Per-route override of the global `default` throttler for the public video
 * routes. The limit is a function so the environment is read on each request.
 */
export const PUBLIC_VIDEO_THROTTLE = {
  default: {
    limit: () => videosConfig().publicRateLimitPerMinute,
    ttl: 60000,
  },
};
