import { stat } from 'node:fs/promises';
import { Injectable } from '@nestjs/common';
import { UnsupportedMediaError } from './media.errors';
import {
  ProbeResult,
  VideoStreamInfo,
  thumbnailInstant,
} from './media.validation';
import { ProcessError, runProcess } from './process.util';

const NETWORK_TIMEOUT_MICROSECONDS = '30000000';
const THUMBNAIL_FILTER = "scale='min(1280,iw)':-2";

// What ffprobe prints when it reached the bytes and they are not a MOV or MP4
// (measured: a text file and a truncated MP4). Anything else it fails on is
// the source being unreachable (HTTP 403/404, connection refused, DNS) and is
// transient: it is rethrown so the job is retried instead of condemning a good
// video.
const CONTENT_ERROR_PATTERNS = [
  /Invalid data found when processing input/i,
  /moov atom not found/i,
];

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  [key: string]: unknown;
}

interface FfprobeFormat {
  format_name?: string;
  duration?: string;
  size?: string;
  bit_rate?: string;
  tags?: Record<string, string>;
  [key: string]: unknown;
}

interface FfprobeOutput {
  format?: FfprobeFormat;
  streams?: FfprobeStream[];
}

function toNumber(value: string | number | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function frameRateOf(stream: FfprobeStream): string | null {
  const rate = stream.avg_frame_rate ?? stream.r_frame_rate;
  return rate && rate !== '0/0' ? rate : null;
}

@Injectable()
export class MediaService {
  /**
   * Reads a video through a URL or a local path with ffprobe. The source is
   * passed as one argument, never through a shell.
   */
  async probe(source: string): Promise<ProbeResult> {
    let stdout: string;
    try {
      ({ stdout } = await runProcess('ffprobe', [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '-rw_timeout',
        NETWORK_TIMEOUT_MICROSECONDS,
        source,
      ]));
    } catch (error) {
      if (
        error instanceof ProcessError &&
        !error.timedOut &&
        CONTENT_ERROR_PATTERNS.some((pattern) => pattern.test(error.stderr))
      ) {
        throw new UnsupportedMediaError(
          'unsupported_media',
          `ffprobe could not read the file: ${error.stderr.trim().slice(0, 300)}`,
        );
      }
      throw error;
    }

    return this.parse(stdout);
  }

  async extractThumbnail(
    source: string,
    durationSeconds: number,
    outputPath: string,
  ): Promise<void> {
    await runProcess('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-rw_timeout',
      NETWORK_TIMEOUT_MICROSECONDS,
      '-ss',
      String(thumbnailInstant(durationSeconds)),
      '-i',
      source,
      '-frames:v',
      '1',
      '-vf',
      THUMBNAIL_FILTER,
      '-q:v',
      '3',
      outputPath,
    ]);

    const size = await stat(outputPath).then(
      (info) => info.size,
      () => 0,
    );
    if (size === 0) {
      throw new Error('ffmpeg produced no thumbnail');
    }
  }

  private parse(stdout: string): ProbeResult {
    let output: FfprobeOutput;
    try {
      output = JSON.parse(stdout) as FfprobeOutput;
    } catch {
      throw new UnsupportedMediaError(
        'unsupported_media',
        'ffprobe returned unparseable output',
      );
    }

    const format = output.format;
    const durationSeconds = toNumber(format?.duration);
    if (!format?.format_name || durationSeconds === null) {
      throw new UnsupportedMediaError(
        'unsupported_media',
        'ffprobe returned no container or duration',
      );
    }

    const streams = output.streams ?? [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStreams = streams.filter((s) => s.codec_type === 'audio');
    const majorBrand = format.tags?.major_brand ?? null;

    const video: VideoStreamInfo | null = videoStream
      ? {
          codec: videoStream.codec_name ?? null,
          width: videoStream.width ?? null,
          height: videoStream.height ?? null,
          frameRate: frameRateOf(videoStream),
        }
      : null;

    const sizeBytes = toNumber(format.size);
    const bitRate = toNumber(format.bit_rate);

    return {
      durationSeconds,
      formatName: format.format_name,
      majorBrand,
      sizeBytes,
      bitRate,
      video,
      metadata: {
        formatName: format.format_name,
        majorBrand,
        bitRate,
        sizeBytes,
        frameRate: video?.frameRate ?? null,
        audioStreams: audioStreams.map((stream) => ({
          codec: stream.codec_name ?? null,
          channels: stream.channels ?? null,
          sampleRate: stream.sample_rate ?? null,
          bitRate: toNumber(stream.bit_rate as string | undefined),
        })),
      },
    };
  }
}
