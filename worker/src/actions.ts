// StickerHub Worker actions — ported from server/src/actions.ts.
//
// Identity: Supabase Auth JWT (verified per request), profiles.id is a UUID
// string. The old ensureUser() auto-admin bootstrap is GONE; the PG trigger
// creates profiles with role='member' and the first admin is seeded manually.
// All user ids in responses are strings; all other ids stay numbers.
// ctx.db / ctx.blobs / ctx.invalidateQueries / ctx.executePrivileged do not
// exist here: reads/writes go through supabase-js, files through Supabase
// Storage (public URLs stored at write time), and the client invalidates
// its own React Query cache. getCloudConfig is DELETED. removeBackground
// keeps its contract but returns an "unavailable" error (no AI model in the
// standalone deployment; the Maker's in-browser local removal is the path).
// No transactions anywhere (same as the original); counters are manual
// read-then-update, same non-atomic behaviour as before.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { AUDIO_MIME_TYPES, IMAGE_MIME_TYPES, requestSchemas, type ActionName } from "./shapes";
import {
  ApiError,
  badRequest,
  GALLERY_PACK_DESC,
  GALLERY_PACK_NAME,
  type AppSettings,
  type AudioRow,
  type CategoryRow,
  type DownloadRow,
  type Env,
  type FavoriteRow,
  type FollowRow,
  type LikeRow,
  type PackRow,
  type ProfileRow,
  type ReportRow,
  type StickerRow,
} from "./types";
import { assertNotBanned, assertServiceAvailable, fetchProfile, getOwnProfile, requireAdmin, requirePackAccess, requireUserId, SERVICE_UNAVAILABLE_MESSAGE, type RequestAuth } from "./auth";
import { logSecurityEvent } from "./audit";
import { decodeBase64, extForMime, getSettings, randomSuffix, saveSettings, uploadFile } from "./storage";
import { throwIfError } from "./supabase";

export interface ActionCtx {
  env: Env;
  auth: RequestAuth;
  anon: SupabaseClient;
  service: SupabaseClient;
  /** Memoized per-request "is the caller an admin" check (one service
   *  profile read, shared by the read-client fallback and the admin
   *  read paths). */
  adminCheck?: Promise<boolean>;
}

type Handler = (ctx: ActionCtx, args: never) => Promise<unknown>;

function handler<A extends ActionName>(
  _name: A,
  fn: (ctx: ActionCtx, args: z.infer<(typeof requestSchemas)[A]>) => Promise<unknown>,
): Handler {
  return (ctx, args) => fn(ctx, args as never);
}

/* ------------------------- mime + magic-byte checks ------------------------ */

/** Sniff the real image type from magic bytes. Returns null when the bytes
 *  match no known image format. */
function sniffImageMime(bytes: Uint8Array): (typeof IMAGE_MIME_TYPES)[number] | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // "RIFF"
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/** Sniff the real audio type from magic bytes. MP3 (ID3 tag or frame sync),
 *  Ogg ("OggS"), WebM/EBML, and MP4/M4A (an "ftyp" box at offset 4 — the
 *  two share the container, so both audio/mp4 and audio/x-m4a accept it). */
function sniffAudioMime(bytes: Uint8Array): (typeof AUDIO_MIME_TYPES)[number] | null {
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return "audio/mpeg"; // ID3
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
    return "audio/mpeg"; // MP3 frame sync
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53
  ) {
    return "audio/ogg"; // "OggS"
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
  ) {
    return "audio/webm"; // EBML
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    return "audio/mp4"; // "ftyp" — MP4 and M4A share the container
  }
  return null;
}

/** Sniff a ZIP archive from magic bytes: local file header PK\x03\x04.
 *  (Empty archives, PK\x05\x06, are rejected — the pack ZIPs this action
 *  stores always contain sticker files.) */
function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  );
}

/** The declared Content-Type (already allowlisted by the Zod schema) must
 *  match the magic bytes of the decoded payload — an attacker-controlled
 *  Content-Type must never be stored in a public bucket on its own say-so. */
function assertMimeMatchesBytes(
  bytes: Uint8Array,
  mimeType: string,
  kind: "image" | "audio",
): void {
  const sniffed = kind === "image" ? sniffImageMime(bytes) : sniffAudioMime(bytes);
  if (sniffed === null) throw badRequest("تعذّر التعرّف على نوع الملف");
  const ok =
    kind === "image"
      ? sniffed === mimeType
      : mimeType === "audio/mp4" || mimeType === "audio/x-m4a"
        ? sniffed === "audio/mp4"
        : sniffed === mimeType;
  if (!ok) throw badRequest("نوع الملف لا يطابق محتواه");
}

/** A storage object key must live in the caller's own folder: the first
 *  path segment is the caller's uuid, as required by the Storage policies.
 *  The Worker builds its keys from the verified user id, so this is
 *  defense-in-depth — it locks the invariant if key construction ever
 *  changes. NOTE: updateSticker takes no object_key input and writes no
 *  key, so there is nothing to check there; the key is constrained at
 *  creation time (addSticker / addGallerySticker / attachAudio). */
function assertOwnObjectKey(uid: string, key: string): void {
  if (!key.startsWith(`${uid}/`)) throw badRequest("مسار الملف غير صالح");
}

/* ------------------------------- row helpers ------------------------------- */

function asPackRows(data: unknown): PackRow[] {
  return (Array.isArray(data) ? data : []) as PackRow[];
}
function asStickerRows(data: unknown): StickerRow[] {
  return (Array.isArray(data) ? data : []) as StickerRow[];
}

/** Is the verified caller an admin? One service-client profile read,
 *  memoized on the request context. (The role is read server-side, never
 *  trusted from the client.) */
async function isCallerAdmin(ctx: ActionCtx): Promise<boolean> {
  if (!ctx.auth.user) return false;
  if (ctx.adminCheck === undefined) {
    ctx.adminCheck = fetchProfile(ctx.service, ctx.auth.user.id).then(
      (p) => p?.role === "admin",
    );
  }
  return ctx.adminCheck;
}

/** The client to read with for this request. DEFAULT: the RLS-scoped anon
 *  client, so reads stay gated by RLS (owner or public). The service
 *  client is used ONLY when the caller passes admin:true AND the caller
 *  is a verified admin AND the read needs cross-user visibility (an admin
 *  reviewing someone else's pending pack). If the service client is dead
 *  in that case, the honest answer is 503 — never a silent downgrade to
 *  an anon read that would hide the pack and report "not found". */
async function readClient(ctx: ActionCtx, opts?: { admin?: boolean }): Promise<SupabaseClient> {
  if (opts?.admin && (await isCallerAdmin(ctx))) {
    const probe = await ctx.service.from("categories").select("id").limit(1);
    if (probe.error) throw new ApiError(503, SERVICE_UNAVAILABLE_MESSAGE);
    return ctx.service;
  }
  return ctx.anon;
}

async function fetchPackById(ctx: ActionCtx, packId: number): Promise<PackRow | null> {
  const { data, error } = await ctx.anon
    .from("sticker_packs")
    .select("*")
    .eq("id", packId)
    .maybeSingle();
  if (error) throwIfError(error, "تعذّر قراءة الحزمة");
  if (data) return data as PackRow;
  // Anon read missed (RLS hides other users' drafts): a verified admin
  // may still need the row (e.g. editing/reviewing a pending pack), so
  // retry once via the service client. Non-admins get null here.
  if (ctx.auth.user && (await isCallerAdmin(ctx))) {
    const retry = await ctx.service
      .from("sticker_packs")
      .select("*")
      .eq("id", packId)
      .maybeSingle();
    if (retry.error) throwIfError(retry.error, "تعذّر قراءة الحزمة");
    return (retry.data as PackRow | null) ?? null;
  }
  return null;
}

async function fetchStickerById(ctx: ActionCtx, stickerId: number): Promise<StickerRow | null> {
  const { data, error } = await ctx.anon
    .from("stickers")
    .select("*")
    .eq("id", stickerId)
    .maybeSingle();
  if (error) throwIfError(error, "تعذّر قراءة الملصق");
  if (data) return data as StickerRow;
  // Same admin fallback as fetchPackById (RLS hides other users' drafts).
  if (ctx.auth.user && (await isCallerAdmin(ctx))) {
    const retry = await ctx.service
      .from("stickers")
      .select("*")
      .eq("id", stickerId)
      .maybeSingle();
    if (retry.error) throwIfError(retry.error, "تعذّر قراءة الملصق");
    return (retry.data as StickerRow | null) ?? null;
  }
  return null;
}

async function getPackOrThrow(ctx: ActionCtx, packId: number): Promise<PackRow> {
  const pack = await fetchPackById(ctx, packId);
  if (!pack) throw badRequest("الحزمة غير موجودة");
  return pack;
}

/** One generic message for "nonexistent" and "unpublished" (v18, LOW-2):
 *  anonymous callers must not be able to tell the two apart. */
export const PACK_NOT_VISIBLE_MESSAGE = "الحزمة غير موجودة أو غير منشورة بعد";

/** Visibility exactly like getPack: published, or owner, or admin. */
async function assertPackVisible(
  service: SupabaseClient,
  auth: RequestAuth,
  pack: PackRow,
): Promise<boolean> {
  if (pack.status === "published") return true;
  const uid = auth.user?.id;
  if (uid && pack.owner_id === uid) return true;
  if (uid) {
    const profile = await fetchProfile(service, uid);
    if (profile?.role === "admin") return true;
    if (!profile) {
      // No row AND no error is ambiguous: it could be "not an admin" or
      // "the service client is dead". Probe so a dead service key surfaces
      // as the honest 503 instead of a misleading "not published".
      await assertServiceAvailable(service);
    }
  }
  throw badRequest(PACK_NOT_VISIBLE_MESSAGE);
}

/** The client to write with for a pack the caller may edit: the RLS-scoped
 *  anon client for the owner, the service client for an admin acting on
 *  someone else's pack. */
function writeClient(ctx: ActionCtx, access: "owner" | "admin"): SupabaseClient {
  return access === "owner" ? ctx.anon : ctx.service;
}

async function requirePackEdit(
  ctx: ActionCtx,
  pack: PackRow,
  notOwnerMessage: string,
): Promise<"owner" | "admin"> {
  return requirePackAccess(ctx.service, ctx.auth, pack.owner_id, notOwnerMessage);
}

/* --------------------------------- shaping --------------------------------- */

interface ShapedSticker {
  id: number;
  packId: number;
  name: string;
  url: string | null;
  kind: "static" | "animated";
  emoji: string;
  width: number;
  height: number;
  sizeBytes: number;
  likeCount: number;
  downloadCount: number;
  liked: boolean;
  isFavorite: boolean;
  audio: { url: string; durationSec: number; mimeType: string } | null;
}

async function shapeStickers(
  client: SupabaseClient,
  rows: StickerRow[],
  userId: string | null,
): Promise<ShapedSticker[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const { data: audioData } = await client.from("sticker_audio").select("*").in("sticker_id", ids);
  const audios = (Array.isArray(audioData) ? audioData : []) as AudioRow[];
  let favSet = new Set<number>();
  let likeSet = new Set<number>();
  if (userId) {
    const { data: favData } = await client
      .from("favorites")
      .select("sticker_id")
      .eq("user_id", userId)
      .in("sticker_id", ids);
    const { data: likeData } = await client
      .from("likes")
      .select("sticker_id")
      .eq("user_id", userId)
      .in("sticker_id", ids);
    favSet = new Set(((Array.isArray(favData) ? favData : []) as FavoriteRow[]).map((f) => f.sticker_id).filter((x): x is number => x != null));
    likeSet = new Set(((Array.isArray(likeData) ? likeData : []) as LikeRow[]).map((l) => l.sticker_id).filter((x): x is number => x != null));
  }
  return rows.map((r) => {
    const audioRow = audios.find((a) => a.sticker_id === r.id);
    return {
      id: r.id,
      packId: r.pack_id,
      name: r.name,
      url: r.image_url,
      kind: r.kind === "animated" ? ("animated" as const) : ("static" as const),
      emoji: r.emoji,
      width: r.width,
      height: r.height,
      sizeBytes: r.size_bytes,
      likeCount: r.like_count,
      downloadCount: r.download_count,
      liked: likeSet.has(r.id),
      isFavorite: favSet.has(r.id),
      audio: audioRow
        ? { url: audioRow.audio_url ?? "", durationSec: audioRow.duration_sec, mimeType: audioRow.mime_type }
        : null,
    };
  });
}

