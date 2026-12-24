import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { getStorage, type Target } from "./storage";

// The server never sees plaintext or keys: files and metadata are encrypted in the
// browser. The server only checks the passcode, hands out storage URLs and lists objects.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_PARTS = 10_000; // S3 multipart limit => ~80 GB per file at 8 MiB parts
const MAX_META_BYTES = 64 * 1024;

const expectedPasscode = () => process.env.ACCESS_PASSCODE || "1145";
const sha = (s: string) => createHash("sha256").update(s).digest();
export const passcodeMatches = (c: string) => timingSafeEqual(sha(c), sha(expectedPasscode()));

// ---- brute-force throttle (in-memory, per client IP) ----
const MAX_FAILS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const fails = new Map<string, { n: number; first: number }>();
const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

/** Returns an error Response to send back, or null when the passcode is valid. */
export function authorize(req: Request): Response | null {
  const ip = clientIp(req);
  const rec = fails.get(ip);
  if (rec && Date.now() - rec.first > WINDOW_MS) fails.delete(ip);
  const cur = fails.get(ip);
  if (cur && cur.n >= MAX_FAILS) {
    return Response.json({ error: "ลองรหัสผิดหลายครั้งเกินไป กรุณารอ 15 นาที" }, { status: 429 });
  }
  if (!passcodeMatches(req.headers.get("x-passcode") ?? "")) {
    fails.set(ip, { n: (cur?.n ?? 0) + 1, first: cur?.first ?? Date.now() });
    return Response.json({ error: "รหัสผ่านไม่ถูกต้อง" }, { status: 401 });
  }
  fails.delete(ip);
  return null;
}

export const bad = (msg: string, status = 400) => Response.json({ error: msg }, { status });
export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const v = await req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const binKey = (id: string) => `files/${id}.bin`;
const metaKey = (id: string) => `files/${id}.meta`;

// ---- public vault salt (key-derivation salt; not secret) ----
let saltCache: Buffer | undefined;
export async function getVaultSalt(): Promise<Buffer> {
  if (saltCache) return saltCache;
  const st = getStorage();
  let salt = await st.get("vault.salt");
  if (!salt) {
    // Never mint a new salt over existing data: that would orphan every file.
    if ((await st.list("files/")).length > 0) {
      throw new Error("vault.salt is missing but encrypted files exist");
    }
    await st.putIfAbsent("vault.salt", randomBytes(16));
    salt = await st.get("vault.salt");
  }
  if (!salt || salt.length !== 16) throw new Error("Corrupt vault.salt");
  return (saltCache = salt);
}

// ---- uploads ----
export async function startUpload() {
  const id = randomUUID();
  return { id, uploadId: await getStorage().createUpload(binKey(id)) };
}

export const validUploadId = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 1024 && /^[A-Za-z0-9._~+=/-]+$/.test(v);

export async function partTarget(id: string, uploadId: string, n: number): Promise<Target> {
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS) throw new RangeError("part out of range");
  return getStorage().partTarget(binKey(id), uploadId, n);
}

export async function finishUpload(id: string, uploadId: string, meta: Buffer) {
  if (meta.length === 0 || meta.length > MAX_META_BYTES) throw new RangeError("bad meta size");
  const st = getStorage();
  await st.completeUpload(binKey(id), uploadId);
  // meta last: a file only appears in the list once its data is fully stored
  await st.put(metaKey(id), meta);
}

export const cancelUpload = (id: string, uploadId: string) =>
  getStorage().abortUpload(binKey(id), uploadId);

// ---- listing / reading / deleting ----
export async function listFiles(): Promise<{ id: string; meta: string }[]> {
  const st = getStorage();
  const keys = (await st.list("files/")).filter((k) => k.endsWith(".meta"));
  const items = await Promise.all(
    keys.map(async (k) => {
      const id = k.slice("files/".length, -".meta".length);
      const blob = UUID_RE.test(id) ? await st.get(k) : null;
      return blob ? { id, meta: blob.toString("base64") } : null;
    }),
  );
  return items.filter((x): x is { id: string; meta: string } => x !== null);
}

export const fileTarget = (id: string) => getStorage().readTarget(binKey(id));

export async function removeFile(id: string) {
  const st = getStorage();
  await st.delete(metaKey(id)); // hide first
  await st.delete(binKey(id));
}
