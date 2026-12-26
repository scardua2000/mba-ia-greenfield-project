import { randomBytes } from 'node:crypto';

export const PUBLIC_ID_LENGTH = 11;
export const PUBLIC_ID_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const BITS_PER_CHARACTER = 6;

export function generatePublicId(): string {
  const bytes = randomBytes(
    Math.ceil((PUBLIC_ID_LENGTH * BITS_PER_CHARACTER) / 8),
  );
  let publicId = '';
  let buffer = 0;
  let bufferedBits = 0;
  let byteIndex = 0;

  while (publicId.length < PUBLIC_ID_LENGTH) {
    if (bufferedBits < BITS_PER_CHARACTER) {
      buffer = (buffer << 8) | bytes[byteIndex++];
      bufferedBits += 8;
    }
    bufferedBits -= BITS_PER_CHARACTER;
    publicId += PUBLIC_ID_ALPHABET[(buffer >> bufferedBits) & 0x3f];
    buffer &= (1 << bufferedBits) - 1;
  }

  return publicId;
}