interface ShapedPack {
  id: number;
  name: string;
  description: string;
  categoryId: number | null;
  categoryNameAr: string | null;
  categoryNameEn: string | null;
  coverUrl: string | null;
  status: "draft" | "pending" | "published" | "rejected";
  isFeatured: boolean;
  downloadCount: number;
  likeCount: number;
  stickerCount: number;
  ownerName: string;
  ownerUsername: string;
  liked: boolean;
  isFavorite: boolean;
  hasAudio: boolean;
  hasAnimated: boolean;
  previewUrls: string[];
  createdAt: string;
}

async function shapePacks(
  client: SupabaseClient,
  rows: PackRow[],
  userId: string | null,
): Promise<ShapedPack[]> {
  if (rows.length === 0) return [];
  const packIds = rows.map((p) => p.id);
  const ownerIds = [...new Set(rows.map((p) => p.owner_id))];
  const categoryIds = [...new Set(rows.map((p) => p.category_id).filter((x): x is number => x != null))];
  const { data: ownerData } = await client.from("profiles").select("id, display_name, username").in("id", ownerIds);
  const { data: catData } = categoryIds.length
    ? await client.from("categories").select("id, name_ar, name_en").in("id", categoryIds)
    : { data: [] as CategoryRow[] };
  const { data: stickerData } = await client
    .from("stickers")
    .select("id, pack_id, image_url, kind")
    .in("pack_id", packIds)
    .order("sort_order", { ascending: true })
    .order("id", { ascending: true });
  const stickers = (Array.isArray(stickerData) ? stickerData : []) as Array<{
    id: number;
    pack_id: number;
    image_url: string | null;
    kind: string;
  }>;
  const stickerIds = stickers.map((s) => s.id);
  const { data: audioData } = stickerIds.length
    ? await client.from("sticker_audio").select("sticker_id").in("sticker_id", stickerIds)
    : { data: [] as AudioRow[] };
  const audioStickerIds = new Set(
    ((Array.isArray(audioData) ? audioData : []) as AudioRow[]).map((a) => a.sticker_id),
  );
  let favPackIds = new Set<number>();
  let likePackIds = new Set<number>();
  if (userId) {
    const { data: favData } = await client
      .from("favorites")
      .select("pack_id")
      .eq("user_id", userId)
      .in("pack_id", packIds);
    const { data: likeData } = await client
      .from("likes")
      .select("pack_id")
      .eq("user_id", userId)
      .in("pack_id", packIds);
    favPackIds = new Set(
      ((Array.isArray(favData) ? favData : []) as FavoriteRow[]).map((f) => f.pack_id).filter((x): x is number => x != null),
    );
    likePackIds = new Set(
      ((Array.isArray(likeData) ? likeData : []) as LikeRow[]).map((l) => l.pack_id).filter((x): x is number => x != null),
    );
  }
  const ownerById = new Map(
    ((Array.isArray(ownerData) ? ownerData : []) as ProfileRow[]).map((o) => [o.id, o]),
  );
  const catById = new Map(
    ((Array.isArray(catData) ? catData : []) as CategoryRow[]).map((c) => [c.id, c]),
  );
  return rows.map((p) => {
    const owner = ownerById.get(p.owner_id);
    const cat = p.category_id != null ? catById.get(p.category_id) : undefined;
    const packStickers = stickers.filter((s) => s.pack_id === p.id);
    const previewUrls: string[] = [];
    for (const s of packStickers.slice(0, 4)) {
      if (s.image_url) previewUrls.push(s.image_url);
    }
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      categoryId: p.category_id,
      categoryNameAr: cat?.name_ar ?? null,
      categoryNameEn: cat?.name_en ?? null,
      coverUrl: p.cover_url,
      status: (["draft", "pending", "published", "rejected"].includes(p.status)
        ? p.status
        : "draft") as ShapedPack["status"],
      isFeatured: p.is_featured,
      downloadCount: p.download_count,
      likeCount: p.like_count,
      stickerCount: packStickers.length,
      ownerId: p.owner_id,
      ownerName: owner?.display_name ?? "",
      ownerUsername: owner?.username ?? "",
      liked: likePackIds.has(p.id),
      isFavorite: favPackIds.has(p.id),
      hasAudio: packStickers.some((s) => audioStickerIds.has(s.id)),
      hasAnimated: packStickers.some((s) => s.kind === "animated"),
      previewUrls,
      createdAt: p.created_at,
    };
  });
}

/* --------------------------- creator shaping (v34) --------------------------- */

interface ShapedCreator {
  id: string;
  displayName: string;
  username: string;
  bio: string;
  avatarUrl: string | null;
  packCount: number;
  followerCount: number;
  followingCount: number;
  isFollowing: boolean;
}

/** Batched counts for a set of creators: followers, following, and
 *  PUBLISHED packs only (draft counts never leak through a public
 *  count). Bounded (v18): each list is capped at 1000 rows, so counts
 *  saturate there on very large accounts — same convention as getHome. */
async function shapeCreators(
  client: SupabaseClient,
  rows: ProfileRow[],
  callerId: string | null,
): Promise<ShapedCreator[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const { data: followerData } = await client
    .from("follows")
    .select("follower_id, following_id")
    .in("following_id", ids)
    .limit(1000);
  const { data: followingData } = await client
    .from("follows")
    .select("follower_id, following_id")
    .in("follower_id", ids)
    .limit(1000);
  const { data: packData } = await client
    .from("sticker_packs")
    .select("id, owner_id")
    .eq("status", "published")
    .in("owner_id", ids)
    .limit(1000);
  const followers = (Array.isArray(followerData) ? followerData : []) as FollowRow[];
  const following = (Array.isArray(followingData) ? followingData : []) as FollowRow[];
  const packs = asPackRows(packData);
  let followedSet = new Set<string>();
  if (callerId) {
    const { data: mineData } = await client
      .from("follows")
      .select("following_id")
      .eq("follower_id", callerId)
      .in("following_id", ids);
    followedSet = new Set(
      ((Array.isArray(mineData) ? mineData : []) as FollowRow[]).map((f) => f.following_id),
    );
  }
  return rows.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    username: r.username,
    bio: r.bio,
    avatarUrl: r.avatar_url,
    packCount: packs.filter((p) => p.owner_id === r.id).length,
    followerCount: followers.filter((f) => f.following_id === r.id).length,
    followingCount: following.filter((f) => f.follower_id === r.id).length,
    isFollowing: followedSet.has(r.id),
  }));
}

/** The target creator must exist as a profile (400 otherwise — a follow
 *  of a phantom user must not succeed). */
async function getCreatorProfileOrThrow(ctx: ActionCtx, userId: string): Promise<ProfileRow> {
  const profile = await fetchProfile(ctx.anon, userId);
  if (!profile) throw badRequest("المستخدم غير موجود");
  return profile;
}

/** Current follower count for one creator (bounded read, same 1000 cap). */
async function readFollowerCount(ctx: ActionCtx, userId: string): Promise<number> {
  const { data, error } = await ctx.anon
    .from("follows")
    .select("id")
    .eq("following_id", userId)
    .limit(1000);
  throwIfError(error, "تعذّر قراءة المتابعين");
  return Array.isArray(data) ? data.length : 0;
}

/* ------------------------------ target checks ------------------------------ */

function validateExactlyOneTarget(args: { packId?: number | null; stickerId?: number | null }): void {
  const hasPack = args.packId != null;
  const hasSticker = args.stickerId != null;
  if (!hasPack && !hasSticker) throw badRequest("حدد حزمة أو ملصقاً");
  if (hasPack && hasSticker) throw badRequest("حدد حزمة أو ملصقاً واحداً فقط");
}

/** The single target of a download/report must exist (one SELECT). */
async function assertTargetExists(
  ctx: ActionCtx,
  args: { packId?: number | null; stickerId?: number | null },
): Promise<void> {
  if (args.packId != null) {
    const pack = await fetchPackById(ctx, args.packId);
    if (!pack) throw new ApiError(404, "الحزمة غير موجودة");
  } else if (args.stickerId != null) {
    const sticker = await fetchStickerById(ctx, args.stickerId);
    if (!sticker) throw new ApiError(404, "الملصق غير موجود");
  }
}

/** M-11: a like/favorite target must exist AND be visible to the caller
 *  (published, or owned by the caller, or the caller is an admin) — a
 *  like on someone else's draft/rejected pack must not succeed and must
 *  not bump its hidden counter. Uses the same generic "not visible"
 *  message as getPack so existence and visibility stay indistinguishable. */
async function assertLikeTargetVisible(
  ctx: ActionCtx,
  args: { packId?: number | null; stickerId?: number | null },
): Promise<void> {
  await assertTargetExists(ctx, args);
  let pack: PackRow | null = null;
  if (args.packId != null) {
    pack = await fetchPackById(ctx, args.packId);
  } else if (args.stickerId != null) {
    const sticker = await fetchStickerById(ctx, args.stickerId);
    if (sticker) pack = await fetchPackById(ctx, sticker.pack_id);
  }
  if (!pack) throw badRequest(PACK_NOT_VISIBLE_MESSAGE);
  await assertPackVisible(ctx.service, ctx.auth, pack);
}

/** L-18: a categoryId must reference an existing category (400), not hit
 *  the FK and surface as a generic 500. Null/undefined means "no
 *  category" and is always valid. */
async function assertCategoryExists(ctx: ActionCtx, categoryId: number | null | undefined): Promise<void> {
  if (categoryId == null) return;
  const { data, error } = await ctx.anon
    .from("categories")
    .select("id")
    .eq("id", categoryId)
    .limit(1);
  throwIfError(error, "تعذّر قراءة التصنيفات");
  if (!Array.isArray(data) || data.length === 0) throw badRequest("التصنيف غير موجود");
}

function isUniqueViolation(error: { code?: string } | null): boolean {
  return !!error && error.code === "23505";
}

/**
 * Publish-time WhatsApp compliance warnings (warn only — never blocks).
 * Same rule vocabulary as the client validator (client/src/
 * whatsappValidation.ts: count / dimensions / staticSize / animatedSize /
 * mixed / emoji). The tray rule is deliberately NOT warned here: the site
 * stores no 96x96 tray and the companion app generates one from the cover
 * at import time, so a >50 KB cover file is not a publish problem. A read
 * failure returns no warnings rather than failing the publish.
 */
async function whatsAppPublishWarnings(service: SupabaseClient, packId: number): Promise<string[]> {
  const warnings: string[] = [];
  const { data, error } = await service
    .from("stickers")
    .select("kind,width,height,size_bytes,emoji")
    .eq("pack_id", packId);
  if (error || !Array.isArray(data)) return warnings;
  const stickers = data as Array<{ kind: string; width: number; height: number; size_bytes: number; emoji: string | null }>;
  if (stickers.length < 3 || stickers.length > 30) warnings.push("count");
  if (stickers.some((s) => s.width !== 512 || s.height !== 512)) warnings.push("dimensions");
  if (stickers.some((s) => s.kind === "static" && s.size_bytes > 100 * 1024)) warnings.push("staticSize");
  if (stickers.some((s) => s.kind === "animated" && s.size_bytes > 500 * 1024)) warnings.push("animatedSize");
  if (stickers.some((s) => s.kind === "static") && stickers.some((s) => s.kind === "animated")) warnings.push("mixed");
  if (stickers.some((s) => !s.emoji || !s.emoji.trim())) warnings.push("emoji");
  return warnings;
}

/* --------------------------------- handlers -------------------------------- */

