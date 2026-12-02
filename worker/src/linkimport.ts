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
//     Streams the video bytes back with allowlisted CORS so the browser can
//     download a file the platform serves without CORS headers. Only video/*
//     content, max 50 MB, 15 s timeout.
//
// Limits (free tier, no yt-dlp, no paid APIs, no VPS):
//   - TikTok / Instagram / Facebook / X actively block direct downloads and
//     often serve login walls or JS shells with no video URL in the HTML.
//     resolveLink reports that honestly and the UI falls back to file upload.
//   - The proxy is NOT an open proxy: only http(s) URLs to public hosts,
//     private/loopback/link-local destinations are rejected (SSRF guard),
//     redirects are followed manually (max 3) with EVERY hop re-validated,
//     and only video/* responses are ever returned.
//   - DNS rebinding cannot be checked in Workers (there is no DNS
//     resolution API): a hostname that resolves to a private address AFTER
//     validation cannot be detected here. The redirect re-validation +
//     the video/* content-type gating are the mitigation.

import { logSecurityEvent } from "./audit";
import { responseHeaders } from "./http";
import { checkRateLimit, clientIp, rateLimitKeyForIp } from "./ratelimit";

const VIDEO_EXTS = [".mp4", ".webm", ".mov", ".m4v"];
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
/** Anonymous link endpoints: 10 requests/min/IP (v18 rate limit). */
const LINK_RATE_LIMIT_PER_MINUTE = 10;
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

const RATE_LIMITED_MESSAGE = "طلبات كثيرة جداً — حاول مجدداً بعد قليل";

function json(
  request: Request,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...responseHeaders(request), "Content-Type": "application/json", ...extraHeaders },
  });
}

/** 429 for a rate-limited link endpoint, with Retry-After (v18). */
async function rateLimited(
  request: Request,
  endpoint: string,
  extra: Record<string, unknown> = {},
): Promise<Response | null> {
  const rl = checkRateLimit(`link:${rateLimitKeyForIp(request)}`, LINK_RATE_LIMIT_PER_MINUTE);
  if (rl.allowed) return null;
  await logSecurityEvent(
    { userId: null, ip: clientIp(request) },
    "rate_limit_hit",
    { endpoint },
  );
  return json(
    request,
    { ok: false, reason: "rate-limited", error: RATE_LIMITED_MESSAGE, ...extra },
    429,
    { "Retry-After": String(rl.retryAfterSec) },
  );
}

/** True when an IPv4 address is in a non-public range. */
function isBlockedIPv4(a: number, b: number, c: number, d: number): boolean {
  void d;
  if (a === 10 || a === 127 || a === 0) return true; // private / loopback / "this network"
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 169 && b === 254) return true; // link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 192 && b === 0 && c === 0) return true; // IANA special 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  return false;
}

/** Expand an IPv6 literal to its 8 groups (handles "::" compression and a
 *  trailing dotted-quad). Returns null when the literal is malformed. */
function ipv6Groups(bare: string): number[] | null {
  let tail: number[] = [];
  let s = bare;
  const lastColon = s.lastIndexOf(":");
  const lastPart = s.slice(lastColon + 1);
  if (lastPart.includes(".")) {
    const m = lastPart.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (!m) return null;
    const o = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (o.some((n) => n > 255)) return null;
    tail = [((o[0]! << 8) | o[1]!), ((o[2]! << 8) | o[3]!)];
    s = s.slice(0, lastColon);
  }
  const parseHextets = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const h of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(h)) return null;
      out.push(parseInt(h, 16));
    }
    return out;
  };
  const halves = s.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 2) {
    const left = parseHextets(halves[0]!);
    const right = parseHextets(halves[1]!);
    if (left === null || right === null) return null;
    const missing = 8 - tail.length - left.length - right.length;
    if (missing < 1) return null; // "::" must compress at least one group
    return [...left, ...Array<number>(missing).fill(0), ...right, ...tail];
  }
  const all = parseHextets(s);
  if (all === null || all.length + tail.length !== 8) return null;
  return [...all, ...tail];
}

