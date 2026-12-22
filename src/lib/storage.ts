import { promises as fs } from "node:fs";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  /** Write only if the key does not exist yet. Returns false if it existed. */
  putIfAbsent(key: string, data: Buffer): Promise<boolean>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;
function assertKey(key: string) {
  if (!SAFE_KEY.test(key) || key.includes("..")) {
    throw new Error(`Invalid storage key: ${key}`);
  }
}

function localStorage(root: string): Storage {
  const abs = path.resolve(root);
  const file = (key: string) => {
    assertKey(key);
    const p = path.join(abs, key);
    if (!p.startsWith(abs + path.sep)) throw new Error("Path escape");
    return p;
  };
  const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";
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
        if (isMissing(e)) return null;
        throw e;
      }
    },
    async delete(key) {
      try {
        await fs.unlink(file(key));
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    },
    async list(prefix) {
      assertKey(prefix + "x");
      const dir = path.dirname(file(prefix + "x"));
      try {
        const names = await fs.readdir(dir);
        return names.map((n) => path.posix.join(path.posix.dirname(prefix + "x"), n));
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
    },
  };
}

function s3Storage(): Storage {
  const bucket = process.env.S3_BUCKET!.trim();
  // Accept only the origin: a trailing "/bucket" (a common paste from the
  // R2 dashboard) would otherwise make every request hit the wrong key.
  const endpoint = process.env.S3_ENDPOINT?.trim()
    ? new URL(process.env.S3_ENDPOINT.trim()).origin
    : undefined;
  const client = new S3Client({
    region: process.env.S3_REGION || "auto",
    endpoint,
    forcePathStyle: !!endpoint,
    credentials: {
      accessKeyId: (process.env.S3_ACCESS_KEY_ID ?? "").trim(),
      secretAccessKey: (process.env.S3_SECRET_ACCESS_KEY ?? "").trim(),
    },
  });
  return {
    async put(key, data) {
      assertKey(key);
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: data }),
      );
    },
    async putIfAbsent(key, data) {
      assertKey(key);
      try {
        await client.send(
          new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, IfNoneMatch: "*" }),
        );
        return true;
      } catch (e) {
        const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 412 || status === 409) return false;
        throw e;
      }
    },
    async get(key) {
      assertKey(key);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return Buffer.from(await res.Body!.transformToByteArray());
      } catch (e) {
        const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (err.name === "NoSuchKey" || err.$metadata?.httpStatusCode === 404) return null;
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
  };
}

let instance: Storage | undefined;
export function getStorage(): Storage {
  instance ??= process.env.S3_BUCKET
    ? s3Storage()
    : localStorage(process.env.LOCAL_STORAGE_DIR || ".data");
  return instance;
}