export const actions: Record<ActionName, Handler> = {
  getBootstrap: handler("getBootstrap", async (ctx) => {
    const userId = ctx.auth.user?.id ?? null;
    let user: {
      id: string;
      displayName: string;
      username: string;
      bio: string;
      avatarUrl: string | null;
      role: "admin" | "member";
    } | null = null;
    if (userId) {
      const profile = await getOwnProfile(ctx.anon, ctx.service, ctx.auth);
      if (profile) {
        user = {
          id: profile.id,
          displayName: profile.display_name,
          username: profile.username,
          bio: profile.bio,
          avatarUrl: profile.avatar_url,
          role: profile.role === "admin" ? "admin" : "member",
        };
      }
    }
    const { data: catData, error: catError } = await ctx.anon
      .from("categories")
      .select("id, name_ar, name_en, icon")
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true });
    throwIfError(catError, "تعذّر قراءة التصنيفات");
    const settings = await getSettings(ctx.service);
    return {
      user,
      categories: ((Array.isArray(catData) ? catData : []) as CategoryRow[]).map((c) => ({
        id: c.id,
        nameAr: c.name_ar,
        nameEn: c.name_en,
        icon: c.icon,
      })),
      settings,
    };
  }),

  updateProfile: handler("updateProfile", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    const profile = await getOwnProfile(ctx.anon, ctx.service, ctx.auth);
    let avatarUrl = profile?.avatar_url ?? null;
    if (args.avatar) {
      const settings = await getSettings(ctx.service);
      const bytes = decodeBase64(args.avatar.dataBase64);
      // Decoded-size cap: avatars share the sticker size cap
      // (settings.maxStickerBytes, default 2 MB) — same budget, one rule.
      if (bytes.byteLength > settings.maxStickerBytes) throw badRequest("حجم الصورة أكبر من الحد المسموح");
      assertMimeMatchesBytes(bytes, args.avatar.mimeType, "image");
      const ext = extForMime(args.avatar.mimeType, "png");
      const key = `${userId}/${Date.now()}.${ext}`;
      assertOwnObjectKey(userId, key);
      avatarUrl = await uploadFile(ctx.anon, ctx.env, "user-avatars", key, bytes, args.avatar.mimeType);
    }
    const { error } = await ctx.anon
      .from("profiles")
      .update({
        display_name: args.displayName,
        username: args.username.replace(/\s+/g, "_"),
        bio: args.bio,
        avatar_url: avatarUrl,
      })
      .eq("id", userId);
    // L-15: a taken username is a 400 with a clear message, not a 500.
    // (The avatar above may already have been uploaded when this fires;
    // the orphaned file is harmless — the profile keeps the old avatar.)
    if (error && isUniqueViolation(error)) {
      throw new ApiError(400, "اسم المستخدم محجوز");
    }
    throwIfError(error, "تعذّر تحديث الملف الشخصي");
    return { ok: true as const };
  }),

  getProfileStats: handler("getProfileStats", async (ctx) => {
    const userId = requireUserId(ctx.auth);
    const { data, error } = await ctx.anon
      .from("sticker_packs")
      .select("id, status, download_count, like_count")
      .eq("owner_id", userId);
    throwIfError(error, "تعذّر قراءة الإحصاءات");
    const mine = asPackRows(data);
    const { data: favData, error: favError } = await ctx.anon
      .from("favorites")
      .select("id")
      .eq("user_id", userId);
    throwIfError(favError, "تعذّر قراءة الإحصاءات");
    // v34 (Phase 4.1): how many creators the caller follows.
    const { data: followData, error: followError } = await ctx.anon
      .from("follows")
      .select("id")
      .eq("follower_id", userId);
    throwIfError(followError, "تعذّر قراءة الإحصاءات");
    return {
      myPacks: mine.length,
      publishedPacks: mine.filter((p) => p.status === "published").length,
      favorites: Array.isArray(favData) ? favData.length : 0,
      following: Array.isArray(followData) ? followData.length : 0,
      // Pack-level sums only (sticker-level counts NOT included) — as before.
      totalDownloads: mine.reduce((s, p) => s + p.download_count, 0),
      totalLikes: mine.reduce((s, p) => s + p.like_count, 0),
    };
  }),

  getHome: handler("getHome", async (ctx) => {
    const userId = ctx.auth.user?.id ?? null;
    const { data: latestData } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("status", "published")
      .order("id", { ascending: false })
      .limit(8);
    const { data: topDlData } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("status", "published")
      .order("download_count", { ascending: false })
      .order("id", { ascending: false })
      .limit(8);
    const { data: topLkData } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("status", "published")
      .order("like_count", { ascending: false })
      .order("id", { ascending: false })
      .limit(8);
    const { data: featData } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("status", "published")
      .eq("is_featured", true)
      .order("id", { ascending: false })
      .limit(6);
    const { data: pubIdsData } = await ctx.anon
      .from("sticker_packs")
      .select("id")
      .eq("status", "published")
      // Bounded scan (v18): 1000 is PostgREST's own default max-rows cap,
      // so totals saturate there on very large tables; the section lists
      // below are already capped at 8/6/12.
      .order("id", { ascending: false })
      .limit(1000);
    const publishedIds = asPackRows(pubIdsData).map((r) => r.id);
    const { data: recentData } = publishedIds.length
      ? await ctx.anon
          .from("stickers")
          .select("*")
          .in("pack_id", publishedIds)
          .order("id", { ascending: false })
          .limit(12)
      : { data: [] as StickerRow[] };
    const { data: stickerCountData } = publishedIds.length
      ? await ctx.anon.from("stickers").select("id").in("pack_id", publishedIds).limit(1000)
      : { data: [] as StickerRow[] };
    const { data: dlData } = await ctx.anon
      .from("sticker_packs")
      .select("download_count")
      .eq("status", "published")
      .limit(1000);
    const { data: userData } = await ctx.anon.from("profiles").select("id").limit(1000);
    return {
      latest: await shapePacks(ctx.anon, asPackRows(latestData), userId),
      topDownloaded: await shapePacks(ctx.anon, asPackRows(topDlData), userId),
      topLiked: await shapePacks(ctx.anon, asPackRows(topLkData), userId),
      featured: await shapePacks(ctx.anon, asPackRows(featData), userId),
      recentStickers: await shapeStickers(ctx.anon, asStickerRows(recentData), userId),
      totals: {
        packs: publishedIds.length,
        stickers: Array.isArray(stickerCountData) ? stickerCountData.length : 0,
        // L-14: the public homepage total counts published packs only —
        // draft/pending packs must not inflate it.
        downloads: asPackRows(dlData).reduce((s, p) => s + p.download_count, 0),
        users: Array.isArray(userData) ? userData.length : 0,
      },
    };
  }),

  listPacks: handler("listPacks", async (ctx, args) => {
    const userId = ctx.auth.user?.id ?? null;
    // DB-level cap (v18): the response cap is args.limit (max 60), so the
    // query itself is bounded at 60 rows, ordered by the requested sort so
    // the cap keeps the right rows instead of an arbitrary 60.
    const sortCol = args.sort === "popular" ? "download_count" : args.sort === "liked" ? "like_count" : "id";
    let rows: PackRow[];
    if (args.scope === "mine") {
      const uid = requireUserId(ctx.auth);
      const { data, error } = await ctx.anon
        .from("sticker_packs")
        .select("*")
        .eq("owner_id", uid)
        .order(sortCol, { ascending: false })
        .limit(60);
      throwIfError(error, "تعذّر قراءة الحزم");
      rows = asPackRows(data);
    } else if (args.scope === "favorites") {
      const uid = requireUserId(ctx.auth);
      const { data: favData, error: favError } = await ctx.anon
        .from("favorites")
        .select("pack_id")
        .eq("user_id", uid)
        .limit(60);
      throwIfError(favError, "تعذّر قراءة المفضلة");
      const ids = ((Array.isArray(favData) ? favData : []) as FavoriteRow[])
        .map((f) => f.pack_id)
        .filter((x): x is number => x != null);
      if (ids.length === 0) {
        rows = [];
      } else {
        const { data, error } = await ctx.anon
          .from("sticker_packs")
          .select("*")
          .eq("status", "published")
          .in("id", ids)
          .order(sortCol, { ascending: false })
          .limit(60);
        throwIfError(error, "تعذّر قراءة الحزم");
        rows = asPackRows(data);
      }
    } else {
      let q = ctx.anon.from("sticker_packs").select("*").eq("status", "published");
      if (args.categoryId) q = q.eq("category_id", args.categoryId);
      const { data, error } = await q.order(sortCol, { ascending: false }).limit(60);
      throwIfError(error, "تعذّر قراءة الحزم");
      rows = asPackRows(data);
    }
    let shaped = await shapePacks(ctx.anon, rows, userId);
    const q = args.query.trim().toLowerCase();
    if (q) shaped = shaped.filter((p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q));
    if (args.type === "animated") shaped = shaped.filter((p) => p.hasAnimated);
    if (args.type === "audio") shaped = shaped.filter((p) => p.hasAudio);
    if (args.type === "static") shaped = shaped.filter((p) => !p.hasAnimated);
    if (args.sort === "popular") shaped.sort((a, b) => b.downloadCount - a.downloadCount);
    else if (args.sort === "liked") shaped.sort((a, b) => b.likeCount - a.likeCount);
    else shaped.sort((a, b) => b.id - a.id);
    return { packs: shaped.slice(0, args.limit) };
  }),

  listStickers: handler("listStickers", async (ctx, args) => {
    const userId = ctx.auth.user?.id ?? null;
    const { data: pubIdsData } = await ctx.anon
      .from("sticker_packs")
      .select("id")
      .eq("status", "published")
      // Bounded id list (v18): 1000 is PostgREST's default max-rows cap.
      .order("id", { ascending: false })
      .limit(1000);
    const publishedIds = asPackRows(pubIdsData).map((r) => r.id);
    if (publishedIds.length === 0) return { stickers: [] };
    // DB-level cap (v18): the response cap is args.limit (max 80), ordered
    // by the requested sort so the cap keeps the right rows.
    const sortCol = args.sort === "popular" ? "download_count" : args.sort === "liked" ? "like_count" : "id";
    const { data, error } = await ctx.anon
      .from("stickers")
      .select("*")
      .in("pack_id", publishedIds)
      .order(sortCol, { ascending: false })
      .limit(80);
    throwIfError(error, "تعذّر قراءة الملصقات");
    let rows = asStickerRows(data);
    if (args.scope === "favorites") {
      const uid = requireUserId(ctx.auth);
      const { data: favData, error: favError } = await ctx.anon
        .from("favorites")
        .select("sticker_id")
        .eq("user_id", uid);
      throwIfError(favError, "تعذّر قراءة المفضلة");
      const ids = new Set(
        ((Array.isArray(favData) ? favData : []) as FavoriteRow[])
          .map((f) => f.sticker_id)
          .filter((x): x is number => x != null),
      );
      rows = rows.filter((r) => ids.has(r.id));
    }
    let shaped = await shapeStickers(ctx.anon, rows, userId);
    const q = args.query.trim().toLowerCase();
    if (q) shaped = shaped.filter((s) => s.name.toLowerCase().includes(q) || s.emoji.includes(q));
    if (args.type === "animated") shaped = shaped.filter((s) => s.kind === "animated");
    if (args.type === "static") shaped = shaped.filter((s) => s.kind === "static");
    if (args.type === "audio") shaped = shaped.filter((s) => s.audio != null);
    if (args.sort === "popular") shaped.sort((a, b) => b.downloadCount - a.downloadCount);
    else if (args.sort === "liked") shaped.sort((a, b) => b.likeCount - a.likeCount);
    else shaped.sort((a, b) => b.id - a.id);
    return { stickers: shaped.slice(0, args.limit) };
  }),

  getGallery: handler("getGallery", async (ctx, args) => {
    const userId = ctx.auth.user?.id ?? null;
    const { data: pubData } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("status", "published")
      // Bounded (v18): 1000 is PostgREST's default max-rows cap; the
      // sticker query below is capped at the 120 response cap.
      .order("id", { ascending: false })
      .limit(1000);
    const published = asPackRows(pubData);
    if (published.length === 0) return { stickers: [], totals: { stickers: 0, members: 0, downloads: 0 } };
    const packById = new Map(published.map((p) => [p.id, p]));
    const publishedIds = published.map((p) => p.id);
    // DB-level cap (v18): the response cap is args.limit (max 120),
    // ordered by the requested sort so the cap keeps the right rows.
    // (Tradeoff, same as getHome: the totals below are computed from this
    // capped working set, so they saturate at 120 on very large galleries
    // instead of scanning every sticker row.)
    const sortCol = args.sort === "popular" ? "download_count" : args.sort === "liked" ? "like_count" : "id";
    const { data: stickerData, error } = await ctx.anon
      .from("stickers")
      .select("*")
      .in("pack_id", publishedIds)
      .order(sortCol, { ascending: false })
      .limit(120);
    throwIfError(error, "تعذّر قراءة المعرض");
    const base = await shapeStickers(ctx.anon, asStickerRows(stickerData), userId);
    const ownerIds = [...new Set(published.map((p) => p.owner_id))];
    const { data: ownerData } = await ctx.anon.from("profiles").select("id, display_name, username").in("id", ownerIds);
    const ownerById = new Map(
      ((Array.isArray(ownerData) ? ownerData : []) as ProfileRow[]).map((o) => [o.id, o]),
    );
    const enriched = base.map((s) => {
      const pack = packById.get(s.packId);
      const owner = pack ? ownerById.get(pack.owner_id) : undefined;
      return {
        ...s,
        packName: pack?.name ?? "",
        ownerName: owner?.display_name ?? "",
        ownerUsername: owner?.username ?? "",
        isGalleryPack: pack?.name === GALLERY_PACK_NAME,
      };
    });
    let filtered = enriched;
    const q = args.query.trim().toLowerCase();
    if (q) {
      filtered = filtered.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.emoji.includes(q) ||
          s.packName.toLowerCase().includes(q) ||
          s.ownerName.toLowerCase().includes(q),
      );
    }
    if (args.type === "animated") filtered = filtered.filter((s) => s.kind === "animated");
    if (args.type === "static") filtered = filtered.filter((s) => s.kind === "static");
    if (args.type === "audio") filtered = filtered.filter((s) => s.audio != null);
    if (args.sort === "popular") filtered.sort((a, b) => b.downloadCount - a.downloadCount);
    else if (args.sort === "liked") filtered.sort((a, b) => b.likeCount - a.likeCount);
    else filtered.sort((a, b) => b.id - a.id);
    const memberIds = new Set(published.map((p) => p.owner_id));
    const totalDownloads = enriched.reduce((sum, s) => sum + s.downloadCount, 0);
    return {
      stickers: filtered.slice(0, args.limit),
      totals: { stickers: enriched.length, members: memberIds.size, downloads: totalDownloads },
    };
  }),

  getPack: handler("getPack", async (ctx, args) => {
    const userId = ctx.auth.user?.id ?? null;
    // Generic message for a missing pack too (LOW-2): callers must not be
    // able to distinguish "nonexistent" from "unpublished".
    const pack = await fetchPackById(ctx, args.packId);
    if (!pack) throw badRequest(PACK_NOT_VISIBLE_MESSAGE);
    await assertPackVisible(ctx.service, ctx.auth, pack);
    // Admins reviewing someone else's unpublished pack read via the
    // service client; everyone else reads via RLS (owner or published).
    const needsService = pack.status !== "published" && pack.owner_id !== userId;
    const rc = await readClient(ctx, { admin: needsService });
    const { data: stickerData, error } = await rc
      .from("stickers")
      .select("*")
      .eq("pack_id", pack.id)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true });
    throwIfError(error, "تعذّر قراءة الملصقات");
    const shaped = await shapePacks(rc, [pack], userId);
    const summary = shaped[0];
    if (!summary) throw badRequest("الحزمة غير موجودة");
    return {
      pack: summary,
      stickers: await shapeStickers(rc, asStickerRows(stickerData), userId),
      isOwner: pack.owner_id === userId,
    };
  }),

  createPack: handler("createPack", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    // L-18: the category must exist (400), not fail on the FK as a 500.
    await assertCategoryExists(ctx, args.categoryId);
    const { data, error } = await ctx.anon
      .from("sticker_packs")
      .insert({
        owner_id: userId,
        name: args.name,
        description: args.description,
        category_id: args.categoryId,
        status: args.publish === "publish" ? "pending" : "draft",
      })
      .select("id")
      .single();
    throwIfError(error, "تعذّر إنشاء الحزمة");
    const row = data as { id: number } | null;
    if (!row) throw new Error("failed to create pack");
    return { packId: row.id };
  }),

  updatePack: handler("updatePack", async (ctx, args) => {
    requireUserId(ctx.auth);
    const pack = await getPackOrThrow(ctx, args.packId);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية تعديل هذه الحزمة");
    // L-18: a new categoryId must reference an existing category (400).
    if (args.categoryId !== undefined) await assertCategoryExists(ctx, args.categoryId);
    const client = writeClient(ctx, access);
    const patch: Record<string, unknown> = {};
    if (args.name !== undefined) patch.name = args.name;
    if (args.description !== undefined) patch.description = args.description;
    if (args.categoryId !== undefined) patch.category_id = args.categoryId;
    if (args.status !== undefined) {
      // HIGH-1: only an admin may publish. A non-admin owner may move
      // their own pack to "draft" or "pending" (submit for review); the
      // "published" transition is the admin's, via adminReviewPack (and
      // the status enum in shapes.ts still allows the value so the admin
      // path keeps working — the gate is here, server-side, on the
      // verified role, never on anything the client sends).
      if (args.status === "published" && access !== "admin") {
        throw new ApiError(403, "النشر يتم عن طريق الإدارة بعد المراجعة");
      }
      patch.status = args.status;
    }
    // updated_at is handled by the PG trigger — never set it manually.
    if (args.coverStickerId !== undefined) {
      if (args.coverStickerId == null) {
        patch.cover_url = null;
        patch.cover_object_key = null;
      } else {
        const st = await fetchStickerById(ctx, args.coverStickerId);
        // MEDIUM-1: the cover sticker must belong to THIS pack — a
        // sticker from another pack (or a missing one) is a 400, not a
        // silent no-op that leaves a stale cover in place.
        if (!st) throw badRequest("ملصق الغلاف غير موجود");
        if (st.pack_id !== pack.id) throw badRequest("ملصق الغلاف لا ينتمي إلى هذه الحزمة");
        patch.cover_url = st.image_url;
        patch.cover_object_key = st.object_key;
      }
    }
    const { error } = await client.from("sticker_packs").update(patch).eq("id", pack.id);
    throwIfError(error, "تعذّر تحديث الحزمة");
    return { ok: true as const };
  }),

  deletePack: handler("deletePack", async (ctx, args) => {
    requireUserId(ctx.auth);
    const pack = await getPackOrThrow(ctx, args.packId);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية حذف هذه الحزمة");
    const client = writeClient(ctx, access);
    // A single DELETE suffices: all child FKs are ON DELETE CASCADE.
    // Storage files are never deleted (orphaned objects, as before).
    const { error } = await client.from("sticker_packs").delete().eq("id", pack.id);
    throwIfError(error, "تعذّر حذف الحزمة");
    return { ok: true as const };
  }),

  addSticker: handler("addSticker", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    const settings = await getSettings(ctx.service);
    const pack = await getPackOrThrow(ctx, args.packId);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية التعديل على هذه الحزمة");
    const client = writeClient(ctx, access);
    // Owner reads own stickers via RLS; an admin editing someone else's
    // pack reads via the service client (access was verified above).
    const rc = await readClient(ctx, { admin: access === "admin" });
    const { data: countData, error: countError } = await rc
      .from("stickers")
      .select("id")
      .eq("pack_id", pack.id);
    throwIfError(countError, "تعذّر قراءة الملصقات");
    if ((Array.isArray(countData) ? countData.length : 0) >= settings.maxStickersPerPack) {
      throw badRequest(`وصلت للحد الأقصى: ${settings.maxStickersPerPack} ملصقاً في الحزمة`);
    }
    const bytes = decodeBase64(args.dataBase64);
    if (bytes.byteLength > settings.maxStickerBytes) throw badRequest("حجم الملصق أكبر من الحد المسموح");
    assertMimeMatchesBytes(bytes, args.mimeType, "image");
    const ext = extForMime(args.mimeType, "webp");
    const key = `${userId}/${pack.id}/${Date.now()}-${randomSuffix()}.${ext}`;
    assertOwnObjectKey(userId, key);
    const url = await uploadFile(ctx.anon, ctx.env, "sticker-images", key, bytes, args.mimeType);
    const { data: maxData } = await ctx.service
      .from("stickers")
      .select("sort_order")
      .eq("pack_id", pack.id)
      .order("sort_order", { ascending: false })
      .limit(1);
    const maxOrder = (Array.isArray(maxData) && maxData[0]
      ? (maxData[0] as { sort_order: number }).sort_order
      : -1) ?? -1;
    const { data, error } = await client
      .from("stickers")
      .insert({
        pack_id: pack.id,
        name: args.name,
        emoji: args.emoji,
        image_url: url,
        object_key: key,
        bucket: "sticker-images",
        mime_type: args.mimeType,
        kind: args.kind,
        width: args.width,
        height: args.height,
        size_bytes: bytes.byteLength,
        sort_order: maxOrder + 1,
      })
      .select("id")
      .single();
    throwIfError(error, "تعذّر إضافة الملصق");
    const row = data as { id: number } | null;
    if (!row) throw new Error("failed to add sticker");
    if (!pack.cover_url) {
      await client
        .from("sticker_packs")
        .update({ cover_url: url, cover_object_key: key })
        .eq("id", pack.id);
    }
    // v22 (H-10): objectKey + sizeBytes so the client upload helper can
    // return a complete CloudSticker without a direct Storage call.
    return { stickerId: row.id, url, objectKey: key, sizeBytes: bytes.byteLength };
  }),

  updateSticker: handler("updateSticker", async (ctx, args) => {
    requireUserId(ctx.auth);
    const sticker = await fetchStickerById(ctx, args.stickerId);
    if (!sticker) throw badRequest("الملصق غير موجود");
    const pack = await getPackOrThrow(ctx, sticker.pack_id);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية تعديل هذا الملصق");
    const client = writeClient(ctx, access);
    const patch: Record<string, unknown> = {};
    if (args.name !== undefined) patch.name = args.name;
    if (args.emoji !== undefined) patch.emoji = args.emoji;
    const { error } = await client.from("stickers").update(patch).eq("id", args.stickerId);
    throwIfError(error, "تعذّر تحديث الملصق");
    return { ok: true as const };
  }),

  deleteSticker: handler("deleteSticker", async (ctx, args) => {
    requireUserId(ctx.auth);
    const sticker = await fetchStickerById(ctx, args.stickerId);
    if (!sticker) throw badRequest("الملصق غير موجود");
    const pack = await getPackOrThrow(ctx, sticker.pack_id);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية حذف هذا الملصق");
    const client = writeClient(ctx, access);
    // Child rows (audio, favorites, likes, reports, downloads) cascade.
    const { error } = await client.from("stickers").delete().eq("id", args.stickerId);
    throwIfError(error, "تعذّر حذف الملصق");
    return { ok: true as const };
  }),

  reorderStickers: handler("reorderStickers", async (ctx, args) => {
    requireUserId(ctx.auth);
    const pack = await getPackOrThrow(ctx, args.packId);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية تعديل هذه الحزمة");
    const client = writeClient(ctx, access);
    const { data, error } = await ctx.service
      .from("stickers")
      .select("id")
      .eq("pack_id", pack.id);
    throwIfError(error, "تعذّر قراءة الملصقات");
    const idsInPack = new Set(asStickerRows(data).map((s) => s.id));
    for (const id of args.orderedIds) {
      if (!idsInPack.has(id)) throw badRequest("بعض الملصقات لا تنتمي إلى هذه الحزمة");
    }
    for (let i = 0; i < args.orderedIds.length; i++) {
      const id = args.orderedIds[i];
      if (id) {
        const { error: updError } = await client
          .from("stickers")
          .update({ sort_order: i })
          .eq("id", id);
        throwIfError(updError, "تعذّر إعادة الترتيب");
      }
    }
    // Stickers not listed keep their old order (original behaviour).
    return { ok: true as const };
  }),

  getPackExport: handler("getPackExport", async (ctx, args) => {
    const pack = await fetchPackById(ctx, args.packId);
    if (!pack) throw badRequest(PACK_NOT_VISIBLE_MESSAGE);
    await assertPackVisible(ctx.service, ctx.auth, pack);
    const userId = ctx.auth.user?.id ?? null;
    const needsService = pack.status !== "published" && pack.owner_id !== userId;
    const rc = await readClient(ctx, { admin: needsService });
    const owner = await fetchProfile(rc, pack.owner_id);
    const { data: stickerData, error } = await rc
      .from("stickers")
      .select("*")
      .eq("pack_id", pack.id)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      // L-19: the export is bounded at 60 stickers (the per-pack cap is
      // 30; 60 leaves headroom for legacy packs created before the cap).
      .limit(60);
    throwIfError(error, "تعذّر قراءة الملصقات");
    const stickerRows = asStickerRows(stickerData);
    const files = [];
    for (let i = 0; i < stickerRows.length; i++) {
      const s = stickerRows[i];
      if (!s) continue;
      if (!s.image_url) continue;
      const ext = s.mime_type.includes("webp") ? "webp" : s.mime_type.includes("png") ? "png" : "webp";
      const { data: audioData } = await rc
        .from("sticker_audio")
        .select("*")
        .eq("sticker_id", s.id)
        .limit(1);
      let audio = null;
      const audioRow = (Array.isArray(audioData) ? audioData : [])[0] as AudioRow | undefined;
      if (audioRow?.audio_url) {
        const aExt = audioRow.mime_type.includes("ogg")
          ? "ogg"
          : audioRow.mime_type.includes("webm")
            ? "webm"
            : "mp3";
        audio = {
          url: audioRow.audio_url,
          mimeType: audioRow.mime_type,
          fileName: `audio_${String(i + 1).padStart(2, "0")}.${aExt}`,
        };
      }
      files.push({
        name: `${String(i + 1).padStart(2, "0")}.${ext}`,
        stickerName: s.name,
        emoji: s.emoji,
        url: s.image_url,
        mimeType: s.mime_type,
        audio,
      });
    }
    let tray = null;
    if (pack.cover_url) {
      const coverSticker = stickerRows.find((s) => s.object_key === pack.cover_object_key);
      tray = { url: pack.cover_url, mimeType: coverSticker?.mime_type ?? "image/webp" };
    }
    return { packName: pack.name, publisher: owner?.display_name ?? "StickerHub", tray, files };
  }),

  addGallerySticker: handler("addGallerySticker", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    const settings = await getSettings(ctx.service);
    const bytes = decodeBase64(args.dataBase64);
    if (bytes.byteLength > settings.maxStickerBytes) throw badRequest("حجم الملصق أكبر من الحد المسموح");
    assertMimeMatchesBytes(bytes, args.mimeType, "image");
    // Find or create this user's gallery pack (published immediately).
    // NOTE (v18 + S3 follow-up): the pack/sticker WRITES below go through
    // the SERVICE client, not ctx.anon. The caller is already
    // authenticated (requireUserId) and ban-checked, and the gallery pack
    // is auto-created for that caller — so this is a trusted Worker path.
    // It is what lets the draft/pending-only RLS policy (S3) distinguish
    // this Worker-approved publish from a direct-REST self-publish: under
    // S3 an anon insert/update of status "published" is rejected, so the
    // gallery could not publish via ctx.anon at all. The initial lookup
    // stays on ctx.anon (an owner read, allowed by RLS); the Storage
    // upload also stays on ctx.anon (Storage RLS: first segment = uid).
    const { data: packData } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("owner_id", userId)
      .eq("name", GALLERY_PACK_NAME)
      .limit(1);
    let pack = asPackRows(packData)[0];
    if (!pack) {
      const { data, error } = await ctx.service
        .from("sticker_packs")
        .insert({
          owner_id: userId,
          name: GALLERY_PACK_NAME,
          description: GALLERY_PACK_DESC,
          category_id: null,
          status: "published",
        })
        .select("id")
        .single();
      throwIfError(error, "تعذّر إنشاء حزمة المعرض");
      const row = data as { id: number } | null;
      if (!row) throw new Error("failed to create gallery pack");
      pack = await getPackOrThrow(ctx, row.id);
    } else if (pack.status !== "published") {
      const { error } = await ctx.service
        .from("sticker_packs")
        .update({ status: "published" })
        .eq("id", pack.id);
      throwIfError(error, "تعذّر نشر حزمة المعرض");
      pack = { ...pack, status: "published" };
    }
    // H-10 audit gap: addSticker enforces the per-pack cap, but the
    // gallery path never did — the shared gallery pack could grow
    // without bound. Same cap, same message.
    const { data: galCountData, error: galCountError } = await ctx.service
      .from("stickers")
      .select("id")
      .eq("pack_id", pack.id);
    throwIfError(galCountError, "تعذّر قراءة الملصقات");
    if ((Array.isArray(galCountData) ? galCountData.length : 0) >= settings.maxStickersPerPack) {
      throw badRequest(`وصلت للحد الأقصى: ${settings.maxStickersPerPack} ملصقاً في الحزمة`);
    }
    const ext = extForMime(args.mimeType, "webp");
    const key = `${userId}/${pack.id}/${Date.now()}-${randomSuffix()}.${ext}`;
    assertOwnObjectKey(userId, key);
    const url = await uploadFile(ctx.anon, ctx.env, "sticker-images", key, bytes, args.mimeType);
    const { data: maxData } = await ctx.service
      .from("stickers")
      .select("sort_order")
      .eq("pack_id", pack.id)
      .order("sort_order", { ascending: false })
      .limit(1);
    const maxOrder = (Array.isArray(maxData) && maxData[0]
      ? (maxData[0] as { sort_order: number }).sort_order
      : -1) ?? -1;
    const { data, error } = await ctx.service
      .from("stickers")
      .insert({
        pack_id: pack.id,
        name: args.name.trim() || "ستيكر المعرض",
        emoji: args.emoji,
        image_url: url,
        object_key: key,
        bucket: "sticker-images",
        mime_type: args.mimeType,
        kind: args.kind,
        width: args.width,
        height: args.height,
        size_bytes: bytes.byteLength,
        sort_order: maxOrder + 1,
      })
      .select("id")
      .single();
    throwIfError(error, "تعذّر إضافة ستيكر المعرض");
    const row = data as { id: number } | null;
    if (!row) throw new Error("failed to add gallery sticker");
    if (!pack.cover_url) {
      await ctx.service
        .from("sticker_packs")
        .update({ cover_url: url, cover_object_key: key })
        .eq("id", pack.id);
    }
    return { stickerId: row.id, packId: pack.id, url };
  }),

  attachAudio: handler("attachAudio", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    const settings = await getSettings(ctx.service);
    const sticker = await fetchStickerById(ctx, args.stickerId);
    if (!sticker) throw badRequest("الملصق غير موجود");
    const pack = await getPackOrThrow(ctx, sticker.pack_id);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية تعديل هذا الملصق");
    const client = writeClient(ctx, access);
    const bytes = decodeBase64(args.dataBase64);
    if (bytes.byteLength > settings.maxAudioBytes) throw badRequest("حجم الملف الصوتي أكبر من الحد المسموح");
    assertMimeMatchesBytes(bytes, args.mimeType, "audio");
    const ext = extForMime(args.mimeType, "mp3");
    const key = `${userId}/${args.stickerId}/${Date.now()}.${ext}`;
    assertOwnObjectKey(userId, key);
    const url = await uploadFile(ctx.anon, ctx.env, "sticker-images", key, bytes, args.mimeType);
    const { error: delError } = await client
      .from("sticker_audio")
      .delete()
      .eq("sticker_id", args.stickerId);
    throwIfError(delError, "تعذّر استبدال الصوت");
    const { error } = await client.from("sticker_audio").insert({
      sticker_id: args.stickerId,
      audio_url: url,
      object_key: key,
      bucket: "sticker-images",
      mime_type: args.mimeType,
      duration_sec: args.durationSec,
      size_bytes: bytes.byteLength,
    });
    throwIfError(error, "تعذّر ربط الصوت");
    return { ok: true as const };
  }),

  removeAudio: handler("removeAudio", async (ctx, args) => {
    requireUserId(ctx.auth);
    const sticker = await fetchStickerById(ctx, args.stickerId);
    if (!sticker) throw badRequest("الملصق غير موجود");
    const pack = await getPackOrThrow(ctx, sticker.pack_id);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية تعديل هذا الملصق");
    const client = writeClient(ctx, access);
    const { error } = await client.from("sticker_audio").delete().eq("sticker_id", args.stickerId);
    throwIfError(error, "تعذّر إزالة الصوت");
    return { ok: true as const };
  }),

  toggleFavorite: handler("toggleFavorite", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    validateExactlyOneTarget(args);
    // M-11: the target must exist and be visible to the caller (published
    // or owned) before a favorite row is inserted.
    await assertLikeTargetVisible(ctx, args);
    const key = args.packId ? "pack_id" : "sticker_id";
    const value = (args.packId ?? args.stickerId) as number;
    const { data, error } = await ctx.anon
      .from("favorites")
      .select("id")
      .eq("user_id", userId)
      .eq(key, value)
      .limit(1);
    throwIfError(error, "تعذّر قراءة المفضلة");
    const existing = (Array.isArray(data) ? data : [])[0] as FavoriteRow | undefined;
    if (existing) {
      const { error: delError } = await ctx.anon.from("favorites").delete().eq("id", existing.id);
      throwIfError(delError, "تعذّر إزالة المفضلة");
      return { isFavorite: false };
    }
    const { error: insError } = await ctx.anon.from("favorites").insert({
      user_id: userId,
      pack_id: args.packId,
      sticker_id: args.stickerId,
    });
    if (insError) {
      // Unique-index race: another request already favorited it.
      if (isUniqueViolation(insError)) return { isFavorite: true };
      throwIfError(insError, "تعذّر إضافة المفضلة");
    }
    return { isFavorite: true };
  }),

  toggleLike: handler("toggleLike", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    validateExactlyOneTarget(args);
    // M-11: same existence + visibility gate as toggleFavorite (a like on
    // someone else's draft must not succeed or bump its hidden counter).
    await assertLikeTargetVisible(ctx, args);
    const key = args.packId ? "pack_id" : "sticker_id";
    const value = (args.packId ?? args.stickerId) as number;
    const { data, error } = await ctx.anon
      .from("likes")
      .select("id")
      .eq("user_id", userId)
      .eq(key, value)
      .limit(1);
    throwIfError(error, "تعذّر قراءة الإعجاب");
    const existing = (Array.isArray(data) ? data : [])[0] as LikeRow | undefined;
    let delta = 1;
    if (existing) {
      const { error: delError } = await ctx.anon.from("likes").delete().eq("id", existing.id);
      throwIfError(delError, "تعذّر إزالة الإعجاب");
      delta = -1;
    } else {
      const { error: insError } = await ctx.anon.from("likes").insert({
        user_id: userId,
        pack_id: args.packId,
        sticker_id: args.stickerId,
      });
      if (insError) {
        if (isUniqueViolation(insError)) {
          // Race: already liked; report the current count without changing it.
          const likeCount = await readLikeCount(ctx, args);
          return { liked: true, likeCount };
        }
        throwIfError(insError, "تعذّر إضافة الإعجاب");
      }
    }
    // Manual denormalized counter, same non-atomic behaviour as before.
    let likeCount = 0;
    if (args.packId) {
      likeCount = await bumpLikeCount(ctx.service, "sticker_packs", args.packId, delta);
    } else if (args.stickerId) {
      likeCount = await bumpLikeCount(ctx.service, "stickers", args.stickerId, delta);
    }
    return { liked: delta === 1, likeCount };
  }),

  // v34 (Phase 4.1): follow creators. Anonymous attempts are rejected
  // (401 via requireUserId); self-follow is a 400; the unique pair
  // index + the existing-row check make duplicate follows impossible
  // (a concurrent insert racing the check reports "already following").
  toggleFollow: handler("toggleFollow", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    if (args.userId === userId) throw badRequest("لا يمكنك متابعة نفسك");
    await getCreatorProfileOrThrow(ctx, args.userId);
    const { data, error } = await ctx.anon
      .from("follows")
      .select("id")
      .eq("follower_id", userId)
      .eq("following_id", args.userId)
      .limit(1);
    throwIfError(error, "تعذّر قراءة المتابعة");
    const existing = (Array.isArray(data) ? data : [])[0] as FollowRow | undefined;
    let following: boolean;
    if (existing) {
      const { error: delError } = await ctx.anon.from("follows").delete().eq("id", existing.id);
      throwIfError(delError, "تعذّر إلغاء المتابعة");
      following = false;
    } else {
      const { error: insError } = await ctx.anon.from("follows").insert({
        follower_id: userId,
        following_id: args.userId,
      });
      // Unique-index race: another request already followed them — the
      // follow still holds, so report following:true either way.
      if (insError && !isUniqueViolation(insError)) throwIfError(insError, "تعذّر المتابعة");
      following = true;
    }
    return { following, followerCount: await readFollowerCount(ctx, args.userId) };
  }),

  getCreator: handler("getCreator", async (ctx, args) => {
    const callerId = ctx.auth.user?.id ?? null;
    const profile = await getCreatorProfileOrThrow(ctx, args.userId);
    const [creator] = await shapeCreators(ctx.anon, [profile], callerId);
    if (!creator) throw badRequest("المستخدم غير موجود");
    const { data, error } = await ctx.anon
      .from("sticker_packs")
      .select("*")
      .eq("owner_id", args.userId)
      .eq("status", "published")
      .order("id", { ascending: false })
      .limit(12);
    throwIfError(error, "تعذّر قراءة حزم الصانع");
    return { creator, packs: await shapePacks(ctx.anon, asPackRows(data), callerId) };
  }),

  listFollowers: handler("listFollowers", async (ctx, args) => {
    const callerId = ctx.auth.user?.id ?? null;
    await getCreatorProfileOrThrow(ctx, args.userId);
    const { data, error } = await ctx.anon
      .from("follows")
      .select("follower_id")
      .eq("following_id", args.userId)
      .order("id", { ascending: false })
      .limit(60);
    throwIfError(error, "تعذّر قراءة المتابعين");
    const ids = ((Array.isArray(data) ? data : []) as FollowRow[]).map((f) => f.follower_id);
    if (ids.length === 0) return { users: [] };
    const { data: profileData, error: profileError } = await ctx.anon
      .from("profiles")
      .select("id, display_name, username, bio, avatar_url, role, created_at, updated_at")
      .in("id", ids);
    throwIfError(profileError, "تعذّر قراءة المتابعين");
    const byId = new Map(
      ((Array.isArray(profileData) ? profileData : []) as ProfileRow[]).map((p) => [p.id, p]),
    );
    const ordered = ids.map((id) => byId.get(id)).filter((p): p is ProfileRow => !!p);
    return { users: await shapeCreators(ctx.anon, ordered, callerId) };
  }),

  listFollowing: handler("listFollowing", async (ctx, args) => {
    const callerId = ctx.auth.user?.id ?? null;
    await getCreatorProfileOrThrow(ctx, args.userId);
    const { data, error } = await ctx.anon
      .from("follows")
      .select("following_id")
      .eq("follower_id", args.userId)
      .order("id", { ascending: false })
      .limit(60);
    throwIfError(error, "تعذّر قراءة المتابَعين");
    const ids = ((Array.isArray(data) ? data : []) as FollowRow[]).map((f) => f.following_id);
    if (ids.length === 0) return { users: [] };
    const { data: profileData, error: profileError } = await ctx.anon
      .from("profiles")
      .select("id, display_name, username, bio, avatar_url, role, created_at, updated_at")
      .in("id", ids);
    throwIfError(profileError, "تعذّر قراءة المتابَعين");
    const byId = new Map(
      ((Array.isArray(profileData) ? profileData : []) as ProfileRow[]).map((p) => [p.id, p]),
    );
    const ordered = ids.map((id) => byId.get(id)).filter((p): p is ProfileRow => !!p);
    return { users: await shapeCreators(ctx.anon, ordered, callerId) };
  }),

  recordDownload: handler("recordDownload", async (ctx, args) => {
    // Anonymous downloads allowed: user_id = auth.uid() or null.
    // A banned (but still signed-in) user may not record downloads either.
    if (ctx.auth.user) assertNotBanned(ctx.auth.user);
    validateExactlyOneTarget(args);
    // MEDIUM-2: the target must exist — one SELECT, 404 otherwise, so
    // downloads cannot be recorded (and counters bumped) for phantom ids.
    await assertTargetExists(ctx, args);
    const userId = ctx.auth.user?.id ?? null;
    // v19 (S9 fix): downloads are recorded ONLY through this action, with
    // the SERVICE client. Direct INSERT on public.downloads is revoked for
    // anon/authenticated (deploy/supabase-security-v19.sql), so a direct
    // REST insert can no longer inflate stats. This action is rate-limited
    // (30/min/IP, 429 + audit log in index.ts) and validates the target.
    const { error } = await ctx.service.from("downloads").insert({
      user_id: userId,
      pack_id: args.packId,
      sticker_id: args.stickerId,
      kind: args.kind,
    });
    throwIfError(error, "تعذّر تسجيل التنزيل");
    if (args.packId) {
      await bumpDownloadCount(ctx.service, "sticker_packs", args.packId);
    }
    if (args.stickerId) {
      await bumpDownloadCount(ctx.service, "stickers", args.stickerId);
    }
    return { ok: true as const };
  }),

  reportContent: handler("reportContent", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    validateExactlyOneTarget(args);
    // MEDIUM-2: the target must exist — one SELECT, 404 otherwise, so
    // reports cannot be filed against phantom packs/stickers.
    await assertTargetExists(ctx, args);
    const { error } = await ctx.anon.from("reports").insert({
      reporter_id: userId,
      pack_id: args.packId,
      sticker_id: args.stickerId,
      reason: args.reason,
    });
    throwIfError(error, "تعذّر إرسال البلاغ");
    return { ok: true as const };
  }),

  removeBackground: handler("removeBackground", async (ctx, args) => {
    // M-12: a caller exists (Maker.tsx AI-removal button), so the action
    // stays — but it now requires a signed-in, email-verified user and is
    // rate-limited as a write (WRITE_ACTIONS in index.ts). Previously it
    // was anonymous and unthrottled, burning a ~6 MB base64 decode + sniff
    // on every call for an error it always returns.
    requireUserId(ctx.auth);
    // MIME allowlist (v18): the schema already restricts mimeType to the
    // image list; the bytes must also match (magic-byte sniff) before the
    // request reaches the (unavailable) AI path.
    const bytes = decodeBase64(args.dataBase64);
    assertMimeMatchesBytes(bytes, args.mimeType, "image");
    // KNOWN LIMITATION: the original used the host platform's vision model
    // (ctx.inference.complete). No Cloudflare/Supabase equivalent exists in
    // the standalone deployment, so this action is kept with its contract
    // but always returns this error. Use the Maker's in-browser local
    // removal (chroma-key / keep-original) instead.
    throw new ApiError(
      400,
      "إزالة الخلفية بالذكاء الاصطناعي غير متاحة في النشر المستقل — استخدم الإزالة المحلية من المتصفح (إزالة لونية أو إبقاء الصورة الأصلية) من داخل الصانع",
    );
  }),

  // v22 (H-10): Worker-side pack-ZIP upload, replacing the direct
  // Storage upload + direct sticker_packs UPDATE in uploadCloudPackZip.
  // The ZIP magic bytes are checked server-side and the size is capped
  // at 10 MB decoded; the row update goes through the owner's RLS-scoped
  // client (or the service client for an admin editing someone else's
  // pack), exactly like updatePack.
  uploadPackZip: handler("uploadPackZip", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    const pack = await getPackOrThrow(ctx, args.packId);
    const access = await requirePackEdit(ctx, pack, "لا تملك صلاحية التعديل على هذه الحزمة");
    const client = writeClient(ctx, access);
    const bytes = decodeBase64(args.dataBase64);
    if (bytes.byteLength > 10 * 1024 * 1024) throw badRequest("حجم ملف ZIP أكبر من الحد المسموح (10 MB)");
    if (!isZipBytes(bytes)) throw badRequest("الملف ليس أرشيف ZIP صالحاً");
    const key = `${userId}/${pack.id}/pack.zip`;
    assertOwnObjectKey(userId, key);
    // Stable key (one ZIP per pack): re-sync overwrites it.
    const url = await uploadFile(ctx.anon, ctx.env, "sticker-packs", key, bytes, "application/zip", {
      upsert: true,
    });
    const { error } = await client
      .from("sticker_packs")
      .update({ zip_url: url, zip_object_key: key })
      .eq("id", pack.id);
    throwIfError(error, "تعذّر حفظ ملف ZIP");
    return { key, url };
  }),

  // v22 (H-10): Worker-side avatar upload, replacing the direct Storage
  // upload + direct profiles UPDATE in uploadCloudAvatar. Same validation
  // as the updateProfile avatar path (image allowlist + magic bytes +
  // the 2 MB settings cap).
  uploadAvatar: handler("uploadAvatar", async (ctx, args) => {
    const userId = requireUserId(ctx.auth);
    const settings = await getSettings(ctx.service);
    const bytes = decodeBase64(args.dataBase64);
    if (bytes.byteLength > settings.maxStickerBytes) throw badRequest("حجم الصورة أكبر من الحد المسموح");
    assertMimeMatchesBytes(bytes, args.mimeType, "image");
    const ext = extForMime(args.mimeType, "png");
    const key = `${userId}/${Date.now()}.${ext}`;
    assertOwnObjectKey(userId, key);
    const avatarUrl = await uploadFile(ctx.anon, ctx.env, "user-avatars", key, bytes, args.mimeType);
    const { error } = await ctx.anon
      .from("profiles")
      .update({ avatar_url: avatarUrl })
      .eq("id", userId);
    throwIfError(error, "تعذّر تحديث الصورة الرمزية");
    return { avatarUrl };
  }),

  adminGetDashboard: handler("adminGetDashboard", async (ctx) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth, "هذه الصفحة للإدارة فقط");
    // Fail loudly when the service client is dead: without this the queries
    // below all return null and the dashboard renders a convincing empty
    // shell (all zeros) instead of an honest error.
    await assertServiceAvailable(ctx.service);
    const { data: userData } = await ctx.service.from("profiles").select("id");
    const { data: packData } = await ctx.service.from("sticker_packs").select("id, status");
    const { data: stickerData } = await ctx.service.from("stickers").select("id, size_bytes");
    const { data: downloadData } = await ctx.service.from("downloads").select("id");
    const { data: likeData } = await ctx.service.from("likes").select("id");
    const { data: reportData } = await ctx.service.from("reports").select("id, status");
    const { data: audioData } = await ctx.service.from("sticker_audio").select("size_bytes");
    const packs = asPackRows(packData);
    const { data: pendingFull } = await ctx.service
      .from("sticker_packs")
      .select("*")
      .eq("status", "pending")
      .order("id", { ascending: false });
    const { data: allUsers } = await ctx.service
      .from("profiles")
      .select("*")
      .order("id", { ascending: true });
    // Auth data (email, join date, ban state) comes from the Auth Admin API
    // — profiles has no email column. Best-effort: if the list call fails,
    // the dashboard still renders with nulls. Paginated until every
    // profile id is covered (cap 10 pages x 100 users).
    const authById = new Map<string, { email: string | null; createdAt: string; bannedUntil: string | null }>();
    try {
      const profileIds = new Set(((Array.isArray(allUsers) ? allUsers : []) as ProfileRow[]).map((u) => u.id));
      for (let page = 1; page <= 10; page++) {
        const { data: pageData, error: pageError } = await ctx.service.auth.admin.listUsers({ page, perPage: 100 });
        if (pageError || !pageData?.users) break;
        for (const au of pageData.users) {
          authById.set(au.id, {
            email: au.email ?? null,
            createdAt: au.created_at,
            bannedUntil: (au as { banned_until?: string | null }).banned_until ?? null,
          });
        }
        if (profileIds.size > 0 && [...profileIds].every((id) => authById.has(id))) break;
        if (pageData.users.length < 100) break;
      }
    } catch {
      // Ignore: dashboard falls back to profile data only.
    }
    // One query for every user's pack count (was one query per user).
    const { data: allPackOwners } = await ctx.service.from("sticker_packs").select("owner_id");
    const packCountByOwner = new Map<string, number>();
    for (const row of (Array.isArray(allPackOwners) ? allPackOwners : []) as Array<{ owner_id: string }>) {
      packCountByOwner.set(row.owner_id, (packCountByOwner.get(row.owner_id) ?? 0) + 1);
    }
    const userList = ((Array.isArray(allUsers) ? allUsers : []) as ProfileRow[]).map((u) => {
      const au = authById.get(u.id);
      const bannedUntil = au?.bannedUntil ?? null;
      const authBanned = bannedUntil != null && new Date(bannedUntil).getTime() > Date.now();
      // Mirror columns (banned / ban_reason) exist only after the
      // deploy/supabase-admin-moderation.sql migration is run; until then
      // they read as undefined and Auth is the source of truth.
      const mirror = u as ProfileRow & { banned?: boolean | null; ban_reason?: string | null };
      return {
        id: u.id,
        displayName: u.display_name,
        username: u.username,
        role: u.role,
        packCount: packCountByOwner.get(u.id) ?? 0,
        email: au?.email ?? null,
        createdAt: au?.createdAt ?? u.created_at,
        banned: authBanned || mirror.banned === true,
        bannedUntil,
        banReason: mirror.ban_reason ?? null,
      };
    });
    const { data: reportRows } = await ctx.service
      .from("reports")
      .select("*")
      .order("id", { ascending: false })
      .limit(30);
    const { data: dlRows } = await ctx.service
      .from("downloads")
      .select("*")
      .order("id", { ascending: false })
      .limit(15);
    // One query for all pack names referenced by reports + downloads
    // (was one lookup per row).
    const reportList0 = (Array.isArray(reportRows) ? reportRows : []) as ReportRow[];
    const dlList0 = (Array.isArray(dlRows) ? dlRows : []) as DownloadRow[];
    const namedPackIds = [
      ...new Set(
        [...reportList0, ...dlList0]
          .map((r) => r.pack_id)
          .filter((x): x is number => x != null),
      ),
    ];
    const packNameById = new Map<number, string>();
    if (namedPackIds.length > 0) {
      const { data: namedPacks } = await ctx.service
        .from("sticker_packs")
        .select("id, name")
        .in("id", namedPackIds);
      for (const p of asPackRows(namedPacks)) packNameById.set(p.id, p.name);
    }
    // v20: reporter display names (reporter_id -> profile display name).
    const reporterNameById = new Map<string, string>();
    for (const u of (Array.isArray(allUsers) ? allUsers : []) as ProfileRow[]) {
      reporterNameById.set(u.id, u.display_name || u.username);
    }
    const reportList = reportList0.map((r) => ({
      id: r.id,
      reason: r.reason,
      status: r.status,
      packId: r.pack_id,
      stickerId: r.sticker_id,
      packName: r.pack_id != null ? (packNameById.get(r.pack_id) ?? null) : null,
      reporterName: r.reporter_id != null ? (reporterNameById.get(r.reporter_id) ?? null) : null,
      createdAt: r.created_at,
    }));
    const dlList = dlList0.map((d) => ({
      id: d.id,
      kind: d.kind,
      packName: d.pack_id != null ? (packNameById.get(d.pack_id) ?? null) : null,
      createdAt: d.created_at,
    }));
    // Storage: real bucket usage first (service client), metadata sum as
    // fallback. The metadata sum misses avatars, tray/cover objects and
    // orphaned files from deleted packs, so it undercounts.
    const metadataBytes =
      asStickerRows(stickerData).reduce((s, r) => s + r.size_bytes, 0) +
      ((Array.isArray(audioData) ? audioData : []) as AudioRow[]).reduce((s, r) => s + r.size_bytes, 0);
    const realBytes = await sumBucketsBytes(ctx.service, ["sticker-images", "sticker-packs", "user-avatars"]);
    const storageBytes = realBytes ?? metadataBytes;
    return {
      stats: {
        users: Array.isArray(userData) ? userData.length : 0,
        packs: packs.length,
        publishedPacks: packs.filter((p) => p.status === "published").length,
        pendingPacks: packs.filter((p) => p.status === "pending").length,
        stickers: Array.isArray(stickerData) ? stickerData.length : 0,
        downloads: Array.isArray(downloadData) ? downloadData.length : 0,
        likes: Array.isArray(likeData) ? likeData.length : 0,
        openReports: ((Array.isArray(reportData) ? reportData : []) as ReportRow[]).filter(
          (r) => r.status === "open",
        ).length,
        storageBytes,
        storageSource: (realBytes != null ? "real" : "metadata") as "real" | "metadata",
      },
      pendingPacks: await shapePacks(ctx.service, asPackRows(pendingFull), admin.id),
      users: userList,
      reports: reportList,
      recentDownloads: dlList,
    };
  }),

  adminReviewPack: handler("adminReviewPack", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    const patch =
      args.action === "publish"
        ? { status: "published" }
        : args.action === "reject"
          ? { status: "rejected" }
          : args.action === "feature"
            ? { is_featured: true }
            : { is_featured: false };
    const { data, error } = await ctx.service
      .from("sticker_packs")
      .update(patch)
      .eq("id", args.packId)
      .select("id");
    // Never silently succeed: a failed update (e.g. dead service key) must
    // surface as an error, and a missing pack must not report "saved".
    throwIfError(error, "تعذّر مراجعة الحزمة");
    if (!Array.isArray(data) || data.length === 0) throw new ApiError(404, "الحزمة غير موجودة");
    // Publish-time WhatsApp validation (warn only, never blocks): the admin
    // is told the pack does not meet WhatsApp's rules, but the publish
    // itself already succeeded above.
    const whatsappWarnings = args.action === "publish" ? await whatsAppPublishWarnings(ctx.service, args.packId) : [];
    return { ok: true as const, whatsappWarnings };
  }),

  adminResolveReport: handler("adminResolveReport", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    const { data, error } = await ctx.service
      .from("reports")
      .update({ status: args.status })
      .eq("id", args.reportId)
      .select("id");
    throwIfError(error, "تعذّر حل البلاغ");
    if (!Array.isArray(data) || data.length === 0) throw new ApiError(404, "البلاغ غير موجود");
    return { ok: true as const };
  }),

  adminSaveCategory: handler("adminSaveCategory", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    if (args.id) {
      const { error } = await ctx.service
        .from("categories")
        .update({ name_ar: args.nameAr, name_en: args.nameEn, icon: args.icon })
        .eq("id", args.id);
      throwIfError(error, "تعذّر تحديث التصنيف");
    } else {
      const { data: maxData } = await ctx.service
        .from("categories")
        .select("sort_order")
        .order("sort_order", { ascending: false })
        .limit(1);
      const maxOrder = (Array.isArray(maxData) && maxData[0]
        ? (maxData[0] as { sort_order: number }).sort_order
        : 0) ?? 0;
      const { error } = await ctx.service.from("categories").insert({
        name_ar: args.nameAr,
        name_en: args.nameEn,
        icon: args.icon,
        sort_order: maxOrder + 1,
      });
      throwIfError(error, "تعذّر إنشاء التصنيف");
    }
    return { ok: true as const };
  }),

  adminDeleteCategory: handler("adminDeleteCategory", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    // Null the category on packs first (redundant with ON DELETE SET NULL
    // but harmless — kept as before).
    await ctx.service.from("sticker_packs").update({ category_id: null }).eq("category_id", args.id);
    const { error } = await ctx.service.from("categories").delete().eq("id", args.id);
    throwIfError(error, "تعذّر حذف التصنيف");
    return { ok: true as const };
  }),

  adminSetUserRole: handler("adminSetUserRole", async (ctx, args) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    // Guards: nobody demotes themselves, and the last remaining admin
    // cannot be demoted. Promoting is always allowed.
    if (args.userId === admin.id && args.role !== "admin") {
      throw new ApiError(400, "لا يمكنك تخفيض رتبتك بنفسك");
    }
    if (args.role !== "admin") {
      const { data: adminRows } = await ctx.service.from("profiles").select("id").eq("role", "admin");
      const admins = (Array.isArray(adminRows) ? adminRows : []) as Array<{ id: string }>;
      const targetIsAdmin = admins.some((a) => a.id === args.userId);
      if (targetIsAdmin && admins.length <= 1) {
        throw new ApiError(400, "لا يمكن تخفيض آخر أدمن — عيّن أدمن آخر أولاً");
      }
    }
    const { data, error } = await ctx.service
      .from("profiles")
      .update({ role: args.role })
      .eq("id", args.userId)
      .select("id");
    throwIfError(error, "تعذّر تحديث رتبة المستخدم");
    if (!Array.isArray(data) || data.length === 0) throw new ApiError(404, "المستخدم غير موجود");
    // FORWARD DEFENSE (v18): also mirror the role into the Auth user's
    // app_metadata.is_admin via the Auth Admin API, so a future version
    // can trust app_metadata instead of profiles.role. Best-effort: if
    // the Auth Admin call fails, log loudly but do NOT fail the role
    // update — the flag is NOT enforced anywhere in v18. The existing
    // app_metadata is read first and merged, so no other keys are wiped.
    try {
      const { data: current } = await ctx.service.auth.admin.getUserById(args.userId);
      const existingMeta = (current?.user?.app_metadata ?? {}) as Record<string, unknown>;
      const { error: metaError } = await ctx.service.auth.admin.updateUserById(args.userId, {
        app_metadata: { ...existingMeta, is_admin: args.role === "admin" },
      });
      if (metaError) {
        console.error(
          "[stickerhub] adminSetUserRole: app_metadata.is_admin mirror FAILED for",
          args.userId,
          metaError.message,
        );
      }
    } catch (e) {
      console.error(
        "[stickerhub] adminSetUserRole: app_metadata.is_admin mirror FAILED for",
        args.userId,
        e instanceof Error ? e.message : String(e),
      );
    }
    await logSecurityEvent(
      { service: ctx.service, userId: admin.id, ip: ctx.auth.ip ?? null },
      "role_changed",
      { targetUserId: args.userId, role: args.role },
    );
    return { ok: true as const };
  }),

  adminBanUser: handler("adminBanUser", async (ctx, args) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    if (args.userId === admin.id) {
      throw new ApiError(400, "لا يمكنك حظر نفسك");
    }
    // Indefinite ban: GoTrue has no "forever" — 100 years is the convention.
    const { error } = await ctx.service.auth.admin.updateUserById(args.userId, {
      ban_duration: "876000h",
    });
    if (error) throwIfError(error, "تعذّر حظر المستخدم");
    await mirrorBanState(ctx.service, args.userId, true, args.reason || null);
    await logSecurityEvent(
      { service: ctx.service, userId: admin.id, ip: ctx.auth.ip ?? null },
      "user_banned",
      { targetUserId: args.userId, reason: args.reason || null },
    );
    return { ok: true as const };
  }),

  adminUnbanUser: handler("adminUnbanUser", async (ctx, args) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    const { error } = await ctx.service.auth.admin.updateUserById(args.userId, {
      ban_duration: "none",
    });
    if (error) throwIfError(error, "تعذّر فك الحظر");
    await mirrorBanState(ctx.service, args.userId, false, null);
    await logSecurityEvent(
      { service: ctx.service, userId: admin.id, ip: ctx.auth.ip ?? null },
      "user_unbanned",
      { targetUserId: args.userId },
    );
    return { ok: true as const };
  }),

  adminDeleteUser: handler("adminDeleteUser", async (ctx, args) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    if (args.userId === admin.id) {
      throw new ApiError(400, "لا يمكنك حذف حسابك");
    }
    const target = await fetchProfile(ctx.service, args.userId);
    if (!target) throw new ApiError(404, "المستخدم غير موجود");
    if (target.role === "admin") {
      const { data: adminRows } = await ctx.service.from("profiles").select("id").eq("role", "admin");
      const admins = (Array.isArray(adminRows) ? adminRows : []) as Array<{ id: string }>;
      if (admins.length <= 1) {
        throw new ApiError(400, "لا يمكن حذف آخر أدمن — عيّن أدمن آخر أولاً");
      }
    }
    // Delete the Auth user FIRST: profiles.id references auth.users(id)
    // ON DELETE CASCADE, so the profile row goes with it, and the profile
    // delete cascades to the user's packs → stickers → audio and to their
    // favorites/likes; downloads/reports keep their rows with user_id set
    // to NULL (anonymized history). Storage files are NOT deleted (orphaned
    // objects — same policy as deletePack).
    const { error: delError } = await ctx.service.auth.admin.deleteUser(args.userId);
    if (delError) {
      // Already gone from Auth (e.g. a retried delete): fall through to the
      // explicit profile delete below instead of failing.
      const msg = delError.message ?? "";
      if (!/not found/i.test(msg)) throwIfError(delError, "تعذّر حذف المستخدم");
    }
    const remaining = await fetchProfile(ctx.service, args.userId);
    if (remaining) {
      const { error: profError } = await ctx.service.from("profiles").delete().eq("id", args.userId);
      throwIfError(profError, "تعذّر حذف ملف المستخدم");
      if (await fetchProfile(ctx.service, args.userId)) {
        throw new Error("تعذّر حذف ملف المستخدم");
      }
    }
    await logSecurityEvent(
      { service: ctx.service, userId: admin.id, ip: ctx.auth.ip ?? null },
      "user_deleted",
      { targetUserId: args.userId },
    );
    return { ok: true as const };
  }),

  adminResetUserPassword: handler("adminResetUserPassword", async (ctx, args) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    // The target email comes from the Auth Admin API (profiles has no
    // email column).
    const { data: target, error: targetError } = await ctx.service.auth.admin.getUserById(args.userId);
    if (targetError || !target?.user?.email) throw new ApiError(404, "المستخدم غير موجود");
    // Send the recovery email through the service client: POST
    // /auth/v1/recover, delivered by the Send Email hook with the branded
    // template. The redirect carries ?recovery=1 so the client lands
    // directly on the new-password form (v20 recovery fix).
    // NEVER generate or return a recovery link here: a link in admin hands
    // would let the admin take over the account. Only the user's own inbox
    // receives it, and no password is ever displayed, returned, logged or
    // stored by this action.
    const { error } = await ctx.service.auth.resetPasswordForEmail(target.user.email, {
      redirectTo: "https://hub.stikora.workers.dev/?recovery=1",
    });
    throwIfError(error, "تعذّر إرسال رابط الاستعادة");
    await logSecurityEvent(
      { service: ctx.service, userId: admin.id, ip: ctx.auth.ip ?? null },
      "password_reset_sent",
      { targetUserId: args.userId },
    );
    return { ok: true as const };
  }),

  adminListStorage: handler("adminListStorage", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    const prefix = args.prefix.replace(/^\/+|\/+$/g, "");
    if (prefix.includes("..")) throw new ApiError(400, "مسار غير صالح");
    const { data, error } = await ctx.service.storage.from(args.bucket).list(prefix, {
      limit: args.limit,
      offset: args.offset,
      sortBy: { column: "name", order: "asc" },
    });
    throwIfError(error, "تعذّر قراءة التخزين");
    const items = (Array.isArray(data) ? data : []) as Array<{
      name: string;
      id: string | null;
      metadata: { size?: number; mimetype?: string; last_modified?: string } | null;
    }>;
    // Which listed files are still referenced by a sticker / pack ZIP /
    // avatar, so the UI can warn before a delete is attempted.
    const fileKeys = items.filter((i) => i.id != null).map((i) => (prefix ? `${prefix}/` : "") + i.name);
    const referenced = new Map<string, "sticker" | "pack" | "avatar">();
    if (fileKeys.length > 0) {
      if (args.bucket === "sticker-images") {
        const { data: st } = await ctx.service.from("stickers").select("object_key").in("object_key", fileKeys);
        for (const r of (Array.isArray(st) ? st : []) as Array<{ object_key: string }>) {
          referenced.set(r.object_key, "sticker");
        }
        // Audio objects live in sticker_audio, not stickers — same protection.
        const { data: au } = await ctx.service.from("sticker_audio").select("object_key").in("object_key", fileKeys);
        for (const r of (Array.isArray(au) ? au : []) as Array<{ object_key: string }>) {
          referenced.set(r.object_key, "sticker");
        }
      }
      if (args.bucket === "sticker-packs") {
        const { data: pk } = await ctx.service
          .from("sticker_packs")
          .select("zip_object_key")
          .in("zip_object_key", fileKeys);
        for (const r of (Array.isArray(pk) ? pk : []) as Array<{ zip_object_key: string | null }>) {
          if (r.zip_object_key) referenced.set(r.zip_object_key, "pack");
        }
      }
      if (args.bucket === "user-avatars") {
        const { data: av } = await ctx.service.from("profiles").select("avatar_url").not("avatar_url", "is", null);
        for (const r of (Array.isArray(av) ? av : []) as Array<{ avatar_url: string | null }>) {
          if (!r.avatar_url) continue;
          for (const k of fileKeys) {
            if (r.avatar_url.endsWith(`/${args.bucket}/${k}`)) referenced.set(k, "avatar");
          }
        }
      }
    }
    return {
      bucket: args.bucket,
      prefix,
      entries: items.map((i) => {
        const key = (prefix ? `${prefix}/` : "") + i.name;
        return {
          name: i.name,
          key,
          size: i.metadata?.size ?? 0,
          mimeType: i.metadata?.mimetype ?? null,
          updatedAt: i.metadata?.last_modified ?? null,
          isFolder: i.id == null,
          referencedBy: i.id == null ? null : (referenced.get(key) ?? null),
        };
      }),
    };
  }),

  adminDeleteStorageFile: handler("adminDeleteStorageFile", async (ctx, args) => {
    const admin = await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    const key = args.key.replace(/^\/+/, "");
    if (!key || key.includes("..") || key.endsWith("/")) throw new ApiError(400, "مسار ملف غير صالح");
    // Refuse deleting a file a sticker / pack ZIP / avatar still points at:
    // removing it would leave a broken image in the app. The admin deletes
    // the pack/sticker (or the user changes avatar) first; orphans — the
    // files this manager exists to clean up — delete normally.
    const { data: st } = await ctx.service.from("stickers").select("id").eq("object_key", key).limit(1);
    const { data: au } = await ctx.service.from("sticker_audio").select("id").eq("object_key", key).limit(1);
    const { data: pk } = await ctx.service
      .from("sticker_packs")
      .select("id")
      .eq("zip_object_key", key)
      .limit(1);
    if (
      (Array.isArray(st) && st.length > 0) ||
      (Array.isArray(au) && au.length > 0) ||
      (Array.isArray(pk) && pk.length > 0)
    ) {
      throw new ApiError(400, "هذا الملف مستخدم في ملصق أو حزمة — احذف الحزمة أو الملصق أولاً");
    }
    if (args.bucket === "user-avatars") {
      const { data: av } = await ctx.service.from("profiles").select("avatar_url").not("avatar_url", "is", null);
      const hit = (Array.isArray(av) ? av : []).some((r) =>
        ((r as { avatar_url: string | null }).avatar_url ?? "").endsWith(`/${args.bucket}/${key}`),
      );
      if (hit) throw new ApiError(400, "هذا الملف صورة رمزية لمستخدم — غيّر الصورة أولاً");
    }
    const { error } = await ctx.service.storage.from(args.bucket).remove([key]);
    throwIfError(error, "تعذّر حذف الملف");
    await logSecurityEvent(
      { service: ctx.service, userId: admin.id, ip: ctx.auth.ip ?? null },
      "storage_file_deleted",
      { bucket: args.bucket, key },
    );
    return { ok: true as const };
  }),

  adminListSecurityEvents: handler("adminListSecurityEvents", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    await assertServiceAvailable(ctx.service);
    // Best-effort: the table exists only after the v18 SQL migration; if
    // it is missing, return an empty feed instead of failing the dashboard.
    try {
      const { data, error } = await ctx.service
        .from("security_events")
        .select("id, event_type, user_id, ip, details, created_at")
        .order("created_at", { ascending: false })
        .limit(args.limit);
      if (error) return { events: [] as Array<never> };
      return {
        events: (Array.isArray(data) ? data : []).map((r) => {
          const row = r as {
            id: number;
            event_type: string;
            user_id: string | null;
            ip: string | null;
            details: Record<string, unknown> | null;
            created_at: string;
          };
          return {
            id: row.id,
            eventType: row.event_type,
            userId: row.user_id,
            ip: row.ip,
            details: row.details ?? {},
            createdAt: row.created_at,
          };
        }),
      };
    } catch {
      return { events: [] as Array<never> };
    }
  }),

  adminUpdateSettings: handler("adminUpdateSettings", async (ctx, args) => {
    await requireAdmin(ctx.anon, ctx.service, ctx.auth);
    const settings: AppSettings = {
      maxStickersPerPack: args.maxStickersPerPack,
      maxStickerBytes: args.maxStickerBytes,
      maxAudioBytes: args.maxAudioBytes,
    };
    await saveSettings(ctx.service, settings);
    return { ok: true as const };
  }),
};