/** True when an IPv6 literal is in a non-public range: :: / ::1,
 *  fe80::/10 link-local, fc00::/7 unique-local, and ::ffff:0:0/96
 *  IPv4-mapped (the embedded IPv4 is checked against the IPv4 blocklist).
 *  An unparseable literal fails closed (treated as blocked). */
function isBlockedIPv6(bare: string): boolean {
  const g = ipv6Groups(bare);
  if (g === null) return true;
  if (g.slice(0, 7).every((x) => x === 0) && (g[7] === 0 || g[7] === 1)) return true; // :: / ::1
  if (g[0]! >= 0xfe80 && g[0]! <= 0xfebf) return true; // fe80::/10
  if (g[0]! >= 0xfc00 && g[0]! <= 0xfdff) return true; // fc00::/7
  if (
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff
  ) {
    const a = g[6]! >> 8;
    const b = g[6]! & 0xff;
    const c = g[7]! >> 8;
    const d = g[7]! & 0xff;
    if (isBlockedIPv4(a, b, c, d)) return true;
  }
  return false;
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
  // IPv4 private / loopback / link-local / CGNAT / special ranges.
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    if (isBlockedIPv4(Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4]))) return null;
    return u;
  }
  // IPv6: URL.hostname keeps the brackets ("[::1]") — strip them FIRST,
  // otherwise no prefix check can ever match (the old guard was dead
  // code for exactly this reason).
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare.includes(":")) {
    if (isBlockedIPv6(bare)) return null;
    return u;
  }
  return u;
}

/** Fetch a public URL, following redirects MANUALLY (at most 3) and
 *  re-validating EVERY redirect target with isPublicHttp before fetching
 *  it. Returns null when the URL — or any redirect target — is not a
 *  public http(s) URL, when the chain is too long, or when a redirect has
 *  no usable Location. Network errors throw (callers map them to their
 *  honest error). */
async function fetchPublic(url: string, init: RequestInit): Promise<Response | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = isPublicHttp(current);
    if (!u) return null;
    const res = await fetch(u.toString(), { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc || hop === MAX_REDIRECTS) return null;
      let next: string;
      try {
        next = new URL(loc, u.toString()).toString();
      } catch {
        return null;
      }
      try {
        await res.arrayBuffer();
      } catch {
        /* ignore: close the redirect body */
      }
      current = next;
      continue;
    }
    return res;
  }
  return null;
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

/** Read at most `capBytes` from a response body, then cancel it — the
 *  body is closed cleanly without ever buffering more than the cap. */
async function drainCapped(res: Response, capBytes: number): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.length;
        if (total >= capBytes) break;
      }
    }
  } catch {
    /* ignore: the drain is best-effort */
  }
  try {
    await reader.cancel();
  } catch {
    /* ignore */
  }
}

