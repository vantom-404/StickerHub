// StickerHub Worker entry: one Worker, Static Assets + API on one origin.
//
//   POST /api/<action>   JSON {action, args} — the actions in actions.ts,
//                         Zod-validated per action, same names/contracts as
//                         the original artifact (client/src/api.ts).
//   GET  /sitemap.xml    dynamic sitemap generated from the DB (v22, L-2).
//   GET  /files/<bucket>/<path>  302 redirect to the public bucket URL
//                         (buckets are public; no proxying needed).
//   GET  / and known routes  the built React frontend via Static Assets,
//                         with locale/pack meta rewrites (v22, H-5) and
//                         HTTP 404 + noindex for unknown paths (v22, H-3).
//   anything else        the built React frontend via Static Assets
//                         (SPA fallback configured in wrangler.jsonc).
//
// R2 is NOT required: the approved decision is Supabase Storage for all
// files. No @hatch/space-sdk, no paid services.

import { actions, type ActionCtx } from "./actions";
import { EMAIL_UNVERIFIED_MESSAGE, getBearerToken, type RequestAuth } from "./auth";
import { logSecurityEvent } from "./audit";
import { ALLOWED_ORIGINS, corsHeadersFor, responseHeaders, SECURITY_HEADERS } from "./http";
import { handleLinkVideo, handleResolveLink } from "./linkimport";
import { checkRateLimit, clientIp, rateLimitKeyForIp, rateLimitKeyForUserOrIp } from "./ratelimit";
import { requestSchemas, responseSchemas, type ActionName } from "./shapes";
import { createClients, verifyToken } from "./supabase";
import { ApiError, type Env } from "./types";

// CORS is an allowlist (see http.ts), NOT "*": the Origin is reflected
// only when it is allowlisted, otherwise no Access-Control-Allow-Origin
// header is sent. Security headers (CSP etc.) ride on every response.
const RATE_LIMITED_MESSAGE = "طلبات كثيرة جداً — حاول مجدداً بعد قليل";
/** H-12(b): global backstop over ALL POST /api calls, checked BEFORE
 *  verifyToken so junk-token floods never reach Supabase Auth. */
const GLOBAL_API_PER_MINUTE = 300;
/** H-12(a): per-IP read bucket for actions with no tighter limit. */
const READ_PER_MINUTE = 120;

/** Authenticated write actions (60/min/user-or-IP). Reads are limited by
 *  the read bucket (120/min/IP, H-12); recordDownload and admin actions
 *  have their own buckets below. */
const WRITE_ACTIONS = new Set<string>([
  "createPack",
  "updatePack",
  "deletePack",
  "addSticker",
  "updateSticker",
  "deleteSticker",
  "reorderStickers",
  "addGallerySticker",
  "attachAudio",
  "removeAudio",
  "toggleFavorite",
  "toggleLike",
  // v34 (Phase 4.1): follow/unfollow is an authenticated write.
  "toggleFollow",
  "reportContent",
  "updateProfile",
  "removeBackground",
  // v22 (H-10): the rewired client upload paths are writes too.
  "uploadPackZip",
  "uploadAvatar",
]);

function json(
  request: Request,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(data, { status, headers: { ...responseHeaders(request), ...extraHeaders } });
}

/** Map a thrown error to a response. Curated ApiError messages pass
 *  through as-is; anything else is logged server-side (with the action
 *  name) and answered with one generic message — raw Supabase/Postgres
 *  errors, which can leak schema details, never reach the caller. */
function errorResponse(request: Request, err: unknown, actionName?: string): Response {
  if (err instanceof ApiError) return json(request, { error: err.message }, err.status);
  console.error(
    "[stickerhub] unexpected error:",
    actionName ?? "?",
    err instanceof Error ? err.message : String(err),
  );
  return json(request, { error: "حدث خطأ غير متوقع" }, 500);
}

function supabaseConfigured(env: Env): boolean {
  const url = (env.SUPABASE_URL || "").trim();
  const key = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
  return Boolean(url && key);
}