/** Best-effort mirror of the ban state onto the profile row (columns
 *  `banned` / `ban_reason` from deploy/supabase-admin-moderation.sql).
 *  Auth is the source of truth; a missing-column error (migration not run
 *  yet) is ignored so the ban itself never fails. */
async function mirrorBanState(
  service: SupabaseClient,
  userId: string,
  banned: boolean,
  reason: string | null,
): Promise<void> {
  const { error } = await service
    .from("profiles")
    .update({ banned, ban_reason: reason })
    .eq("id", userId);
  // Ignore: mirror columns may not exist yet (migration not run).
  void error;
}

/* --------------------------- counter helpers --------------------------- */

/** Sum the real bytes stored in one bucket by recursively listing it with
 *  the service client. Keys are <uid>/... (max 3 levels deep), so the walk
 *  is shallow. Returns null on ANY error (or when the walk exceeds the
 *  safety budget) so the caller can fall back to the metadata sum. */
async function sumBucketBytes(
  service: SupabaseClient,
  bucket: string,
  budget: { left: number },
): Promise<number | null> {
  const walk = async (prefix: string): Promise<number | null> => {
    let total = 0;
    let offset = 0;
    const LIMIT = 1000;
    for (;;) {
      const { data, error } = await service.storage.from(bucket).list(prefix, { limit: LIMIT, offset });
      if (error) return null;
      const items = Array.isArray(data) ? data : [];
      for (const item of items as Array<{ name: string; id: string | null; metadata: { size?: number } | null }>) {
        if (budget.left <= 0) return null;
        budget.left -= 1;
        if (item.id == null) {
          // Folder (no id): recurse into it.
          const sub = await walk(prefix ? `${prefix}/${item.name}` : item.name);
          if (sub == null) return null;
          total += sub;
        } else {
          total += item.metadata?.size ?? 0;
        }
      }
      if (items.length < LIMIT) break;
      offset += LIMIT;
    }
    return total;
  };
  return walk("");
}

