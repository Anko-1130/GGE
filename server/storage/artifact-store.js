import { createWriteStream } from "node:fs";
import { PassThrough, Transform } from "node:stream";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";

function createSizeLimiter(expectedBytes) {
  if (expectedBytes == null) return new PassThrough();
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) throw new TypeError("A valid artifact content length is required.");
  let total = 0;
  return new Transform({
    transform(chunk, encoding, callback) {
      total += chunk.length;
      if (total > expectedBytes) return callback(new Error("Artifact upload exceeds the declared size."));
      callback(null, chunk);
    },
    flush(callback) {
      if (total !== expectedBytes) return callback(new Error("Artifact upload size does not match the declared size."));
      callback();
    }
  });
}

function limitedReadable(body, expectedBytes) {
  if (expectedBytes == null) return body;
  const limiter = createSizeLimiter(expectedBytes);
  pipeline(body, limiter).catch(error => limiter.destroy(error));
  return limiter;
}

function assertSafeKey(key) {
  if (typeof key !== "string" || !key || key.includes("\0")) throw new Error("Invalid artifact key: empty or malformed.");
  const normalized = path.posix.normalize(key.replaceAll("\\", "/"));
  if (normalized.startsWith("../") || normalized === ".." || normalized.startsWith("/")) {
    throw new Error("Invalid artifact key: path must stay inside the configured storage namespace.");
  }
  return normalized;
}

export class LocalArtifactStore {
  constructor(root) { this.root = path.resolve(root); }
  resolve(key) {
    const safe = assertSafeKey(key);
    const target = path.resolve(this.root, ...safe.split("/"));
    if (target !== this.root && !target.startsWith(this.root + path.sep)) throw new Error("Invalid artifact path.");
    return target;
  }
  async put(key, body, { contentLength } = {}) {
    const target = this.resolve(key);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = target + "." + randomUUID() + ".upload";
    try {
      await pipeline(body, createSizeLimiter(contentLength), createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
      const info = await stat(temporary);
      await rename(temporary, target);
      return { size: info.size };
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }
  async get(key) { return (await import("node:fs")).createReadStream(this.resolve(key)); }
  async head(key) {
    try { const info = await stat(this.resolve(key)); return { size: info.size }; }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  async delete(key) { await rm(this.resolve(key), { force: true }); }
}

export class S3ArtifactStore {
  constructor({ client, bucket, commands }) {
    this.client = client;
    this.bucket = bucket;
    this.commands = commands;
  }
  async put(key, body, { contentLength, contentType = "application/octet-stream" } = {}) {
    const { PutObjectCommand } = this.commands;
    const result = await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: assertSafeKey(key), Body: limitedReadable(body, contentLength),
      ContentLength: contentLength, ContentType: contentType
    }));
    return { etag: result.ETag ?? null, size: contentLength ?? null };
  }
  async get(key) {
    const { GetObjectCommand } = this.commands;
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: assertSafeKey(key) }));
    return result.Body;
  }
  async head(key) {
    const { HeadObjectCommand } = this.commands;
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: assertSafeKey(key) }));
      return { size: result.ContentLength, contentType: result.ContentType };
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NotFound" || error?.name === "NoSuchKey") return null;
      throw error;
    }
  }
  async delete(key) {
    const { DeleteObjectCommand } = this.commands;
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: assertSafeKey(key) }));
  }
}

export async function createArtifactStore({ production = process.env.NODE_ENV === "production" } = {}) {
  const bucket = process.env.GGE_S3_BUCKET;
  if (bucket) {
    const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } =
      await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: process.env.GGE_S3_REGION || "auto",
      endpoint: process.env.GGE_S3_ENDPOINT || undefined,
      forcePathStyle: process.env.GGE_S3_FORCE_PATH_STYLE === "true",
      credentials: process.env.GGE_S3_ACCESS_KEY_ID && process.env.GGE_S3_SECRET_ACCESS_KEY ? {
        accessKeyId: process.env.GGE_S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.GGE_S3_SECRET_ACCESS_KEY
      } : undefined
    });
    return new S3ArtifactStore({
      client, bucket,
      commands: { PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand }
    });
  }
  if (production) {
    throw new Error("Production artifact storage requires GGE_S3_BUCKET and S3-compatible credentials.");
  }
  return new LocalArtifactStore(path.resolve(process.env.GGE_OBJECTS_DIR || ".data/objects"));
}

export async function readArtifactPrefix(store, key, limit = 32) {
  const stream = await store.get(key);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const take = Math.min(chunk.length, limit - size);
      if (take > 0) chunks.push(chunk.subarray(0, take));
      size += take;
      if (size >= limit) break;
    }
  } finally { stream.destroy?.(); }
  return Buffer.concat(chunks, size);
}
