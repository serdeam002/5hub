// Client-side (also runs in Node) chunked AES-256-GCM.
//
// Stored object layout (one S3 multipart upload, one part per chunk):
//   header(29) = MAGIC "5HUB2"(5) | fileSalt(16) | noncePrefix(8)
//   then for every chunk i: ciphertext(plainLen) | gcmTag(16)
// Chunk i uses IV = noncePrefix | uint32(i) and AAD = uint32(i) | lastFlag,
// so chunks cannot be reordered, dropped or truncated undetected.

const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export const MAGIC = enc.encode("5HUB2");
export const SALT_LEN = 16;
const NONCE_PREFIX_LEN = 8;
export const TAG_LEN = 16;
export const HEADER_LEN = MAGIC.length + SALT_LEN + NONCE_PREFIX_LEN; // 29
export const CHUNK_SIZE = 8 * 1024 * 1024; // keeps every part >= 5 MiB (S3 minimum)
const PBKDF2_ITERS = 600_000;

type Bytes = Uint8Array<ArrayBuffer>;
const rand = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const toB64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) {
    s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(s);
};
export const fromB64 = (s: string): Bytes =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function deriveMasterKey(passcode: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await subtle.importKey("raw", enc.encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as Bytes, iterations: PBKDF2_ITERS },
    base,
    256,
  );
  return subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
}

function fileKey(master: CryptoKey, fileSalt: Uint8Array): Promise<CryptoKey> {
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: fileSalt as Bytes, info: enc.encode("5hub-file-v2") },
    master,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function chunkIv(prefix: Uint8Array, i: number): Bytes {
  const iv = new Uint8Array(12);
  iv.set(prefix, 0);
  new DataView(iv.buffer).setUint32(8, i);
  return iv;
}
function chunkAad(i: number, last: boolean): Bytes {
  const a = new Uint8Array(5);
  new DataView(a.buffer).setUint32(0, i);
  a[4] = last ? 1 : 0;
  return a;
}

// Every stored part must be exactly chunk+TAG bytes (R2 requires equal part sizes except
// the last), so chunk 0 carries HEADER_LEN fewer plaintext bytes to make room for the header.
const firstLen = (chunk: number) => chunk - HEADER_LEN;

export function chunkCount(size: number, chunk = CHUNK_SIZE) {
  const first = firstLen(chunk);
  return size <= first ? 1 : 1 + Math.ceil((size - first) / chunk);
}

/** Half-open plaintext span [start, end) of chunk i. */
export function plainSpan(i: number, size: number, chunk = CHUNK_SIZE) {
  const first = firstLen(chunk);
  const start = i === 0 ? 0 : first + (i - 1) * chunk;
  const end = i === 0 ? Math.min(size, first) : Math.min(size, start + chunk);
  return { start, end };
}

/** Inclusive byte range of chunk i inside the stored object (chunk 0 includes the header). */
export function chunkRange(i: number, size: number, chunk = CHUNK_SIZE) {
  const { start: ps, end: pe } = plainSpan(i, size, chunk);
  const start = i * (chunk + TAG_LEN);
  const end = start + (i === 0 ? HEADER_LEN : 0) + (pe - ps) + TAG_LEN - 1;
  return { start, end };
}

export async function createFileEncryptor(master: CryptoKey) {
  const salt = rand(SALT_LEN);
  const prefix = rand(NONCE_PREFIX_LEN);
  const key = await fileKey(master, salt);
  return {
    header: concat(MAGIC, salt, prefix),
    async encryptChunk(i: number, plain: Uint8Array, last: boolean): Promise<Bytes> {
      const ct = await subtle.encrypt(
        { name: "AES-GCM", iv: chunkIv(prefix, i), additionalData: chunkAad(i, last) },
        key,
        plain as Bytes,
      );
      return new Uint8Array(ct);
    },
  };
}

export async function createFileDecryptor(master: CryptoKey, header: Uint8Array) {
  if (header.length < HEADER_LEN || !MAGIC.every((b, i) => header[i] === b)) {
    throw new Error("ไม่ใช่ไฟล์รูปแบบ 5hub (หรือเป็นไฟล์เวอร์ชันเก่า)");
  }
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LEN);
  const prefix = header.subarray(MAGIC.length + SALT_LEN, HEADER_LEN);
  const key = await fileKey(master, salt);
  return {
    async decryptChunk(i: number, ct: Uint8Array, last: boolean): Promise<Bytes> {
      const pt = await subtle.decrypt(
        { name: "AES-GCM", iv: chunkIv(prefix, i), additionalData: chunkAad(i, last) },
        key,
        ct as Bytes,
      );
      return new Uint8Array(pt);
    },
  };
}

// Small authenticated blobs (file metadata).
export async function sealSmall(master: CryptoKey, plain: Uint8Array): Promise<Bytes> {
  const salt = rand(SALT_LEN);
  const iv = rand(12);
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode("meta") },
    await fileKey(master, salt),
    plain as Bytes,
  );
  return concat(MAGIC, salt, iv, new Uint8Array(ct));
}

export async function openSmall(master: CryptoKey, blob: Uint8Array): Promise<Bytes> {
  if (blob.length < MAGIC.length + SALT_LEN + 12 + TAG_LEN || !MAGIC.every((b, i) => blob[i] === b)) {
    throw new Error("bad meta blob");
  }
  let o = MAGIC.length;
  const salt = blob.subarray(o, (o += SALT_LEN));
  const iv = blob.subarray(o, (o += 12));
  const pt = await subtle.decrypt(
    { name: "AES-GCM", iv: iv as Bytes, additionalData: enc.encode("meta") },
    await fileKey(master, salt),
    blob.subarray(o) as Bytes,
  );
  return new Uint8Array(pt);
}
