// StickerHub API Worker (Cloudflare Workers, free tier).
// Thin handlers only — NO heavy image processing here (it happens in the
// browser with Canvas). Responsibilities:
//   POST /api/presign  -> validate type/size, return a presigned R2 PUT URL
//   GET  /files/<key>  -> controlled public delivery from the private bucket
//
// Secrets (wrangler secret put): R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
// SUPABASE_SERVICE_ROLE_KEY. Vars: SUPABASE_URL, R2_ACCOUNT_ID, R2_BUCKET.

interface Env {
  STICKERS_BUCKET: R2Bucket;
  SUPABASE_URL: string;
  R2_BUCKET: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
}

const ALLOWED_IMAGE = ["image/png", "image/webp", "image/jpeg"];
const ALLOWED_AUDIO = ["audio/mpeg", "audio/ogg", "audio/webm"];
const MAX_IMAGE = 2 * 1024 * 1024;
const MAX_AUDIO = 5 * 1024 * 1024;

async function hmac(key: string, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Minimal SigV4 presign for R2 (S3-compatible). */
async function presignPut(env: Env, key: string, contentType: string): Promise<string> {
  const region = "auto";
  const service = "s3";
  const host = `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "") + "";
  const dateStamp = amzDate.slice(0, 8);
  const expires = 900;
  const credential = `${env.R2_ACCESS_KEY_ID}/${dateStamp}/${region}/${service}/aws4_request`;
  const query = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": credential,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "content-type;host",
  });
  const canonicalUri = `/${env.R2_BUCKET}/${key}`;
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\n`;
  const canonicalRequest = ["PUT", canonicalUri, query.toString(), canonicalHeaders, "content-type;host", "UNSIGNED-PAYLOAD"].join("\n");
  const canonicalHash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalRequest)));
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, canonicalHash].join("\n");
  let k: ArrayBuffer = await hmac(`AWS4${env.R2_SECRET_ACCESS_KEY}`, dateStamp);
  k = await hmac(String.fromCharCode(...new Uint8Array(k)), region);
  // Note: for production use, prefer the aws4fetch library; this sketch shows
  // the intended flow and keeps zero paid dependencies.
  const signature = hex(await hmac(String.fromCharCode(...new Uint8Array(k)), stringToSign));
  return `https://${host}${canonicalUri}?${query.toString()}&X-Amz-Signature=${signature}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "content-type,authorization" };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    if (url.pathname === "/api/presign" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { contentType?: string; size?: number; kind?: string } | null;
      if (!body?.contentType || typeof body.size !== "number") {
        return Response.json({ error: "contentType and size are required" }, { status: 400, headers: cors });
      }
      const isAudio = ALLOWED_AUDIO.includes(body.contentType);
      const isImage = ALLOWED_IMAGE.includes(body.contentType);
      if (!isAudio && !isImage) return Response.json({ error: "unsupported file type" }, { status: 415, headers: cors });
      if (isImage && body.size > MAX_IMAGE) return Response.json({ error: "image too large" }, { status: 413, headers: cors });
      if (isAudio && body.size > MAX_AUDIO) return Response.json({ error: "audio too large" }, { status: 413, headers: cors });
      const ext = body.contentType.split("/")[1] ?? "bin";
      const key = `${isAudio ? "audio" : "stickers"}/${Date.now()}-${crypto.randomUUID()}.${ext}`;
      const uploadUrl = await presignPut(env, key, body.contentType);
      return Response.json({ key, uploadUrl }, { headers: cors });
    }

    if (url.pathname.startsWith("/files/")) {
      const key = decodeURIComponent(url.pathname.slice("/files/".length));
      const obj = await env.STICKERS_BUCKET.get(key);
      if (!obj) return new Response("not found", { status: 404, headers: cors });
      return new Response(obj.body, {
        headers: { ...cors, "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream", "Cache-Control": "public, max-age=86400" },
      });
    }

    return Response.json({ ok: true, service: "stickerhub-api" }, { headers: cors });
  },
};
