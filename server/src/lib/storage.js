/* Object storage for evidence photographs.
 *
 * A site photograph is the evidence. Everything else in Verda is a claim about
 * what happened; the photograph is the thing an inspector or a lender's
 * consultant actually looks at. Until this module existed they lived in the
 * browser's localStorage, which means they were lost the first time someone
 * cleared their cache, and never existed on a second device at all.
 *
 * Two drivers, one interface:
 *
 *   local  (default) — writes under STORAGE_DIR. Correct for a single host
 *                      with a mounted volume, which is how most deployments of
 *                      this size actually run, and it needs no credentials.
 *   s3               — any S3-compatible endpoint: AWS S3, Cloudflare R2,
 *                      Backblaze B2, MinIO. Signed with SigV4 using node's own
 *                      crypto; no SDK, because a 20 MB dependency to PUT a
 *                      JPEG is not a trade worth making.
 *
 * Keys are `org/<orgId>/<yyyy>/<mm>/<sha256><ext>`. Content-addressed inside a
 * tenant: the same photograph uploaded twice is one object, and a key can
 * never be guessed from a record id.
 */
import { createHash, createHmac } from "node:crypto";
import { mkdir, writeFile, readFile, unlink, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { config } from "../config.js";

/* What a browser may hand us. Deliberately short: this is a photograph store,
   not a file share. An extension is derived from the type rather than trusted
   from the filename, which is attacker-controlled. */
const TYPES = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "application/pdf": ".pdf"
};

export const MAX_BYTES = 12 * 1024 * 1024;   // a phone photo, uncompressed, with room
export const allowedTypes = () => Object.keys(TYPES);
export const extensionFor = (type) => TYPES[type] || "";
export const typeAllowed = (type) => Object.prototype.hasOwnProperty.call(TYPES, type);

export function digest(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function storageKey(orgId, sha, contentType) {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `org/${orgId}/${yyyy}/${mm}/${sha}${extensionFor(contentType)}`;
}

/* ------------------------------- local disk ------------------------------ */

/* A key is built by this module, never by a caller, but resolving it against
   the root and checking the result is still inside that root costs nothing and
   turns a future mistake into an error instead of a path traversal. */
function localPath(key) {
  const root = resolve(config.storageDir);
  const full = resolve(root, key);
  if (full !== root && !full.startsWith(root + sep)) {
    throw Object.assign(new Error("invalid storage key"), { statusCode: 400 });
  }
  return full;
}

const localDriver = {
  name: "local",
  async put(key, body) {
    const full = localPath(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
    return { key, storage: "local" };
  },
  async get(key) {
    return readFile(localPath(key));
  },
  async remove(key) {
    try { await unlink(localPath(key)); } catch (err) {
      // A missing object is the desired end state. Anything else is real.
      if (err.code !== "ENOENT") throw err;
    }
  },
  async exists(key) {
    try { await stat(localPath(key)); return true; } catch { return false; }
  },
  /* The local driver cannot hand the browser a URL to fetch directly — the
     bytes have to come back through the API, which checks the session. */
  signedUrl: null
};

/* ------------------------------ S3-compatible ---------------------------- */

const sha256hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/* AWS Signature Version 4, the subset a single PUT/GET/DELETE needs.
   Spelled out rather than abstracted: every line here corresponds to a step in
   the published algorithm, and that is what makes it checkable. */
function signRequest({ method, key, payloadHash, contentType, now = new Date() }) {
  const { s3 } = config;
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");   // 20260102T030405Z
  const dateStamp = amzDate.slice(0, 8);
  const host = s3.host;
  // Path-style for MinIO and anything self-hosted; virtual-host style is what
  // AWS and R2 expect. config.s3.pathStyle decides.
  const canonicalUri = s3.pathStyle
    ? "/" + encodeKey(s3.bucket) + "/" + encodeKey(key)
    : "/" + encodeKey(key);

  const headers = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };
  if (contentType) headers["content-type"] = contentType;

  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers).sort()
    .map(h => `${h}:${String(headers[h]).trim()}\n`).join("");

  const canonicalRequest = [
    method, canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash
  ].join("\n");

  const scope = `${dateStamp}/${s3.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)
  ].join("\n");

  const kDate = hmac(`AWS4${s3.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, s3.region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${s3.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { url: `https://${host}${canonicalUri}`, headers, canonicalRequest, stringToSign, signature };
}

/* Each path segment is URI-encoded, but the separators are not: S3 keys are
   paths, and encoding the slash would create a key with a literal %2F in it. */
function encodeKey(key) {
  return String(key).split("/").map(encodeURIComponent).join("/");
}

const s3Driver = {
  name: "s3",
  async put(key, body, contentType) {
    const payloadHash = sha256hex(body);
    const { url, headers } = signRequest({ method: "PUT", key, payloadHash, contentType });
    const res = await fetch(url, { method: "PUT", headers, body });
    if (!res.ok) {
      throw new Error(`s3 put failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    return { key, storage: "s3" };
  },
  async get(key) {
    const payloadHash = sha256hex("");
    const { url, headers } = signRequest({ method: "GET", key, payloadHash });
    const res = await fetch(url, { method: "GET", headers });
    if (!res.ok) throw new Error(`s3 get failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  },
  async remove(key) {
    const payloadHash = sha256hex("");
    const { url, headers } = signRequest({ method: "DELETE", key, payloadHash });
    const res = await fetch(url, { method: "DELETE", headers });
    // 404 is the desired end state.
    if (!res.ok && res.status !== 404) throw new Error(`s3 delete failed: ${res.status}`);
  },
  async exists(key) {
    const payloadHash = sha256hex("");
    const { url, headers } = signRequest({ method: "GET", key, payloadHash });
    const res = await fetch(url, { method: "HEAD", headers });
    return res.ok;
  },
  signedUrl: null
};

/* ------------------------------- the handle ------------------------------ */

let driver = null;

export function getStorage() {
  if (driver) return driver;
  driver = config.storageDriver === "s3" ? s3Driver : localDriver;
  return driver;
}

/* Tests swap in a memory driver. Nothing else calls this. */
export function setStorage(d) { driver = d; }

export function memoryStorage() {
  const files = new Map();
  return {
    name: "memory",
    async put(key, body) { files.set(key, Buffer.from(body)); return { key, storage: "memory" }; },
    async get(key) {
      const b = files.get(key);
      if (!b) throw Object.assign(new Error("not found"), { statusCode: 404 });
      return b;
    },
    async remove(key) { files.delete(key); },
    async exists(key) { return files.has(key); },
    signedUrl: null,
    _files: files
  };
}

/* Exported for the signing test: the published AWS test vectors check the
   canonical request and the string to sign, not just the final signature, so
   a failure says which step is wrong. */
export const __sigv4 = { signRequest, encodeKey, sha256hex };
