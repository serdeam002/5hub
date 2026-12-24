// Browser-side upload/download: encrypt/decrypt per chunk, talk to storage directly.
import {
  HEADER_LEN, chunkCount, chunkRange, plainSpan, concat, createFileDecryptor,
  createFileEncryptor, fromB64, openSmall, sealSmall, toB64,
} from "./fcrypto.ts";

export type Session = { passcode: string; master: CryptoKey; baseUrl?: string };
export type FileMeta = { id: string; name: string; type: string; size: number; uploadedAt: string };
type Target = { url: string; direct: boolean };

// Bump whenever the stored layout changes; the server refuses uploads from older pages.
export const FORMAT_VERSION = "3";

const dec = new TextDecoder();
const enc = new TextEncoder();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T>(s: Session, path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch((s.baseUrl ?? "") + path, {
    method: init.method ?? (init.json ? "POST" : "GET"),
    headers: {
      "x-passcode": s.passcode,
      "x-format": FORMAT_VERSION,
      ...(init.json ? { "content-type": "application/json" } : {}),
    },
    body: init.json ? JSON.stringify(init.json) : undefined,
  });
  if (!res.ok) {
    const msg = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    throw new Error(msg ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

const resolve = (s: Session, t: Target) => (t.direct ? t.url : (s.baseUrl ?? "") + t.url);
const authHeaders = (s: Session, t: Target): Record<string, string> =>
  t.direct ? {} : { "x-passcode": s.passcode };

function putOnce(s: Session, t: Target, body: Uint8Array, onProgress: (loaded: number) => void): Promise<void> {
  const url = resolve(s, t);
  if (typeof XMLHttpRequest === "undefined") {
    return fetch(url, { method: "PUT", headers: authHeaders(s, t), body: body as BodyInit }).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    });
  }
  return new Promise((ok, fail) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(authHeaders(s, t))) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? ok() : fail(new Error(`HTTP ${xhr.status}`)));
    xhr.onerror = () => fail(new Error("เชื่อมต่อที่เก็บไฟล์ไม่ได้ (ตรวจ CORS ของ bucket)"));
    xhr.send(body as XMLHttpRequestBodyInit);
  });
}

async function putPart(s: Session, t: Target, body: Uint8Array, onProgress: (loaded: number) => void) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await putOnce(s, t, body, onProgress);
    } catch (e) {
      if (attempt >= 3) throw e;
      onProgress(0);
      await sleep(800 * attempt);
    }
  }
}

export async function uploadFile(
  file: File,
  s: Session,
  onProgress: (fraction: number) => void = () => {},
): Promise<FileMeta> {
  const n = chunkCount(file.size);
  const { id, uploadId } = await api<{ id: string; uploadId: string }>(s, "/api/uploads", { method: "POST", json: {} });
  try {
    const enc_ = await createFileEncryptor(s.master);
    let sent = 0;
    for (let i = 0; i < n; i++) {
      const span = plainSpan(i, file.size);
      const plain = new Uint8Array(await file.slice(span.start, span.end).arrayBuffer());
      const ct = await enc_.encryptChunk(i, plain, i === n - 1);
      const body = i === 0 ? concat(enc_.header, ct) : ct;
      const target = await api<Target>(s, `/api/uploads/${id}/parts`, { json: { uploadId, n: i + 1 } });
      await putPart(s, target, body, (loaded) =>
        onProgress(file.size ? Math.min(1, (sent + Math.min(loaded, plain.length)) / file.size) : 0),
      );
      sent += plain.length;
      onProgress(file.size ? sent / file.size : 1);
    }
    const meta: FileMeta = {
      id,
      name: file.name || "unnamed",
      type: file.type || "application/octet-stream",
      size: file.size,
      uploadedAt: new Date().toISOString(),
    };
    const sealed = await sealSmall(s.master, enc.encode(JSON.stringify(meta)));
    await api(s, `/api/uploads/${id}/complete`, { json: { uploadId, meta: toB64(sealed) } });
    return meta;
  } catch (e) {
    await api(s, `/api/uploads/${id}?uploadId=${encodeURIComponent(uploadId)}`, { method: "DELETE" }).catch(() => {});
    throw e;
  }
}

export async function listFiles(s: Session): Promise<{ files: FileMeta[]; unreadable: number }> {
  const { files } = await api<{ files: { id: string; meta: string }[] }>(s, "/api/files");
  const out: FileMeta[] = [];
  let unreadable = 0;
  for (const f of files) {
    try {
      const meta = JSON.parse(dec.decode(await openSmall(s.master, fromB64(f.meta)))) as FileMeta;
      out.push({ ...meta, id: f.id });
    } catch {
      unreadable++;
    }
  }
  out.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  return { files: out, unreadable };
}

export async function downloadFile(
  meta: FileMeta,
  s: Session,
  onProgress: (fraction: number) => void = () => {},
): Promise<Blob> {
  const target = await api<Target>(s, `/api/files/${meta.id}`);
  const n = chunkCount(meta.size);
  const parts: BlobPart[] = [];
  let decryptor: Awaited<ReturnType<typeof createFileDecryptor>> | undefined;
  let done = 0;
  for (let i = 0; i < n; i++) {
    const { start, end } = chunkRange(i, meta.size);
    let buf: Uint8Array | undefined;
    for (let attempt = 1; !buf; attempt++) {
      try {
        const res = await fetch(resolve(s, target), {
          headers: { Range: `bytes=${start}-${end}`, ...authHeaders(s, target) },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const got = new Uint8Array(await res.arrayBuffer());
        // a server that ignored Range would return the whole object: refuse it
        if (got.length !== end - start + 1) throw new Error("ที่เก็บไฟล์ตอบข้อมูลไม่ครบ");
        buf = got;
      } catch (e) {
        if (attempt >= 3) throw e;
        await sleep(800 * attempt);
      }
    }
    let ct = buf;
    if (i === 0) {
      decryptor = await createFileDecryptor(s.master, buf.subarray(0, HEADER_LEN));
      ct = buf.subarray(HEADER_LEN);
    }
    const plain = await decryptor!.decryptChunk(i, ct, i === n - 1);
    parts.push(plain as BlobPart);
    done += plain.length;
    onProgress(meta.size ? done / meta.size : 1);
  }
  return new Blob(parts, { type: "application/octet-stream" });
}
