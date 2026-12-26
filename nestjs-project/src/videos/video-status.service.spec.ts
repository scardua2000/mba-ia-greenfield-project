import { VideoStatus } from './entities/video.entity';
import { isTransitionAllowed } from './video-status.service';

const ALLOWED: Array<[VideoStatus, VideoStatus]> = [
  [VideoStatus.DRAFT, VideoStatus.PROCESSING],
  [VideoStatus.DRAFT, VideoStatus.ERROR],
  [VideoStatus.PROCESSING, VideoStatus.READY],
  [VideoStatus.PROCESSING, VideoStatus.ERROR],
];

const ALL_STATUSES = Object.values(VideoStatus);

describe('isTransitionAllowed', () => {
  it.each(ALLOWED)('should allow %s -> %s', (from, to) => {
    expect(isTransitionAllowed(from, to)).toBe(true);
  });

  const rejected = ALL_STATUSES.flatMap((from) =>
    ALL_STATUSES.map((to): [VideoStatus, VideoStatus] => [from, to]),
  ).filter(([from, to]) => !ALLOWED.some(([f, t]) => f === from && t === to));

  it('should cover every pair of statuses exactly once', () => {
    expect(ALLOWED.length + rejected.length).toBe(
      ALL_STATUSES.length * ALL_STATUSES.length,
    );
  });

  it.each(rejected)('should reject %s -> %s', (from, to) => {
    expect(isTransitionAllowed(from, to)).toBe(false);
  });
});
