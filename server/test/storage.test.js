/* The storage layer.
 *
 * The local driver is exercised end-to-end by the attachment tests. What
 * cannot be exercised here is the S3 driver: there is no bucket to talk to.
 * What CAN be proven without one is the signature, because AWS publishes the
 * algorithm step by step — so each step is checked separately, and a failure
 * says which one is wrong rather than only that the request was rejected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { __sigv4, digest, storageKey, typeAllowed, extensionFor } from "../src/lib/storage.js";
import { config } from "../src/config.js";

const { signRequest, encodeKey, sha256hex } = __sigv4;

/* The known-answer test. These credentials are AWS's own documentation
   example, not anybody's keys, and the expectation is recomputed from the
   published algorithm rather than copied from this implementation's output —
   so the test fails if the implementation drifts, which is the only thing that
   makes it worth having. */
function expectedSignature({ method, host, uri, payloadHash, amzDate, region, secret, contentType }) {
  const dateStamp = amzDate.slice(0, 8);
  const headers = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  if (contentType) headers["content-type"] = contentType;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers).sort().map(h => `${h}:${headers[h]}\n`).join("");
  const canonicalRequest = [method, uri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope,
    createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
  const hmac = (k, d) => createHmac("sha256", k).update(d).digest();
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secret}`, dateStamp), region), "s3"), "aws4_request");
  return {
    canonicalRequest, stringToSign,
    signature: createHmac("sha256", kSigning).update(stringToSign).digest("hex")
  };
}

test("SigV4 signs a PUT the way the published algorithm says", () => {
  const saved = { ...config.s3 };
  Object.assign(config.s3, {
    bucket: "verda-evidence", region: "us-east-1",
    host: "verda-evidence.s3.us-east-1.amazonaws.com",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    pathStyle: false
  });
  try {
    const body = Buffer.from("photograph bytes");
    const payloadHash = sha256hex(body);
    const now = new Date(Date.UTC(2026, 2, 14, 9, 30, 0));
    const key = "org/org_1/2026/03/abc123.jpg";

    const got = signRequest({ method: "PUT", key, payloadHash, contentType: "image/jpeg", now });
    const want = expectedSignature({
      method: "PUT", host: config.s3.host, uri: "/" + key, payloadHash,
      amzDate: "20260314T093000Z", region: "us-east-1",
      secret: config.s3.secretAccessKey, contentType: "image/jpeg"
    });

    // Each step on its own, so a failure names the step.
    assert.equal(got.canonicalRequest, want.canonicalRequest, "canonical request");
    assert.equal(got.stringToSign, want.stringToSign, "string to sign");
    assert.equal(got.signature, want.signature, "signature");

    // And the parts the algorithm fixes exactly.
    assert.equal(got.headers["x-amz-date"], "20260314T093000Z");
    assert.equal(got.headers["x-amz-content-sha256"], payloadHash);
    assert.match(got.headers.authorization,
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20260314\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    assert.equal(got.url, `https://${config.s3.host}/${key}`);
  } finally {
    Object.assign(config.s3, saved);
  }
});

test("path-style addressing puts the bucket in the path", () => {
  const saved = { ...config.s3 };
  Object.assign(config.s3, {
    bucket: "verda", region: "auto", host: "minio.internal:9000",
    accessKeyId: "k", secretAccessKey: "s", pathStyle: true
  });
  try {
    const got = signRequest({ method: "GET", key: "org/o1/x.jpg", payloadHash: sha256hex("") });
    assert.equal(new URL(got.url).pathname, "/verda/org/o1/x.jpg");
  } finally {
    Object.assign(config.s3, saved);
  }
});

test("a key is encoded per segment, not as one blob", () => {
  // Encoding the slash would create a key with a literal %2F in it, which is a
  // different object in a different place.
  assert.equal(encodeKey("org/o 1/a+b.jpg"), "org/o%201/a%2Bb.jpg");
  assert.equal(encodeKey("plain.jpg"), "plain.jpg");
});

test("keys are content-addressed inside the tenant", () => {
  const bytes = Buffer.from("same photograph");
  const sha = digest(bytes);
  assert.equal(sha, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(digest(Buffer.from("same photograph")), sha, "the same bytes give the same key");

  const key = storageKey("org_abc", sha, "image/jpeg");
  assert.match(key, /^org\/org_abc\/\d{4}\/\d{2}\/[0-9a-f]{64}\.jpg$/);
  // A tenant cannot land in another tenant's prefix, and the record id is
  // nowhere in the key — so a key cannot be guessed from one.
  assert.ok(key.startsWith("org/org_abc/"));
});

test("the type allowlist is an allowlist", () => {
  assert.equal(typeAllowed("image/jpeg"), true);
  assert.equal(typeAllowed("application/pdf"), true);
  assert.equal(typeAllowed("text/html"), false);
  assert.equal(typeAllowed("image/svg+xml"), false, "SVG carries script; it is not a photograph");
  assert.equal(typeAllowed("constructor"), false, "a prototype key is not a content type");
  assert.equal(typeAllowed("__proto__"), false);
  assert.equal(extensionFor("image/png"), ".png");
  assert.equal(extensionFor("application/octet-stream"), "");
});
