// Public-video LINK import for the sound-sticker Maker (v15).
//
// What this does, honestly:
//   GET /api/resolveLink?url=<public video link>
//     Detects the platform (TikTok / Facebook / X / Instagram / YouTube /
//     direct video file), fetches the public page server-side and tries to
//     find a direct video file URL in it (og:video, twitter:player:stream,
//     TikTok playAddr, schema.org contentUrl). YouTube has no direct file:
//     oEmbed gives title/thumbnail and the response says so plainly.
//     When no file can be found the response says WHY (blocked / not-found /
//     no-direct) — it never pretends a video loaded.
//   GET /api/linkVideo?url=<direct video file URL>
//     Streams the video bytes back with CORS `*` so the browser can download
//     a file the platform serves without CORS headers. Only video/*
//     content, max 50 MB, 15 s timeout.
//
// Limits (free tier, no yt-dlp, no paid APIs, no VPS):
//   - TikTok / Instagram / Facebook / X actively block direct downloads and
//     often serve login walls or JS shells with no video URL in the HTML.
//     resolveLink reports that honestly and the UI falls back to file upload.
//   - The proxy is NOT an open proxy: only http(s) URLs to public hosts,
//     private/loopback/link-local destinations are rejected (SSRF guard),
//     and only video/* responses are ever returned.

const VIDEO_EXTS = [".mp4", ".webm", ".mov", ".m4v"];
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

export type LinkPlatform =
  | "tiktok"
  | "facebook"
  | "x"
  | "instagram"
  | "youtube"
  | "direct"
  | "unknown";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type,authorization",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

/** Reject non-http(s) URLs and private/loopback/link-local destinations. */
function isPublicHttp(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan")
  ) {
    return null;
  }
  // IPv4 private / loopback / link-local / metadata ranges.
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0) return null;
    if (a === 172 && b >= 16 && b <= 31) return null;
    if (a === 192 && b === 168) return null;
    if (a === 169 && b === 254) return null;
  }
  if (host === "[::1]" || host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return null;
  }
  return u;
}

export function detectPlatform(u: URL): LinkPlatform {
  const h = u.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "")
    .replace(/^mobile\./, "");
  if (h === "tiktok.com" || h.endsWith(".tiktok.com") || h === "vm.tiktok.com" || h === "vt.tiktok.com") return "tiktok";
  if (h === "facebook.com" || h.endsWith(".facebook.com") || h === "fb.watch" || h === "fb.com") return "facebook";
  if (h === "x.com" || h === "twitter.com" || h.endsWith(".twitter.com") || h === "t.co") return "x";
  if (h === "instagram.com" || h.endsWith(".instagram.com") || h === "instagr.am") return "instagram";
  if (h === "youtube.com" || h.endsWith(".youtube.com") || h === "youtu.be") return "youtube";
  const path = u.pathname.toLowerCase();
  if (VIDEO_EXTS.some((e) => path.endsWith(e))) return "direct";
  return "unknown";
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** Decode a JSON-escaped string fragment (TikTok embeds \u002F etc.). */
function jsonUnescape(s: string): string {
  try {
    return JSON.parse(`"${s.replace(/"/g, '\\"')}"`) as string;
  } catch {
    return s.replace(/\\u002F/g, "/").replace(/\\u0026/g, "&").replace(/\\\//g, "/");
  }
}

function metaContent(html: string, prop: string): string | null {
  const esc = prop.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']+)["']`,
    "i",
  );
  const m1 = html.match(re1);
  if (m1 && m1[1]) return decodeHtmlEntities(m1[1]);
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${esc}["']`,
    "i",
  );
  const m2 = html.match(re2);
  return m2 && m2[1] ? decodeHtmlEntities(m2[1]) : null;
}

function looksLikeVideoUrl(s: string): boolean {
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const p = u.pathname.toLowerCase();
    return VIDEO_EXTS.some((e) => p.endsWith(e)) || p.includes(".mp4") || u.search.includes("mime_type=video_mp4");
  } catch {
    return false;
  }
}

