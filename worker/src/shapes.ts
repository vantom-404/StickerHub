// Zod shapes for the StickerHub Worker API.
//
// Ported 1:1 from server/src/actions.ts (request schemas, response shapes)
// with two deliberate changes:
//   * every user id is a UUID string (Supabase Auth), not a number;
//   * getBootstrap.user is nullable (anonymous visitors have no profile).
// The getCloudConfig action is DELETED (dead — the client reads import.meta.env
// only); removeBackground keeps its request/response contract but the handler
// returns an "unavailable" error (see actions.ts). The /api/presign endpoint
// was DELETED in v22 (H-11: zero client callers, unthrottled upload-URL minter).

import { z } from "zod";
import { MAX_AUDIO_B64, MAX_IMAGE_B64 } from "./types";

export const okResponse = z.object({ ok: z.literal(true) });

/** MIME allowlists (v18, HIGH-4): the declared Content-Type of a base64
 *  upload must be one of these — anything else is rejected at validation
 *  time, before the bytes are stored in a public bucket. The decoded bytes
 *  are ALSO sniffed server-side in actions.ts (magic bytes must match the
 *  declared type). */
export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const AUDIO_MIME_TYPES = [
  "audio/mpeg",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
  "audio/x-m4a",
] as const;
/** Download-kind values actually sent by the client (verified by grep):
 *  pack_zip (ZIP export), sticker (single-sticker download),
 *  whatsapp_sticker (add-to-WhatsApp per sticker), whatsapp_add
 *  (add-to-WhatsApp pack share) and whatsapp_share (wa.me share link).
 *  Anything else is rejected at validation time (L-17). */
export const DOWNLOAD_KINDS = [
  "pack_zip",
  "sticker",
  "whatsapp_sticker",
  "whatsapp_add",
  "whatsapp_share",
] as const;
/** Base64 cap for a pack-ZIP upload (10 MB decoded, v22 H-10). */
export const MAX_ZIP_B64 = 14_000_000;
export const imageMimeType = z.enum(IMAGE_MIME_TYPES);
export const audioMimeType = z.enum(AUDIO_MIME_TYPES);

export const audioShape = z
  .object({
    url: z.string(),
    durationSec: z.number(),
    mimeType: z.string(),
  })
  .nullable();

export const stickerShape = z.object({
  id: z.number(),
  packId: z.number(),
  name: z.string(),
  url: z.string().nullable(),
  kind: z.enum(["static", "animated"]),
  emoji: z.string(),
  width: z.number(),
  height: z.number(),
  sizeBytes: z.number(),
  likeCount: z.number(),
  downloadCount: z.number(),
  liked: z.boolean(),
  isFavorite: z.boolean(),
  audio: audioShape,
});

export const galleryStickerShape = stickerShape.extend({
  packName: z.string(),
  ownerName: z.string(),
  ownerUsername: z.string(),
  isGalleryPack: z.boolean(),
});

export const packSummaryShape = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  categoryId: z.number().nullable(),
  categoryNameAr: z.string().nullable(),
  categoryNameEn: z.string().nullable(),
  coverUrl: z.string().nullable(),
  status: z.enum(["draft", "pending", "published", "rejected"]),
  isFeatured: z.boolean(),
  downloadCount: z.number(),
  likeCount: z.number(),
  stickerCount: z.number(),
  // v34 (Phase 4.1): the pack owner's profile id, so the pack page can
  // link to the creator's profile and render a Follow button for them.
  ownerId: z.string(),
  ownerName: z.string(),
  ownerUsername: z.string(),
  liked: z.boolean(),
  isFavorite: z.boolean(),
  hasAudio: z.boolean(),
  hasAnimated: z.boolean(),
  previewUrls: z.array(z.string()),
  createdAt: z.string(),
});

/** v34 (Phase 4.1): a creator card — public profile fields plus live
 *  counts. packCount counts PUBLISHED packs only (drafts never leak
 *  through a public count). isFollowing is relative to the caller
 *  (false for anonymous visitors and for the creator themselves). */
export const creatorShape = z.object({
  id: z.string(),
  displayName: z.string(),
  username: z.string(),
  bio: z.string(),
  avatarUrl: z.string().nullable(),
  packCount: z.number(),
  followerCount: z.number(),
  followingCount: z.number(),
  isFollowing: z.boolean(),
});

export const bootstrapUserShape = z.object({
  id: z.string(),
  displayName: z.string(),
  username: z.string(),
  bio: z.string(),
  avatarUrl: z.string().nullable(),
  role: z.enum(["admin", "member"]),
});

export const categoryShape = z.object({
  id: z.number(),
  nameAr: z.string(),
  nameEn: z.string(),
  icon: z.string(),
});

