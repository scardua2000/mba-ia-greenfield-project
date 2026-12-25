import { sourceKey, thumbnailKey } from './storage-keys.util';

describe('storage keys', () => {
  describe('sourceKey', () => {
    it('should use the mp4 extension for video/mp4', () => {
      expect(sourceKey('abc', 'video/mp4')).toBe('videos/abc/source.mp4');
    });

    it('should use the mov extension for video/quicktime', () => {
      expect(sourceKey('abc', 'video/quicktime')).toBe('videos/abc/source.mov');
    });

    it('should reject a content type that is not a supported video format', () => {
      expect(() => sourceKey('abc', 'video/avi')).toThrow(
        'Unsupported video content type: video/avi',
      );
    });
  });

  describe('thumbnailKey', () => {
    it('should build the thumbnail key next to the source', () => {
      expect(thumbnailKey('abc')).toBe('videos/abc/thumb.jpg');
    });
  });
});
