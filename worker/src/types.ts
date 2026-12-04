// Shared types for the StickerHub Cloudflare Worker.
// Row types mirror deploy/supabase-schema.sql (PostgreSQL, snake_case).
// All user ids are UUID strings (Supabase Auth); all other ids are bigint
// identity values, returned as JSON numbers (safe-integer range).

export interface Env {
  /** Public Supabase project URL, e.g. https://<project>.supabase.co */
  SUPABASE_URL: string;
  /** Public publishable (anon) key — NOT a secret, but must be set. */
  SUPABASE_PUBLISHABLE_KEY: string;
  /** Alias accepted for the publishable key. */
  SUPABASE_ANON_KEY?: string;
  /** Service-role key — SECRET. Set only via `wrangler secret put`. */
  SUPABASE_SERVICE_ROLE_KEY: string;
  /** Static Assets binding (the built React frontend). */
  ASSETS: Fetcher;
}

export interface AuthUser {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  /** ISO timestamp until which the user is banned (Auth Admin API), or null. */
  banned_until?: string | null;
  /** Email-confirmation timestamp from GoTrue (ISO string, or null when
   *  the user has not confirmed). PRESENCE matters: the property is only
   *  set when GoTrue actually returned the field — an ABSENT property
   *  means "unknown shape", not "unconfirmed" (see requireUserId). */
  email_confirmed_at?: string | null;
}

export interface ProfileRow {
  id: string;
  display_name: string;
  username: string;
  bio: string;
  avatar_url: string | null;
  role: string;
  created_at: string;
  updated_at: string;
}

export interface CategoryRow {
  id: number;
  name_ar: string;
  name_en: string;
  icon: string;
  sort_order: number;
  created_at: string;
}

export interface PackRow {
  id: number;
  owner_id: string;
  name: string;
  description: string;
  category_id: number | null;
  cover_url: string | null;
  cover_object_key: string | null;
  zip_url: string | null;
  zip_object_key: string | null;
  status: string;
  is_featured: boolean;
  download_count: number;
  like_count: number;
  created_at: string;
  updated_at: string;
}

export interface StickerRow {
  id: number;
  pack_id: number;
  name: string;
  image_url: string | null;
  object_key: string;
  bucket: string;
  mime_type: string;
  kind: string;
  width: number;
  height: number;
  size_bytes: number;
  emoji: string;
  sort_order: number;
  like_count: number;
  download_count: number;
  created_at: string;
}

export interface AudioRow {
  id: number;
  sticker_id: number;
  audio_url: string | null;
  object_key: string;
  bucket: string;
  mime_type: string;
  duration_sec: number;
  size_bytes: number;
  created_at: string;
}

export interface FavoriteRow {
  id: number;
  user_id: string;
  pack_id: number | null;
  sticker_id: number | null;
  created_at: string;
}

export interface LikeRow {
  id: number;
  user_id: string;
  pack_id: number | null;
  sticker_id: number | null;
  created_at: string;
}

/** v34 (Phase 4.1): one row per "follower_id follows following_id". */
export interface FollowRow {
  id: number;
  follower_id: string;
  following_id: string;
  created_at: string;
}

export interface DownloadRow {
  id: number;
  user_id: string | null;
  pack_id: number | null;
  sticker_id: number | null;
  kind: string;
  created_at: string;
}

export interface ReportRow {
  id: number;
  reporter_id: string | null;
  pack_id: number | null;
  sticker_id: number | null;
  reason: string;
  status: string;
  created_at: string;
}

export interface AppSettingRow {
  key: string;
  value: string;
}

export interface AppSettings {
  maxStickersPerPack: number;
  maxStickerBytes: number;
  maxAudioBytes: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  maxStickersPerPack: 30,
  maxStickerBytes: 2097152,
  maxAudioBytes: 5242880,
};

export const MAX_IMAGE_B64 = 8_000_000; // ~6MB decoded
export const MAX_AUDIO_B64 = 7_000_000; // ~5MB decoded

export const GALLERY_PACK_NAME = "معرض الأعضاء";
export const GALLERY_PACK_DESC =
  "حزمة المعرض الجماعي — ستيكرات جاهزة يضيفها الأعضاء مباشرة إلى معرض StickerHub وتظهر فوراً للجميع.";

/** Error thrown by action handlers; mapped to `{error}` + HTTP status. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function badRequest(message: string): ApiError {
  return new ApiError(400, message);
}

export function unauthorized(message = "يجب تسجيل الدخول أولاً"): ApiError {
  return new ApiError(401, message);
}

export function forbidden(message = "لا تملك صلاحية تنفيذ هذا الإجراء"): ApiError {
  return new ApiError(403, message);
}