/** Find a direct video file URL inside a platform page's HTML. */
function extractVideoUrl(html: string, platform: LinkPlatform): string | null {
  // Generic Open Graph / Twitter Player tags (Facebook, X, Instagram).
  for (const prop of ["og:video:secure_url", "og:video", "twitter:player:stream"]) {
    const v = metaContent(html, prop);
    if (v && looksLikeVideoUrl(v)) return v;
  }
  // TikTok: playAddr inside the embedded __UNIVERSAL_DATA__ JSON.
  if (platform === "tiktok") {
    const m = html.match(/"playAddr"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (m && m[1]) {
      const v = jsonUnescape(m[1]);
      if (looksLikeVideoUrl(v)) return v;
    }
    const d = html.match(/"downloadAddr"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (d && d[1]) {
      const v = jsonUnescape(d[1]);
      if (looksLikeVideoUrl(v)) return v;
    }
  }
  // Instagram / generic JSON embeds.
  const vurl = html.match(/"video_url"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (vurl && vurl[1]) {
    const v = jsonUnescape(vurl[1]);
    if (looksLikeVideoUrl(v)) return v;
  }
  // schema.org VideoObject.
  const cu = html.match(/"contentUrl"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (cu && cu[1]) {
    const v = jsonUnescape(cu[1]);
    if (looksLikeVideoUrl(v)) return v;
  }
  // YouTube: streamingData formats with a plain (non-ciphered) URL.
  if (platform === "youtube") {
    const m = html.match(/"url"\s*:\s*"(https:[^"]*googlevideo\.com[^"]*)"/);
    if (m && m[1]) {
      const v = jsonUnescape(m[1]);
      if (looksLikeVideoUrl(v) || v.includes("googlevideo.com")) return v;
    }
  }
  return null;
}

function extractMeta(html: string): { title?: string; thumbnail?: string } {
  const out: { title?: string; thumbnail?: string } = {};
  const title =
    metaContent(html, "og:title") || metaContent(html, "twitter:title");
  const thumb =
    metaContent(html, "og:image") || metaContent(html, "twitter:image");
  if (title) out.title = title;
  if (thumb) out.thumbnail = thumb;
  return out;
}

/** Read a response body as text, capped at MAX_HTML_BYTES. */
async function readCappedText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.length;
      if (total > MAX_HTML_BYTES) break;
      chunks.push(value);
    }
  }
  try {
    await reader.cancel();
  } catch {
    /* ignore */
  }
  const merged = new Uint8Array(total > MAX_HTML_BYTES ? MAX_HTML_BYTES : total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c.subarray(0, Math.max(0, merged.length - off)), off);
    off += c.length;
  }
  return new TextDecoder().decode(merged);
}

