// Storage + app_settings helpers for the Worker.
//
// Storage layout (Supabase Storage, PUBLIC buckets):
//   * avatars  -> bucket user-avatars,   key <uid>/<ts>.<ext>
//   * stickers -> bucket sticker-images, key <uid>/<packId>/<ts>-<rand6>.<ext>
//   * audio    -> bucket sticker-images, key <uid>/<stickerId>/<ts>.<ext>
// The first path segment is ALWAYS the acting user's uuid, as required by
// the Storage policies in deploy/supabase-schema.sql
// (storage.foldername(name)[1] = auth.uid()). Buckets are public, so the
// public URL is stored at write time (image_url / cover_url / audio_url)
// and read back directly — there is no getUrl equivalent.
// Old avatar / sticker / audio files are never deleted (orphaned objects,
// same behaviour as the original artifact).
//
// app_settings lives in Postgres (deploy/supabase-app-settings.sql).
// The table does NOT exist until that SQL is run in the Supabase SQL Editor:
// reads fall back to the defaults in that case; admin writes fail with a
// clear message telling the admin to run the SQL first.

import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_SETTINGS, type AppSettings, type Env } from "./types";
import { isMissingTableError, throwIfError } from "./supabase";

/** Workers-safe base64 decode (no Buffer in Workers). */
export function decodeBase64(dataBase64: string): Uint8Array {
  const bin = atob(dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

export function extForMime(mimeType: string, fallback: string): string {
  if (mimeType.includes("webp")) return "webp";
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("webm")) return "webm";
  if (mimeType.includes("mp3") || mimeType.includes("mpeg")) return "mp3";
  if (mimeType.includes("zip")) return "zip";
  return fallback;
}

/** Public URL for an object in a public bucket (computed, no HTTP call). */
export function publicUrl(env: Env, bucket: string, objectKey: string): string {
  const base = (env.SUPABASE_URL || "").trim().replace(/\/$/, "");
  return `${base}/storage/v1/object/public/${bucket}/${objectKey}`;
}

/** Upload bytes to a public bucket with the caller's JWT (storage RLS:
 *  first path segment must be the caller's uuid). Returns the public URL.
 *  Upsert is off by default (unique timestamped keys); pass
 *  `{ upsert: true }` for stable keys that are legitimately re-written,
 *  e.g. the per-pack `pack.zip`. */
export async function uploadFile(
  anon: SupabaseClient,
  env: Env,
  bucket: string,
  objectKey: string,
  bytes: Uint8Array,
  contentType: string,
  opts?: { upsert?: boolean },
): Promise<string> {
  const { error } = await anon.storage.from(bucket).upload(objectKey, bytes, {
    contentType,
    upsert: opts?.upsert ?? false,
  });
  throwIfError(error, "تعذّر رفع الملف");
  return publicUrl(env, bucket, objectKey);
}

/** Read app settings via the service client (the table has no public
 *  access; service-role only). Falls back to the defaults whenever the
 *  read fails for any reason — missing table, missing service-role secret,
 *  or a transient error. The defaults are the same values seeded by
 *  deploy/supabase-app-settings.sql, so a settings read must never break
 *  the whole site (getBootstrap, addSticker, attachAudio all depend on
 *  it). Admin writes (saveSettings) stay strict and fail loudly instead. */
export async function getSettings(service: SupabaseClient): Promise<AppSettings> {
  try {
    const { data, error } = await service.from("app_settings").select("key, value");
    if (error) {
      console.error("[stickerhub] getSettings fell back to defaults:", error.message);
      return { ...DEFAULT_SETTINGS };
    }
    const map = new Map<string, string>((data ?? []).map((r) => [r.key as string, r.value as string]));
    return {
      maxStickersPerPack: Number(map.get("max_stickers_per_pack") ?? "30") || 30,
      maxStickerBytes: Number(map.get("max_sticker_bytes") ?? "2097152") || 2097152,
      maxAudioBytes: Number(map.get("max_audio_bytes") ?? "5242880") || 5242880,
    };
  } catch (e) {
    console.error(
      "[stickerhub] getSettings fell back to defaults:",
      e instanceof Error ? e.message : String(e),
    );
    return { ...DEFAULT_SETTINGS };
  }
}

/** Upsert the three settings rows. Throws a clear error when the
 *  app_settings table does not exist yet (run deploy/supabase-app-settings.sql). */
export async function saveSettings(
  service: SupabaseClient,
  settings: AppSettings,
): Promise<void> {
  const entries: Array<[string, string]> = [
    ["max_stickers_per_pack", String(settings.maxStickersPerPack)],
    ["max_sticker_bytes", String(settings.maxStickerBytes)],
    ["max_audio_bytes", String(settings.maxAudioBytes)],
  ];
  for (const [key, value] of entries) {
    const { error } = await service
      .from("app_settings")
      .upsert({ key, value }, { onConflict: "key" });
    if (error) {
      if (isMissingTableError(error)) {
        throw new Error(
          "جدول app_settings غير موجود — شغّل ملف إعدادات التطبيق في SQL Editor أولاً",
        );
      }
      // Raw message stays server-side (throwIfError logs it); the caller
      // only sees the curated fallback, never schema details.
      throwIfError(error, "تعذّر حفظ الإعدادات");
    }
  }
}
