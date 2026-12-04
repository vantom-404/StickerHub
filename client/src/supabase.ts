// Supabase cloud layer — connection, Auth, tables and Storage.
//
// Connection data comes ONLY from build-time environment variables:
//   VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY
// (`import.meta.env`). No project URL or key is hard-coded here. When the
// variables are absent, every helper resolves to null / empty results and
// the app keeps working on its local backend — the UI shows a clear
// "not configured" notice.
//
// Data model (see deploy/supabase-schema.sql): profiles, sticker_packs,
// stickers, favorites, downloads. Files live in the Storage buckets
// sticker-images / sticker-packs / user-avatars; sticker rows keep both
// image_url (public URL) and object_key (bucket path). Published packs are
// readable anonymously; writes are owner-only under RLS.

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";

export interface CloudConfig {
  url: string;
  publishableKey: string;
}

let configPromise: Promise<CloudConfig | null> | null = null;
let clientCache: SupabaseClient | null = null;

function envConfig(): CloudConfig | null {
  // Direct literal import.meta.env access (same pattern as api.ts):
  // Vite inlines these at build time. The previous indirect access
  // through a cast object is equivalent in the bundle, but the literal
  // form keeps the usage statically visible so a build that drops the
  // vars is obvious. When the vars are absent from the build
  // environment the config is null — the deploy MUST run the Vite build
  // with VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY set, or the
  // client permanently reports "not configured" while the Worker works
  // (v22 follow-up, finding 4: a var-less build was found in dist/).
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY)?.trim();
  return url && key ? { url, publishableKey: key } : null;
}

/** Resolve the Supabase config from build-time env vars only. Null = not set. */
export function loadCloudConfig(): Promise<CloudConfig | null> {
  if (!configPromise) {
    configPromise = Promise.resolve(envConfig());
  }
  return configPromise;
}

export async function getSupabase(): Promise<SupabaseClient | null> {
  if (clientCache) return clientCache;
  const cfg = await loadCloudConfig();
  if (!cfg) return null;
  clientCache = createClient(cfg.url, cfg.publishableKey, {
    // PKCE flow (v18/F1): the auth code is exchanged server-side instead of
    // landing as a live access_token/refresh_token in the URL fragment.
    auth: { persistSession: true, autoRefreshToken: true, flowType: "pkce", detectSessionInUrl: true },
  });
  return clientCache;
}

const AUTH_SEARCH_PARAMS = ["code", "state"];
const AUTH_HASH_PARAMS = ["access_token", "refresh_token", "expires_in", "expires_at", "token_type", "type"];

/** Strip Supabase auth params from the URL after a session is established
 *  (PKCE code exchange / recovery link), keeping every other param —
 *  notably ?lang=ar/en. No-op when no auth params are present. */
export function stripAuthParamsFromUrl(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of AUTH_SEARCH_PARAMS) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (url.hash) {
    const hash = new URLSearchParams(url.hash.slice(1));
    for (const key of AUTH_HASH_PARAMS) {
      if (hash.has(key)) {
        hash.delete(key);
        changed = true;
      }
    }
    const rest = hash.toString();
    url.hash = rest ? `#${rest}` : "";
  }
  if (changed) window.history.replaceState(null, "", url.toString());
}

/** True when this page load arrived via a password-recovery link: the
 *  recovery marker Supabase preserves in the redirect (?recovery=1, set by
 *  the forgot-password sender and the admin reset action) or the legacy
 *  ?type=recovery param. With PKCE the code exchange fires SIGNED_IN, never
 *  PASSWORD_RECOVERY, so the event alone cannot detect a recovery arrival
 *  (v20 fix for the new-password form not showing on first load). */
const RECOVERY_FLAG_KEY = "sh-recovery";

/** The recovery flag, persisted in sessionStorage so a reload mid-reset
 *  (e.g. after the auto-navigate to the Account page drops ?recovery=1
 *  from the URL) still shows the new-password form. Cleared on a
 *  successful reset and on sign-out. sessionStorage can throw in strict
 *  privacy modes — every access is guarded. */
function recoveryFlagStored(): boolean {
  try {
    return typeof sessionStorage !== "undefined" && sessionStorage.getItem(RECOVERY_FLAG_KEY) === "1";
  } catch {
    return false;
  }
}

