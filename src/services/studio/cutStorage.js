// services/studio/cutStorage.js
//
// Video cuts for the Studio's player, in a private DigitalOcean Spaces bucket. The keys stay here:
// the Creative OS gets a short-lived link to upload one file, and a signed-in person's page gets a
// short-lived link to watch it. Nothing in the bucket is public.
//
// Env: SPACES_KEY, SPACES_SECRET, SPACES_REGION (e.g. nyc3), SPACES_BUCKET.

const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, CopyObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const SHA256 = /^[a-f0-9]{64}$/;
// .mp3: a music track to listen to before choosing it (D-051).
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.(mp4|png|jpg|jpeg|zip|mp3)$/;
const MAX_BYTES = 500 * 1e6;
const UPLOAD_SECONDS = 15 * 60;
const VIEW_SECONDS = 2 * 60 * 60;

let cached;

function storage(env = process.env) {
  if (!env.SPACES_KEY || !env.SPACES_SECRET || !env.SPACES_REGION || !env.SPACES_BUCKET) return null;
  if (!cached || cached.env !== env) {
    const client = new S3Client({
      endpoint: `https://${env.SPACES_REGION}.digitaloceanspaces.com`,
      // Spaces signs with this fixed region name; the endpoint picks the real one.
      region: "us-east-1",
      credentials: { accessKeyId: env.SPACES_KEY, secretAccessKey: env.SPACES_SECRET },
      // Spaces does not take the checksums newer SDKs add to a signed upload by default.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    cached = { env, client, bucket: env.SPACES_BUCKET };
  }
  return cached;
}

/** Checks what the Creative OS says about a cut, and returns the fields stored. */
function cleanCut(coreId, cut) {
  const sha256 = String(cut?.sha256 ?? "");
  const name = String(cut?.name ?? "");
  const bytes = Number(cut?.bytes);
  if (!SHA256.test(sha256)) throw new Error("A cut needs its SHA-256.");
  if (!FILE_NAME.test(name)) throw new Error("A cut is an .mp4 or an image with a plain file name.");
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_BYTES) throw new Error(`A cut is 1 byte to ${MAX_BYTES / 1e6} MB.`);
  // Named by content, so a new cut never replaces the file behind a link already handed out.
  return { key: `cuts/${coreId}/${sha256}${name.slice(name.lastIndexOf("."))}`, name, sha256, bytes };
}

async function uploadUrl(key, env = process.env) {
  const s = storage(env);
  if (!s) return null;
  return getSignedUrl(s.client, new PutObjectCommand({ Bucket: s.bucket, Key: key }), { expiresIn: UPLOAD_SECONDS });
}

async function viewUrl(key, env = process.env) {
  const s = storage(env);
  if (!s || !key) return null;
  return getSignedUrl(s.client, new GetObjectCommand({ Bucket: s.bucket, Key: key }), { expiresIn: VIEW_SECONDS });
}

/**
 * A short-lived link that saves the file under the given name instead of playing it (the asset bank's Download,
 * 2026-12-05). Private like a view link: signed, for two hours. The name is kept to plain characters.
 */
async function downloadUrl(key, fileName, env = process.env) {
  const s = storage(env);
  if (!s || !key) return null;
  const name = String(fileName ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 140) || "file";
  return getSignedUrl(s.client, new GetObjectCommand({ Bucket: s.bucket, Key: key, ResponseContentDisposition: `attachment; filename="${name}"` }), { expiresIn: VIEW_SECONDS });
}

/** Stores bytes the backend received (an editor's uploaded image, D-047). */
async function putObject(key, body, contentType, env = process.env) {
  const s = storage(env);
  if (!s) throw new Error("Storage is not set up.");
  await s.client.send(new PutObjectCommand({ Bucket: s.bucket, Key: key, Body: body, ContentType: contentType }));
}

/** Stores a file from disk without reading it all into memory (a Studio estimate's video). */
async function putFile(key, path, contentType, bytes, env = process.env) {
  const s = storage(env);
  if (!s) throw new Error("Storage is not set up.");
  const fs = require("fs");
  await s.client.send(new PutObjectCommand({ Bucket: s.bucket, Key: key, Body: fs.createReadStream(path), ContentType: contentType, ContentLength: bytes }));
}

/** Saves a stored file to disk (a Studio video's cut, for the estimate's AI check). */
async function downloadTo(key, path, env = process.env) {
  const s = storage(env);
  if (!s) throw new Error("Storage is not set up.");
  const fs = require("fs");
  const { pipeline } = require("stream/promises");
  const res = await s.client.send(new GetObjectCommand({ Bucket: s.bucket, Key: key }));
  await pipeline(res.Body, fs.createWriteStream(path));
}

/** The uploaded file's size, or null when it is not there. */
async function storedBytes(key, env = process.env) {
  const s = storage(env);
  if (!s) return null;
  try {
    const head = await s.client.send(new HeadObjectCommand({ Bucket: s.bucket, Key: key }));
    return head.ContentLength ?? null;
  } catch (e) {
    if (e?.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

/** Copies a stored file to another key in the same bucket (the asset bank's misfiled slides, 2026-12-03). */
async function copyObject(from, to, env = process.env) {
  const s = storage(env);
  if (!s) throw new Error("Storage is not set up.");
  // CopySource is "<bucket>/<key>", each part URL-encoded.
  await s.client.send(new CopyObjectCommand({ Bucket: s.bucket, Key: to, CopySource: `${s.bucket}/${from.split("/").map(encodeURIComponent).join("/")}` }));
}

/** Removes a stored file: only after its copy is checked (copyObject, then storedBytes). */
async function deleteObject(key, env = process.env) {
  const s = storage(env);
  if (!s) throw new Error("Storage is not set up.");
  await s.client.send(new DeleteObjectCommand({ Bucket: s.bucket, Key: key }));
}

module.exports = { storage, cleanCut, uploadUrl, viewUrl, downloadUrl, storedBytes, putObject, putFile, downloadTo, copyObject, deleteObject };
