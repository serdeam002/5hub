import { randomUUID, createHash, timingSafeEqual } from "node:crypto";
import {
  VAULT_SALT_LEN,
  decrypt,
  deriveMasterKey,
  encrypt,
  newVaultSalt,
} from "./crypto";
import { getStorage } from "./storage";

export type FileMeta = {
  id: string;
  name: string;
  type: string;
  size: number;
  uploadedAt: string;
};

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const maxUploadBytes = () =>
  (Number(process.env.MAX_UPLOAD_MB) || 100) * 1024 * 1024;

const expectedPasscode = () => process.env.ACCESS_PASSCODE || "1145";

const sha = (s: string) => createHash("sha256").update(s).digest();
export function passcodeMatches(candidate: string): boolean {
  return timingSafeEqual(sha(candidate), sha(expectedPasscode()));
}

// ---- brute-force throttle (in-memory, per client IP) ----
const MAX_FAILS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const fails = new Map<string, { n: number; first: number }>();

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

/** Returns a Response to send back if the request must be rejected, else the master key. */
export async function authorize(
  req: Request,
): Promise<{ key: Buffer } | { error: Response }> {
  const ip = clientIp(req);
  const rec = fails.get(ip);
  if (rec && Date.now() - rec.first > WINDOW_MS) fails.delete(ip);
  const cur = fails.get(ip);
  if (cur && cur.n >= MAX_FAILS) {
    return {
      error: Response.json(
        { error: "ลองรหัสผิดหลายครั้งเกินไป กรุณารอ 15 นาที" },
        { status: 429 },
      ),
    };
  }
  const passcode = req.headers.get("x-passcode") ?? "";
  if (!passcodeMatches(passcode)) {
    fails.set(ip, { n: (cur?.n ?? 0) + 1, first: cur?.first ?? Date.now() });
    return { error: Response.json({ error: "รหัสผ่านไม่ถูกต้อง" }, { status: 401 }) };
  }
  fails.delete(ip);
  return { key: await deriveMasterKey(passcode, await vaultSalt()) };
}

// ---- vault-wide salt, stored next to the data ----
let saltCache: Buffer | undefined;
async function vaultSalt(): Promise<Buffer> {
  if (saltCache) return saltCache;
  const st = getStorage();
  let salt = await st.get("vault.salt");
  if (!salt) {
    await st.putIfAbsent("vault.salt", newVaultSalt());
    salt = await st.get("vault.salt");
  }
  if (!salt || salt.length !== VAULT_SALT_LEN) throw new Error("Corrupt vault.salt");
  return (saltCache = salt);
}

// ---- operations ----
export async function saveFile(
  key: Buffer,
  file: { name: string; type: string; data: Buffer },
): Promise<FileMeta> {
  const st = getStorage();
  const id = randomUUID();
  const meta: FileMeta = {
    id,
    name: file.name,
    type: file.type || "application/octet-stream",
    size: file.data.length,
    uploadedAt: new Date().toISOString(),
  };
  // data first, meta last: a file only shows up in the list once fully stored
  await st.put(`files/${id}.bin`, encrypt(file.data, key));
  await st.put(`files/${id}.meta`, encrypt(Buffer.from(JSON.stringify(meta)), key));
  return meta;
}

export async function listFiles(key: Buffer): Promise<FileMeta[]> {
  const st = getStorage();
  const metaKeys = (await st.list("files/")).filter((k) => k.endsWith(".meta"));
  const metas = await Promise.all(
    metaKeys.map(async (k) => {
      try {
        const blob = await st.get(k);
        return blob ? (JSON.parse(decrypt(blob, key).toString()) as FileMeta) : null;
      } catch {
        return null;
      }
    }),
  );
  return metas
    .filter((m): m is FileMeta => m !== null)
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

export async function readFile(
  key: Buffer,
  id: string,
): Promise<{ meta: FileMeta; data: Buffer } | null> {
  const st = getStorage();
  const [metaBlob, dataBlob] = await Promise.all([
    st.get(`files/${id}.meta`),
    st.get(`files/${id}.bin`),
  ]);
  if (!metaBlob || !dataBlob) return null;
  return {
    meta: JSON.parse(decrypt(metaBlob, key).toString()) as FileMeta,
    data: decrypt(dataBlob, key),
  };
}

export async function removeFile(id: string): Promise<void> {
  const st = getStorage();
  await st.delete(`files/${id}.meta`); // hide first
  await st.delete(`files/${id}.bin`);
}
