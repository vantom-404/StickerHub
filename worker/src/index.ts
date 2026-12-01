// StickerHub Worker entry: one Worker, Static Assets + API on one origin.
//
//   POST /api/<action>   JSON {action, args} — the 31 actions in actions.ts,
//                         Zod-validated per action, same names/contracts as
//                         the original artifact (client/src/api.ts).
//   POST /api/presign    Supabase Storage signed upload URL (replaces the
//                         broken R2 SigV4 draft in deploy/worker.ts).
//   GET  /files/<bucket>/<path>  302 redirect to the public bucket URL
//                         (buckets are public; no proxying needed).
//   anything else        the built React frontend via Static Assets
//                         (SPA fallback configured in wrangler.jsonc).
//
// R2 is NOT required: the approved decision is Supabase Storage for all
// files. No @hatch/space-sdk, no paid services.

import { actions, type ActionCtx } from "./actions";
import { getBearerToken, type RequestAuth } from "./auth";
import { handleLinkVideo, handleResolveLink } from "./linkimport";
import { requestSchemas, responseSchemas, type ActionName } from "./shapes";
import { createClients, verifyToken } from "./supabase";
import { extForMime, randomSuffix } from "./storage";
import { ApiError, type Env } from "./types";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type,authorization",
};

const ALLOWED_IMAGE = ["image/png", "image/webp", "image/jpeg"];
const ALLOWED_AUDIO = ["audio/mpeg", "audio/ogg", "audio/webm"];
const MAX_IMAGE = 2 * 1024 * 1024;
const MAX_AUDIO = 5 * 1024 * 1024;

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { ...CORS, ...extraHeaders } });
}

function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) return json({ error: err.message }, err.status);
  if (err instanceof Error) return json({ error: err.message || "حدث خطأ غير متوقع" }, 400);
  return json({ error: "حدث خطأ غير متوقع" }, 500);
}

function supabaseConfigured(env: Env): boolean {
  const url = (env.SUPABASE_URL || "").trim();
  const key = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
  return Boolean(url && key);
}

async function handleAction(request: Request, env: Env, actionName: string): Promise<Response> {
  if (!supabaseConfigured(env)) {
    return json({ error: "التخزين السحابي غير مضبوط — اضبط متغيرات البيئة" }, 503);
  }
  const action = (actions as Record<string, unknown>)[actionName] as
    | ((ctx: ActionCtx, args: never) => Promise<unknown>)
    | undefined;
  if (!action) return json({ error: `إجراء غير معروف: ${actionName}` }, 404);

  let body: { action?: unknown; args?: unknown } | null = null;
  try {
    body = (await request.json()) as { action?: unknown; args?: unknown } | null;
  } catch {
    return json({ error: "جسم الطلب ليس JSON صالحاً" }, 400);
  }
  const args = body?.args ?? {};
  const schema = requestSchemas[actionName as ActionName];
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return json({ error: first ? `بيانات غير صالحة: ${first.path.join(".") || first.message}` : "بيانات غير صالحة" }, 400);
  }

  const token = getBearerToken(request);
  const clients = createClients(env, token);
  const user = await verifyToken(clients.anon, token);
  const auth: RequestAuth = { token, user };
  const ctx: ActionCtx = { env, auth, anon: clients.anon, service: clients.service };
  try {
    const result = await action(ctx, parsed.data as never);
    const responseSchema = responseSchemas[actionName as ActionName];
    const checked = responseSchema.safeParse(result);
    if (!checked.success) {
      console.error(`[stickerhub] invalid response for ${actionName}:`, checked.error.issues);
      return json({ error: "استجابة غير صالحة من الخادم" }, 500);
    }
    return json(checked.data);
  } catch (err) {
    return errorResponse(err);
  }
}

