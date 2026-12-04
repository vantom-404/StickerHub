// Mock Supabase server for Worker tests (Node http, no dependencies).
//
// Implements the small subset of the Supabase surface the Worker actually
// uses, against in-memory tables seeded deterministically:
//   * GoTrue:   GET /auth/v1/user  (Bearer test tokens -> test users)
//   * PostgREST: /rest/v1/<table>  (select/eq/in/is/order/limit/offset,
//     insert/update/delete/upsert, single-object Accept, 23505 uniques)
//   * Storage:  object upload / public GET / signed URLs / signed uploads
//
// What it does NOT simulate (documented limitation): Row Level Security.
// The Worker enforces authorization in code (owner/admin/visibility
// checks); the mock is a plain data store, so the tests validate the
// Worker's code-level checks. RLS itself was already verified live in
// Phase 0 (9/9 behaviour checks passed on the real project) and is a
// second layer under the Worker in production.
//
// Test users (tokens are test-only dummies, never real credentials):
//   test-token-owner -> 11111111-1111-4111-8111-111111111111 (member)
//   test-token-admin -> 22222222-2222-4222-8222-222222222222 (admin)
//   test-token-other -> 33333333-3333-4333-8333-333333333333 (member)

import http from "node:http";
import { randomUUID } from "node:crypto";

// Test user ids. NOTE: these are VALID UUIDs (version 4, variant 8) on
// purpose — Zod v4's uuid() rejects the all-same-digit forms, so the
// uuid-typed admin endpoints (adminSetUserRole etc.) could never be
// called with them. Do not "simplify" them back.
export const OWNER_ID = "11111111-1111-4111-8111-111111111111";
export const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
export const OTHER_ID = "33333333-3333-4333-8333-333333333333";

export const TOKENS = {
  "test-token-owner": { id: OWNER_ID, email: "owner@example.test", display_name: "Owner User", username: "owner_user", role: "member" },
  "test-token-admin": { id: ADMIN_ID, email: "admin@example.test", display_name: "Admin User", username: "admin_user", role: "admin" },
  "test-token-other": { id: OTHER_ID, email: "other@example.test", display_name: "Other User", username: "other_user", role: "member" },
};

const NOW = "2026-11-30T00:00:00.000Z";

const TABLE_DEFAULTS = {
  profiles: { bio: "", avatar_url: null, role: "member", created_at: NOW, updated_at: NOW },
  categories: { icon: "sparkles", sort_order: 0, created_at: NOW },
  sticker_packs: {
    description: "", category_id: null, cover_url: null, cover_object_key: null,
    zip_url: null, zip_object_key: null, status: "draft", is_featured: false,
    download_count: 0, like_count: 0, created_at: NOW, updated_at: NOW,
  },
  stickers: {
    name: "", image_url: null, bucket: "sticker-images", mime_type: "image/webp",
    kind: "static", width: 512, height: 512, size_bytes: 0, emoji: "",
    sort_order: 0, like_count: 0, download_count: 0, created_at: NOW,
  },
  sticker_audio: {
    audio_url: null, bucket: "sticker-images", mime_type: "audio/ogg",
    duration_sec: 0, size_bytes: 0, created_at: NOW,
  },
  favorites: { created_at: NOW },
  likes: { created_at: NOW },
  // v34 (Phase 4.1): follow creators.
  follows: { created_at: NOW },
  downloads: { kind: "pack_zip", created_at: NOW },
  reports: { status: "open", created_at: NOW },
  security_events: { created_at: NOW },
  app_settings: {},
};

// Unique indexes enforced on plain inserts (PostgREST 23505 on violation).
const UNIQUE_INDEXES = {
  favorites: [["user_id", "pack_id"], ["user_id", "sticker_id"]],
  likes: [["user_id", "pack_id"], ["user_id", "sticker_id"]],
  // v34 (Phase 4.1): one follow row per (follower, following) pair.
  follows: [["follower_id", "following_id"]],
  profiles: [["username"]],
  app_settings: [["key"]],
};

