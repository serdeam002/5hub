import { randomBytes } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** A URL the browser talks to. `direct` = presigned S3 URL (send no custom headers). */
export type Target = { url: string; direct: boolean };

export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  putIfAbsent(key: string, data: Buffer): Promise<boolean>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  // multipart upload, driven by the browser
  createUpload(key: string): Promise<string>;
  partTarget(key: string, uploadId: string, n: number): Promise<Target>;
  completeUpload(key: string, uploadId: string): Promise<void>;
  abortUpload(key: string, uploadId: string): Promise<void>;
  readTarget(key: string): Promise<Target>;
}

export interface LocalStorage extends Storage {
  putPart(uploadId: string, n: number, data: Buffer): Promise<void>;
  /** Stream bytes [start, end] (inclusive) or the whole object. */
  stream(key: string, range?: { start: number; end: number }): Promise<{ body: ReadableStream; size: number } | null>;
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;
export function assertKey(key: string) {
  if (!SAFE_KEY.test(key) || key.includes("..")) throw new Error(`Invalid storage key: ${key}`);
}
const LOCAL_UPLOAD_ID = /^[a-f0-9]{32}$/;

function local(root: string): LocalStorage {
  const abs = path.resolve(root);
  const file = (key: string) => {
    assertKey(key);
    const p = path.join(abs, key);
    if (!p.startsWith(abs + path.sep)) throw new Error("Path escape");
    return p;
  };
  const uploadDir = (id: string) => {
    if (!LOCAL_UPLOAD_ID.test(id)) throw new Error("Invalid upload id");
    return path.join(abs, "uploads", id);
  };
  const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

  return {
    async put(key, data) {
      const p = file(key);
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, data);
    },
    async putIfAbsent(key, data) {
      const p = file(key);
      await fs.mkdir(path.dirname(p), { recursive: true });
      try {
        await fs.writeFile(p, data, { flag: "wx" });
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e;
      }
    },
    async get(key) {
      try {
        return await fs.readFile(file(key));
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
    },
    async delete(key) {
      try {
        await fs.unlink(file(key));
      } catch (e) {
        if (!missing(e)) throw e;
      }
    },
    async list(prefix) {
      const dir = path.dirname(file(prefix + "x"));
      try {
        return (await fs.readdir(dir)).map((n) => path.posix.join(path.posix.dirname(prefix + "x"), n));
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
    },
    async createUpload() {
      const id = randomBytes(16).toString("hex");
      await fs.mkdir(uploadDir(id), { recursive: true });
      return id;
    },
    async partTarget(_key, uploadId, n) {
      uploadDir(uploadId);
      return { url: `/api/local/parts/${uploadId}/${n}`, direct: false };
    },
    async putPart(uploadId, n, data) {
      const dir = uploadDir(uploadId);
      await fs.access(dir);
      await fs.writeFile(path.join(dir, String(n)), data);
    },
    async completeUpload(key, uploadId) {
      const dir = uploadDir(uploadId);
      const nums = (await fs.readdir(dir)).map(Number).sort((a, b) => a - b);
      if (nums.length === 0 || nums.some((v, i) => v !== i + 1)) {
        throw new Error("Upload parts are missing or not contiguous");
      }
      // mirror R2's rule so local runs catch it: all parts but the last must be equal size
      const sizes = await Promise.all(nums.map(async (v) => (await fs.stat(path.join(dir, String(v)))).size));
      if (sizes.slice(0, -1).some((n) => n !== sizes[0])) {
        throw new Error("Upload parts must all be the same size except the last");
      }
      const dest = file(key);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const out = await fs.open(dest, "w");
      try {
        for (const v of nums) await out.write(await fs.readFile(path.join(dir, String(v))));
      } finally {
        await out.close();
      }
      await fs.rm(dir, { recursive: true, force: true });
    },
    async abortUpload(_key, uploadId) {
      await fs.rm(uploadDir(uploadId), { recursive: true, force: true });
    },
    async readTarget(key) {
      assertKey(key);
      return { url: `/api/local/get?key=${encodeURIComponent(key)}`, direct: false };
    },
    async stream(key, range) {
      const p = file(key);
      let size: number;
      try {
        size = (await fs.stat(p)).size;
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
      const { Readable } = await import("node:stream");
      const rs = createReadStream(p, range ? { start: range.start, end: Math.min(range.end, size - 1) } : undefined);
      return { body: Readable.toWeb(rs) as ReadableStream, size };
    },
  };
}

function s3(): Storage {
  const bucket = process.env.S3_BUCKET!.trim();
  // Origin only: a pasted "/bucket" suffix would make every request hit the wrong key.
  const endpoint = process.env.S3_ENDPOINT?.trim()
    ? new URL(process.env.S3_ENDPOINT.trim()).origin
    : undefined;
  const client = new S3Client({
    region: process.env.S3_REGION || "auto",
    endpoint,
    forcePathStyle: !!endpoint,
    // newer SDKs add CRC32 params to presigned URLs, which R2/B2 reject
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: (process.env.S3_ACCESS_KEY_ID ?? "").trim(),
      secretAccessKey: (process.env.S3_SECRET_ACCESS_KEY ?? "").trim(),
    },
  });
  const EXPIRES = 6 * 60 * 60;
  const status = (e: unknown) => (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

  return {
    async put(key, data) {
      assertKey(key);
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data }));
    },
    async putIfAbsent(key, data) {
      assertKey(key);
      try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, IfNoneMatch: "*" }));
        return true;
      } catch (e) {
        if (status(e) === 412 || status(e) === 409) return false;
        throw e;
      }
    },
    async get(key) {
      assertKey(key);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return Buffer.from(await res.Body!.transformToByteArray());
      } catch (e) {
        if ((e as { name?: string }).name === "NoSuchKey" || status(e) === 404) return null;
        throw e;
      }
    },
    async delete(key) {
      assertKey(key);
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
    async list(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const res = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
        );
        for (const o of res.Contents ?? []) if (o.Key) keys.push(o.Key);
        token = res.NextContinuationToken;
      } while (token);
      return keys;
    },
    async createUpload(key) {
      assertKey(key);
      const res = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key }));
      if (!res.UploadId) throw new Error("No UploadId returned");
      return res.UploadId;
    },
    async partTarget(key, uploadId, n) {
      assertKey(key);
      const url = await getSignedUrl(
        client,
        new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: n }),
        { expiresIn: EXPIRES },
      );
      return { url, direct: true };
    },
    async completeUpload(key, uploadId) {
      assertKey(key);
      // Ask the bucket which parts arrived, so the browser needn't expose ETag headers via CORS.
      const parts: { ETag: string; PartNumber: number }[] = [];
      let marker: string | undefined;
      for (;;) {
        const res = await client.send(
          new ListPartsCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumberMarker: marker }),
        );
        for (const p of res.Parts ?? []) parts.push({ ETag: p.ETag!, PartNumber: p.PartNumber! });
        if (!res.IsTruncated) break;
        marker = res.NextPartNumberMarker;
      }
      parts.sort((a, b) => a.PartNumber - b.PartNumber);
      if (parts.length === 0 || parts.some((p, i) => p.PartNumber !== i + 1)) {
        throw new Error("Upload parts are missing or not contiguous");
      }
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts },
        }),
      );
    },
    async abortUpload(key, uploadId) {
      assertKey(key);
      await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
    },
    async readTarget(key) {
      assertKey(key);
      const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: EXPIRES,
      });
      return { url, direct: true };
    },
  };
}

let instance: Storage | undefined;
export function getStorage(): Storage {
  instance ??= process.env.S3_BUCKET ? s3() : local(process.env.LOCAL_STORAGE_DIR || ".data");
  return instance;
}
/** Only non-null when running on local disk (dev / VPS). */
export function getLocalStorage(): LocalStorage | null {
  return process.env.S3_BUCKET ? null : (getStorage() as LocalStorage);
}
