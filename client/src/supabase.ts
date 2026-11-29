// Supabase cloud layer — connection, Auth, tables and Storage.
//
// Connection data comes ONLY from environment variables:
//   VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY
// (build-time `import.meta.env`, or the same values exposed by the
// getCloudConfig server action from the server's environment).
// No project URL or key is hard-coded here. When the variables are absent,
// every helper resolves to null / empty results and the app keeps working
// on its local backend — the UI shows a clear "not configured" notice.
//
// Data model (see deploy/supabase-schema.sql): profiles, sticker_packs,
// stickers, favorites, downloads. Files live in the Storage buckets
// sticker-images / sticker-packs / user-avatars; sticker rows keep both
// image_url (public URL) and object_key (bucket path). Published packs are
// readable anonymously; writes are owner-only under RLS.

import { useEffect, useState } from "react";
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { api } from "./api";

export interface CloudConfig {
  url: string;
  publishableKey: string;
}

let configPromise: Promise<CloudConfig | null> | null = null;
let clientCache: SupabaseClient | null = null;

function envConfig(): CloudConfig | null {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const url = env?.VITE_SUPABASE_URL?.trim();
  const key = (env?.VITE_SUPABASE_PUBLISHABLE_KEY ?? env?.VITE_SUPABASE_ANON_KEY)?.trim();
  return url && key ? { url, publishableKey: key } : null;
}

/** Resolve the Supabase config from env vars (client build env first, then
 *  the server action that reads the server's environment). Null = not set. */
export function loadCloudConfig(): Promise<CloudConfig | null> {
  if (!configPromise) {
    configPromise = (async () => {
      const fromEnv = envConfig();
      if (fromEnv) return fromEnv;
      try {
        const res = await api.getCloudConfig({});
        if (res.supabaseUrl && res.supabasePublishableKey) {
          return { url: res.supabaseUrl, publishableKey: res.supabasePublishableKey };
        }
      } catch {
        // Server unreachable or action missing: treat as not configured.
      }
      return null;
    })();
  }
  return configPromise;
}

export async function getSupabase(): Promise<SupabaseClient | null> {
  if (clientCache) return clientCache;
  const cfg = await loadCloudConfig();
  if (!cfg) return null;
  clientCache = createClient(cfg.url, cfg.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  return clientCache;
}

/** React hook: cloud config + current Auth session (null when signed out
 *  or when Supabase is not configured). */
export function useCloud() {
  const [config, setConfig] = useState<CloudConfig | null | undefined>(undefined);
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    let alive = true;
    let unsubscribe: (() => void) | null = null;
    void (async () => {
      const cfg = await loadCloudConfig();
      if (!alive) return;
      setConfig(cfg);
      const sb = await getSupabase();
      if (!alive) return;
      setClient(sb);
      if (sb) {
        const { data } = await sb.auth.getSession();
        if (alive) setSession(data.session);
        const sub = sb.auth.onAuthStateChange((_event, next) => {
          if (alive) setSession(next);
        });
        unsubscribe = () => sub.data.subscription.unsubscribe();
      }
    })();
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, []);

  return { config, client, session, user: session?.user ?? null };
}

/* ---------------------------------- types ---------------------------------- */

export interface CloudProfile {
  id: string;
  displayName: string;
  username: string;
  bio: string;
  avatarUrl: string | null;
  role: string;
}

export interface CloudPack {
  id: number;
  ownerId: string;
  ownerName: string;
  name: string;
  description: string;
  coverUrl: string | null;
  zipUrl: string | null;
  status: string;
  downloadCount: number;
  likeCount: number;
  stickerCount: number;
  createdAt: string;
}

export interface CloudSticker {
  id: number;
  packId: number;
  name: string;
  imageUrl: string | null;
  objectKey: string;
  kind: string;
  emoji: string;
  sizeBytes: number;
}

interface PackRow {
  id: number;
  owner_id: string;
  name: string;
  description: string;
  cover_url: string | null;
  zip_url: string | null;
  status: string;
  download_count: number;
  like_count: number;
  created_at: string;
  profiles: { display_name: string; username: string } | null;
  stickers: Array<{ count: number }> | null;
}

function mapPack(row: PackRow): CloudPack {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.profiles?.display_name || row.profiles?.username || "",
    name: row.name,
    description: row.description,
    coverUrl: row.cover_url,
    zipUrl: row.zip_url,
    status: row.status,
    downloadCount: row.download_count,
    likeCount: row.like_count,
    stickerCount: row.stickers?.[0]?.count ?? 0,
    createdAt: row.created_at,
  };
}