/** Real usage across buckets, or null when any bucket cannot be measured. */
async function sumBucketsBytes(service: SupabaseClient, buckets: string[]): Promise<number | null> {
  const budget = { left: 20000 };
  let total = 0;
  for (const bucket of buckets) {
    const bytes = await sumBucketBytes(service, bucket, budget);
    if (bytes == null) return null;
    total += bytes;
  }
  return total;
}

/** Read-then-update like counter: max(0, like_count + delta), then re-read.
 *  Non-atomic (same as the original). H-13: every service-client call is
 *  checked — a failed update throws instead of returning a fabricated
 *  count, a failed re-read throws, and a dead service client surfaces as
 *  503 via assertServiceAvailable. The returned value is ALWAYS the
 *  re-read persisted value, never the locally computed `next`. */
async function bumpLikeCount(
  service: SupabaseClient,
  table: "sticker_packs" | "stickers",
  id: number,
  delta: number,
): Promise<number> {
  await assertServiceAvailable(service);
  const { data, error } = await service.from(table).select("like_count").eq("id", id).maybeSingle();
  throwIfError(error, "تعذّر قراءة العدّاد");
  const row = data as { like_count: number } | null;
  if (!row) return 0;
  const next = Math.max(0, row.like_count + delta);
  const { error: updError } = await service.from(table).update({ like_count: next }).eq("id", id);
  throwIfError(updError, "تعذّر تحديث العدّاد");
  const { data: fresh, error: readError } = await service
    .from(table)
    .select("like_count")
    .eq("id", id)
    .maybeSingle();
  throwIfError(readError, "تعذّر قراءة العدّاد");
  const freshRow = fresh as { like_count: number } | null;
  if (!freshRow) throw new ApiError(503, SERVICE_UNAVAILABLE_MESSAGE);
  return freshRow.like_count;
}