/** HEAD/Range-verify a candidate video URL: must be video/* and <= 50 MB. */
async function verifyVideoUrl(
  candidate: string,
): Promise<{ ok: true; size?: number } | { ok: false; reason: "fetch-failed" | "too-big" }> {
  try {
    // fetchPublic re-validates the candidate (it comes from page HTML,
    // not from our allowlist) and follows redirects manually, max 3 hops.
    const res = await fetchPublic(candidate, {
      method: "GET",
      headers: { Range: "bytes=0-1023", "User-Agent": UA },
      signal: AbortSignal.timeout(10000),
    });
    if (!res) return { ok: false, reason: "fetch-failed" };
    if (res.status !== 200 && res.status !== 206) return { ok: false, reason: "fetch-failed" };
    const ct = res.headers.get("content-type") || "";
    if (!ct.startsWith("video/")) return { ok: false, reason: "fetch-failed" };
    const len = Number(res.headers.get("content-length") || "0");
    const range = res.headers.get("content-range") || "";
    const total = range.match(/\/(\d+)$/)?.[1];
    const size = total ? Number(total) : len || undefined;
    if (size !== undefined && size > MAX_VIDEO_BYTES) return { ok: false, reason: "too-big" };
    // M-15: drain the range body with a CAPPED reader (mirrors
    // readCappedText). The old `await res.arrayBuffer()` buffered the
    // whole body when the upstream ignored our Range request and answered
    // 200 with no Content-Length — an unbounded read. We only need the
    // stream closed cleanly; 64 KB is far more than the 1 KB range asked
    // for, and anything beyond it is cancelled, never buffered.
    await drainCapped(res, 64 * 1024);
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
    const res = await fetchPublic(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(pageUrl)}&format=json`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) },
    );
    if (!res || !res.ok) return null;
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
  const limited = await rateLimited(request, "resolveLink", { platform: "unknown" });
  if (limited) return limited;
  const raw = new URL(request.url).searchParams.get("url") || "";
  const u = isPublicHttp(raw.trim());
  if (!u) return json(request, { ok: false, platform: "unknown", reason: "bad-url" }, 400);
  let platform = detectPlatform(u);
  if (platform === "unknown") {
    return json(request, { ok: false, platform, reason: "unsupported" }, 400);
  }

  // Direct video file: verify it and return it (plus the proxy URL).
  if (platform === "direct") {
    const v = await verifyVideoUrl(u.toString());
    if (!v.ok) return json(request, { ok: false, platform, reason: v.reason });
    return json(request, {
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
      const res = await fetchPublic(u.toString(), {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(10000),
      });
      if (res && res.ok) {
        const html = await readCappedText(res);
        const candidate = extractVideoUrl(html, "youtube");
        if (candidate) {
          const v = await verifyVideoUrl(candidate);
          if (v.ok) {
            return json(request, {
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
    return json(request, {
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
    const res = await fetchPublic(u.toString(), {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res) {
      return json(request, { ok: false, platform, reason: "blocked" });
    }
    status = res.status;
    finalUrl = res.url || u.toString();
    if (!res.ok) {
      return json(request, { ok: false, platform, reason: "blocked", status });
    }
    html = await readCappedText(res);
  } catch {
    return json(request, { ok: false, platform, reason: "blocked" });
  }
  const finalU = isPublicHttp(finalUrl);
  if (finalU) platform = detectPlatform(finalU);
  const meta = extractMeta(html);
  const candidate = extractVideoUrl(html, platform);
  if (!candidate) {
    const loginWall = /log ?in|sign ?in|captcha|verify (you are|you're) human/i.test(html);
    return json(request, {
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
    return json(request, { ok: false, platform, reason, title: meta.title, thumbnail: meta.thumbnail });
  }
  return json(request, {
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
  const limited = await rateLimited(request, "linkVideo");
  if (limited) return limited;
  const raw = new URL(request.url).searchParams.get("url") || "";
  const u = isPublicHttp(raw.trim());
  if (!u) return json(request, { error: "bad url" }, 400);
  let upstream: Response | null;
  try {
    upstream = await fetchPublic(u.toString(), {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return json(request, { error: "could not fetch the video" }, 502);
  }
  if (!upstream || !upstream.ok || !upstream.body) {
    return json(request, { error: "could not fetch the video" }, 502);
  }
  const ct = upstream.headers.get("content-type") || "";
  if (!ct.startsWith("video/")) {
    return json(request, { error: "the link is not a video file" }, 415);
  }
  const len = Number(upstream.headers.get("content-length") || "0");
  if (len > MAX_VIDEO_BYTES) return json(request, { error: "video is larger than 50 MB" }, 413);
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
      ...responseHeaders(request),
      "Content-Type": ct,
      "Cache-Control": "private, max-age=0",
      ...(len ? { "Content-Length": String(len) } : {}),
    },
  });
}