const PACK_SELECT =
  "id, owner_id, name, description, cover_url, zip_url, status, download_count, like_count, created_at, profiles(display_name, username), stickers(count)";

/* ---------------------------------- reads ---------------------------------- */

/** Public published packs — works anonymously (no sign-in needed). */
export async function fetchPublicCloudPacks(): Promise<CloudPack[]> {
  const sb = await getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("sticker_packs")
    .select(PACK_SELECT)
    .eq("status", "published")
    .order("created_at", { ascending: false })
    .limit(24);
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as PackRow[]).map(mapPack);
}

/** Packs owned by the signed-in user (any status). */
export async function fetchMyCloudPacks(userId: string): Promise<CloudPack[]> {
  const sb = await getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("sticker_packs")
    .select(PACK_SELECT)
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as PackRow[]).map(mapPack);
}

export async function fetchCloudStickers(packId: number): Promise<CloudSticker[]> {
  const sb = await getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("stickers")
    .select("id, pack_id, name, image_url, object_key, kind, emoji, size_bytes")
    .eq("pack_id", packId)
    .order("sort_order", { ascending: true })
    .limit(60);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: r.id as number,
    packId: r.pack_id as number,
    name: (r.name as string) ?? "",
    imageUrl: (r.image_url as string | null) ?? null,
    objectKey: (r.object_key as string) ?? "",
    kind: (r.kind as string) ?? "static",
    emoji: (r.emoji as string) ?? "",
    sizeBytes: (r.size_bytes as number) ?? 0,
  }));
}

export async function fetchCloudProfile(userId: string): Promise<CloudProfile | null> {
  const sb = await getSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from("profiles")
    .select("id, display_name, username, bio, avatar_url, role")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return {
    id: data.id as string,
    displayName: (data.display_name as string) ?? "",
    username: (data.username as string) ?? "",
    bio: (data.bio as string) ?? "",
    avatarUrl: (data.avatar_url as string | null) ?? null,
    role: (data.role as string) ?? "member",
  };
}

/* ---------------------------------- writes --------------------------------- */

export async function createCloudPack(args: {
  ownerId: string;
  name: string;
  description: string;
  status: "draft" | "published";
}): Promise<number> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const { data, error } = await sb
    .from("sticker_packs")
    .insert({ owner_id: args.ownerId, name: args.name, description: args.description, status: args.status })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as number;
}

export async function updateCloudPackStatus(packId: number, status: "draft" | "published"): Promise<void> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const { error } = await sb.from("sticker_packs").update({ status }).eq("id", packId);
  if (error) throw new Error(error.message);
}

export async function deleteCloudPack(packId: number): Promise<void> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const { error } = await sb.from("sticker_packs").delete().eq("id", packId);
  if (error) throw new Error(error.message);
}

function extFor(mimeType: string, fallback: string): string {
  if (mimeType.includes("webp")) return "webp";
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("zip")) return "zip";
  return fallback;
}

/** Upload one sticker file to the sticker-images bucket and insert its
 *  stickers row with image_url + object_key. Owner-only under RLS. */
export async function uploadCloudSticker(args: {
  userId: string;
  packId: number;
  blob: Blob;
  name: string;
  emoji: string;
  kind: "static" | "animated";
  sortOrder: number;
}): Promise<CloudSticker> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const ext = extFor(args.blob.type, "webp");
  const objectKey = `${args.userId}/${args.packId}/${Date.now()}-${args.sortOrder}.${ext}`;
  const up = await sb.storage.from("sticker-images").upload(objectKey, args.blob, {
    contentType: args.blob.type || "image/webp",
    upsert: false,
  });
  if (up.error) throw new Error(up.error.message);
  const imageUrl = sb.storage.from("sticker-images").getPublicUrl(objectKey).data.publicUrl;
  const { data, error } = await sb
    .from("stickers")
    .insert({
      pack_id: args.packId,
      name: args.name,
      image_url: imageUrl,
      object_key: objectKey,
      bucket: "sticker-images",
      mime_type: args.blob.type || "image/webp",
      kind: args.kind,
      size_bytes: args.blob.size,
      emoji: args.emoji,
      sort_order: args.sortOrder,
    })
    .select("id, pack_id, name, image_url, object_key, kind, emoji, size_bytes")
    .single();
  if (error) throw new Error(error.message);
  return {
    id: data.id as number,
    packId: data.pack_id as number,
    name: (data.name as string) ?? "",
    imageUrl: (data.image_url as string | null) ?? imageUrl,
    objectKey: (data.object_key as string) ?? objectKey,
    kind: (data.kind as string) ?? args.kind,
    emoji: (data.emoji as string) ?? "",
    sizeBytes: (data.size_bytes as number) ?? args.blob.size,
  };
}