async function handleAction(request: Request, env: Env, actionName: string): Promise<Response> {
  if (!supabaseConfigured(env)) {
    return json(request, { error: "التخزين السحابي غير مضبوط — اضبط متغيرات البيئة" }, 503);
  }
  const action = (actions as Record<string, unknown>)[actionName] as
    | ((ctx: ActionCtx, args: never) => Promise<unknown>)
    | undefined;
  if (!action) return json(request, { error: `إجراء غير معروف: ${actionName}` }, 404);

  // H-12(b): global per-IP backstop over ALL POST /api calls, BEFORE
  // verifyToken — a flood of junk tokens must never reach Supabase Auth.
  // Cheap (one in-memory bucket lookup); the per-action buckets below
  // still run after verification.
  const globalLimit = checkRateLimit(`global:${rateLimitKeyForIp(request)}`, GLOBAL_API_PER_MINUTE);
  if (!globalLimit.allowed) {
    const preClients = createClients(env, null);
    await logSecurityEvent(
      { service: preClients.service, userId: null, ip: clientIp(request) },
      "rate_limit_hit",
      { action: actionName, bucket: "global" },
    );
    return json(request, { error: RATE_LIMITED_MESSAGE }, 429, {
      "Retry-After": String(globalLimit.retryAfterSec),
    });
  }

  let body: { action?: unknown; args?: unknown } | null = null;
  try {
    body = (await request.json()) as { action?: unknown; args?: unknown } | null;
  } catch {
    return json(request, { error: "جسم الطلب ليس JSON صالحاً" }, 400);
  }
  const args = body?.args ?? {};
  const schema = requestSchemas[actionName as ActionName];
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return json(request, { error: first ? `بيانات غير صالحة: ${first.path.join(".") || first.message}` : "بيانات غير صالحة" }, 400);
  }

  const token = getBearerToken(request);
  const clients = createClients(env, token);
  const user = await verifyToken(clients.anon, token);
  const auth: RequestAuth = { token, user, ip: clientIp(request) };
  const ctx: ActionCtx = { env, auth, anon: clients.anon, service: clients.service };
  // Rate limiting (v18, HIGH-6; v22 H-12) — per-isolate token buckets;
  // see ratelimit.ts for the honest limitation (no global limit without
  // a Cloudflare dashboard rule). The global 300/min/IP pre-check above
  // already ran; this is the per-action bucket.
  const rateLimit = checkActionRateLimit(request, actionName, user?.id ?? null);
  if (rateLimit) {
    await logSecurityEvent(
      { service: clients.service, userId: user?.id ?? null, ip: clientIp(request) },
      "rate_limit_hit",
      { action: actionName },
    );
    return json(request, { error: RATE_LIMITED_MESSAGE }, 429, {
      "Retry-After": String(rateLimit),
    });
  }
  try {
    const result = await action(ctx, parsed.data as never);
    const responseSchema = responseSchemas[actionName as ActionName];
    const checked = responseSchema.safeParse(result);
    if (!checked.success) {
      console.error(`[stickerhub] invalid response for ${actionName}:`, checked.error.issues);
      return json(request, { error: "استجابة غير صالحة من الخادم" }, 500);
    }
    return json(request, checked.data);
  } catch (err) {
    // Audit-log email-unverified blocks (the check itself lives in
    // requireUserId, which has no service client for the table insert).
    if (err instanceof ApiError && err.status === 403 && err.message === EMAIL_UNVERIFIED_MESSAGE) {
      await logSecurityEvent(
        { service: clients.service, userId: user?.id ?? null, ip: clientIp(request) },
        "email_unverified_blocked",
        { action: actionName },
      );
    }
    return errorResponse(request, err, actionName);
  }
}

/** Per-action rate-limit bucket (v18; v22 H-12). Returns the Retry-After
 *  seconds when the caller is over the limit, or null when the request may
 *  proceed. Limits: global 300/min/IP (pre-check in handleAction);
 *  recordDownload 30/min/IP; admin actions 30/min/user; other
 *  authenticated writes 60/min/user-or-IP; all other actions (reads)
 *  120/min/IP. NOTE: each bucket gets its own key namespace
 *  (global:/write:/admin:/download:/read:) — buckets are keyed by the
 *  string alone, so sharing one key across different limits would let one
 *  bucket drain another's tokens. */
