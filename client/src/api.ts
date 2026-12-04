// Typed RPC client — plain fetch, no host SDK.
//
// Same call shape as before: `api.<action>(args)` for every action, POSTing
// `{action, args}` as JSON to `<VITE_API_BASE>/<action>`. The API base is
// configurable at build time via `VITE_API_BASE`; it defaults to the
// same-origin `/api` path (the single-Worker deployment serves the API from
// the same origin as the site, so no CORS is needed there).
//
// Request/response shapes below are transcribed from the server action
// schemas (server/src/actions.ts) so the client stays fully typed without
// importing any server code. When the Supabase session exists, its access
// token is sent as `Authorization: Bearer <token>`; otherwise the call goes
// out anonymous (public reads still work).
//
// API errors are thrown as `Error` with the server's message, and also
// forwarded to the local error handler registered via `onApiError` (the
// App shell subscribes to it and shows the message as a toast). This
// replaces the host's failure-notice hook.

import { getSupabase } from "./supabase";

/* ------------------------- shared response shapes ------------------------ */

export interface BootstrapUser {
  // UUID string (Supabase Auth) since the Cloudflare Worker migration.
  id: string;
  displayName: string;
  username: string;
  bio: string;
  avatarUrl: string | null;
  role: "admin" | "member";
}

export interface CategoryItem {
  id: number;
  nameAr: string;
  nameEn: string;
  icon: string;
}

export interface AppSettings {
  maxStickersPerPack: number;
  maxStickerBytes: number;
  maxAudioBytes: number;
}

export interface StickerAudio {
  url: string;
  durationSec: number;
  mimeType: string;
}

export interface StickerItem {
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
  audio: StickerAudio | null;
}

export interface GalleryStickerItem extends StickerItem {
  packName: string;
  ownerName: string;
  ownerUsername: string;
  isGalleryPack: boolean;
}

export interface PackSummary {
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
  // v34 (Phase 4.1): pack owner's profile id (creator page + Follow button).
  ownerId: string;
  ownerName: string;
  ownerUsername: string;
  liked: boolean;
  isFavorite: boolean;
  hasAudio: boolean;
  hasAnimated: boolean;
  previewUrls: string[];
  createdAt: string;
}

