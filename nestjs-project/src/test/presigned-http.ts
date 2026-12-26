import { createReadStream } from 'node:fs';
import * as http from 'node:http';

export interface PresignedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/**
 * Sends a request to a presigned URL from inside the Compose network. The
 * public storage endpoint (localhost:9000) is not reachable from the
 * container, so the connection goes to STORAGE_ENDPOINT while the Host header
 * keeps the host the URL was signed for (the signature binds it).
 */
export function sendToPresignedUrl(
  method: string,
  signedUrl: string,
  options: {
    headers?: Record<string, string>;
    body?: Buffer;
    hostHeader?: string;
  } = {},
): Promise<PresignedResponse> {
  const target = new URL(process.env.STORAGE_ENDPOINT ?? 'http://storage:9000');
  const url = new URL(signedUrl);

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: target.hostname,
        port: Number(target.port),
        path: url.pathname + url.search,
        method,
        headers: {
          Host: options.hostHeader ?? url.host,
          ...(options.body && {
            'Content-Length': String(options.body.length),
          }),
          ...options.headers,
        },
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
    if (options.body) {
      request.write(options.body);
    }
    request.end();
  });
}

/**
 * Uploads bytes `start`..`endInclusive` of a file to a presigned URL as a
 * stream, so the caller never holds the part in memory. Same routing as
 * `sendToPresignedUrl`.
 */
export function sendFileRangeToPresignedUrl(
  signedUrl: string,
  filePath: string,
  start: number,
  endInclusive: number,
): Promise<PresignedResponse> {
  const target = new URL(process.env.STORAGE_ENDPOINT ?? 'http://storage:9000');
  const url = new URL(signedUrl);

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: target.hostname,
        port: Number(target.port),
        path: url.pathname + url.search,
        method: 'PUT',
        headers: {
          Host: url.host,
          'Content-Length': String(endInclusive - start + 1),
        },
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
    const source = createReadStream(filePath, { start, end: endInclusive });
    source.on('error', (error) => {
      request.destroy(error);
      reject(error);
    });
    source.pipe(request);
  });
}
