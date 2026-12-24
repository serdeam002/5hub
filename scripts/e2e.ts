// End-to-end check against a running server (local-disk mode): node scripts/e2e.ts http://localhost:3457
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { deriveMasterKey, fromB64 } from "../src/lib/fcrypto.ts";
import { downloadFile, listFiles, uploadFile, type Session } from "../src/lib/transfer.ts";

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const passcode = "1145";

const auth = await fetch(baseUrl + "/api/auth", { method: "POST", headers: { "x-passcode": passcode } });
assert.equal(auth.status, 200);
const salt = fromB64(((await auth.json()) as { salt: string }).salt);
const s: Session = { passcode, master: await deriveMasterKey(passcode, salt), baseUrl };

const big = randomBytes(40 * 1024 * 1024 + 123); // 6 chunks, last one partial
const cases: [string, Buffer][] = [["big.exe", big], ["empty.bin", Buffer.alloc(0)], ["ไทย.xyz", randomBytes(5)]];
const ids: string[] = [];
for (const [name, data] of cases) {
  const t0 = Date.now();
  const meta = await uploadFile(new File([new Uint8Array(data)], name), s);
  ids.push(meta.id);
  const blob = await downloadFile(meta, s);
  assert.ok(Buffer.from(await blob.arrayBuffer()).equals(data), `${name} round-trip`);
  console.log(`ok ${name} ${data.length} bytes (${Date.now() - t0} ms)`);
}

const { files, unreadable } = await listFiles(s);
assert.equal(unreadable, 0);
assert.deepEqual(new Set(files.map((f) => f.name)), new Set(cases.map(([n]) => n)));
console.log("ok list", files.map((f) => f.name).join(", "));

// wrong passcode key cannot read
const wrong: Session = { ...s, master: await deriveMasterKey("0000", salt) };
assert.equal((await listFiles(wrong)).files.length, 0);
await assert.rejects(downloadFile(files.find((f) => f.name === "big.exe")!, wrong));
console.log("ok wrong key rejected");

// nothing readable on disk
const dir = ".data/files";
const bin = await readFile(`${dir}/${ids[0]}.bin`);
assert.ok(!bin.includes(big.subarray(1000, 1064)));
assert.ok(!(await readFile(`${dir}/${ids[0]}.meta`)).includes(Buffer.from("big.exe")));
assert.equal(bin.length, 29 + big.length + 16 * 6);
console.log("ok disk is ciphertext, size", bin.length);

// bad passcode on API
const r = await fetch(baseUrl + "/api/files", { headers: { "x-passcode": "9999" } });
assert.equal(r.status, 401);
const aborted = await fetch(baseUrl + "/api/uploads", { method: "POST", headers: { "x-passcode": passcode } });
const { id, uploadId } = (await aborted.json()) as { id: string; uploadId: string };
await fetch(`${baseUrl}/api/uploads/${id}?uploadId=${uploadId}`, { method: "DELETE", headers: { "x-passcode": passcode } });
assert.deepEqual((await readdir(".data/uploads")).length, 0, "no leftover upload dirs");
console.log("ok abort cleans up");

for (const fid of ids) {
  await fetch(`${baseUrl}/api/files/${fid}`, { method: "DELETE", headers: { "x-passcode": passcode } });
}
assert.equal((await listFiles(s)).files.length, 0);
console.log("ALL OK");