function checkActionRateLimit(
  request: Request,
  actionName: string,
  userId: string | null,
): number | null {
  let limit: number;
  let key: string;
  if (actionName === "recordDownload") {
    limit = 30;
    key = `download:${rateLimitKeyForIp(request)}`;
  } else if (actionName.startsWith("admin")) {
    limit = 30;
    key = `admin:${rateLimitKeyForUserOrIp(request, userId)}`;
  } else if (WRITE_ACTIONS.has(actionName)) {
    limit = 60;
    key = `write:${rateLimitKeyForUserOrIp(request, userId)}`;
  } else {
    // H-12(a): reads are no longer unlimited.
    limit = READ_PER_MINUTE;
    key = `read:${rateLimitKeyForIp(request)}`;
  }
  const result = checkRateLimit(key, limit);
  return result.allowed ? null : result.retryAfterSec;
}

/** The only buckets /files/ may redirect to (v18, LOW-5). */
const FILES_BUCKETS = ["sticker-images", "sticker-packs", "user-avatars"] as const;

function handleFiles(request: Request, env: Env, pathname: string): Response {
  let rest: string;
  try {
    rest = decodeURIComponent(pathname.slice("/files/".length));
  } catch {
    return json(request, { error: "مسار غير صالح" }, 400);
  }
  const slash = rest.indexOf("/");
  if (slash <= 0) {
    return json(
      request,
      { error: "استخدم الصيغة /files/<bucket>/<path> — مثال: /files/sticker-images/<uuid>/pack/..." },
      400,
    );
  }
  const bucket = rest.slice(0, slash);
  const key = rest.slice(slash + 1);
  if (
    !(FILES_BUCKETS as readonly string[]).includes(bucket) ||
    !key ||
    key.split("/").some((seg) => seg === "" || seg === ".." || seg === ".")
  ) {
    return json(request, { error: "مسار غير صالح" }, 400);
  }
  const base = (env.SUPABASE_URL || "").trim().replace(/\/$/, "");
  return new Response(null, {
    status: 302,
    headers: {
      ...responseHeaders(request),
      Location: `${base}/storage/v1/object/public/${bucket}/${key}`,
      "Cache-Control": "public, max-age=86400",
    },
  });
}

/* ------------------------- static routing (v22, H-3) ------------------------ */

// Client routes the SPA knows (the app itself has no router yet — these
// are the views reachable from the nav; anything else is a junk URL).
const KNOWN_ROUTES = new Set([
  "/",
  "/explore",
  "/gallery",
  "/upload",
  "/maker",
  "/categories",
  "/profile",
  "/admin",
]);

/** Static asset / well-known paths served from ./dist (never a 404 view). */
function isStaticAssetPath(pathname: string): boolean {
  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/downloads/") ||
    pathname.startsWith("/favicon") ||
    pathname.startsWith("/.well-known/")
  ) {
    return true;
  }
  return (
    pathname === "/apple-touch-icon.png" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/robots.txt" ||
    pathname === "/og-image.jpg" ||
    pathname === "/sw.js"
  );
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
}

/** True for a known client route, including /pack/<numeric id> and /creator/<uuid>. */
function isKnownRoute(pathname: string): boolean {
  const p = normalizePath(pathname);
  if (KNOWN_ROUTES.has(p)) return true;
  if (p.startsWith("/pack/")) return /^\d+$/.test(p.slice("/pack/".length));
  if (p.startsWith("/creator/")) return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.slice("/creator/".length));
  return false;
}

/* ------------------------- caching (v22, H-4) ------------------------ */

/** Cache-Control for a static-asset response, by path. HTML pages get
 *  `no-cache` (set by serveIndex); /api/* gets none. */