/** HEAD/Range-verify a candidate video URL: must be video/* and <= 50 MB. */
async function verifyVideoUrl(
  candidate: string,
): Promise<{ ok: true; size?: number } | { ok: false; reason: "fetch-failed" | "too-big" }> {
  try {
    const res = await fetch(candidate, {
      method: "GET",
      headers: { Range: "bytes=0-1023", "User-Agent": UA },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status !== 200 && res.status !== 206) return { ok: false, reason: "fetch-failed" };
    const ct = res.headers.get("content-type") || "";
    if (!ct.startsWith("video/")) return { ok: false, reason: "fetch-failed" };
    const len = Number(res.headers.get("content-length") || "0");
    const range = res.headers.get("content-range") || "";
    const total = range.match(/\/(\d+)$/)?.[1];
    const size = total ? Number(total) : len || undefined;
    if (size !== undefined && size > MAX_VIDEO_BYTES) return { ok: false, reason: "too-big" };
    // Drain the tiny range body so the subrequest closes cleanly.
    try {
      await res.arrayBuffer();
    } catch {
      /* ignore */
    }
    return { ok: true, size };
  } catch {
    return { ok: false, reason: "fetch-failed" };
  }
}

function proxyUrlFor(videoUrl: string): string {
  return `/api/linkVideo?url=${encodeURIComponent(videoUrl)}`;
}

/** YouTube oEmbed: title/author/thumbnail without any auth. */
async function youtubeOembed(
  pageUrl: string,
): Promise<{ title?: string; thumbnail?: string; author?: string } | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(pageUrl)}&format=json`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    const out: { title?: string; thumbnail?: string; author?: string } = {};
    if (typeof data.title === "string") out.title = data.title;
    if (typeof data.thumbnail_url === "string") out.thumbnail = data.thumbnail_url;
    if (typeof data.author_name === "string") out.author = data.author_name;
    return out;
  } catch {
    return null;
  }
}

export async function handleResolveLink(request: Request): Promise<Response> {
  const raw = new URL(request.url).searchParams.get("url") || "";
  const u = isPublicHttp(raw.trim());
  if (!u) return json({ ok: false, platform: "unknown", reason: "bad-url" }, 400);
  let platform = detectPlatform(u);
  if (platform === "unknown") {
    return json({ ok: false, platform, reason: "unsupported" }, 400);
  }

  // Direct video file: verify it and return it (plus the proxy URL).
  if (platform === "direct") {
    const v = await verifyVideoUrl(u.toString());
    if (!v.ok) return json({ ok: false, platform, reason: v.reason });
    return json({
      ok: true,
      platform,
      title: decodeURIComponent(u.pathname.split("/").pop() || "video"),
      videoUrl: u.toString(),
      proxyUrl: proxyUrlFor(u.toString()),
      size: v.size,
    });
  }

  // YouTube: oEmbed for preview; a direct file is (almost) never available.
  if (platform === "youtube") {
    const meta = await youtubeOembed(u.toString());
    // Best-effort scrape for a plain streaming URL — expected to fail;
    // YouTube serves ciphered URLs to anonymous fetches.
    try {
      const res = await fetch(u.toString(), {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const html = await readCappedText(res);
        const candidate = extractVideoUrl(html, "youtube");
        if (candidate) {
          const v = await verifyVideoUrl(candidate);
          if (v.ok) {
            return json({
              ok: true,
              platform,
              title: meta?.title,
              thumbnail: meta?.thumbnail,
              videoUrl: candidate,
              proxyUrl: proxyUrlFor(candidate),
              size: v.size,
            });
          }
        }
      }
    } catch {
      /* fall through to the honest no-direct answer */
    }
    return json({
      ok: false,
      platform,
      reason: "no-direct",
      title: meta?.title,
      thumbnail: meta?.thumbnail,
    });
  }

  // TikTok / Facebook / X / Instagram: fetch the public page and look for
  // a direct video file URL in its HTML.
  let html = "";
  let status = 0;
  let finalUrl = u.toString();
  try {
    const res = await fetch(u.toString(), {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(10000),
    });
    status = res.status;
    finalUrl = res.url || u.toString();
    if (!res.ok) {
      return json({ ok: false, platform, reason: "blocked", status });
    }
    html = await readCappedText(res);
  } catch {
    return json({ ok: false, platform, reason: "blocked" });
  }
  const finalU = isPublicHttp(finalUrl);
  if (finalU) platform = detectPlatform(finalU);
  const meta = extractMeta(html);
  const candidate = extractVideoUrl(html, platform);
  if (!candidate) {
    const loginWall = /log ?in|sign ?in|captcha|verify (you are|you're) human/i.test(html);
    return json({
      ok: false,
      platform,
      reason: loginWall ? "blocked" : "not-found",
      title: meta.title,
      thumbnail: meta.thumbnail,
    });
  }
  const v = await verifyVideoUrl(candidate);
  if (!v.ok) {
    // TikTok's signed video URLs refuse server-side fetches (the CDN
    // answers 403 even with referer/cookies, and a full GET times out) —
    // report that as "blocked", not as a transient failure, so the UI
    // tells the user to download the video themselves instead of
    // inviting a retry that can never succeed.
    const reason = platform === "tiktok" ? "blocked" : v.reason;
    return json({ ok: false, platform, reason, title: meta.title, thumbnail: meta.thumbnail });
  }
  return json({
    ok: true,
    platform,
    title: meta.title,
    thumbnail: meta.thumbnail,
    videoUrl: candidate,
    proxyUrl: proxyUrlFor(candidate),
    size: v.size,
  });
}

/** Stream a direct video file back with CORS so the browser can download it. */
export async function handleLinkVideo(request: Request): Promise<Response> {
  const raw = new URL(request.url).searchParams.get("url") || "";
  const u = isPublicHttp(raw.trim());
  if (!u) return json({ error: "bad url" }, 400);
  let upstream: Response;
  try {
    upstream = await fetch(u.toString(), {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return json({ error: "could not fetch the video" }, 502);
  }
  if (!upstream.ok || !upstream.body) {
    return json({ error: "could not fetch the video" }, 502);
  }
  const ct = upstream.headers.get("content-type") || "";
  if (!ct.startsWith("video/")) {
    return json({ error: "the link is not a video file" }, 415);
  }
  const len = Number(upstream.headers.get("content-length") || "0");
  if (len > MAX_VIDEO_BYTES) return json({ error: "video is larger than 50 MB" }, 413);
  let seen = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.length;
      if (seen > MAX_VIDEO_BYTES) {
        controller.error(new Error("video is larger than 50 MB"));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  return new Response(upstream.body.pipeThrough(counter), {
    status: 200,
    headers: {
      ...CORS,
      "Content-Type": ct,
      "Cache-Control": "private, max-age=0",
      ...(len ? { "Content-Length": String(len) } : {}),
    },
  });
}
