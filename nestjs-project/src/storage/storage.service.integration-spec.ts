import { randomUUID } from 'node:crypto';
import * as http from 'node:http';
import {
  DeleteObjectCommand,
  ListMultipartUploadsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const PART_TTL_SECONDS = 300;
const FIVE_MIB = 5 * 1024 * 1024;

describe('StorageService (integration, real storage server)', () => {
  const config = storageConfig();
  const internalUrl = new URL(config.endpoint);
  const publicUrl = new URL(config.publicEndpoint);
  const runPrefix = `integration-tests/${randomUUID()}`;
  const createdKeys: string[] = [];
  const openUploads: { key: string; uploadId: string }[] = [];

  let module: TestingModule;
  let storage: StorageService;
  let rawClient: S3Client;

  // The public endpoint (localhost:9000) is not reachable from inside the
  // container, so the request goes to the internal host while keeping the
  // signed Host header.
  function send(
    method: string,
    signedUrl: string,
    headers: Record<string, string> = {},
    body?: Buffer,
    hostHeader?: string,
  ): Promise<HttpResult> {
    const url = new URL(signedUrl);
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: internalUrl.hostname,
          port: Number(internalUrl.port),
          path: url.pathname + url.search,
          method,
          headers: { Host: hostHeader ?? url.host, ...headers },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () =>
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          );
        },
      );
      request.on('error', reject);
      if (body) {
        request.write(body);
      }
      request.end();
    });
  }

  function newKey(name: string): string {
    const key = `${runPrefix}/${name}`;
    createdKeys.push(key);
    return key;
  }

  async function listUploads(key: string): Promise<string[]> {
    const { Uploads } = await rawClient.send(
      new ListMultipartUploadsCommand({
        Bucket: config.bucket,
        Prefix: key,
      }),
    );
    return (Uploads ?? []).map((upload) => upload.UploadId ?? '');
  }

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = module.get(StorageService);
    rawClient = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
    });
  });

  afterAll(async () => {
    for (const { key, uploadId } of openUploads) {
      await storage.abortMultipartUpload(key, uploadId);
    }
    for (const key of createdKeys) {
      await rawClient.send(
        new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
      );
    }
    rawClient.destroy();
    await module.close();
  });

  describe('multipart round trip', () => {
    it('should upload two parts through presigned URLs, list them, complete and report the summed size', async () => {
      const key = newKey('roundtrip/source.mp4');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      openUploads.push({ key, uploadId });
      const bodies = [Buffer.alloc(FIVE_MIB, 97), Buffer.from('tail-bytes')];

      const completed: { partNumber: number; eTag: string }[] = [];
      for (const [index, body] of bodies.entries()) {
        const partNumber = index + 1;
        const { url } = await storage.presignUploadPart(
          key,
          uploadId,
          partNumber,
          PART_TTL_SECONDS,
        );
        const response = await send(
          'PUT',
          url,
          {
            Origin: 'http://localhost:3001',
            'Content-Length': String(body.length),
          },
          body,
        );
        expect(response.status).toBe(200);
        completed.push({
          partNumber,
          eTag: response.headers.etag as string,
        });
      }

      const parts = await storage.listParts(key, uploadId);
      expect(parts).toEqual([
        { partNumber: 1, sizeBytes: FIVE_MIB, eTag: completed[0].eTag },
        { partNumber: 2, sizeBytes: 10, eTag: completed[1].eTag },
      ]);

      await storage.completeMultipartUpload(key, uploadId, completed);
      openUploads.pop();

      expect(await storage.getObjectSize(key)).toBe(FIVE_MIB + 10);
      expect(await listUploads(key)).toHaveLength(0);
    }, 60000);

    it('should complete with parts given out of order', async () => {
      const key = newKey('out-of-order/source.mp4');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      openUploads.push({ key, uploadId });
      const bodies = [Buffer.alloc(FIVE_MIB, 98), Buffer.from('end')];
      const completed: { partNumber: number; eTag: string }[] = [];
      for (const [index, body] of bodies.entries()) {
        const { url } = await storage.presignUploadPart(
          key,
          uploadId,
          index + 1,
          PART_TTL_SECONDS,
        );
        const response = await send(
          'PUT',
          url,
          { 'Content-Length': String(body.length) },
          body,
        );
        completed.push({
          partNumber: index + 1,
          eTag: response.headers.etag as string,
        });
      }

      await storage.completeMultipartUpload(key, uploadId, [
        completed[1],
        completed[0],
      ]);
      openUploads.pop();

      expect(await storage.getObjectSize(key)).toBe(FIVE_MIB + 3);
    }, 60000);
  });

  describe('abortMultipartUpload', () => {
    it('should make the upload disappear from ListMultipartUploads', async () => {
      const key = newKey('abort/source.mp4');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      expect(await listUploads(key)).toEqual([uploadId]);

      await storage.abortMultipartUpload(key, uploadId);

      expect(await listUploads(key)).toHaveLength(0);
    });

    it('should ignore an upload that no longer exists', async () => {
      const key = newKey('abort-twice/source.mp4');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      await storage.abortMultipartUpload(key, uploadId);

      await expect(
        storage.abortMultipartUpload(key, uploadId),
      ).resolves.toBeUndefined();
    });
  });

  describe('presignUploadPart', () => {
    it('should sign with the public host and expire ttlSeconds after the call', async () => {
      const key = newKey('presign-part/source.mp4');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      openUploads.push({ key, uploadId });

      const before = Date.now();
      const { url, expiresAt } = await storage.presignUploadPart(
        key,
        uploadId,
        1,
        PART_TTL_SECONDS,
      );
      const after = Date.now();

      expect(new URL(url).host).toBe(publicUrl.host);
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe(
        String(PART_TTL_SECONDS),
      );
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(
        before + PART_TTL_SECONDS * 1000,
      );
      expect(expiresAt.getTime()).toBeLessThanOrEqual(
        after + PART_TTL_SECONDS * 1000,
      );
    });
  });

  describe('presigned GET', () => {
    const content = Buffer.from('0123456789abcdefghij');
    let objectKey: string;

    beforeAll(async () => {
      objectKey = newKey('get/source.mp4');
      await storage.putObject(objectKey, content, 'video/mp4');
    });

    it('should answer a ranged request with 206 and Content-Range', async () => {
      const { url } = await storage.presignGet(objectKey, PART_TTL_SECONDS);

      const response = await send('GET', url, { Range: 'bytes=0-9' });

      expect(new URL(url).host).toBe(publicUrl.host);
      expect(response.status).toBe(206);
      expect(response.headers['content-range']).toBe(
        `bytes 0-9/${content.length}`,
      );
      expect(response.body.toString()).toBe('0123456789');
    });

    it('should return an attachment Content-Disposition for downloadFileName', async () => {
      const { url } = await storage.presignGet(objectKey, PART_TTL_SECONDS, {
        downloadFileName: 'holiday.mp4',
      });

      const response = await send('GET', url, { Range: 'bytes=0-1' });

      expect(response.headers['content-disposition']).toBe(
        'attachment; filename="holiday.mp4"',
      );
      expect(response.headers['content-type']).toBe('video/mp4');
    });

    it('should use video/quicktime for a .mov download', async () => {
      const { url } = await storage.presignGet(objectKey, PART_TTL_SECONDS, {
        downloadFileName: 'clip.MOV',
      });

      const response = await send('GET', url, { Range: 'bytes=0-1' });

      expect(response.headers['content-type']).toBe('video/quicktime');
    });

    it('should not let a quote, backslash or line break escape the file name', async () => {
      const { url } = await storage.presignGet(objectKey, PART_TTL_SECONDS, {
        downloadFileName: 'ev"il\\\r\nSet-Cookie: x=1.mp4',
      });

      const response = await send('GET', url, { Range: 'bytes=0-1' });

      expect(response.status).toBe(206);
      expect(response.headers['content-disposition']).toBe(
        'attachment; filename="evilSet-Cookie: x=1.mp4"',
      );
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('should reject the same URL sent with a different Host', async () => {
      const { url } = await storage.presignGet(objectKey, PART_TTL_SECONDS);

      const response = await send(
        'GET',
        url,
        { Range: 'bytes=0-1' },
        undefined,
        internalUrl.host,
      );

      expect(response.status).toBe(403);
    });

    it('should sign presignGetInternal with the internal host and be reachable from here', async () => {
      const { url, expiresAt } = await storage.presignGetInternal(
        objectKey,
        PART_TTL_SECONDS,
      );

      const response = await fetch(url);

      expect(new URL(url).host).toBe(internalUrl.host);
      expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
    });
  });

  describe('getObjectSize and putObject', () => {
    it('should return null for a key that does not exist', async () => {
      expect(
        await storage.getObjectSize(`${runPrefix}/missing.mp4`),
      ).toBeNull();
    });

    it('should store an object that getObjectSize then finds', async () => {
      const key = newKey('thumb/thumb.jpg');
      const thumbnail = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

      await storage.putObject(key, thumbnail, 'image/jpeg');

      expect(await storage.getObjectSize(key)).toBe(thumbnail.length);
    });
  });
});