function cacheControlForAsset(pathname: string): string | null {
  if (pathname.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/downloads/") ||
    pathname.startsWith("/favicon") ||
    pathname === "/apple-touch-icon.png" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/og-image.jpg"
  ) {
    return "public, max-age=86400";
  }
  if (pathname === "/sw.js") return "no-cache";
  if (pathname === "/sitemap.xml") return "public, max-age=3600";
  if (pathname.startsWith("/.well-known/")) return "public, max-age=3600";
  return null;
}

/* ------------------- HTML meta rewrites (v22, H-5) ------------------- */

// Exact strings from client/index.html — the rewrite matches on these, so
// if index.html ever changes them this must change too.
const AR_DESCRIPTION =
  "أنشئ حزم ملصقات واتساب وشاركها مجاناً — صانع ملصقات، معرض أعضاء، وتنزيل مباشر. Create, organize and share WhatsApp sticker packs for free.";
const EN_DESCRIPTION =
  "Create, organize and share WhatsApp sticker packs for free — sticker maker, member gallery, and direct download.";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Replace the (single) attribute matched by `pattern` — which must
 *  capture the text before and after the value as groups 1 and 2 — with
 *  `value`. A replacer function is used so `$` in the value is inserted
 *  literally instead of being read as a $-pattern. */
function replaceAttr(html: string, pattern: RegExp, value: string): string {
  return html.replace(pattern, (_m, g1: string, g2: string) => `${g1}${value}${g2}`);
}

interface PackMeta {
  name: string;
  description: string;
  coverUrl: string | null;
}

/** Locale (+ optional pack) rewrites over the static index.html.
 *  `canonicalPath` is the path the canonical/og:url should point at
 *  (without the lang param, except ?lang=en when lang=en). */