function setRecoveryFlagStored(): void {
  try {
    sessionStorage.setItem(RECOVERY_FLAG_KEY, "1");
  } catch {
    // Private mode: the flag simply won't survive a reload.
  }
}

function clearRecoveryFlagStored(): void {
  try {
    sessionStorage.removeItem(RECOVERY_FLAG_KEY);
  } catch {
    // Ignore.
  }
}

export function arrivedViaRecovery(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return params.has("recovery") || params.get("type") === "recovery" || recoveryFlagStored();
}

/** Remove the recovery marker from the URL (after the new password is set),
 *  keeping every other param. */
export function stripRecoveryMarkerFromUrl(): void {
  if (typeof window === "undefined") return;
  clearRecoveryFlagStored();
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of ["recovery", "type"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) window.history.replaceState(null, "", url.toString());
}

/* ----------------- singleton cloud state (v22, H-9) ----------------- */

// H-9: useCloud() used to be instantiated 3× (Home, SupabaseCard,
// ProfilePage), each running its own getSession() + onAuthStateChange
// subscription with its own recoveryMode state — the triple subscription
// was also the enabler of the H-6 recovery-form bug (the one-shot
// PASSWORD_RECOVERY event fired into the Home instance and was lost).
// There is now ONE module-level snapshot + ONE auth subscription shared
// by every caller. The hook is a thin useSyncExternalStore view over it.
//
// Finding 1 (v22 follow-up — recovery form still not on first arrival):
// the ?recovery=1 marker is captured ONCE at module scope, synchronously,
// the moment this module loads — NOT inside any hook's async init — and
// the initial snapshot already carries it, so EVERY consumer sees
// recoveryMode=true on its very first render, before getSession() even
// resolves. The marker is never stripped on mount (stripAuthParamsFromUrl
// does not touch `recovery`); stripRecoveryMarkerFromUrl() runs only
// after a successful password reset (pages-user.tsx).
const RECOVERY_ARRIVAL = arrivedViaRecovery();
if (RECOVERY_ARRIVAL) setRecoveryFlagStored();

interface CloudSnapshot {
  config: CloudConfig | null | undefined;
  client: SupabaseClient | null;
  session: Session | null;
  recoveryMode: boolean;
}

let cloudSnapshot: CloudSnapshot = {
  config: undefined,
  client: null,
  session: null,
  recoveryMode: RECOVERY_ARRIVAL,
};
const cloudListeners = new Set<() => void>();
let cloudStarted = false;
let cloudQueryClient: QueryClient | null = null;

function emitCloud(): void {
  for (const listener of [...cloudListeners]) listener();
}

function setCloudSnapshot(patch: Partial<CloudSnapshot>): void {
  cloudSnapshot = { ...cloudSnapshot, ...patch };
  emitCloud();
}

function subscribeCloud(callback: () => void): () => void {
  cloudListeners.add(callback);
  return () => {
    cloudListeners.delete(callback);
  };
}

function getCloudSnapshot(): CloudSnapshot {
  return cloudSnapshot;
}

/** Start the single shared session load + auth subscription (once per
 *  page load, on the first useCloud() mount). Later mounts only refresh
 *  the QueryClient reference used for the sign-out invalidation. */
function ensureCloudStarted(queryClient: QueryClient): void {
  cloudQueryClient = queryClient;
  if (cloudStarted) return;
  cloudStarted = true;
  void (async () => {
    const cfg = await loadCloudConfig();
    setCloudSnapshot({ config: cfg });
    const sb = await getSupabase();
    if (!sb) return;
    setCloudSnapshot({ client: sb });
    const { data } = await sb.auth.getSession();
    setCloudSnapshot({ session: data.session });
    if (data.session) {
      stripAuthParamsFromUrl();
      // Recovery link, first arrival: the PKCE code exchange fires
      // SIGNED_IN (not PASSWORD_RECOVERY), so the marker — already in
      // the shared snapshot from module scope — is what the form reads.
      // Re-asserted here so a late SIGNED_IN cannot clear it.
      if (RECOVERY_ARRIVAL) setCloudSnapshot({ recoveryMode: true });
    }
    sb.auth.onAuthStateChange((event, next) => {
      setCloudSnapshot({ session: next });
      if (event === "PASSWORD_RECOVERY") setCloudSnapshot({ recoveryMode: true });
      if (event === "SIGNED_IN" && next && RECOVERY_ARRIVAL) setCloudSnapshot({ recoveryMode: true });
      if (event === "SIGNED_OUT") {
        clearRecoveryFlagStored();
        setCloudSnapshot({ recoveryMode: false });
        // Stale identity/role must not survive sign-out (v18/F6).
        void cloudQueryClient?.invalidateQueries();
      }
      if (next && (event === "SIGNED_IN" || event === "TOKEN_REFRESHED")) stripAuthParamsFromUrl();
    });
  })();
}

