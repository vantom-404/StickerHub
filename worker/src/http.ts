// Shared HTTP response headers for the Worker (v18).
//
// CORS: an allowlist, NOT "*". The SPA is same-origin, so reflecting only
// allowlisted origins changes nothing for the app — it only stops other
// sites from reading API responses cross-origin. Origins that are not in
// the list get NO Access-Control-Allow-Origin header (never echo an
// arbitrary Origin back).
//
// Security headers: applied to EVERY response (API JSON, OPTIONS, the
// /files/ redirect, the link endpoints, and static assets).
//   * Referrer-Policy "no-referrer" — picked for consistency across API
//     and static responses; the app is same-origin and needs no referrer.
//   * No HSTS header: *.workers.dev is HTTPS-only with HSTS preloaded,
//     so an HSTS header here would be redundant.
//   * CSP: the Vite bundle is same-origin scripts; Tailwind/Vite may emit
//     inline styles, hence 'unsafe-inline' for style-src only. The one
//     inline script (splash hider in index.html) is allowed by its sha256
//     hash, not by 'unsafe-inline' — see SECURITY_HEADERS.

export const ALLOWED_ORIGINS = [
  "https://hub.stikora.workers.dev",
  "http://localhost:5173",
  "http://localhost:3000",
] as const;

export const SECURITY_HEADERS: Record<string, string> = {
  // script-src: 'self' plus the sha256 of the ONE inline script in
  // index.html (the splash-screen hider). The client does use an inline
  // script, so plain 'self' would block it and the splash would never
  // hide; a hash is the minimal adjustment (no 'unsafe-inline'). If that
  // inline script ever changes, recompute its sha256 and update this
  // hash. The JSON-LD block needs no allowance (not executed as script).
  // v20: Google Fonts (Cairo/Tajawal) need fonts.googleapis.com (the
  // stylesheet) + fonts.gstatic.com (the font files); local-file previews
  // render via URL.createObjectURL() so img-src/media-src need blob:
  // without it every local preview failed with "image load failed" (v19
  // finding — gallery, Maker, pack upload, SoundMaker).
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'sha256-Jez4bKUUnOUocu2vQf6F+gNU/qX6jVpNsj8Ozx9ezoQ='; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://gaecvgfuiacnzdoxthgw.supabase.co https://*.supabase.co wss://*.supabase.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "X-Frame-Options": "DENY",
};

/** CORS headers for this request: reflect the Origin only when it is
 *  allowlisted. Methods/headers are the same for every response. */
export function corsHeadersFor(request: Request): Record<string, string> {
  const origin = request.headers.get("origin") ?? "";
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "content-type,authorization",
  };
  if ((ALLOWED_ORIGINS as readonly string[]).includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

/** Security headers + CORS for one request, merged with extra headers
 *  (extra headers win on collision). */
export function responseHeaders(
  request: Request,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { ...SECURITY_HEADERS, ...corsHeadersFor(request), ...extra };
}
