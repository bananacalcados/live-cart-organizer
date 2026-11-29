import { assertEquals } from "jsr:@std/assert@1";
import { b64u, encryptPayload, fromB64u, generateVapid, vapidHeader } from "./webpush.ts";
const enc = new TextEncoder();
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
Deno.test("payload decrypts on the receiver side (RFC 8291)", async () => {
  const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const msg = await encryptPayload(b64u(uaPub), b64u(auth), '{"title":"Oi"}');
  const salt = msg.slice(0, 16), idlen = msg[20], asPub = msg.slice(21, 21 + idlen), ct = msg.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, ua.privateKey, 256));
  const info = new Uint8Array([...enc.encode("WebPush: info\0"), ...uaPub, ...asPub]);
  const ikm = await hkdf(auth, shared, info, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, k, ct));
  assertEquals(new TextDecoder().decode(plain.slice(0, -1)), '{"title":"Oi"}');
  assertEquals(plain.at(-1), 2);
});
Deno.test("VAPID token verifies with the public key", async () => {
  const v = await generateVapid();
  const h = await vapidHeader("https://fcm.googleapis.com/fcm/send/x", v);
  const jwt = h.match(/t=([^,]+)/)![1]; const [a, b, s] = jwt.split(".");
  const pub = await crypto.subtle.importKey("raw", fromB64u(v.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assertEquals(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, fromB64u(s), enc.encode(`${a}.${b}`)), true);
  assertEquals(JSON.parse(atob(b.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - b.length % 4) % 4))).aud, "https://fcm.googleapis.com");
});
