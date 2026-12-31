export const META_VIDEO_MAX_BYTES = 16 * 1024 * 1024;

/** O WhatsApp oficial aceita vídeo de até 16 MB; acima disso vai como documento. */
export function shouldSendVideoAsDocument(mediaType: string, bytes: number): boolean {
  return mediaType === 'video' && bytes > META_VIDEO_MAX_BYTES;
}
