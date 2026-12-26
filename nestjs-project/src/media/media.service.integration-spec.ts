import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { createRawS3Client } from '../test/videos-fixtures';
import { MediaFixtures, createMediaFixtures } from '../test/media-fixtures';
import { UnsupportedMediaError } from './media.errors';
import { MediaModule } from './media.module';
import { MediaService } from './media.service';
import { validateContainer } from './media.validation';
import { ProcessError } from './process.util';

jest.setTimeout(120000);

function readJpegWidth(bytes: Buffer): number {
  expect(bytes[0]).toBe(0xff);
  expect(bytes[1]).toBe(0xd8);
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    const isFrameHeader =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrameHeader) {
      return bytes.readUInt16BE(offset + 7);
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  throw new Error('JPEG frame header not found');
}

describe('MediaService (integration, real ffprobe and ffmpeg)', () => {
  let module: TestingModule;
  let media: MediaService;
  let storage: StorageService;
  let fixtures: MediaFixtures;
  let workDir: string;
  const storedKeys: string[] = [];

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
    workDir = await mkdtemp(join(tmpdir(), 'media-service-'));
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
        MediaModule,
      ],
    }).compile();
    media = module.get(MediaService);
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    const s3 = createRawS3Client();
    for (const key of storedKeys) {
      await s3.send(
        new DeleteObjectCommand({ Bucket: storageConfig().bucket, Key: key }),
      );
    }
    s3.destroy();
    await module.close();
    await rm(workDir, { recursive: true, force: true });
    await fixtures.dispose();
  });

  describe('probe', () => {
    it('should describe a 2 second MP4', async () => {
      const probe = await media.probe(fixtures.mp4Path);

      expect(probe.durationSeconds).toBeCloseTo(2, 0);
      expect(probe.formatName).toBe('mov,mp4,m4a,3gp,3g2,mj2');
      expect(probe.majorBrand).toBe('isom');
      expect(probe.video).toEqual({
        codec: 'h264',
        width: 160,
        height: 120,
        frameRate: '10/1',
      });
      expect(probe.sizeBytes).toBe(fixtures.mp4.length);
      expect(probe.bitRate).toBeGreaterThan(0);
      expect(probe.metadata).toMatchObject({
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        majorBrand: 'isom',
        frameRate: '10/1',
      });
      expect(
        (probe.metadata.audioStreams as { codec: string }[]).map(
          (a) => a.codec,
        ),
      ).toEqual(['aac']);
    });

    it('should report the QuickTime brand of a MOV', async () => {
      const probe = await media.probe(fixtures.movPath);

      expect(probe.majorBrand).toBe('qt  ');
      expect(probe.video?.codec).toBe('h264');
      expect(probe.durationSeconds).toBeCloseTo(2, 0);
    });

    it('should return the same duration and codec through a presigned URL of the real storage', async () => {
      const key = `integration-tests/${randomUUID()}/source.mp4`;
      storedKeys.push(key);
      await storage.putObject(key, fixtures.mp4, 'video/mp4');
      const { url } = await storage.presignGetInternal(key, 300);

      const viaUrl = await media.probe(url);
      const viaPath = await media.probe(fixtures.mp4Path);

      expect(viaUrl.durationSeconds).toBeCloseTo(viaPath.durationSeconds, 5);
      expect(viaUrl.video?.codec).toBe(viaPath.video?.codec);
      expect(viaUrl.video?.width).toBe(viaPath.video?.width);
      expect(viaUrl.majorBrand).toBe('isom');
    });

    it('should read a path that contains spaces and an ampersand', async () => {
      const probe = await media.probe(fixtures.spacedPath);

      expect(probe.video?.codec).toBe('h264');
    });

    it('should report a text file named .mp4 as unsupported_media', async () => {
      const error: unknown = await media
        .probe(fixtures.textAsMp4Path)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnsupportedMediaError);
      expect((error as UnsupportedMediaError).reason).toBe('unsupported_media');
    });

    it('should report a truncated MP4 as unsupported_media', async () => {
      const truncated = join(workDir, 'truncated.mp4');
      await writeFile(truncated, fixtures.mp4.subarray(0, 3000));

      const error: unknown = await media
        .probe(truncated)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnsupportedMediaError);
      expect((error as UnsupportedMediaError).reason).toBe('unsupported_media');
    });

    it('should not call an unreachable source unsupported_media: a missing path is transient', async () => {
      const error: unknown = await media
        .probe(join(fixtures.directory, 'missing.mp4'))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProcessError);
      expect(error).not.toBeInstanceOf(UnsupportedMediaError);
    });

    it('should not call a missing storage object unsupported_media: it is transient', async () => {
      const { url } = await storage.presignGetInternal(
        `integration-tests/${randomUUID()}/never-uploaded.mp4`,
        300,
      );

      const error: unknown = await media.probe(url).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProcessError);
      expect(error).not.toBeInstanceOf(UnsupportedMediaError);
    });

    it('should not call a refused connection unsupported_media: it is transient', async () => {
      const error: unknown = await media
        .probe('http://storage:9999/x.mp4')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProcessError);
      expect(error).not.toBeInstanceOf(UnsupportedMediaError);
    });

    it('should let an audio-only file through the probe with no video stream', async () => {
      const probe = await media.probe(fixtures.audioOnlyPath);

      expect(probe.video).toBeNull();
      expect(() => validateContainer(probe, 'video/mp4')).toThrow(
        expect.objectContaining({ reason: 'no_video_stream' }) as Error,
      );
    });
  });

  describe('validateContainer on real probes', () => {
    it('should accept the MP4 as video/mp4 and the MOV as video/quicktime', async () => {
      validateContainer(await media.probe(fixtures.mp4Path), 'video/mp4');
      validateContainer(await media.probe(fixtures.movPath), 'video/quicktime');
    });

    it('should reject the MOV declared video/mp4 as content_type_mismatch', async () => {
      const probe = await media.probe(fixtures.movPath);

      expect(() => validateContainer(probe, 'video/mp4')).toThrow(
        expect.objectContaining({ reason: 'content_type_mismatch' }) as Error,
      );
    });

    it('should reject the MP4 declared video/quicktime as content_type_mismatch', async () => {
      const probe = await media.probe(fixtures.mp4Path);

      expect(() => validateContainer(probe, 'video/quicktime')).toThrow(
        expect.objectContaining({ reason: 'content_type_mismatch' }) as Error,
      );
    });
  });

  describe('extractThumbnail', () => {
    it('should write a non-empty JPEG for a short clip', async () => {
      const output = join(workDir, 'short.jpg');

      await media.extractThumbnail(fixtures.mp4Path, 2, output);

      const bytes = await readFile(output);
      expect(bytes.length).toBeGreaterThan(0);
      expect(readJpegWidth(bytes)).toBe(160);
    });

    it('should scale a 1920 px wide clip longer than 10 seconds down to 1280 px', async () => {
      const probe = await media.probe(fixtures.longMp4Path);
      expect(probe.durationSeconds).toBeGreaterThan(10);
      expect(probe.video?.width).toBe(1920);
      const output = join(workDir, 'long.jpg');

      await media.extractThumbnail(
        fixtures.longMp4Path,
        probe.durationSeconds,
        output,
      );

      const bytes = await readFile(output);
      expect(bytes.length).toBeGreaterThan(0);
      expect(readJpegWidth(bytes)).toBe(1280);
    });

    it('should read the source from a path with spaces and an ampersand', async () => {
      const output = join(workDir, 'spaced & out.jpg');

      await media.extractThumbnail(fixtures.spacedPath, 2, output);

      expect((await stat(output)).size).toBeGreaterThan(0);
    });

    it('should read the source through a presigned URL', async () => {
      const key = `integration-tests/${randomUUID()}/thumb-source.mp4`;
      storedKeys.push(key);
      await storage.putObject(key, fixtures.mp4, 'video/mp4');
      const { url } = await storage.presignGetInternal(key, 300);
      const output = join(workDir, 'via-url.jpg');

      await media.extractThumbnail(url, 2, output);

      expect(readJpegWidth(await readFile(output))).toBe(160);
    });

    it('should fail when the source cannot be read', async () => {
      const output = join(workDir, 'never.jpg');

      await expect(
        media.extractThumbnail(
          join(fixtures.directory, 'missing.mp4'),
          2,
          output,
        ),
      ).rejects.toThrow();
      await expect(stat(output)).rejects.toThrow();
    });
  });
});
