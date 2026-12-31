/* Evidence photographs: upload, fetch, withdraw.
 *
 * The body is the raw image, not multipart. A browser already has the bytes as
 * a Blob, so wrapping them in a multipart envelope only to unwrap them on this
 * side adds a dependency and a parser for no gain. Metadata rides in the query
 * string, where it is short, typed and easy to validate.
 *
 * Everything the caller sends about the file is treated as a claim: the
 * content type is checked against an allowlist and the extension is derived
 * from it, the byte length is measured here rather than read from a header,
 * and the storage key is built from the digest so a caller cannot choose where
 * its bytes land.
 */
import { requireOrg, requireRole } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import {
  getStorage, digest, storageKey, typeAllowed, allowedTypes, MAX_BYTES
} from "../lib/storage.js";

/* A JSON body limit of 2 MB is right for the rest of the API and far too small
   for a photograph, so this route carries its own. */
const rawBody = {
  parser: function (req, body, done) { done(null, body); },
  limit: MAX_BYTES + 1024
};

export default async function attachmentRoutes(app) {
  /* Fastify needs to be told not to parse these types as JSON. The parser is
     registered on this plugin instance only, so the rest of the API keeps the
     strict JSON body it expects. */
  for (const type of allowedTypes()) {
    app.addContentTypeParser(type, { parseAs: "buffer", bodyLimit: rawBody.limit }, rawBody.parser);
  }

  app.post("/api/orgs/:orgId/attachments", { preHandler: requireRole("member") }, async (req, reply) => {
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!typeAllowed(contentType)) {
      return reply.code(415).send({
        error: "that file type cannot be stored here",
        allowed: allowedTypes()
      });
    }
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return reply.code(400).send({ error: "the request body is empty" });
    }
    if (body.length > MAX_BYTES) {
      return reply.code(413).send({ error: `that file is larger than ${Math.round(MAX_BYTES / 1048576)} MB`, maxBytes: MAX_BYTES });
    }

    const q = req.query || {};
    const lat = q.lat === undefined || q.lat === "" ? null : Number(q.lat);
    const lng = q.lng === undefined || q.lng === "" ? null : Number(q.lng);
    if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
      return reply.code(400).send({ error: "latitude out of range" });
    }
    if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
      return reply.code(400).send({ error: "longitude out of range" });
    }

    const sha = digest(body);

    /* The same photograph, already here. Attach the stored object to the new
       record rather than writing a second copy: a crew photographed on three
       records is one object, and a re-upload after a dropped connection costs
       nothing. */
    const existing = await repo.attachmentByDigest(req.orgId, sha);
    const key = existing ? existing.storage_key : storageKey(req.orgId, sha, contentType);
    const store = getStorage();
    if (!existing) {
      await store.put(key, body, contentType);
    }

    let row;
    try {
      row = await repo.createAttachment(req.orgId, req.user.id, {
        siteId: q.siteId || existing?.site_id || null,
        recordId: q.recordId || null,
        reportId: q.reportId || null,
        storageKey: key,
        storage: existing ? existing.storage : store.name,
        contentType,
        byteSize: body.length,
        sha256: sha,
        caption: q.caption ? String(q.caption).slice(0, 500) : null,
        originalName: q.name ? String(q.name).slice(0, 200) : null,
        takenAt: q.takenAt || null,
        lat, lng
      });
    } catch (err) {
      /* The row failed. If this upload wrote the object, take it back out —
         otherwise the bucket accumulates bytes no row accounts for. Never
         remove an object an earlier row still points at. */
      if (!existing) { try { await store.remove(key); } catch { /* logged below */ } }
      throw err;
    }

    await repo.audit({
      orgId: req.orgId, userId: req.user.id, action: "attachment.create",
      entity: "attachment", entityId: row.id,
      detail: { bytes: body.length, contentType, deduped: !!existing }, ip: req.ip
    });
    return reply.code(201).send(present(row));
  });

  app.get("/api/orgs/:orgId/attachments", { preHandler: requireOrg }, async (req) => ({
    attachments: (await repo.listAttachments(req.orgId, {
      recordId: req.query?.recordId, reportId: req.query?.reportId, siteId: req.query?.siteId
    })).map(present)
  }));

  /* The bytes. Served through the API rather than from a public URL, because
     a site photograph can show a person, a licence plate or the inside of a
     plant: it is readable by this organisation's members and nobody else. */
  app.get("/api/orgs/:orgId/attachments/:id", { preHandler: requireOrg }, async (req, reply) => {
    const row = await repo.getForOrg("attachments", req.orgId, req.params.id);
    if (!row) return reply.code(404).send({ error: "not found" });
    let bytes;
    try {
      bytes = await getStorage().get(row.storage_key);
    } catch (err) {
      req.log?.error?.({ err: err.message, key: row.storage_key }, "stored object is missing");
      return reply.code(410).send({ error: "the stored file is no longer available" });
    }
    reply
      .header("Content-Type", row.content_type)
      .header("Content-Length", String(bytes.length))
      // It is immutable — the key is the digest — but it is also private, so
      // only the viewer's own browser may keep it.
      .header("Cache-Control", "private, max-age=86400, immutable")
      .header("Content-Disposition",
        `inline; filename="${(row.original_name || row.id).replace(/[^\w.\-]/g, "_")}"`);
    return reply.send(bytes);
  });

  app.delete("/api/orgs/:orgId/attachments/:id", { preHandler: requireRole("member") }, async (req, reply) => {
    const row = await repo.getForOrg("attachments", req.orgId, req.params.id);
    if (!row) return reply.code(404).send({ error: "not found" });
    await repo.softDelete("attachments", req.orgId, req.params.id);
    /* The row is withdrawn; the bytes go only when nothing else points at
       them. Two records sharing one photograph must not lose it because one of
       them was corrected. */
    if (await repo.digestUnreferenced(req.orgId, row.sha256)) {
      try { await getStorage().remove(row.storage_key); } catch (err) {
        req.log?.error?.({ err: err.message }, "object could not be removed; the row is withdrawn");
      }
    }
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "attachment.delete",
      entity: "attachment", entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });
}

/* The storage key is an internal detail — it names the driver's layout and the
   tenant — so it never goes to a client. */
function present(row) {
  return {
    id: row.id, siteId: row.site_id, recordId: row.record_id, reportId: row.report_id,
    contentType: row.content_type, byteSize: Number(row.byte_size), sha256: row.sha256,
    caption: row.caption, originalName: row.original_name, takenAt: row.taken_at,
    lat: row.lat, lng: row.lng, createdAt: row.created_at
  };
}