function seedTables(origin) {
  const pub = (bucket, key) => `${origin}/storage/v1/object/public/${bucket}/${key}`;
  const s1key = `${OWNER_ID}/1/sticker-one.webp`;
  const s2key = `${OWNER_ID}/1/sticker-two.webp`;
  const s3key = `${OWNER_ID}/2/draft-sticker.webp`;
  const s4key = `${OTHER_ID}/3/other-sticker.webp`;
  const a1key = `${OWNER_ID}/1/audio.ogg`;
  return {
    profiles: [
      { id: OWNER_ID, display_name: "Owner User", username: "owner_user", bio: "owner bio", avatar_url: null, role: "member", created_at: NOW, updated_at: NOW },
      { id: ADMIN_ID, display_name: "Admin User", username: "admin_user", bio: "", avatar_url: null, role: "admin", created_at: NOW, updated_at: NOW },
      { id: OTHER_ID, display_name: "Other User", username: "other_user", bio: "", avatar_url: null, role: "member", created_at: NOW, updated_at: NOW },
    ],
    categories: [
      { id: 1, name_ar: "حب ورومانسية", name_en: "Love & Romance", icon: "heart", sort_order: 1, created_at: NOW },
      { id: 2, name_ar: "ضحك وكوميديا", name_en: "Funny & Comedy", icon: "laugh", sort_order: 2, created_at: NOW },
    ],
    sticker_packs: [
      { id: 1, owner_id: OWNER_ID, name: "Published Pack", description: "a published pack", category_id: 1, cover_url: pub("sticker-images", s1key), cover_object_key: s1key, zip_url: null, zip_object_key: null, status: "published", is_featured: false, download_count: 5, like_count: 2, created_at: NOW, updated_at: NOW },
      { id: 2, owner_id: OWNER_ID, name: "Draft Pack", description: "a draft pack", category_id: null, cover_url: null, cover_object_key: null, zip_url: null, zip_object_key: null, status: "draft", is_featured: false, download_count: 0, like_count: 0, created_at: NOW, updated_at: NOW },
      { id: 3, owner_id: OTHER_ID, name: "Other Published", description: "other user pack", category_id: 2, cover_url: pub("sticker-images", s4key), cover_object_key: s4key, zip_url: null, zip_object_key: null, status: "published", is_featured: false, download_count: 1, like_count: 0, created_at: NOW, updated_at: NOW },
    ],
    stickers: [
      { id: 1, pack_id: 1, name: "Sticker One", image_url: pub("sticker-images", s1key), object_key: s1key, bucket: "sticker-images", mime_type: "image/webp", kind: "static", width: 512, height: 512, size_bytes: 1234, emoji: "😀", sort_order: 0, like_count: 1, download_count: 3, created_at: NOW },
      { id: 2, pack_id: 1, name: "Sticker Two", image_url: pub("sticker-images", s2key), object_key: s2key, bucket: "sticker-images", mime_type: "image/webp", kind: "animated", width: 512, height: 512, size_bytes: 2345, emoji: "😂", sort_order: 1, like_count: 0, download_count: 1, created_at: NOW },
      { id: 3, pack_id: 2, name: "Draft Sticker", image_url: pub("sticker-images", s3key), object_key: s3key, bucket: "sticker-images", mime_type: "image/webp", kind: "static", width: 512, height: 512, size_bytes: 1000, emoji: "🙂", sort_order: 0, like_count: 0, download_count: 0, created_at: NOW },
      { id: 4, pack_id: 3, name: "Other Sticker", image_url: pub("sticker-images", s4key), object_key: s4key, bucket: "sticker-images", mime_type: "image/webp", kind: "static", width: 512, height: 512, size_bytes: 1500, emoji: "🐱", sort_order: 0, like_count: 0, download_count: 0, created_at: NOW },
    ],
    sticker_audio: [
      { id: 1, sticker_id: 1, audio_url: pub("sticker-images", a1key), object_key: a1key, bucket: "sticker-images", mime_type: "audio/ogg", duration_sec: 3.5, size_bytes: 4567, created_at: NOW },
    ],
    favorites: [],
    likes: [],
    // v34 (Phase 4.1): no follows seeded — tests create their own.
    follows: [],
    downloads: [],
    reports: [],
    // v20: seeded audit trail (created by the v18 migration in production).
    security_events: [
      { id: 1, event_type: "role_changed", user_id: ADMIN_ID, ip: "127.0.0.1", details: { targetUserId: OTHER_ID, role: "admin" }, created_at: "2026-11-30T00:00:00.000Z" },
      { id: 2, event_type: "user_banned", user_id: ADMIN_ID, ip: null, details: { targetUserId: OTHER_ID }, created_at: "2026-11-30T01:00:00.000Z" },
    ],
    app_settings: [],
  };
}

