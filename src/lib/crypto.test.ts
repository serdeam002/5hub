import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decrypt, deriveMasterKey, encrypt, newVaultSalt } from "./crypto.ts";

test("encrypt/decrypt round-trips arbitrary bytes", async () => {
  const key = await deriveMasterKey("1145", newVaultSalt());
  const data = randomBytes(300_000);
  const blob = encrypt(data, key);
  assert.ok(!blob.includes(data.subarray(0, 32)), "plaintext must not appear in blob");
  assert.deepEqual(decrypt(blob, key), data);
});

test("empty file round-trips", async () => {
  const key = await deriveMasterKey("1145", newVaultSalt());
  assert.equal(decrypt(encrypt(Buffer.alloc(0), key), key).length, 0);
});

test("wrong passcode cannot decrypt", async () => {
  const salt = newVaultSalt();
  const blob = encrypt(Buffer.from("secret"), await deriveMasterKey("1145", salt));
  await assert.rejects(async () => decrypt(blob, await deriveMasterKey("1146", salt)));
});

test("tampering is detected", async () => {
  const key = await deriveMasterKey("1145", newVaultSalt());
  const blob = encrypt(Buffer.from("secret data"), key);
  blob[blob.length - 1] ^= 1;
  assert.throws(() => decrypt(blob, key));
});

test("same file encrypts differently each time", async () => {
  const key = await deriveMasterKey("1145", newVaultSalt());
  const d = Buffer.from("same");
  assert.notDeepEqual(encrypt(d, key), encrypt(d, key));
});