async function handlePresign(request: Request, env: Env): Promise<Response> {
  if (!supabaseConfigured(env)) {
    return json({ error: "التخزين السحابي غير مضبوط — اضبط متغيرات البيئة" }, 503);
  }
  const token = getBearerToken(request);
  const clients = createClients(env, token);
  const user = await verifyToken(clients.anon, token);
  if (!user) return json({ error: "يجب تسجيل الدخول أولاً" }, 401);
  // Banned users cannot upload (same 403 as the authenticated actions).
  if (user.banned_until && new Date(user.banned_until).getTime() > Date.now()) {
    return json({ error: "تم حظر حسابك — تواصل مع الإدارة" }, 403);
  }
  let body: { contentType?: unknown; size?: unknown } | null = null;
  try {
    body = (await request.json()) as { contentType?: unknown; size?: unknown } | null;
  } catch {
    return json({ error: "جسم الطلب ليس JSON صالحاً" }, 400);
  }
  const contentType = typeof body?.contentType === "string" ? body.contentType : "";
  const size = typeof body?.size === "number" ? body.size : NaN;
  if (!contentType || !Number.isFinite(size)) {
    return json({ error: "contentType and size are required" }, 400);
  }
  const isAudio = ALLOWED_AUDIO.includes(contentType);
  const isImage = ALLOWED_IMAGE.includes(contentType);
  if (!isAudio && !isImage) return json({ error: "unsupported file type" }, 415);
  if (isImage && size > MAX_IMAGE) return json({ error: "image too large" }, 413);
  if (isAudio && size > MAX_AUDIO) return json({ error: "audio too large" }, 413);
  // All uploads go to sticker-images (audio is stored there too, per the
  // Phase 2 storage decision); the key's first segment is the user's uuid,
  // as required by the Storage policies.
  const bucket = "sticker-images";
  const ext = extForMime(contentType, isAudio ? "mp3" : "webp");
  const key = `${user.id}/${Date.now()}-${randomSuffix()}.${ext}`;
  // Prefer the service client (bypasses RLS), but fall back to the caller's
  // own JWT: the Storage policies allow authenticated users to upload into
  // their own folder, so presign keeps working when the service-role secret
  // is not set yet (admin actions are the only part that then stays down).
  const { data, error } = await clients.service.storage.from(bucket).createSignedUploadUrl(key);
  if (error || !data) {
    const fallback = await clients.anon.storage.from(bucket).createSignedUploadUrl(key);
    if (fallback.error || !fallback.data) {
      return json({ error: error?.message ?? fallback.error?.message ?? "تعذّر إنشاء رابط الرفع" }, 500);
    }
    return json({ key, uploadUrl: fallback.data.signedUrl, bucket });
  }
  return json({ key, uploadUrl: data.signedUrl, bucket });
}

function handleFiles(env: Env, pathname: string): Response {
  const rest = decodeURIComponent(pathname.slice("/files/".length));
  const slash = rest.indexOf("/");
  if (slash <= 0) {
    return json(
      { error: "استخدم الصيغة /files/<bucket>/<path> — مثال: /files/sticker-images/<uuid>/pack/..." },
      400,
    );
  }
  const bucket = rest.slice(0, slash);
  const key = rest.slice(slash + 1);
  const base = (env.SUPABASE_URL || "").trim().replace(/\/$/, "");
  return new Response(null, {
    status: 302,
    headers: {
      ...CORS,
      Location: `${base}/storage/v1/object/public/${bucket}/${key}`,
      "Cache-Control": "public, max-age=86400",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }
    if (url.pathname === "/api/presign" && request.method === "POST") {
      return handlePresign(request, env);
    }
    // v15: public-video link import for the sound-sticker Maker.
    // resolveLink finds a direct video file URL; linkVideo proxies the
    // bytes with CORS so the browser can download them.
    if (url.pathname === "/api/resolveLink" && request.method === "GET") {
      return handleResolveLink(request);
    }
    if (url.pathname === "/api/linkVideo" && request.method === "GET") {
      return handleLinkVideo(request);
    }
    if (url.pathname.startsWith("/files/") && request.method === "GET") {
      return handleFiles(env, url.pathname);
    }
    if (url.pathname.startsWith("/api/") && request.method === "POST") {
      const actionName = url.pathname.slice("/api/".length).split("/")[0] ?? "";
      return handleAction(request, env, actionName);
    }
    if (url.pathname === "/api" || url.pathname === "/api/") {
      return json({ ok: true, service: "stickerhub" });
    }
    // Static Assets (the built React frontend, SPA fallback).
    return env.ASSETS.fetch(request);
  },
};
