import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  HEADER_LEN, TAG_LEN, chunkCount, chunkRange, concat,
  createFileDecryptor, createFileEncryptor, deriveMasterKey, openSmall, plainSpan, sealSmall,
} from "./fcrypto.ts";

const salt = new Uint8Array(16).fill(7);
const master = await deriveMasterKey("1145", salt);
const CH = 1000; // small chunk size to exercise multi-chunk logic

async function encryptAll(data: Uint8Array) {
  const e = await createFileEncryptor(master);
  const n = chunkCount(data.length, CH);
  const cts: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const sp = plainSpan(i, data.length, CH);
    cts.push(await e.encryptChunk(i, data.subarray(sp.start, sp.end), i === n - 1));
  }
  return { header: e.header, cts, n };
}

test("multi-chunk round trip + stored layout matches chunkRange", async () => {
  const data = randomBytes(3500);
  const { header, cts, n } = await encryptAll(data);
  const stored = concat(header, ...cts);
  const d = await createFileDecryptor(master, header);
  const out: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const { start, end } = chunkRange(i, data.length, CH);
    let slice = stored.subarray(start, end + 1);
    if (i === 0) slice = slice.subarray(HEADER_LEN);
    out.push(await d.decryptChunk(i, slice, i === n - 1));
  }
  assert.deepEqual(Buffer.from(concat(...out)), data);
  assert.equal(stored.length, HEADER_LEN + data.length + n * TAG_LEN);
});

test("empty file round-trips", async () => {
  const { header, cts } = await encryptAll(new Uint8Array(0));
  const d = await createFileDecryptor(master, header);
  assert.equal((await d.decryptChunk(0, cts[0], true)).length, 0);
});

test("wrong passcode fails", async () => {
  const { header, cts } = await encryptAll(randomBytes(500));
  const bad = await deriveMasterKey("1146", salt);
  const d = await createFileDecryptor(bad, header);
  await assert.rejects(d.decryptChunk(0, cts[0], true));
});

test("tamper, reorder and truncation are detected", async () => {
  const { header, cts, n } = await encryptAll(randomBytes(3500));
  const d = await createFileDecryptor(master, header);
  const flipped = cts[1].slice(); flipped[0] ^= 1;
  await assert.rejects(d.decryptChunk(1, flipped, false));
  await assert.rejects(d.decryptChunk(0, cts[1], false), "reordered chunk");
  await assert.rejects(d.decryptChunk(n - 2, cts[n - 2], true), "truncated: non-last treated as last");
});

test("meta seal/open", async () => {
  const sealed = await sealSmall(master, new TextEncoder().encode('{"a":1}'));
  assert.equal(new TextDecoder().decode(await openSmall(master, sealed)), '{"a":1}');
  sealed[sealed.length - 1] ^= 1;
  await assert.rejects(openSmall(master, sealed));
});

test("every part except the last is exactly the same size (R2 requirement)", async () => {
  for (const len of [0, 1, 970, 971, 972, 1970, 1971, 2971, 5000]) {
    const { header, cts, n } = await encryptAll(randomBytes(len));
    const sizes = cts.map((c, i) => c.length + (i === 0 ? header.length : 0));
    for (let i = 0; i < n - 1; i++) assert.equal(sizes[i], CH + TAG_LEN, `len ${len} part ${i}`);
    assert.ok(sizes[n - 1] <= CH + TAG_LEN);
    // ranges tile the stored object exactly, with no gaps
    let next = 0;
    for (let i = 0; i < n; i++) {
      const r = chunkRange(i, len, CH);
      assert.equal(r.start, next);
      assert.equal(r.end - r.start + 1, sizes[i]);
      next = r.end + 1;
    }
  }
});