/** React hook: cloud config + current Auth session (null when signed out
 *  or when Supabase is not configured). `recoveryMode` is true while the
 *  user arrived via a password-recovery link and must set a new password.
 *  All callers share one subscription and one session state (H-9). */
export function useCloud() {
  const queryClient = useQueryClient();
  const snapshot = useSyncExternalStore(subscribeCloud, getCloudSnapshot);
  useEffect(() => {
    ensureCloudStarted(queryClient);
  }, [queryClient]);
  const setRecoveryMode = useCallback((value: boolean) => {
    setCloudSnapshot({ recoveryMode: value });
  }, []);
  return {
    config: snapshot.config,
    client: snapshot.client,
    session: snapshot.session,
    user: snapshot.session?.user ?? null,
    recoveryMode: snapshot.recoveryMode,
    setRecoveryMode,
  };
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
  // The Worker createPack action only creates "draft" or "pending" —
  // never "published": self-publishing is closed (v18/F3); publishing
  // happens through the admin review queue (Worker).
  status: "draft" | "pending";
}): Promise<number> {
  // v30 (Phase 3.3, H-10 residual): pack rows are created through the
  // Worker createPack action. The old direct-REST insert bypassed Worker
  // validation (category existence, name/description limits). ownerId
  // stays in the signature for existing callers; the Worker derives the
  // owner from the session token. status maps onto the action's publish
  // flag: "pending" = submit for review, "draft" = draft.
  void args.ownerId;
  const res = await callWorkerAction<{ packId: number }>("createPack", {
    name: args.name,
    description: args.description,
    categoryId: null,
    publish: args.status === "pending" ? "publish" : "draft",
  });
  return res.packId;
}

export async function updateCloudPackStatus(packId: number, status: "draft" | "pending"): Promise<void> {
  // v30 (Phase 3.3, H-10 residual): status changes go through the Worker
  // updatePack action. Ownership is checked server-side (requirePackEdit);
  // self-publish stays closed — the action 403s "published" for
  // non-admins, and this helper's type only allows draft/pending anyway.
  await callWorkerAction<{ ok: true }>("updatePack", { packId, status });
}

export async function deleteCloudPack(packId: number): Promise<void> {
  // v30 (Phase 3.3, H-10 residual): deletes go through the Worker
  // deletePack action. Ownership is checked server-side (requirePackEdit).
  await callWorkerAction<{ ok: true }>("deletePack", { packId });
}

/* ------------------------- Worker action transport ------------------------ */

// v22 (H-10): uploads no longer go direct to Storage. The direct paths
// bypassed every Worker check (MIME allowlist, magic bytes, size caps,
// the 30-stickers-per-pack cap) — any caller could push arbitrary bytes
// into a public bucket with a client-chosen content type. Uploads now go
// through the Worker base64 actions (addSticker / uploadPackZip /
// uploadAvatar), which enforce all of it server-side.
//
// This duplicates the transport in api.ts on purpose: api.ts imports
// getSupabase from this file, so importing api.ts here would be circular.
// Keep the two in sync (POST {action, args} to <VITE_API_BASE>/<action>,
// Bearer token from the session, server `{error}` messages thrown as Error).
function apiBase(): string {
  return (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, "") || "/api";
}