/** v34 (Phase 4.1): a creator card — public profile + live counts. */
export interface CreatorItem {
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

/* ------------------------------ action map ------------------------------- */

type Empty = Record<string, never>;
type Ok = { ok: true };
type PackOrSticker = { packId?: number | null; stickerId?: number | null };

export interface ActionDefs {
  getBootstrap: {
    request: Empty;
    // user is null for anonymous visitors (no auto-admin bootstrap any more).
    response: { user: BootstrapUser | null; categories: CategoryItem[]; settings: AppSettings };
  };
  getHome: {
    request: Empty;
    response: {
      latest: PackSummary[];
      topDownloaded: PackSummary[];
      topLiked: PackSummary[];
      featured: PackSummary[];
      recentStickers: StickerItem[];
      totals: { packs: number; stickers: number; downloads: number; users: number };
    };
  };
  listPacks: {
    request: {
      query?: string;
      categoryId?: number | null;
      type?: "all" | "static" | "animated" | "audio";
      sort?: "newest" | "popular" | "liked";
      scope?: "public" | "mine" | "favorites";
      limit?: number;
    };
    response: { packs: PackSummary[] };
  };
  listStickers: {
    request: {
      query?: string;
      type?: "all" | "static" | "animated" | "audio";
      sort?: "newest" | "popular" | "liked";
      scope?: "public" | "favorites";
      limit?: number;
    };
    response: { stickers: StickerItem[] };
  };
  getGallery: {
    request: {
      query?: string;
      type?: "all" | "static" | "animated" | "audio";
      sort?: "newest" | "popular" | "liked";
      limit?: number;
    };
    response: {
      stickers: GalleryStickerItem[];
      totals: { stickers: number; members: number; downloads: number };
    };
  };
  getPack: {
    request: { packId: number };
    response: { pack: PackSummary; stickers: StickerItem[]; isOwner: boolean };
  };
  createPack: {
    request: {
      name: string;
      description?: string;
      categoryId?: number | null;
      publish?: "draft" | "publish";
    };
    response: { packId: number };
  };
  updatePack: {
    request: {
      packId: number;
      name?: string;
      description?: string;
      categoryId?: number | null;
      status?: "draft" | "pending" | "published";
      coverStickerId?: number | null;
    };
    response: Ok;
  };
  deletePack: { request: { packId: number }; response: Ok };
  addSticker: {
    request: {
      packId: number;
      name?: string;
      emoji?: string;
      dataBase64: string;
      mimeType: string;
      kind?: "static" | "animated";
      width?: number;
      height?: number;
    };
    response: { stickerId: number; url: string | null };
  };
  updateSticker: {
    request: { stickerId: number; name?: string; emoji?: string };
    response: Ok;
  };
  deleteSticker: { request: { stickerId: number }; response: Ok };
  reorderStickers: {
    request: { packId: number; orderedIds: number[] };
    response: Ok;
  };
  getPackExport: {
    request: { packId: number };
    response: {
      packName: string;
      publisher: string;
      tray: { url: string; mimeType: string } | null;
      files: Array<{
        name: string;
        stickerName: string;
        emoji: string;
        url: string;
        mimeType: string;
        audio: { url: string; mimeType: string; fileName: string } | null;
      }>;
    };
  };
  addGallerySticker: {
    request: {
      name?: string;
      emoji?: string;
      dataBase64: string;
      mimeType: string;
      kind?: "static" | "animated";
      width?: number;
      height?: number;
    };
    response: { stickerId: number; packId: number; url: string | null };
  };
  attachAudio: {
    request: { stickerId: number; dataBase64: string; mimeType: string; durationSec?: number };
    response: Ok;
  };
  removeAudio: { request: { stickerId: number }; response: Ok };
  toggleFavorite: {
    request: PackOrSticker;
    response: { isFavorite: boolean };
  };
  toggleLike: {
    request: PackOrSticker;
    response: { liked: boolean; likeCount: number };
  };
  // v34 (Phase 4.1): follow creators. toggleFollow flips the caller's
  // follow of one creator; getCreator returns the creator + their
  // published packs; listFollowers / listFollowing return public lists.
  toggleFollow: {
    request: { userId: string };
    response: { following: boolean; followerCount: number };
  };
  getCreator: {
    request: { userId: string };
    response: { creator: CreatorItem; packs: PackSummary[] };
  };
  listFollowers: {
    request: { userId: string };
    response: { users: CreatorItem[] };
  };
  listFollowing: {
    request: { userId: string };
    response: { users: CreatorItem[] };
  };
  recordDownload: {
    request: PackOrSticker & { kind?: string };
    response: Ok;
  };
  reportContent: {
    request: PackOrSticker & { reason: string };
    response: Ok;
  };
  getProfileStats: {
    request: Empty;
    response: {
      myPacks: number;
      publishedPacks: number;
      favorites: number;
      following: number;
      totalDownloads: number;
      totalLikes: number;
    };
  };
  updateProfile: {
    request: {
      displayName: string;
      username: string;
      bio?: string;
      avatar?: { dataBase64: string; mimeType: string };
    };
    response: Ok;
  };
  removeBackground: {
    request: { dataBase64: string; mimeType: string };
    response: { cutoutPngBase64: string };
  };
  // v22 (H-10, Slice 1): Worker-routed uploads so magic bytes + size caps
  // are enforced server-side. Added here so ActionDefs stays in parity
  // with worker/src/actions.ts (M-9 parity test).
  uploadPackZip: {
    request: { packId: number; dataBase64: string };
    response: { key: string; url: string };
  };
  uploadAvatar: {
    request: { dataBase64: string; mimeType: string };
    response: { avatarUrl: string };
  };
  adminGetDashboard: {
    request: Empty;
    response: {
      stats: {
        users: number;
        packs: number;
        publishedPacks: number;
        pendingPacks: number;
        stickers: number;
        downloads: number;
        likes: number;
        openReports: number;
        storageBytes: number;
        storageSource: "real" | "metadata";
      };
      pendingPacks: PackSummary[];
      users: Array<{
        id: string;
        displayName: string;
        username: string;
        role: string;
        packCount: number;
        email: string | null;
        createdAt: string;
        banned: boolean;
        bannedUntil: string | null;
        banReason: string | null;
      }>;
      reports: Array<{
        id: number;
        reason: string;
        status: string;
        packId: number | null;
        stickerId: number | null;
        packName: string | null;
        reporterName: string | null;
        createdAt: string;
      }>;
      recentDownloads: Array<{ id: number; kind: string; packName: string | null; createdAt: string }>;
    };
  };
  adminResetUserPassword: {
    request: { userId: string };
    response: Ok;
  };
  adminListStorage: {
    request: {
      bucket: "sticker-images" | "sticker-packs" | "user-avatars";
      prefix?: string;
      limit?: number;
      offset?: number;
    };
    response: {
      bucket: string;
      prefix: string;
      entries: Array<{
        name: string;
        key: string;
        size: number;
        mimeType: string | null;
        updatedAt: string | null;
        isFolder: boolean;
        referencedBy: "sticker" | "pack" | "avatar" | null;
      }>;
    };
  };
  adminDeleteStorageFile: {
    request: { bucket: "sticker-images" | "sticker-packs" | "user-avatars"; key: string };
    response: Ok;
  };
  adminListSecurityEvents: {
    request: { limit?: number };
    response: {
      events: Array<{
        id: number;
        eventType: string;
        userId: string | null;
        ip: string | null;
        details: Record<string, unknown>;
        createdAt: string;
      }>;
    };
  };
  adminReviewPack: {
    request: { packId: number; action: "publish" | "reject" | "feature" | "unfeature" };
    // whatsappWarnings: warn-only WhatsApp rule ids on publish (never blocks).
    response: { ok: true; whatsappWarnings: string[] };
  };
  adminResolveReport: {
    request: { reportId: number; status: "resolved" | "dismissed" };
    response: Ok;
  };
  adminSaveCategory: {
    request: { id?: number | null; nameAr: string; nameEn: string; icon?: string };
    response: Ok;
  };
  adminDeleteCategory: { request: { id: number }; response: Ok };
  adminSetUserRole: {
    request: { userId: string; role: "admin" | "member" };
    response: Ok;
  };
  adminBanUser: {
    request: { userId: string; reason?: string };
    response: Ok;
  };
  adminUnbanUser: { request: { userId: string }; response: Ok };
  adminDeleteUser: { request: { userId: string }; response: Ok };
  adminUpdateSettings: {
    request: { maxStickersPerPack: number; maxStickerBytes: number; maxAudioBytes: number };
    response: Ok;
  };
}

export type ApiClient = {
  [K in keyof ActionDefs]: (args: ActionDefs[K]["request"]) => Promise<ActionDefs[K]["response"]>;
};

// Convenience helpers so client code can do
//
//     import { api, type ApiResponse } from "./api";
//     type Pack = ApiResponse<typeof api, "listPacks">["packs"][number];
export type ApiRequest<A, K extends keyof A> = A[K] extends (args: infer P) => unknown ? P : never;
export type ApiResponse<A, K extends keyof A> = A[K] extends (...args: never[]) => Promise<infer R> ? R : never;

/* ------------------------------ error hook ------------------------------- */

export type ApiErrorHandler = (message: string) => void;

let errorHandler: ApiErrorHandler | null = null;

/** Register the local API error handler (the App shell shows it as a toast).
 *  Returns an unsubscribe function. Replaces the host's failure notice. */
export function onApiError(fn: ApiErrorHandler): () => void {
  errorHandler = fn;
  return () => {
    if (errorHandler === fn) errorHandler = null;
  };
}

/* ------------------------------- transport ------------------------------- */

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, "") || "/api";

async function callAction(action: string, args: unknown): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  try {
    const sb = await getSupabase();
    const { data } = (await sb?.auth.getSession()) ?? { data: null };
    const token = data?.session?.access_token;
    if (token) headers.authorization = `Bearer ${token}`;
  } catch {
    // No session (or Supabase not configured): continue anonymous.
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action, args }),
    });
  } catch (e) {
    const message = e instanceof Error && e.message ? e.message : "تعذّر الاتصال بالخادم";
    errorHandler?.(message);
    throw new Error(message);
  }

  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (!res.ok || (body && typeof body === "object" && "error" in body)) {
    const raw = body && typeof body === "object" ? body.error : null;
    const message =
      typeof raw === "string" && raw
        ? raw
        : `فشل الإجراء (${res.status || "خطأ"})`;
    errorHandler?.(message);
    throw new Error(message);
  }
  return body;
}

export const api = new Proxy(
  {},
  {
    get(_target, action: string) {
      return (args: unknown) => callAction(action, args);
    },
  },
) as unknown as ApiClient;
