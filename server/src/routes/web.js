/* The browser app, served by the same process as the API: one address, one
   deploy, and a session cookie that never has to cross between sites.

   The files are read once at boot into a fixed list, so a request can only ever
   name a file that is in it; there is no path to escape from. */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { config } from "../config.js";
import { gzip as _gzip } from "node:zlib";

const gzip = promisify(_gzip);
const APP = fileURLToPath(new URL("../../../app", import.meta.url));

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".webmanifest": "application/manifest+json", ".webp": "image/webp",
  ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain; charset=utf-8"
};

const PACKED = new Set([".webp", ".woff2", ".png"]);   // already compressed

/* Only what the app really loads: its own files, map tiles once somebody has
   agreed to them, and a 3D tour somebody chose to open. app/legal.js names both
   companies, and tools/check-trust.js holds the two lists together. */
const POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https://server.arcgisonline.com",
  "connect-src 'self'",
  "frame-src https://my.matterport.com",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
].join("; ");

async function load() {
  const files = new Map();
  const add = async (path, body) => {
    const type = TYPES[extname(path)];
    if (!type) return;
    files.set(path, {
      type, body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`,
      zipped: PACKED.has(extname(path)) ? null : await gzip(body)
    });
  };
  for (const e of await readdir(APP, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = join(e.parentPath, e.name);
    await add("/" + relative(APP, full).split(sep).join("/"), await readFile(full));
  }
  await add("/config.js", Buffer.from(`window.VERDA_API = location.origin;\nwindow.VERDA_LEGAL = ${JSON.stringify(config.legal)};\n`));
  files.set("/", files.get("/index.html"));
  return files;
}

export default async function webRoutes(app) {
  if (!existsSync(join(APP, "index.html"))) return;   // the API deployed on its own
  const files = await load();
  for (const [path, f] of files) {
    app.get(path, async (req, reply) => {
      // no-cache means "ask first": a new version shows at once, and an
      // unchanged file costs a phone a few bytes rather than half a megabyte.
      reply.header("Cache-Control", "no-cache").header("ETag", f.etag)
        .header("Vary", "Accept-Encoding").header("Content-Security-Policy", POLICY);
      // A proxy that compresses for us marks the tag weak.
      if (String(req.headers["if-none-match"] || "").includes(f.etag)) return reply.code(304).send();
      reply.type(f.type);
      if (f.zipped && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
        return reply.header("Content-Encoding", "gzip").send(f.zipped);
      }
      return reply.send(f.body);
    });
  }
}