/** Upload a pack ZIP to the sticker-packs bucket and record it on the pack. */
export async function uploadCloudPackZip(args: { userId: string; packId: number; zip: Blob }): Promise<string> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const objectKey = `${args.userId}/${args.packId}/pack.zip`;
  const up = await sb.storage.from("sticker-packs").upload(objectKey, args.zip, {
    contentType: "application/zip",
    upsert: true,
  });
  if (up.error) throw new Error(up.error.message);
  const zipUrl = sb.storage.from("sticker-packs").getPublicUrl(objectKey).data.publicUrl;
  const { error } = await sb
    .from("sticker_packs")
    .update({ zip_url: zipUrl, zip_object_key: objectKey })
    .eq("id", args.packId);
  if (error) throw new Error(error.message);
  return zipUrl;
}

/** Upload an avatar to the user-avatars bucket and save it on the profile. */
export async function uploadCloudAvatar(args: { userId: string; file: File }): Promise<string> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const ext = extFor(args.file.type, "png");
  const objectKey = `${args.userId}/avatar.${ext}`;
  const up = await sb.storage.from("user-avatars").upload(objectKey, args.file, {
    contentType: args.file.type || "image/png",
    upsert: true,
  });
  if (up.error) throw new Error(up.error.message);
  const avatarUrl = sb.storage.from("user-avatars").getPublicUrl(objectKey).data.publicUrl;
  const { error } = await sb.from("profiles").update({ avatar_url: avatarUrl }).eq("id", args.userId);
  if (error) throw new Error(error.message);
  return avatarUrl;
}

export async function toggleCloudFavorite(args: { userId: string; packId: number }): Promise<boolean> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const existing = await sb
    .from("favorites")
    .select("id")
    .eq("user_id", args.userId)
    .eq("pack_id", args.packId)
    .maybeSingle();
  if (existing.data) {
    const { error } = await sb.from("favorites").delete().eq("id", existing.data.id as number);
    if (error) throw new Error(error.message);
    return false;
  }
  const { error } = await sb.from("favorites").insert({ user_id: args.userId, pack_id: args.packId });
  if (error) throw new Error(error.message);
  return true;
}

export async function recordCloudDownload(args: { userId: string | null; packId: number }): Promise<void> {
  const sb = await getSupabase();
  if (!sb) return;
  await sb.from("downloads").insert({ user_id: args.userId, pack_id: args.packId, kind: "pack_zip" });
  // Best-effort counter bump (ignored when RLS/RPC does not allow it).
  const { data } = await sb.from("sticker_packs").select("download_count").eq("id", args.packId).maybeSingle();
  if (data) {
    await sb
      .from("sticker_packs")
      .update({ download_count: ((data.download_count as number) ?? 0) + 1 })
      .eq("id", args.packId);
  }
}

/* ------------------------------- pack sync --------------------------------- */

export interface SyncStickerInput {
  dataBase64: string;
  mimeType: string;
  name: string;
  emoji: string;
  kind: "static" | "animated";
}

function b64ToBlob(dataBase64: string, mimeType: string): Blob {
  const bin = atob(dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
}

/** Mirror a locally-created pack into Supabase: creates the pack row,
 *  uploads every sticker to Storage + inserts its row, then uploads the
 *  pack ZIP. Throws on failure so the caller can report it honestly. */
export async function syncPackToCloud(args: {
  userId: string;
  name: string;
  description: string;
  stickers: SyncStickerInput[];
  zip: Blob | null;
}): Promise<number> {
  const packId = await createCloudPack({
    ownerId: args.userId,
    name: args.name,
    description: args.description,
    status: "published",
  });
  for (let i = 0; i < args.stickers.length; i++) {
    const s = args.stickers[i];
    if (!s) continue;
    await uploadCloudSticker({
      userId: args.userId,
      packId,
      blob: b64ToBlob(s.dataBase64, s.mimeType),
      name: s.name,
      emoji: s.emoji,
      kind: s.kind,
      sortOrder: i,
    });
  }
  if (args.zip) {
    await uploadCloudPackZip({ userId: args.userId, packId, zip: args.zip });
  }
  return packId;
}
