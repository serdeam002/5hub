import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scrypt,
} from "node:crypto";

// Blob layout: MAGIC(5) | fileSalt(16) | iv(12) | authTag(16) | ciphertext
const MAGIC = Buffer.from("5HUB1");
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN;

export const VAULT_SALT_LEN = 16;
export const newVaultSalt = () => randomBytes(VAULT_SALT_LEN);

// scrypt is slow on purpose; cache the derived master key per (passcode, salt).
const masterKeyCache = new Map<string, Buffer>();

export function deriveMasterKey(
  passcode: string,
  vaultSalt: Buffer,
): Promise<Buffer> {
  const cacheKey = `${vaultSalt.toString("hex")}:${passcode}`;
  const hit = masterKeyCache.get(cacheKey);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    scrypt(
      passcode,
      vaultSalt,
      32,
      { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (err, key) => {
        if (err) return reject(err);
        masterKeyCache.set(cacheKey, key);
        resolve(key);
      },
    );
  });
}

function fileKey(masterKey: Buffer, fileSalt: Buffer): Buffer {
  return Buffer.from(
    hkdfSync("sha256", masterKey, fileSalt, "5hub-file-v1", 32),
  );
}

export function encrypt(plain: Buffer, masterKey: Buffer): Buffer {
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", fileKey(masterKey, salt), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export function decrypt(blob: Buffer, masterKey: Buffer): Buffer {
  if (blob.length < HEADER_LEN || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("Not a 5hub encrypted blob");
  }
  let o = MAGIC.length;
  const salt = blob.subarray(o, (o += SALT_LEN));
  const iv = blob.subarray(o, (o += IV_LEN));
  const tag = blob.subarray(o, (o += TAG_LEN));
  const body = blob.subarray(o);
  const decipher = createDecipheriv("aes-256-gcm", fileKey(masterKey, salt), iv);
  decipher.setAuthTag(tag);
  // final() throws if the key is wrong or the data was tampered with.
  return Buffer.concat([decipher.update(body), decipher.final()]);
}