async function readLikeCount(
  ctx: ActionCtx,
  args: { packId?: number | null; stickerId?: number | null },
): Promise<number> {
  // H-13: the toggleLike unique-violation path reports this count, so it
  // must be a checked read (and a dead service client is a 503, not a
  // silent 0 that then gets displayed as the real count).
  await assertServiceAvailable(ctx.service);
  if (args.packId) {
    const { data, error } = await ctx.service
      .from("sticker_packs")
      .select("like_count")
      .eq("id", args.packId)
      .maybeSingle();
    throwIfError(error, "تعذّر قراءة العدّاد");
    return ((data as { like_count: number } | null)?.like_count ?? 0) as number;
  }
  if (args.stickerId) {
    const { data, error } = await ctx.service
      .from("stickers")
      .select("like_count")
      .eq("id", args.stickerId)
      .maybeSingle();
    throwIfError(error, "تعذّر قراءة العدّاد");
    return ((data as { like_count: number } | null)?.like_count ?? 0) as number;
  }
  return 0;
}

async function bumpDownloadCount(
  service: SupabaseClient,
  table: "sticker_packs" | "stickers",
  id: number,
): Promise<void> {
  // H-13: a failed bump must fail the download recording loudly (503 when
  // the service client is dead) instead of returning ok:true with a
  // counter that was never persisted.
  await assertServiceAvailable(service);
  const { data, error } = await service.from(table).select("download_count").eq("id", id).maybeSingle();
  throwIfError(error, "تعذّر قراءة العدّاد");
  const row = data as { download_count: number } | null;
  if (!row) return;
  const { error: updError } = await service
    .from(table)
    .update({ download_count: row.download_count + 1 })
    .eq("id", id);
  throwIfError(updError, "تعذّر تحديث العدّاد");
}