function toComparable(v) {
  if (v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

function valuesEqual(rowVal, filterVal) {
  if (rowVal == null) return filterVal == null;
  if (typeof rowVal === "number") return rowVal === Number(filterVal);
  if (typeof rowVal === "boolean") return rowVal === (filterVal === "true");
  return String(rowVal) === String(filterVal);
}

function parseFilter(raw) {
  // raw like "eq.5", "in.(1,2,3)", "is.null", "gte.10", "not.is.null"
  if (raw.startsWith("not.")) {
    const inner = parseFilter(raw.slice(4));
    return { ...inner, negate: true };
  }
  const dot = raw.indexOf(".");
  if (dot === -1) return { op: "eq", value: raw };
  const op = raw.slice(0, dot);
  let value = raw.slice(dot + 1);
  if (op === "in" && value.startsWith("(") && value.endsWith(")")) {
    return { op, value: value.slice(1, -1).split(",").map((v) => toComparable(v)) };
  }
  return { op, value: toComparable(value) };
}

function rowMatches(row, filters) {
  for (const [col, f] of filters) {
    const v = row[col];
    let ok;
    switch (f.op) {
      case "eq": ok = valuesEqual(v, f.value); break;
      case "neq": ok = !valuesEqual(v, f.value); break;
      case "gt": ok = typeof v === "number" && v > f.value; break;
      case "gte": ok = typeof v === "number" && v >= f.value; break;
      case "lt": ok = typeof v === "number" && v < f.value; break;
      case "lte": ok = typeof v === "number" && v <= f.value; break;
      case "in": ok = f.value.some((x) => valuesEqual(v, x)); break;
      case "is":
        if (f.value === null) ok = v == null;
        else if (f.value === "not-null") ok = v != null;
        else ok = false;
        break;
      default: return false;
    }
    if (f.negate) ok = !ok;
    if (!ok) return false;
  }
  return true;
}

function applyOrder(rows, orderParam) {
  if (!orderParam) return rows;
  const keys = orderParam.split(",").map((part) => {
    const [col, dir = "asc"] = part.split(".");
    return { col, desc: dir.toLowerCase().startsWith("desc") };
  });
  const cmp = (a, b) => {
    for (const { col, desc } of keys) {
      const av = a[col];
      const bv = b[col];
      let d = 0;
      if (av == null && bv == null) d = 0;
      else if (av == null) d = 1; // Postgres: nulls last on ASC, first on DESC
      else if (bv == null) d = -1;
      else if (typeof av === "number" && typeof bv === "number") d = av - bv;
      else d = String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0;
      if (d !== 0) return desc ? -d : d;
    }
    return 0;
  };
  return [...rows].sort(cmp);
}

function project(rows, selectParam) {
  if (!selectParam || selectParam === "*") return rows;
  const cols = selectParam.split(",").map((c) => c.trim()).filter(Boolean);
  return rows.map((r) => {
    const out = {};
    for (const c of cols) out[c] = r[c] ?? null;
    return out;
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  res.end(payload);
}

/** Create the mock server. `listen()` resolves with {port, url}. */
export function createMockServer() {
  let tables = null;
  let origin = "";
  const objects = new Map(); // "bucket/key" -> {bytes, contentType}
  let nextIds = {};

  function reset() {
    tables = seedTables(origin);
    nextIds = {};
    for (const [name, rows] of Object.entries(tables)) {
      nextIds[name] = rows.reduce((m, r) => Math.max(m, typeof r.id === "number" ? r.id : 0), 0) + 1;
    }
    objects.clear();
    for (const s of tables.stickers) objects.set(`sticker-images/${s.object_key}`, { bytes: Buffer.from("seed-sticker-bytes"), contentType: s.mime_type });
    for (const a of tables.sticker_audio) objects.set(`sticker-images/${a.object_key}`, { bytes: Buffer.from("seed-audio-bytes"), contentType: a.mime_type });
    // v20: orphan files (nothing references them) + a referenced avatar,
    // for the Storage manager tests.
    objects.set("sticker-images/orphan.webp", { bytes: Buffer.from("orphan-bytes"), contentType: "image/webp" });
    objects.set("sticker-packs/orphan.zip", { bytes: Buffer.from("orphan-zip-bytes"), contentType: "application/zip" });
    objects.set(`user-avatars/${ADMIN_ID}/avatar.png`, { bytes: Buffer.from("seed-avatar-bytes"), contentType: "image/png" });
    tables.profiles[1].avatar_url = `${origin}/storage/v1/object/public/user-avatars/${ADMIN_ID}/avatar.png`;
  }

  function uniqueViolation(table, row) {
    const indexes = UNIQUE_INDEXES[table] ?? [];
    for (const cols of indexes) {
      // Partial unique indexes: only apply when all indexed cols are non-null.
      if (cols.some((c) => row[c] == null)) continue;
      const clash = tables[table].find((r) => cols.every((c) => valuesEqual(r[c], row[c])));
      if (clash) {
        return {
          code: "23505",
          message: `duplicate key value violates unique constraint "uq_${table}_${cols.join("_")}"`,
          details: `Key (${cols.join(", ")})=(${cols.map((c) => row[c]).join(", ")}) already exists.`,
          hint: null,
        };
      }
    }
    return null;
  }

  function insertRow(table, input) {
    const row = { ...(TABLE_DEFAULTS[table] ?? {}), ...input };
    if ("id" in (TABLE_DEFAULTS[table] ?? {}) || table !== "app_settings") {
      if (row.id == null) row.id = nextIds[table]++;
    }
    const clash = uniqueViolation(table, row);
    if (clash) return { error: clash };
    tables[table].push(row);
    return { row };
  }

  async function handleRest(req, res, table, search) {
    if (!tables[table]) return sendJson(res, 404, { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache`, details: null, hint: null });
    const prefer = req.headers["prefer"] ?? "";
    const wantRepresentation = prefer.includes("return=representation");
    const wantObject = (req.headers["accept"] ?? "").includes("application/vnd.pgrst.object+json");
    const select = search.get("select") ?? "*";
    const reserved = new Set(["select", "order", "limit", "offset", "on_conflict"]);
    const filters = [];
    for (const [k, v] of search.entries()) {
      if (!reserved.has(k)) filters.push([k, parseFilter(v)]);
    }
    const respondRows = (rows, status = 200) => {
      const projected = project(rows, select);
      const total = projected.length;
      if (wantObject) {
        if (total !== 1) {
          return sendJson(res, 406, {
            code: "PGRST116",
            message: "JSON object requested, multiple (or no) rows returned",
            details: `Results contain ${total} rows, application/vnd.pgrst.object+json requires 1 row`,
            hint: null,
          });
        }
        return sendJson(res, status, projected[0]);
      }
      return sendJson(res, status, projected, {
        "content-range": total === 0 ? "*/0" : `0-${total - 1}/${total}`,
      });
    };

    if (req.method === "GET") {
      let rows = tables[table].filter((r) => rowMatches(r, filters));
      rows = applyOrder(rows, search.get("order") ?? "");
      const offset = Number(search.get("offset") ?? "0") || 0;
      const limit = search.get("limit") ? Number(search.get("limit")) : null;
      rows = rows.slice(offset, limit == null ? undefined : offset + limit);
      return respondRows(rows);
    }

    const rawBody = await readBody(req);
    let body = null;
    try {
      body = rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {};
    } catch {
      return sendJson(res, 400, { code: "PGRST", message: "Invalid JSON body", details: null, hint: null });
    }

    if (req.method === "POST") {
      const onConflict = search.get("on_conflict");
      const inputs = Array.isArray(body) ? body : [body];
      const out = [];
      for (const input of inputs) {
        if (onConflict && prefer.includes("resolution=merge-duplicates")) {
          const cols = onConflict.split(",");
          const existing = tables[table].find((r) => cols.every((c) => valuesEqual(r[c], input[c])));
          if (existing) {
            Object.assign(existing, input);
            out.push(existing);
            continue;
          }
        } else if (onConflict && prefer.includes("resolution=ignore-duplicates")) {
          const cols = onConflict.split(",");
          const existing = tables[table].find((r) => cols.every((c) => valuesEqual(r[c], input[c])));
          if (existing) {
            out.push(existing);
            continue;
          }
        }
        const { row, error } = insertRow(table, input);
        if (error) return sendJson(res, 409, error);
        out.push(row);
      }
      if (wantRepresentation) return respondRows(out, 201);
      return sendJson(res, 201, undefined);
    }

    if (req.method === "PATCH") {
      const rows = tables[table].filter((r) => rowMatches(r, filters));
      for (const r of rows) Object.assign(r, body);
      if (wantRepresentation) return respondRows(rows);
      res.writeHead(204);
      return res.end();
    }

    if (req.method === "DELETE") {
      const rows = tables[table].filter((r) => rowMatches(r, filters));
      tables[table] = tables[table].filter((r) => !rowMatches(r, filters));
      if (wantRepresentation) return respondRows(rows);
      res.writeHead(204);
      return res.end();
    }

    return sendJson(res, 405, { message: "Method not allowed" });
  }

  async function handleStorage(req, res, pathname, search) {
    const parts = pathname.split("/").filter(Boolean); // storage/v1/object/...
    const kind = parts[3]; // "public" | "sign" | "upload" | <bucket>
    if (kind === "public" && req.method === "GET") {
      const bucket = parts[4];
      const key = parts.slice(5).join("/");
      const obj = objects.get(`${bucket}/${key}`);
      if (!obj) return sendJson(res, 404, { statusCode: "404", error: "Not Found", message: "Object not found" });
      res.writeHead(200, { "content-type": obj.contentType, "cache-control": "public, max-age=86400" });
      return res.end(obj.bytes);
    }
    if (kind === "sign" && req.method === "POST") {
      const bucket = parts[4];
      const key = parts.slice(5).join("/");
      return sendJson(res, 200, { signedURL: `/object/sign/${bucket}/${key}?token=mock-signed-token` });
    }
    if (kind === "sign" && req.method === "GET") {
      const bucket = parts[4];
      const key = parts.slice(5).join("/");
      const obj = objects.get(`${bucket}/${key}`);
      if (!obj) return sendJson(res, 404, { statusCode: "404", error: "Not Found", message: "Object not found" });
      res.writeHead(200, { "content-type": obj.contentType });
      return res.end(obj.bytes);
    }
    if (kind === "upload" && parts[4] === "sign" && req.method === "POST") {
      const bucket = parts[5];
      const key = parts.slice(6).join("/");
      return sendJson(res, 200, { url: `/object/upload/sign/${bucket}/${key}?token=mock-upload-token` });
    }
    if (kind === "upload" && parts[4] === "sign" && req.method === "PUT") {
      const bucket = parts[5];
      const key = parts.slice(6).join("/");
      const bytes = await readBody(req);
      objects.set(`${bucket}/${key}`, { bytes, contentType: req.headers["content-type"] ?? "application/octet-stream" });
      return sendJson(res, 200, { Id: randomUUID(), Key: `${bucket}/${key}` });
    }
    // v20: Storage list — POST /storage/v1/object/list/<bucket>
    // {prefix, limit, offset} -> immediate children; deeper keys collapse
    // into a folder entry (id null, metadata null), like real Supabase.
    if (kind === "list" && req.method === "POST") {
      const bucket = parts[4];
      let body = {};
      try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); } catch { /* ignore */ }
      const prefix = String(body.prefix ?? "").replace(/^\/+|\/+$/g, "");
      const limit = Number(body.limit ?? 100) || 100;
      const offset = Number(body.offset ?? 0) || 0;
      const base = prefix ? `${bucket}/${prefix}/` : `${bucket}/`;
      const entries = new Map();
      for (const [fullKey, obj] of objects) {
        if (!fullKey.startsWith(base)) continue;
        const rest = fullKey.slice(base.length);
        if (!rest) continue;
        const slash = rest.indexOf("/");
        if (slash === -1) {
          entries.set(rest, { name: rest, id: `mock-${fullKey}`, metadata: { size: obj.bytes.length, mimetype: obj.contentType, last_modified: NOW } });
        } else {
          const folder = rest.slice(0, slash);
          if (!entries.has(folder)) entries.set(folder, { name: folder, id: null, metadata: null });
        }
      }
      const sorted = [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return sendJson(res, 200, sorted.slice(offset, offset + limit));
    }
    // v20: Storage remove — DELETE /storage/v1/object/<bucket> {prefixes:[...]}
    if (req.method === "DELETE") {
      const bucket = parts[3];
      let body = {};
      try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); } catch { /* ignore */ }
      const prefixes = Array.isArray(body.prefixes) ? body.prefixes : [];
      const removed = [];
      for (const p of prefixes) {
        const fullKey = `${bucket}/${p}`;
        if (objects.has(fullKey)) {
          objects.delete(fullKey);
          removed.push({ name: p });
        }
      }
      return sendJson(res, 200, removed);
    }
    // Direct upload: POST /storage/v1/object/<bucket>/<key...>
    if (req.method === "POST" || req.method === "PUT") {
      const bucket = parts[3];
      const key = parts.slice(4).join("/");
      const fullKey = `${bucket}/${key}`;
      const upsert = (req.headers["x-upsert"] ?? "") === "true";
      if (req.method === "POST" && objects.has(fullKey) && !upsert) {
        return sendJson(res, 409, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
      }
      const bytes = await readBody(req);
      objects.set(fullKey, { bytes, contentType: req.headers["content-type"] ?? "application/octet-stream" });
      return sendJson(res, 200, { Id: randomUUID(), Key: fullKey });
    }
    return sendJson(res, 404, { statusCode: "404", error: "Not Found", message: "Object not found" });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;
      if (pathname === "/__mock__/reset" && req.method === "POST") {
        reset();
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === "/auth/v1/user" && req.method === "GET") {
        const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization ?? "");
        const token = m?.[1];
        const user = token ? TOKENS[token] : undefined;
        if (!user) return sendJson(res, 401, { code: 401, msg: "Invalid JWT" });
        return sendJson(res, 200, {
          id: user.id,
          aud: "authenticated",
          role: "authenticated",
          email: user.email,
          user_metadata: { display_name: user.display_name, username: user.username },
          created_at: NOW,
        });
      }
      // v20: Auth Admin API (subset) — getUserById for the admin reset action.
      if (pathname.startsWith("/auth/v1/admin/users/") && req.method === "GET") {
        const id = pathname.slice("/auth/v1/admin/users/".length);
        const user = Object.values(TOKENS).find((u) => u.id === id);
        if (!user) return sendJson(res, 404, { code: 404, msg: "User not found" });
        return sendJson(res, 200, {
          user: {
            id: user.id,
            email: user.email,
            user_metadata: { display_name: user.display_name, username: user.username },
            created_at: NOW,
          },
        });
      }
      // v20: password recovery — POST /auth/v1/recover (resetPasswordForEmail).
      if (pathname === "/auth/v1/recover" && req.method === "POST") {
        await readBody(req);
        return sendJson(res, 200, {});
      }
      if (pathname.startsWith("/rest/v1/")) {
        return handleRest(req, res, pathname.slice("/rest/v1/".length).split("/")[0], url.searchParams);
      }
      if (pathname.startsWith("/storage/v1/object")) {
        return handleStorage(req, res, pathname, url.searchParams);
      }
      return sendJson(res, 404, { message: "not found" });
    } catch (e) {
      return sendJson(res, 500, { message: e instanceof Error ? e.message : String(e) });
    }
  });

  return {
    server,
    reset,
    listen() {
      return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          const port = typeof addr === "object" && addr ? addr.port : 0;
          origin = `http://127.0.0.1:${port}`;
          reset();
          resolve({ port, url: origin });
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