async function callWorkerAction<T>(action: string, args: unknown): Promise<T> {
  const sb = await getSupabase();
  if (!sb) throw new Error("Cloud storage is not configured");
  const headers: Record<string, string> = { "content-type": "application/json" };
  try {
    const { data } = await sb.auth.getSession();
    const token = data.session?.access_token;
    if (token) headers.authorization = `Bearer ${token}`;
  } catch {
    // No session: continue anonymous (the Worker answers 401 for writes).
  }
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action, args }),
    });
  } catch (e) {
    throw new Error(e instanceof Error && e.message ? e.message : "تعذّر الاتصال بالخادم");
  }
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (!res.ok || (body && typeof body === "object" && "error" in body)) {
    const raw = body && typeof body === "object" ? body.error : null;
    throw new Error(
      typeof raw === "string" && raw ? raw : `فشل الإجراء (${res.status || "خطأ"})`,
    );
  }
  return body as T;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      const comma = text.indexOf(",");
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    reader.onerror = () => reject(new Error("تعذّر قراءة الملف"));
    reader.readAsDataURL(blob);
  });
}

/** Upload one sticker via the Worker addSticker action (magic-byte +
 *  size + per-pack-cap enforced server-side). Owner-only under RLS.
 *  Same signature and return shape as the old direct-Storage version;
 *  width/height are left to the Worker defaults (512) — the old direct
 *  path never sent them either. */
export async function uploadCloudSticker(args: {
  userId: string;
  packId: number;
  blob: Blob;
  name: string;
  emoji: string;
  kind: "static" | "animated";
  sortOrder: number;
}): Promise<CloudSticker> {
  // userId/sortOrder stay in the signature for existing callers; the
  // Worker derives the owner from the session token and the order from
  // the pack's current max sort_order.
  void args.userId;
  void args.sortOrder;
  const dataBase64 = await blobToBase64(args.blob);
  const res = await callWorkerAction<{
    stickerId: number;
    url: string | null;
    objectKey: string;
    sizeBytes: number;
  }>("addSticker", {
    packId: args.packId,
    name: args.name,
    emoji: args.emoji,
    dataBase64,
    mimeType: args.blob.type || "image/webp",
    kind: args.kind,
  });
  return {
    id: res.stickerId,
    packId: args.packId,
    name: args.name,
    imageUrl: res.url,
    objectKey: res.objectKey,
    kind: args.kind,
    emoji: args.emoji,
    sizeBytes: res.sizeBytes,
  };
}

/** Upload a pack ZIP via the Worker uploadPackZip action (ZIP magic bytes
 *  + 10 MB cap enforced server-side). Same signature and return shape as
 *  the old direct-Storage version. */
export async function uploadCloudPackZip(args: { userId: string; packId: number; zip: Blob }): Promise<string> {
  // userId stays in the signature for existing callers; the Worker
  // derives the owner from the session token.
  void args.userId;
  const dataBase64 = await blobToBase64(args.zip);
  const res = await callWorkerAction<{ key: string; url: string }>("uploadPackZip", {
    packId: args.packId,
    dataBase64,
  });
  return res.url;
}

/** Upload an avatar via the Worker uploadAvatar action (image allowlist +
 *  magic bytes + size cap enforced server-side). Same signature and return
 *  shape as the old direct-Storage version. */
export async function uploadCloudAvatar(args: { userId: string; file: File }): Promise<string> {
  // userId stays in the signature for existing callers; the Worker
  // derives the owner from the session token.
  void args.userId;
  const dataBase64 = await blobToBase64(args.file);
  const res = await callWorkerAction<{ avatarUrl: string }>("uploadAvatar", {
    dataBase64,
    mimeType: args.file.type || "image/png",
  });
  return res.avatarUrl;
}

export async function toggleCloudFavorite(args: { userId: string; packId: number }): Promise<boolean> {
  // v30 (Phase 3.3, H-10 residual + A-M4): favorites go through the
  // Worker toggleFavorite action, which runs the M-11 existence +
  // visibility gate — the old direct-REST insert could favorite a
  // nonexistent or draft pack. userId stays in the signature for
  // existing callers; the Worker derives the user from the session token.
  void args.userId;
  const res = await callWorkerAction<{ isFavorite: boolean }>("toggleFavorite", {
    packId: args.packId,
    stickerId: null,
  });
  return res.isFavorite;
}

/* ------------------------------- pack sync --------------------------------- */

export interface SyncStickerInput {
  dataBase64: string;
  mimeType: string;
  name: string;
  emoji: string;
  kind: "static" | "animated";
}