function rewriteIndexHtml(
  html: string,
  opts: { lang: "ar" | "en"; canonicalPath: string; pack?: PackMeta | null },
): string {
  let out = html;
  if (opts.lang === "en") {
    out = out.replace('<html lang="ar" dir="rtl">', '<html lang="en" dir="ltr">');
    out = out.split(AR_DESCRIPTION).join(EN_DESCRIPTION);
    out = out.replace(
      '<meta property="og:locale" content="ar_AR" />',
      '<meta property="og:locale" content="en_US" />',
    );
    out = out.replace(
      '<meta property="og:locale:alternate" content="en_US" />',
      '<meta property="og:locale:alternate" content="ar_AR" />',
    );
  }
  // Canonical + og:url always point at the clean path (with ?lang=en only
  // for the English variant) so crawlers never index ?lang= duplicates.
  const canonical = opts.canonicalPath + (opts.lang === "en" ? "?lang=en" : "");
  out = replaceAttr(out, /(<link rel="canonical" href=")[^"]*(" \/>)/, canonical);
  out = replaceAttr(out, /(<meta property="og:url" content=")[^"]*(" \/>)/, canonical);
  if (opts.pack) {
    const pack = opts.pack;
    const title = `${pack.name} – StickerHub`;
    const line = pack.description.trim()
      ? pack.description.trim().slice(0, 160)
      : `${pack.name} — حزمة ملصقات واتساب على StickerHub`;
    out = out.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
    out = replaceAttr(out, /(<meta property="og:title" content=")[^"]*(" \/>)/, escapeHtml(title));
    out = replaceAttr(out, /(<meta name="twitter:title" content=")[^"]*(" \/>)/, escapeHtml(title));
    // Pack-specific description in all three description tags.
    out = out.split(opts.lang === "en" ? EN_DESCRIPTION : AR_DESCRIPTION).join(escapeHtml(line));
    if (pack.coverUrl) {
      out = replaceAttr(out, /(<meta property="og:image" content=")[^"]*(" \/>)/, escapeHtml(pack.coverUrl));
      out = replaceAttr(out, /(<meta name="twitter:image" content=")[^"]*(" \/>)/, escapeHtml(pack.coverUrl));
    }
  }
  return out;
}

/** Fetch the static index.html from the asset binding and rewrite it.
 *  HTML is always `no-cache`; 404s also carry `X-Robots-Tag: noindex`. */
async function serveIndex(
  request: Request,
  env: Env,
  opts: { status?: number; noindex?: boolean; pack?: PackMeta | null },
): Promise<Response> {
  const url = new URL(request.url);
  const lang = url.searchParams.get("lang") === "en" ? "en" : "ar";
  const assetRes = await env.ASSETS.fetch(new Request(new URL("/", request.url)));
  let html = await assetRes.text();
  const canonicalPath = `${url.origin}${normalizePath(url.pathname)}`;
  // For 404 pages the canonical stays the homepage (the static default),
  // so do not point crawlers at a junk URL.
  html = rewriteIndexHtml(html, {
    lang,
    canonicalPath: opts.status === 404 ? `${url.origin}/` : canonicalPath,
    pack: opts.pack ?? null,
  });
  const headers = new Headers();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  for (const [k, v] of Object.entries(corsHeadersFor(request))) headers.set(k, v);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-cache");
  if (opts.noindex) headers.set("X-Robots-Tag", "noindex");
  return new Response(html, { status: opts.status ?? 200, headers });
}

/** Serve one asset response with security/CORS headers + the H-4
 *  Cache-Control. The asset body and status pass through untouched —
 *  including asset 404s (a missing /assets/*.js stays a 404, it is never
 *  rewritten into the SPA fallback). NOTE: with
 *  `not_found_handling: "single-page-application"` the asset system
 *  answers a missing file with the index.html body (200, text/html)
 *  instead of a 404 — for a static-asset path that HTML body IS the
 *  fallback, so it is converted back to a bare 404 here; a real asset
 *  is never text/html, so this cannot misfire. */
async function serveAsset(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = normalizePath(url.pathname);
  const assetRes = await env.ASSETS.fetch(request);
  const headers = new Headers(assetRes.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  for (const [k, v] of Object.entries(corsHeadersFor(request))) headers.set(k, v);
  if (
    isStaticAssetPath(pathname) &&
    assetRes.status === 200 &&
    (assetRes.headers.get("content-type") ?? "").startsWith("text/html")
  ) {
    // Missing static file served as the SPA fallback — restore the 404.
    return new Response(null, { status: 404, headers });
  }
  const cc = cacheControlForAsset(pathname);
  if (cc) headers.set("Cache-Control", cc);
  return new Response(assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

/* ------------------------- dynamic sitemap (v22, L-2) ------------------------ */

function sitemapXmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** GET /sitemap.xml — generated from the DB: homepage, the public
 *  sections, one /explore?category=<id> per category, and one /pack/<id>
 *  per published pack (limit 1000, newest first) with lastmod. Never
 *  /upload, /profile or /admin. The static sitemap.xml stays in ./dist
 *  as a fallback; this handler intercepts first. */
async function handleSitemap(request: Request, env: Env): Promise<Response> {
  const origin = new URL(request.url).origin;
  const clients = createClients(env, null);
  // All rows here are public, so an anon read returns the same data —
  // the service client is used first (per the audit spec) with an anon
  // fallback when the service key is missing/dead.
  const catRes = await clients.service
    .from("categories")
    .select("id")
    .order("sort_order", { ascending: true })
    .order("id", { ascending: true });
  let catRows = (catRes.error ? null : catRes.data) as Array<{ id: number }> | null;
  if (!catRows) {
    const retry = await clients.anon
      .from("categories")
      .select("id")
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true });
    if (retry.error) return json(request, { error: "تعذّر إنشاء خريطة الموقع" }, 503);
    catRows = (retry.data ?? []) as Array<{ id: number }>;
  }
  const packRes = await clients.service
    .from("sticker_packs")
    .select("id, created_at, updated_at")
    .eq("status", "published")
    .order("id", { ascending: false })
    .limit(1000);
  let packRows = (packRes.error ? null : packRes.data) as Array<{
    id: number;
    created_at: string;
    updated_at: string;
  }> | null;
  if (!packRows) {
    const retry = await clients.anon
      .from("sticker_packs")
      .select("id, created_at, updated_at")
      .eq("status", "published")
      .order("id", { ascending: false })
      .limit(1000);
    if (retry.error) return json(request, { error: "تعذّر إنشاء خريطة الموقع" }, 503);
    packRows = (retry.data ?? []) as Array<{ id: number; created_at: string; updated_at: string }>;
  }
  const urls: Array<{ loc: string; lastmod?: string }> = [
    { loc: `${origin}/` },
    { loc: `${origin}/explore` },
    { loc: `${origin}/gallery` },
    { loc: `${origin}/categories` },
    { loc: `${origin}/maker` },
    ...catRows.map((c) => ({ loc: `${origin}/explore?category=${c.id}` })),
    ...packRows.map((p) => ({
      loc: `${origin}/pack/${p.id}`,
      lastmod: (p.updated_at || p.created_at || "").slice(0, 10) || undefined,
    })),
  ];
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls
      .map(
        (u) =>
          `  <url><loc>${sitemapXmlEscape(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`,
      )
      .join("\n") +
    `\n</urlset>`;
  return new Response(xml, {
    headers: {
      ...responseHeaders(request),
      "Content-Type": "application/xml",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = normalizePath(url.pathname);
    if (request.method === "OPTIONS") {
      // L-20: a preflight from a non-allowlisted origin gets a bare 204
      // (no CORS headers at all). Same-origin / allowlisted preflights
      // keep the normal headers; requests with no Origin at all (curl,
      // non-browser clients) are unaffected.
      const origin = request.headers.get("origin") ?? "";
      if (origin && !(ALLOWED_ORIGINS as readonly string[]).includes(origin)) {
        return new Response(null, { status: 204 });
      }
      return new Response(null, { headers: responseHeaders(request) });
    }
    // L-2: dynamic sitemap intercepts before the static asset.
    if (pathname === "/sitemap.xml" && request.method === "GET") {
      return handleSitemap(request, env);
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
      return handleFiles(request, env, url.pathname);
    }
    if (url.pathname.startsWith("/api/") && request.method === "POST") {
      const actionName = url.pathname.slice("/api/".length).split("/")[0] ?? "";
      return handleAction(request, env, actionName);
    }
    if (url.pathname === "/api" || url.pathname === "/api/") {
      return json(request, { ok: true, service: "stickerhub" });
    }
    // Static Assets (the built React frontend).
    // wrangler.jsonc sets assets.run_worker_first: true, so the Worker
    // sees EVERY request — including ones that match a file in ./dist —
    // and this wrapper runs for all of them (the v18 comment claiming
    // otherwise predates that setting).
    if (request.method === "GET") {
      // H-5: pack pages get pack-specific meta (published packs only);
      // a missing pack is a real 404 (H-3).
      const packMatch = pathname.match(/^\/pack\/(\d+)$/);
      if (packMatch?.[1]) {
        const packId = Number(packMatch[1]);
        const clients = createClients(env, null);
        const { data, error } = await clients.anon
          .from("sticker_packs")
          .select("id, name, description, cover_url")
          .eq("id", packId)
          .eq("status", "published")
          .maybeSingle();
        if (error) {
          // The lookup itself failed (service/DB down): serve the plain
          // homepage HTML with 200 rather than a false 404.
          console.error("[stickerhub] pack meta lookup failed:", error.message);
          return serveIndex(request, env, {});
        }
        if (!data) return serveIndex(request, env, { status: 404, noindex: true });
        const row = data as { name: string; description: string | null; cover_url: string | null };
        return serveIndex(request, env, {
          pack: { name: row.name, description: row.description ?? "", coverUrl: row.cover_url },
        });
      }
      if (isKnownRoute(pathname)) return serveIndex(request, env, {});
      if (isStaticAssetPath(pathname)) return serveAsset(request, env);
      // H-3: any other path is a soft-404 no longer — HTTP 404 with the
      // index.html body (so the client 404 view renders) + noindex.
      return serveIndex(request, env, { status: 404, noindex: true });
    }
    return serveAsset(request, env);
  },
};
