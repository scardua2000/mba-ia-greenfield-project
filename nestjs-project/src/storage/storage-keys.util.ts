const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
};

export function sourceKey(publicId: string, contentType: string): string {
  const extension = CONTENT_TYPE_EXTENSIONS[contentType];
  if (!extension) {
    throw new Error(`Unsupported video content type: ${contentType}`);
  }
  return `videos/${publicId}/source.${extension}`;
}

export function thumbnailKey(publicId: string): string {
  return `videos/${publicId}/thumb.jpg`;
}
