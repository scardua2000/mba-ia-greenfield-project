import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import request from 'supertest';
import { sendFileRangeToPresignedUrl } from '../src/test/presigned-http';
import { StorageService } from '../src/storage/storage.service';
import { Video } from '../src/videos/entities/video.entity';
import {
  VideosE2eContext,
  bodyOf,
  bootVideosApp,
  closeVideosApp,
  generateMp4,
  registerConfirmAndLogin,
  resetVideosState,
  startUpload,
  waitForVideoStatus,
} from './videos-e2e.helpers';

const MIB = 1024 * 1024;
const FILE_SIZE = 600 * MIB;
const EXPECTED_PARTS = 10;
const MAX_RSS_GROWTH = 200 * MIB;

const describeLarge =
  process.env.RUN_LARGE_UPLOAD_TEST === 'true' ? describe : describe.skip;

jest.setTimeout(15 * 60 * 1000);

/**
 * A valid MP4 followed by a `free` box that pads it to `totalBytes`, written
 * in 1 MiB chunks so the test itself never holds the file in memory.
 */
async function writeLargeMp4(
  filePath: string,
  totalBytes: number,
): Promise<void> {
  const base = await generateMp4();
  try {
    const padding = totalBytes - base.bytes.length;
    const header = Buffer.alloc(8);
    header.writeUInt32BE(padding, 0);
    header.write('free', 4, 'ascii');
    await writeFile(filePath, Buffer.concat([base.bytes, header]));

    const out = createWriteStream(filePath, { flags: 'a' });
    const chunk = Buffer.alloc(MIB);
    let remaining = padding - 8;
    while (remaining > 0) {
      const size = Math.min(remaining, chunk.length);
      if (!out.write(size === chunk.length ? chunk : chunk.subarray(0, size))) {
        await once(out, 'drain');
      }
      remaining -= size;
    }
    out.end();
    await once(out, 'finish');
  } finally {
    await base.dispose();
  }
}

describeLarge('Large multipart upload (e2e, opt-in)', () => {
  let ctx: VideosE2eContext;
  let directory: string;
  let filePath: string;
  let token: string;

  beforeAll(async () => {
    ctx = await bootVideosApp();
    directory = await mkdtemp(join(tmpdir(), 'videos-large-'));
    filePath = join(directory, 'large.mp4');
    await writeLargeMp4(filePath, FILE_SIZE);
    await resetVideosState(ctx);
    token = await registerConfirmAndLogin(ctx, 'large@example.com');
    ctx.throttlerStorage.storage.clear();
  });

  afterAll(async () => {
    if (ctx) {
      await closeVideosApp(ctx);
    }
    if (directory) {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uploads 600 MiB in ten parts straight to storage without growing the API memory', async () => {
    const started = await startUpload(ctx, token, {
      fileName: 'large.mp4',
      sizeBytes: FILE_SIZE,
      contentType: 'video/mp4',
    });
    expect(started.totalParts).toBe(EXPECTED_PARTS);

    global.gc?.();
    const rssBefore = process.memoryUsage().rss;
    let rssPeak = rssBefore;
    const sampler = setInterval(() => {
      rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
    }, 100);

    const parts: { partNumber: number; eTag: string }[] = [];
    try {
      for (let partNumber = 1; partNumber <= started.totalParts; partNumber++) {
        const signed = await request(ctx.app.getHttpServer())
          .get(`/videos/${started.publicId}/upload/parts/${partNumber}`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        const start = (partNumber - 1) * started.partSizeBytes;
        const end = Math.min(partNumber * started.partSizeBytes, FILE_SIZE) - 1;
        const response = await sendFileRangeToPresignedUrl(
          bodyOf<{ url: string }>(signed).url,
          filePath,
          start,
          end,
        );
        expect(response.status).toBe(200);
        parts.push({ partNumber, eTag: response.headers.etag as string });
      }
    } finally {
      clearInterval(sampler);
      rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
    }

    await request(ctx.app.getHttpServer())
      .post(`/videos/${started.publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);

    const row = await ctx.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: started.publicId });
    await expect(
      ctx.app.get(StorageService).getObjectSize(row.storage_key),
    ).resolves.toBe(FILE_SIZE);

    const growth = rssPeak - rssBefore;
    console.log(
      `API process RSS: before ${(rssBefore / MIB).toFixed(0)} MiB, peak ${(rssPeak / MIB).toFixed(0)} MiB, growth ${(growth / MIB).toFixed(0)} MiB`,
    );
    expect(growth).toBeLessThan(MAX_RSS_GROWTH);

    if ((await ctx.queue.getWorkersCount()) > 0) {
      await waitForVideoStatus(ctx, token, started.publicId, [
        'ready',
        'error',
      ]);
    }
  });
});