export const settingsShape = z.object({
  maxStickersPerPack: z.number(),
  maxStickerBytes: z.number(),
  maxAudioBytes: z.number(),
});

/* ------------------------- per-action request schemas ------------------------ */

export const requestSchemas = {
  getBootstrap: z.object({}),
  getProfileStats: z.object({}),
  getHome: z.object({}),
  listPacks: z.object({
    query: z.string().max(100).default(""),
    categoryId: z.number().int().positive().nullable().default(null),
    type: z.enum(["all", "static", "animated", "audio"]).default("all"),
    sort: z.enum(["newest", "popular", "liked"]).default("newest"),
    scope: z.enum(["public", "mine", "favorites"]).default("public"),
    limit: z.number().int().positive().max(60).default(30),
  }),
  listStickers: z.object({
    query: z.string().max(100).default(""),
    type: z.enum(["all", "static", "animated", "audio"]).default("all"),
    sort: z.enum(["newest", "popular", "liked"]).default("newest"),
    scope: z.enum(["public", "favorites"]).default("public"),
    limit: z.number().int().positive().max(80).default(40),
  }),
  getGallery: z.object({
    query: z.string().max(100).default(""),
    type: z.enum(["all", "static", "animated", "audio"]).default("all"),
    sort: z.enum(["newest", "popular", "liked"]).default("newest"),
    limit: z.number().int().positive().max(120).default(60),
  }),
  getPack: z.object({ packId: z.number().int().positive() }),
  createPack: z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(""),
    categoryId: z.number().int().positive().nullable().default(null),
    publish: z.enum(["draft", "publish"]).default("publish"),
  }),
  updatePack: z.object({
    packId: z.number().int().positive(),
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(500).optional(),
    categoryId: z.number().int().positive().nullable().optional(),
    status: z.enum(["draft", "pending", "published"]).optional(),
    coverStickerId: z.number().int().positive().nullable().optional(),
  }),
  deletePack: z.object({ packId: z.number().int().positive() }),
  addSticker: z.object({
    packId: z.number().int().positive(),
    name: z.string().max(60).default(""),
    emoji: z.string().max(8).default(""),
    dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
    mimeType: imageMimeType,
    kind: z.enum(["static", "animated"]).default("static"),
    width: z.number().int().positive().max(4096).default(512),
    height: z.number().int().positive().max(4096).default(512),
  }),
  updateSticker: z.object({
    stickerId: z.number().int().positive(),
    name: z.string().max(60).optional(),
    emoji: z.string().max(8).optional(),
  }),
  deleteSticker: z.object({ stickerId: z.number().int().positive() }),
  reorderStickers: z.object({
    packId: z.number().int().positive(),
    orderedIds: z.array(z.number().int().positive()).max(60),
  }),
  getPackExport: z.object({ packId: z.number().int().positive() }),
  addGallerySticker: z.object({
    name: z.string().trim().max(60).default(""),
    emoji: z.string().max(8).default(""),
    dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
    mimeType: imageMimeType,
    kind: z.enum(["static", "animated"]).default("static"),
    width: z.number().int().positive().max(4096).default(512),
    height: z.number().int().positive().max(4096).default(512),
  }),
  attachAudio: z.object({
    stickerId: z.number().int().positive(),
    dataBase64: z.string().min(10).max(MAX_AUDIO_B64),
    mimeType: audioMimeType,
    durationSec: z.number().min(0).max(3600).default(0),
  }),
  removeAudio: z.object({ stickerId: z.number().int().positive() }),
  toggleFavorite: z.object({
    packId: z.number().int().positive().nullable().default(null),
    stickerId: z.number().int().positive().nullable().default(null),
  }),
  toggleLike: z.object({
    packId: z.number().int().positive().nullable().default(null),
    stickerId: z.number().int().positive().nullable().default(null),
  }),
  recordDownload: z.object({
    packId: z.number().int().positive().nullable().default(null),
    stickerId: z.number().int().positive().nullable().default(null),
    kind: z.enum(DOWNLOAD_KINDS).default("pack_zip"),
  }),
  reportContent: z.object({
    packId: z.number().int().positive().nullable().default(null),
    stickerId: z.number().int().positive().nullable().default(null),
    reason: z.string().trim().min(3).max(300),
  }),
  updateProfile: z.object({
    displayName: z.string().trim().min(1).max(60),
    username: z.string().trim().min(2).max(30),
    bio: z.string().max(200).default(""),
    avatar: z.object({ dataBase64: z.string().max(MAX_IMAGE_B64), mimeType: imageMimeType }).optional(),
  }),
  removeBackground: z.object({
    dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
    mimeType: imageMimeType,
  }),
  // v22 (H-10): the client upload paths that used to go direct to Storage
  // now go through the Worker so magic bytes + size caps are enforced.
  // uploadPackZip stores a pack ZIP (PK\x03\x04, 10 MB cap) in the
  // sticker-packs bucket; uploadAvatar stores a profile avatar
  // (image allowlist + magic bytes, 2 MB cap via settings) in user-avatars.
  uploadPackZip: z.object({
    packId: z.number().int().positive(),
    dataBase64: z.string().min(10).max(MAX_ZIP_B64),
  }),
  uploadAvatar: z.object({
    dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
    mimeType: imageMimeType,
  }),
  adminGetDashboard: z.object({}),
  adminReviewPack: z.object({
    packId: z.number().int().positive(),
    action: z.enum(["publish", "reject", "feature", "unfeature"]),
  }),
  adminResolveReport: z.object({
    reportId: z.number().int().positive(),
    status: z.enum(["resolved", "dismissed"]),
  }),
  adminSaveCategory: z.object({
    id: z.number().int().positive().nullable().default(null),
    nameAr: z.string().trim().min(1).max(40),
    nameEn: z.string().trim().min(1).max(40),
    icon: z.string().max(30).default("sparkles"),
  }),
  adminDeleteCategory: z.object({ id: z.number().int().positive() }),
  adminSetUserRole: z.object({
    userId: z.string().uuid(),
    role: z.enum(["admin", "member"]),
  }),
  adminBanUser: z.object({
    userId: z.string().uuid(),
    reason: z.string().trim().max(200).default(""),
  }),
  adminUnbanUser: z.object({ userId: z.string().uuid() }),
  adminDeleteUser: z.object({ userId: z.string().uuid() }),
  // v20: per-user password reset (recovery email via the service client),
  // Storage management, and the security-events feed. All admin-only.
  adminResetUserPassword: z.object({ userId: z.string().uuid() }),
  adminListStorage: z.object({
    bucket: z.enum(["sticker-images", "sticker-packs", "user-avatars"]),
    prefix: z.string().trim().max(200).default(""),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).max(10000).default(0),
  }),
  adminDeleteStorageFile: z.object({
    bucket: z.enum(["sticker-images", "sticker-packs", "user-avatars"]),
    key: z.string().trim().min(1).max(500),
  }),
  adminListSecurityEvents: z.object({
    limit: z.number().int().min(1).max(50).default(20),
  }),
  adminUpdateSettings: z.object({
    maxStickersPerPack: z.number().int().min(3).max(100),
    maxStickerBytes: z.number().int().min(102400).max(10485760),
    maxAudioBytes: z.number().int().min(102400).max(20971520),
  }),
  // v34 (Phase 4.1): follow creators. toggleFollow flips the caller's
  // follow of one creator (idempotent — following twice is still one
  // row); getCreator returns one creator's public profile + counts +
  // their published packs; listFollowers / listFollowing return the
  // public follower / following lists of any creator.
  toggleFollow: z.object({ userId: z.string().uuid() }),
  getCreator: z.object({ userId: z.string().uuid() }),
  listFollowers: z.object({ userId: z.string().uuid() }),
  listFollowing: z.object({ userId: z.string().uuid() }),
} as const;

