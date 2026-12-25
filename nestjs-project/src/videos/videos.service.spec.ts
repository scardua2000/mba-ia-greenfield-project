import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  InvalidUploadPartsException,
  UnsupportedVideoFormatException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoTooLargeException,
  VideoUploadNotActiveException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoQueueService } from './video-queue.service';
import { VideoStatusService } from './video-status.service';
import { VideosService } from './videos.service';

jest.mock('./public-id.util');

const USER_ID = 'user-1';
const CHANNEL_ID = 'channel-1';

function uniqueViolation(column = 'public_id'): QueryFailedError {
  return new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('duplicate key'), {
      code: '23505',
      detail: `Key (${column})=(x) already exists.`,
    }),
  );
}

function withId(entity: Partial<Video>): Partial<Video> {
  return { id: 'video-uuid', ...entity };
}

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: 'video-uuid',
    public_id: 'abcDEF12345',
    channel_id: CHANNEL_ID,
    title: 'a',
    status: VideoStatus.DRAFT,
    failure_reason: null,
    original_filename: 'a.mp4',
    declared_size_bytes: 1000,
    content_type: 'video/mp4',
    upload_id: 'upload-1',
    storage_key: 'videos/abcDEF12345/source.mp4',
    thumbnail_key: null,
    duration_seconds: null,
    width: null,
    height: null,
    video_codec: null,
    metadata: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as Video;
}

