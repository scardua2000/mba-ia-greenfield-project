import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface MediaFixtures {
  directory: string;
  mp4Path: string;
  movPath: string;
  longMp4Path: string;
  audioOnlyPath: string;
  textAsMp4Path: string;
  spacedPath: string;
  mp4: Buffer;
  mov: Buffer;
  audioOnly: Buffer;
  textAsMp4: Buffer;
  dispose: () => Promise<void>;
}

async function ffmpeg(args: string[]): Promise<void> {
  await execFileAsync('ffmpeg', ['-y', '-v', 'error', ...args]);
}

const VIDEO_SOURCE = (size: string) => `testsrc2=size=${size}:rate=10`;

/**
 * Generates the fixtures with FFmpeg's lavfi sources, so no binary lives in
 * Git (TD-11): a 2 s MP4 (160x120), a 2 s MOV, a 12 s MP4, an audio-only
 * file and a text file named .mp4.
 */
export async function createMediaFixtures(): Promise<MediaFixtures> {
  const directory = await mkdtemp(join(tmpdir(), 'media-fixtures-'));
  const mp4Path = join(directory, 'valid.mp4');
  const movPath = join(directory, 'valid.mov');
  const longMp4Path = join(directory, 'long.mp4');
  const audioOnlyPath = join(directory, 'audio-only.mp4');
  const textAsMp4Path = join(directory, 'not-a-video.mp4');
  const spacedPath = join(directory, 'with space & ampersand.mp4');

  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    VIDEO_SOURCE('160x120'),
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100',
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    mp4Path,
  ]);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    VIDEO_SOURCE('160x120'),
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-f',
    'mov',
    movPath,
  ]);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    VIDEO_SOURCE('1920x1080'),
    '-t',
    '12',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    longMp4Path,
  ]);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100',
    '-t',
    '2',
    '-c:a',
    'aac',
    '-f',
    'mp4',
    audioOnlyPath,
  ]);
  await writeFile(textAsMp4Path, 'this is plain text, not a video\n');
  await writeFile(spacedPath, await readFile(mp4Path));

  return {
    directory,
    mp4Path,
    movPath,
    longMp4Path,
    audioOnlyPath,
    textAsMp4Path,
    spacedPath,
    mp4: await readFile(mp4Path),
    mov: await readFile(movPath),
    audioOnly: await readFile(audioOnlyPath),
    textAsMp4: await readFile(textAsMp4Path),
    dispose: () => rm(directory, { recursive: true, force: true }),
  };
}
