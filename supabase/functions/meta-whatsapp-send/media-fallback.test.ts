import { assertEquals } from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import { META_VIDEO_MAX_BYTES, shouldSendVideoAsDocument } from './media-fallback.ts';

Deno.test('vídeo do WhatsApp oficial vira documento somente acima de 16 MB', () => {
  assertEquals(shouldSendVideoAsDocument('video', META_VIDEO_MAX_BYTES), false);
  assertEquals(shouldSendVideoAsDocument('video', META_VIDEO_MAX_BYTES + 1), true);
  assertEquals(shouldSendVideoAsDocument('document', META_VIDEO_MAX_BYTES + 1), false);
  assertEquals(shouldSendVideoAsDocument('image', META_VIDEO_MAX_BYTES + 1), false);
});