describe('VideosService', () => {
  let service: VideosService;
  const repository = {
    findOne: jest.fn(),
    create: jest.fn((entity: Partial<Video>) => entity),
    save: jest.fn((entity: Partial<Video>) => Promise.resolve(withId(entity))),
    update: jest.fn(),
  };
  const channels = { findByUserId: jest.fn() };
  const storage = {
    createMultipartUpload: jest.fn(),
    listParts: jest.fn(),
    presignUploadPart: jest.fn(),
    completeMultipartUpload: jest.fn(),
    getObjectSize: jest.fn(),
  };
  const status = { startProcessing: jest.fn(), markError: jest.fn() };
  const queue = { enqueue: jest.fn() };
  const generatePublicIdMock = jest.mocked(generatePublicId);

  beforeEach(async () => {
    jest.resetAllMocks();
    repository.create.mockImplementation((entity: Partial<Video>) => entity);
    repository.save.mockImplementation((entity: Partial<Video>) =>
      Promise.resolve(withId(entity)),
    );
    channels.findByUserId.mockResolvedValue({ id: CHANNEL_ID });
    generatePublicIdMock.mockReturnValue('abcDEF12345');

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: VideoStatusService, useValue: status },
        { provide: VideoQueueService, useValue: queue },
        { provide: videosConfig.KEY, useValue: videosConfig() },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('resolveChannel', () => {
    it('should return the channel of the user', async () => {
      await expect(service.resolveChannel(USER_ID)).resolves.toEqual({
        id: CHANNEL_ID,
      });
    });

    it('should throw CHANNEL_NOT_FOUND for a user with no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(service.resolveChannel(USER_ID)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
    });
  });

  describe('getOwnedVideoOrFail', () => {
    it('should look the video up by public id and by the owning user', async () => {
      const video = buildVideo();
      repository.findOne.mockResolvedValue(video);

      await expect(
        service.getOwnedVideoOrFail('abcDEF12345', USER_ID),
      ).resolves.toBe(video);
      expect(repository.findOne).toHaveBeenCalledWith({
        where: { public_id: 'abcDEF12345', channel: { user_id: USER_ID } },
      });
    });

    it('should throw VIDEO_NOT_FOUND when no row matches', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getOwnedVideoOrFail('abcDEF12345', USER_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('createDraft', () => {
    const input = {
      fileName: 'holiday.2026.mp4',
      sizeBytes: 1000,
      contentType: 'video/mp4',
    };

    it('should store a draft with title, key and declared size', async () => {
      const video = await service.createDraft(USER_ID, input);

      expect(video).toMatchObject({
        public_id: 'abcDEF12345',
        channel_id: CHANNEL_ID,
        title: 'holiday.2026',
        status: VideoStatus.DRAFT,
        original_filename: 'holiday.2026.mp4',
        declared_size_bytes: 1000,
        content_type: 'video/mp4',
        storage_key: 'videos/abcDEF12345/source.mp4',
      });
    });

    it('should use the content type, not the file name, to pick the extension', async () => {
      const video = await service.createDraft(USER_ID, {
        ...input,
        fileName: 'clip.mp4',
        contentType: 'video/quicktime',
      });

      expect(video.storage_key).toBe('videos/abcDEF12345/source.mov');
    });

    it('should cut a title longer than 255 characters', async () => {
      const video = await service.createDraft(USER_ID, {
        ...input,
        fileName: `${'a'.repeat(255)}.mp4`,
      });

      expect(video.title).toHaveLength(255);
    });

    it('should keep the whole name as the title when it has no extension', async () => {
      const video = await service.createDraft(USER_ID, {
        ...input,
        fileName: 'no-extension',
      });

      expect(video.title).toBe('no-extension');
    });

    it('should reject a size above the maximum without inserting', async () => {
      await expect(
        service.createDraft(USER_ID, { ...input, sizeBytes: 10000000001 }),
      ).rejects.toBeInstanceOf(VideoTooLargeException);
      expect(repository.save).not.toHaveBeenCalled();
    });

    it('should accept exactly the maximum size', async () => {
      await expect(
        service.createDraft(USER_ID, { ...input, sizeBytes: 10000000000 }),
      ).resolves.toBeDefined();
    });

    it('should reject a content type other than mp4 and quicktime without inserting', async () => {
      await expect(
        service.createDraft(USER_ID, { ...input, contentType: 'video/avi' }),
      ).rejects.toBeInstanceOf(UnsupportedVideoFormatException);
      expect(repository.save).not.toHaveBeenCalled();
    });

    it('should fail with CHANNEL_NOT_FOUND when the user has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(service.createDraft(USER_ID, input)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
    });

    it('should retry with a new public id when the first one collides', async () => {
      generatePublicIdMock
        .mockReturnValueOnce('firstFIRST1')
        .mockReturnValueOnce('secondSECON');
      repository.save
        .mockRejectedValueOnce(uniqueViolation())
        .mockImplementationOnce((entity: Partial<Video>) =>
          Promise.resolve(withId(entity)),
        );

      const video = await service.createDraft(USER_ID, input);

      expect(video.public_id).toBe('secondSECON');
      expect(video.storage_key).toBe('videos/secondSECON/source.mp4');
      expect(repository.save).toHaveBeenCalledTimes(2);
    });

    it('should throw a plain Error after five collisions', async () => {
      repository.save.mockRejectedValue(uniqueViolation());

      const error: unknown = await service
        .createDraft(USER_ID, input)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).constructor).toBe(Error);
      expect(repository.save).toHaveBeenCalledTimes(5);
    });

    it('should not retry a unique violation on another column', async () => {
      repository.save.mockRejectedValue(uniqueViolation('storage_key'));

      await expect(service.createDraft(USER_ID, input)).rejects.toBeInstanceOf(
        QueryFailedError,
      );
      expect(repository.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('startUpload', () => {
    it('should open the multipart upload, store its id and return the handshake', async () => {
      storage.createMultipartUpload.mockResolvedValue('upload-77');

      const result = await service.startUpload(USER_ID, {
        fileName: 'a.mp4',
        sizeBytes: 10000000000,
        contentType: 'video/mp4',
      });

      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        'videos/abcDEF12345/source.mp4',
        'video/mp4',
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-uuid' },
        { upload_id: 'upload-77' },
      );
      expect(result).toEqual({
        publicId: 'abcDEF12345',
        title: 'a',
        status: VideoStatus.DRAFT,
        uploadId: 'upload-77',
        partSizeBytes: 67108864,
        totalParts: 150,
      });
    });

    it('should leave the draft without upload_id when storage fails', async () => {
      storage.createMultipartUpload.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(
        service.startUpload(USER_ID, {
          fileName: 'a.mp4',
          sizeBytes: 1000,
          contentType: 'video/mp4',
        }),
      ).rejects.toThrow('storage down');
      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  describe('getUploadState', () => {
    it('should return the stored parts of an open upload', async () => {
      repository.findOne.mockResolvedValue(buildVideo());
      storage.listParts.mockResolvedValue([
        { partNumber: 1, sizeBytes: 100, eTag: '"a"' },
      ]);

      await expect(
        service.getUploadState('abcDEF12345', USER_ID),
      ).resolves.toEqual({
        publicId: 'abcDEF12345',
        uploadId: 'upload-1',
        partSizeBytes: 67108864,
        totalParts: 1,
        parts: [{ partNumber: 1, sizeBytes: 100, eTag: '"a"' }],
      });
      expect(storage.listParts).toHaveBeenCalledWith(
        'videos/abcDEF12345/source.mp4',
        'upload-1',
      );
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should throw VIDEO_UPLOAD_NOT_ACTIVE for a %s video without calling storage',
      async (videoStatus) => {
        repository.findOne.mockResolvedValue(
          buildVideo({ status: videoStatus }),
        );

        await expect(
          service.getUploadState('abcDEF12345', USER_ID),
        ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
        expect(storage.listParts).not.toHaveBeenCalled();
      },
    );

    it('should throw VIDEO_UPLOAD_NOT_ACTIVE for a draft that has no upload id', async () => {
      repository.findOne.mockResolvedValue(buildVideo({ upload_id: null }));

      await expect(
        service.getUploadState('abcDEF12345', USER_ID),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
    });

    it('should answer 409 when the upload vanished between the read and the listing', async () => {
      repository.findOne.mockResolvedValue(buildVideo());
      storage.listParts.mockRejectedValue(
        Object.assign(new Error('gone'), { name: 'NoSuchUpload' }),
      );

      await expect(
        service.getUploadState('abcDEF12345', USER_ID),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
    });

    it('should propagate any other storage error', async () => {
      repository.findOne.mockResolvedValue(buildVideo());
      storage.listParts.mockRejectedValue(new Error('storage down'));

      await expect(
        service.getUploadState('abcDEF12345', USER_ID),
      ).rejects.toThrow('storage down');
    });
  });

  describe('getPartUrl', () => {
    beforeEach(() => {
      storage.presignUploadPart.mockResolvedValue({
        url: 'http://localhost:9000/signed',
        expiresAt: new Date('2026-12-25T12:00:00.000Z'),
      });
    });

    it('should presign the part with the configured TTL', async () => {
      repository.findOne.mockResolvedValue(buildVideo());

      await expect(
        service.getPartUrl('abcDEF12345', USER_ID, 1),
      ).resolves.toEqual({
        partNumber: 1,
        url: 'http://localhost:9000/signed',
        expiresAt: '2026-12-25T12:00:00.000Z',
      });
      expect(storage.presignUploadPart).toHaveBeenCalledWith(
        'videos/abcDEF12345/source.mp4',
        'upload-1',
        1,
        900,
      );
    });

    it.each([0, -1, 2])(
      'should reject part number %d when the video has one part',
      async (partNumber) => {
        repository.findOne.mockResolvedValue(buildVideo());

        await expect(
          service.getPartUrl('abcDEF12345', USER_ID, partNumber),
        ).rejects.toBeInstanceOf(InvalidPartNumberException);
        expect(storage.presignUploadPart).not.toHaveBeenCalled();
      },
    );

    it('should accept the last part of a multi-part video', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ declared_size_bytes: 67109864 }),
      );

      await expect(
        service.getPartUrl('abcDEF12345', USER_ID, 2),
      ).resolves.toMatchObject({ partNumber: 2 });
    });

    it('should answer 409 before validating the part number of a non-draft video', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.getPartUrl('abcDEF12345', USER_ID, 99),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
    });
  });

  describe('completeUpload', () => {
    const stored = [{ partNumber: 1, sizeBytes: 1000, eTag: '"etag-1"' }];
    const submitted = [{ partNumber: 1, eTag: '"etag-1"' }];

    beforeEach(() => {
      repository.findOne.mockResolvedValue(buildVideo());
      storage.listParts.mockResolvedValue(stored);
      status.startProcessing.mockResolvedValue(true);
      storage.completeMultipartUpload.mockResolvedValue(undefined);
      storage.getObjectSize.mockResolvedValue(1000);
      queue.enqueue.mockResolvedValue(undefined);
    });

    it('should run the steps in order and answer accepted', async () => {
      const order: string[] = [];
      storage.listParts.mockImplementation(() => {
        order.push('listParts');
        return Promise.resolve(stored);
      });
      status.startProcessing.mockImplementation(() => {
        order.push('startProcessing');
        return Promise.resolve(true);
      });
      storage.completeMultipartUpload.mockImplementation(() => {
        order.push('complete');
        return Promise.resolve();
      });
      storage.getObjectSize.mockImplementation(() => {
        order.push('headObject');
        return Promise.resolve(1000);
      });
      repository.update.mockImplementation(() => {
        order.push('clearUploadId');
        return Promise.resolve();
      });
      queue.enqueue.mockImplementation(() => {
        order.push('enqueue');
        return Promise.resolve();
      });

      const result = await service.completeUpload(
        'abcDEF12345',
        USER_ID,
        submitted,
      );

      expect(result).toEqual({
        publicId: 'abcDEF12345',
        status: VideoStatus.PROCESSING,
        accepted: true,
      });
      expect(order).toEqual([
        'listParts',
        'startProcessing',
        'complete',
        'headObject',
        'clearUploadId',
        'enqueue',
      ]);
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-uuid' },
        { upload_id: null },
      );
      expect(queue.enqueue).toHaveBeenCalledWith('video-uuid');
    });

    it('should complete with the eTags storage listed, not the submitted ones', async () => {
      await service.completeUpload('abcDEF12345', USER_ID, [
        { partNumber: 1, eTag: 'etag-1' },
      ]);

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/abcDEF12345/source.mp4',
        'upload-1',
        [{ partNumber: 1, eTag: '"etag-1"' }],
      );
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY])(
      'should answer not accepted for a %s video with no side effect',
      async (videoStatus) => {
        repository.findOne.mockResolvedValue(
          buildVideo({ status: videoStatus, upload_id: null }),
        );

        await expect(
          service.completeUpload('abcDEF12345', USER_ID, submitted),
        ).resolves.toEqual({
          publicId: 'abcDEF12345',
          status: videoStatus,
          accepted: false,
        });
        expect(storage.listParts).not.toHaveBeenCalled();
        expect(status.startProcessing).not.toHaveBeenCalled();
        expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
        expect(queue.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should throw VIDEO_UPLOAD_NOT_ACTIVE for a video in error', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.ERROR }),
      );

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
    });

    it.each([
      ['a wrong eTag', [{ partNumber: 1, eTag: '"other"' }]],
      ['a missing part', [{ partNumber: 2, eTag: '"etag-1"' }]],
      [
        'an extra part',
        [
          { partNumber: 1, eTag: '"etag-1"' },
          { partNumber: 2, eTag: '"etag-2"' },
        ],
      ],
      [
        'a repeated part number',
        [
          { partNumber: 1, eTag: '"etag-1"' },
          { partNumber: 1, eTag: '"etag-1"' },
        ],
      ],
    ])('should reject %s without any state change', async (_name, parts) => {
      await expect(
        service.completeUpload('abcDEF12345', USER_ID, parts),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      expect(status.startProcessing).not.toHaveBeenCalled();
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('should compare eTags ignoring surrounding quotes', async () => {
      await expect(
        service.completeUpload('abcDEF12345', USER_ID, [
          { partNumber: 1, eTag: 'etag-1' },
        ]),
      ).resolves.toMatchObject({ accepted: true });
    });

    it('should reject when storage holds fewer parts than the video needs', async () => {
      repository.findOne.mockResolvedValue(
        buildVideo({ declared_size_bytes: 67109864 }),
      );

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
    });

    it('should answer from the current state when a concurrent request won the transition', async () => {
      status.startProcessing.mockResolvedValue(false);
      repository.findOne
        .mockResolvedValueOnce(buildVideo())
        .mockResolvedValueOnce(buildVideo({ status: VideoStatus.PROCESSING }));

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).resolves.toEqual({
        publicId: 'abcDEF12345',
        status: VideoStatus.PROCESSING,
        accepted: false,
      });
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('should answer 409 when the lost race left the video in error', async () => {
      status.startProcessing.mockResolvedValue(false);
      repository.findOne
        .mockResolvedValueOnce(buildVideo())
        .mockResolvedValueOnce(buildVideo({ status: VideoStatus.ERROR }));

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).rejects.toBeInstanceOf(VideoUploadNotActiveException);
    });

    it('should answer not accepted when the winner finished the upload before the listing', async () => {
      storage.listParts.mockRejectedValue(
        Object.assign(new Error('gone'), { name: 'NoSuchUpload' }),
      );
      repository.findOne
        .mockResolvedValueOnce(buildVideo())
        .mockResolvedValueOnce(buildVideo({ status: VideoStatus.PROCESSING }));

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).resolves.toMatchObject({ accepted: false });
      expect(status.startProcessing).not.toHaveBeenCalled();
    });

    it('should rethrow NoSuchUpload when the video is still a draft', async () => {
      storage.listParts.mockRejectedValue(
        Object.assign(new Error('gone'), { name: 'NoSuchUpload' }),
      );

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).rejects.toMatchObject({ name: 'NoSuchUpload' });
    });

    it('should mark the video as error and rethrow when completing the upload fails', async () => {
      storage.completeMultipartUpload.mockRejectedValue(new Error('boom'));

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).rejects.toThrow('boom');
      expect(status.markError).toHaveBeenCalledWith(
        'video-uuid',
        'upload_complete_failed',
        [VideoStatus.PROCESSING],
      );
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it.each([999, 1001, null])(
      'should mark upload_size_mismatch when storage reports %s bytes',
      async (size) => {
        storage.getObjectSize.mockResolvedValue(size);

        await expect(
          service.completeUpload('abcDEF12345', USER_ID, submitted),
        ).rejects.toBeInstanceOf(UploadSizeMismatchException);
        expect(status.markError).toHaveBeenCalledWith(
          'video-uuid',
          'upload_size_mismatch',
          [VideoStatus.PROCESSING],
        );
        expect(queue.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should leave the video processing when the enqueue fails', async () => {
      queue.enqueue.mockRejectedValue(new Error('redis down'));

      await expect(
        service.completeUpload('abcDEF12345', USER_ID, submitted),
      ).rejects.toThrow('redis down');
      expect(status.markError).not.toHaveBeenCalled();
    });
  });
});
