import { StorageService } from './storage.service';

const config = {
  endpoint: 'http://storage:9000',
  publicEndpoint: 'http://localhost:9000',
  region: 'us-east-1',
  bucket: 'videos',
  accessKey: 'access',
  secretKey: 'secret',
};

type SendMock = jest.Mock<Promise<unknown>, [{ input: unknown }]>;

function buildService(): { service: StorageService; send: SendMock } {
  const service = new StorageService(config);
  const send = jest.fn() as SendMock;
  (
    service as unknown as { internalClient: { send: SendMock } }
  ).internalClient = { send };
  return { service, send };
}

describe('StorageService (unit)', () => {
  describe('listParts', () => {
    it('should follow IsTruncated and NextPartNumberMarker until every part is read', async () => {
      const { service, send } = buildService();
      send
        .mockResolvedValueOnce({
          Parts: [{ PartNumber: 1, Size: 5, ETag: '"a"' }],
          IsTruncated: true,
          NextPartNumberMarker: '1',
        })
        .mockResolvedValueOnce({
          Parts: [{ PartNumber: 2, Size: 3, ETag: '"b"' }],
          IsTruncated: false,
        });

      const parts = await service.listParts('k', 'u');

      expect(parts).toEqual([
        { partNumber: 1, sizeBytes: 5, eTag: '"a"' },
        { partNumber: 2, sizeBytes: 3, eTag: '"b"' },
      ]);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[0][0].input).toMatchObject({
        Bucket: 'videos',
        Key: 'k',
        UploadId: 'u',
        PartNumberMarker: undefined,
      });
      expect(send.mock.calls[1][0].input).toMatchObject({
        PartNumberMarker: '1',
      });
    });

    it('should return an empty list when no part was uploaded', async () => {
      const { service, send } = buildService();
      send.mockResolvedValueOnce({ IsTruncated: false });

      expect(await service.listParts('k', 'u')).toEqual([]);
    });
  });

  describe('createMultipartUpload', () => {
    it('should return the UploadId', async () => {
      const { service, send } = buildService();
      send.mockResolvedValueOnce({ UploadId: 'upload-1' });

      expect(await service.createMultipartUpload('k', 'video/mp4')).toBe(
        'upload-1',
      );
      expect(send.mock.calls[0][0].input).toMatchObject({
        Bucket: 'videos',
        Key: 'k',
        ContentType: 'video/mp4',
      });
    });

    it('should fail when the server returns no UploadId', async () => {
      const { service, send } = buildService();
      send.mockResolvedValueOnce({});

      await expect(
        service.createMultipartUpload('k', 'video/mp4'),
      ).rejects.toThrow('UploadId');
    });
  });

  describe('completeMultipartUpload', () => {
    it('should send the parts in ascending part-number order', async () => {
      const { service, send } = buildService();
      send.mockResolvedValueOnce({});

      await service.completeMultipartUpload('k', 'u', [
        { partNumber: 2, eTag: '"b"' },
        { partNumber: 1, eTag: '"a"' },
      ]);

      expect(send.mock.calls[0][0].input).toMatchObject({
        MultipartUpload: {
          Parts: [
            { PartNumber: 1, ETag: '"a"' },
            { PartNumber: 2, ETag: '"b"' },
          ],
        },
      });
    });
  });

  describe('abortMultipartUpload', () => {
    it('should swallow NoSuchUpload', async () => {
      const { service, send } = buildService();
      send.mockRejectedValueOnce(
        Object.assign(new Error('gone'), { name: 'NoSuchUpload' }),
      );

      await expect(service.abortMultipartUpload('k', 'u')).resolves.toBe(
        undefined,
      );
    });

    it('should rethrow any other error', async () => {
      const { service, send } = buildService();
      send.mockRejectedValueOnce(
        Object.assign(new Error('denied'), { name: 'AccessDenied' }),
      );

      await expect(service.abortMultipartUpload('k', 'u')).rejects.toThrow(
        'denied',
      );
    });
  });

  describe('getObjectSize', () => {
    it('should return the content length', async () => {
      const { service, send } = buildService();
      send.mockResolvedValueOnce({ ContentLength: 42 });

      expect(await service.getObjectSize('k')).toBe(42);
    });

    it('should return null when the object does not exist', async () => {
      const { service, send } = buildService();
      send.mockRejectedValueOnce(
        Object.assign(new Error('nf'), {
          name: 'NotFound',
          $metadata: { httpStatusCode: 404 },
        }),
      );

      expect(await service.getObjectSize('k')).toBeNull();
    });

    it('should rethrow errors that are not a missing object', async () => {
      const { service, send } = buildService();
      send.mockRejectedValueOnce(
        Object.assign(new Error('boom'), {
          name: 'InternalError',
          $metadata: { httpStatusCode: 500 },
        }),
      );

      await expect(service.getObjectSize('k')).rejects.toThrow('boom');
    });
  });

  describe('presignGet file name handling', () => {
    it('should fall back to a default name when nothing is left after cleaning', async () => {
      const { service } = buildService();

      const { url } = await service.presignGet('k', 60, {
        downloadFileName: '"\\\r\n',
      });

      expect(
        new URL(url).searchParams.get('response-content-disposition'),
      ).toBe('attachment; filename="video"');
    });

    it('should not set response headers when no download name is given', async () => {
      const { service } = buildService();

      const { url } = await service.presignGet('k', 60);

      expect(
        new URL(url).searchParams.has('response-content-disposition'),
      ).toBe(false);
    });
  });
});