export type ActionName = keyof typeof requestSchemas;

/* ------------------------ per-action response schemas ------------------------ */

export const responseSchemas = {
  getBootstrap: z.object({
    user: bootstrapUserShape.nullable(),
    categories: z.array(categoryShape),
    settings: settingsShape,
  }),
  getProfileStats: z.object({
    myPacks: z.number(),
    publishedPacks: z.number(),
    favorites: z.number(),
    following: z.number(),
    totalDownloads: z.number(),
    totalLikes: z.number(),
  }),
  getHome: z.object({
    latest: z.array(packSummaryShape),
    topDownloaded: z.array(packSummaryShape),
    topLiked: z.array(packSummaryShape),
    featured: z.array(packSummaryShape),
    recentStickers: z.array(stickerShape),
    totals: z.object({ packs: z.number(), stickers: z.number(), downloads: z.number(), users: z.number() }),
  }),
  listPacks: z.object({ packs: z.array(packSummaryShape) }),
  listStickers: z.object({ stickers: z.array(stickerShape) }),
  getGallery: z.object({
    stickers: z.array(galleryStickerShape),
    totals: z.object({ stickers: z.number(), members: z.number(), downloads: z.number() }),
  }),
  getPack: z.object({
    pack: packSummaryShape,
    stickers: z.array(stickerShape),
    isOwner: z.boolean(),
  }),
  createPack: z.object({ packId: z.number() }),
  updatePack: okResponse,
  deletePack: okResponse,
  addSticker: z.object({
    stickerId: z.number(),
    url: z.string().nullable(),
    // v22 (H-10): the object key + stored size, so the client upload
    // helpers can keep returning a complete CloudSticker without a
    // direct Storage call. Additive only — older clients ignore them.
    objectKey: z.string(),
    sizeBytes: z.number(),
  }),
  updateSticker: okResponse,
  deleteSticker: okResponse,
  reorderStickers: okResponse,
  getPackExport: z.object({
    packName: z.string(),
    publisher: z.string(),
    tray: z.object({ url: z.string(), mimeType: z.string() }).nullable(),
    files: z.array(
      z.object({
        name: z.string(),
        stickerName: z.string(),
        emoji: z.string(),
        url: z.string(),
        mimeType: z.string(),
        audio: z.object({ url: z.string(), mimeType: z.string(), fileName: z.string() }).nullable(),
      }),
    ),
  }),
  addGallerySticker: z.object({
    stickerId: z.number(),
    packId: z.number(),
    url: z.string().nullable(),
  }),
  attachAudio: okResponse,
  removeAudio: okResponse,
  toggleFavorite: z.object({ isFavorite: z.boolean() }),
  toggleLike: z.object({ liked: z.boolean(), likeCount: z.number() }),
  recordDownload: okResponse,
  reportContent: okResponse,
  updateProfile: okResponse,
  removeBackground: z.object({ cutoutPngBase64: z.string() }),
  uploadPackZip: z.object({ key: z.string(), url: z.string() }),
  uploadAvatar: z.object({ avatarUrl: z.string() }),
  adminGetDashboard: z.object({
    stats: z.object({
      users: z.number(),
      packs: z.number(),
      publishedPacks: z.number(),
      pendingPacks: z.number(),
      stickers: z.number(),
      downloads: z.number(),
      likes: z.number(),
      openReports: z.number(),
      storageBytes: z.number(),
      storageSource: z.enum(["real", "metadata"]),
    }),
    pendingPacks: z.array(packSummaryShape),
    users: z.array(
      z.object({
        id: z.string(),
        displayName: z.string(),
        username: z.string(),
        role: z.string(),
        packCount: z.number(),
        email: z.string().nullable(),
        createdAt: z.string(),
        banned: z.boolean(),
        bannedUntil: z.string().nullable(),
        banReason: z.string().nullable(),
      }),
    ),
    reports: z.array(
      z.object({
        id: z.number(),
        reason: z.string(),
        status: z.string(),
        packId: z.number().nullable(),
        stickerId: z.number().nullable(),
        packName: z.string().nullable(),
        reporterName: z.string().nullable(),
        createdAt: z.string(),
      }),
    ),
    recentDownloads: z.array(
      z.object({
        id: z.number(),
        kind: z.string(),
        packName: z.string().nullable(),
        createdAt: z.string(),
      }),
    ),
  }),
  adminReviewPack: z.object({
    ok: z.literal(true),
    /** Warn-only WhatsApp compliance flags (rule ids from the client
     *  validator's vocabulary) — publish is never blocked by these. */
    whatsappWarnings: z.array(z.string()),
  }),
  adminResolveReport: okResponse,
  adminSaveCategory: okResponse,
  adminDeleteCategory: okResponse,
  adminSetUserRole: okResponse,
  adminBanUser: okResponse,
  adminUnbanUser: okResponse,
  adminDeleteUser: okResponse,
  adminResetUserPassword: okResponse,
  adminListStorage: z.object({
    bucket: z.string(),
    prefix: z.string(),
    entries: z.array(
      z.object({
        name: z.string(),
        key: z.string(),
        size: z.number(),
        mimeType: z.string().nullable(),
        updatedAt: z.string().nullable(),
        isFolder: z.boolean(),
        referencedBy: z.enum(["sticker", "pack", "avatar"]).nullable(),
      }),
    ),
  }),
  adminDeleteStorageFile: okResponse,
  adminListSecurityEvents: z.object({
    events: z.array(
      z.object({
        id: z.number(),
        eventType: z.string(),
        userId: z.string().nullable(),
        ip: z.string().nullable(),
        details: z.record(z.string(), z.unknown()),
        createdAt: z.string(),
      }),
    ),
  }),
  adminUpdateSettings: okResponse,
  toggleFollow: z.object({ following: z.boolean(), followerCount: z.number() }),
  getCreator: z.object({ creator: creatorShape, packs: z.array(packSummaryShape) }),
  listFollowers: z.object({ users: z.array(creatorShape) }),
  listFollowing: z.object({ users: z.array(creatorShape) }),
} as const;
