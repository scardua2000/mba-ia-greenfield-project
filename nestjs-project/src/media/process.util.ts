import { execFile } from 'node:child_process';

export const DEFAULT_PROCESS_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;

export interface RunProcessOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
}

// A presigned URL carries its signature in the query string; neither the
// command line nor the stderr of a failed process may leak it into logs.
export function redactUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s?]+)\?\S*/g, '$1?[redacted]');
}

export class ProcessError extends Error {
  constructor(
    message: string,
    readonly command: string,
    readonly exitCode: number | null,
    readonly timedOut: boolean,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'ProcessError';
  }
}

/**
 * Runs a program as a child process: arguments are an array and no shell is
 * involved, so a path or URL cannot be interpreted as shell syntax. The event
 * loop is never blocked, and the child is killed when the timeout expires.
 */
export function runProcess(
  command: string,
  args: string[],
  options: RunProcessOptions = {},
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: options.maxOutputBytes ?? MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr });
          return;
        }

        const failure = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: string;
          code?: number | string;
        };
        const timedOut =
          failure.killed === true && failure.signal === 'SIGKILL';
        const exitCode = typeof failure.code === 'number' ? failure.code : null;
        const safeStderr = redactUrls(stderr);
        const reason = timedOut
          ? `${command} exceeded ${timeoutMs} ms and was killed`
          : `${command} failed (${failure.code ?? 'unknown'}): ${safeStderr.trim().slice(0, 500)}`;
        reject(
          new ProcessError(reason, command, exitCode, timedOut, safeStderr),
        );
      },
    );
  });
}
