import {
  QUICKTIME_BRAND,
  ProbeResult,
  thumbnailInstant,
  validateContainer,
} from './media.validation';
import { UnsupportedMediaError } from './media.errors';

const FAMILY = 'mov,mp4,m4a,3gp,3g2,mj2';

function probeOf(overrides: Partial<ProbeResult> = {}): ProbeResult {
  return {
    durationSeconds: 2,
    formatName: FAMILY,
    majorBrand: 'isom',
    sizeBytes: 1000,
    bitRate: 1000,
    video: { codec: 'h264', width: 160, height: 120, frameRate: '10/1' },
    metadata: {},
    ...overrides,
  };
}

function reasonOf(probe: ProbeResult, contentType: string): string | null {
  try {
    validateContainer(probe, contentType);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(UnsupportedMediaError);
    return (error as UnsupportedMediaError).reason;
  }
}

describe('validateContainer', () => {
  it('should accept an MP4 declared video/mp4', () => {
    expect(reasonOf(probeOf(), 'video/mp4')).toBeNull();
  });

  it('should accept a MOV declared video/quicktime', () => {
    expect(
      reasonOf(probeOf({ majorBrand: QUICKTIME_BRAND }), 'video/quicktime'),
    ).toBeNull();
  });

  it('should reject a MOV declared video/mp4 as content_type_mismatch', () => {
    expect(
      reasonOf(probeOf({ majorBrand: QUICKTIME_BRAND }), 'video/mp4'),
    ).toBe('content_type_mismatch');
  });

  it('should reject an MP4 declared video/quicktime as content_type_mismatch', () => {
    expect(reasonOf(probeOf({ majorBrand: 'isom' }), 'video/quicktime')).toBe(
      'content_type_mismatch',
    );
  });

  it('should reject a missing brand declared video/quicktime', () => {
    expect(reasonOf(probeOf({ majorBrand: null }), 'video/quicktime')).toBe(
      'content_type_mismatch',
    );
  });

  it.each(['mp42', 'M4V ', '3gp4'])(
    'should treat the brand "%s" as MP4 while the accepted list is deferred',
    (brand) => {
      expect(reasonOf(probeOf({ majorBrand: brand }), 'video/mp4')).toBeNull();
      expect(reasonOf(probeOf({ majorBrand: brand }), 'video/quicktime')).toBe(
        'content_type_mismatch',
      );
    },
  );

  it.each(['matroska,webm', 'avi', 'mpegts', 'ogg', ''])(
    'should reject the container "%s" as unsupported_media',
    (formatName) => {
      expect(reasonOf(probeOf({ formatName }), 'video/mp4')).toBe(
        'unsupported_media',
      );
    },
  );

  it.each(['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2'])(
    'should accept a container whose family includes "%s"',
    (formatName) => {
      expect(reasonOf(probeOf({ formatName }), 'video/mp4')).toBeNull();
    },
  );

  it('should reject a container without a video stream as no_video_stream', () => {
    expect(reasonOf(probeOf({ video: null }), 'video/mp4')).toBe(
      'no_video_stream',
    );
  });

  it('should report the container problem before the missing stream', () => {
    expect(
      reasonOf(probeOf({ formatName: 'avi', video: null }), 'video/mp4'),
    ).toBe('unsupported_media');
  });

  it('should report the missing stream before the brand mismatch', () => {
    expect(
      reasonOf(
        probeOf({ video: null, majorBrand: QUICKTIME_BRAND }),
        'video/mp4',
      ),
    ).toBe('no_video_stream');
  });
});

describe('thumbnailInstant', () => {
  it.each([
    [60, 6],
    [5, 1],
    [1.2, 0.7],
    [0.5, 0],
    [0, 0],
    [1, 0.5],
    [10, 1],
    [11, 1.1],
  ])(
    'should return the instant for a duration of %d s',
    (duration, expected) => {
      expect(thumbnailInstant(duration)).toBeCloseTo(expected, 10);
    },
  );

  it('should never exceed the end of the video minus half a second', () => {
    for (const duration of [0, 0.1, 0.5, 0.9, 1.4, 3, 100]) {
      expect(thumbnailInstant(duration)).toBeLessThanOrEqual(
        Math.max(duration - 0.5, 0),
      );
      expect(thumbnailInstant(duration)).toBeGreaterThanOrEqual(0);
    }
  });
});
