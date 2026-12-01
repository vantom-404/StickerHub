// Auth helpers for action handlers.
//
// Identity comes ONLY from Supabase Auth: the client sends its session
// access token as `Authorization: Bearer <token>` (see client/src/api.ts)
// and the Worker verifies it per request with auth.getUser(token).
// There is no auto-admin bootstrap any more: profiles are created by the
// Postgres trigger on auth.users with role='member'; the first admin must
// be seeded manually in the Supabase dashboard (see deploy/README note in
// the Phase 2 report). Never trust a client-sent role.

import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError, forbidden, unauthorized, type AuthUser, type ProfileRow } from "./types";

/** Per-request auth state, built once in index.ts and passed to handlers. */
export interface RequestAuth {
  token: string | null;
  user: AuthUser | null;
}

export function getBearerToken(request: Request): string | null {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m?.[1]?.trim() || null;
}

export function requireUserId(auth: RequestAuth): string {
  if (!auth.user) throw unauthorized();
  assertNotBanned(auth.user);
  return auth.user.id;
}

/** A banned user (ban not yet expired) gets 403 on authenticated actions.
 *  Reads stay public — a banned user can still browse, just not act. */
export function assertNotBanned(user: AuthUser): void {
  const until = user.banned_until;
  if (until && new Date(until).getTime() > Date.now()) {
    throw new ApiError(403, "تم حظر حسابك — تواصل مع الإدارة");
  }
}

/** Read one profile row (public select policy). Returns null when missing. */
export async function fetchProfile(
  client: SupabaseClient,
  userId: string,
): Promise<ProfileRow | null> {
  const { data, error } = await client
    .from("profiles")
    .select("id, display_name, username, bio, avatar_url, role, created_at, updated_at")
    .eq("id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return data as unknown as ProfileRow;
}

/** The caller's profile, or a best-effort in-memory fallback derived from
 *  the Auth user when the trigger-created row is not (yet) visible. */
export async function getOwnProfile(
  anon: SupabaseClient,
  service: SupabaseClient,
  auth: RequestAuth,
): Promise<ProfileRow | null> {
  if (!auth.user) return null;
  const existing = await fetchProfile(anon, auth.user.id);
  if (existing) return existing;
  // Best-effort backfill (the PG trigger normally creates this row on
  // signup; this only covers trigger lag / pre-trigger accounts).
  const meta = auth.user.user_metadata ?? {};
  const base =
    (typeof meta["username"] === "string" && meta["username"]) ||
    (typeof meta["display_name"] === "string" && meta["display_name"]) ||
    (auth.user.email ?? "").split("@")[0] ||
    "user";
  const displayName =
    (typeof meta["display_name"] === "string" && meta["display_name"]) || base;
  await service
    .from("profiles")
    .upsert(
      {
        id: auth.user.id,
        display_name: displayName,
        username: `${base}_${auth.user.id.slice(0, 6)}`,
        bio: "",
        avatar_url:
          typeof meta["avatar_url"] === "string" ? (meta["avatar_url"] as string) : null,
        role: "member",
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
  return (await fetchProfile(service, auth.user.id)) ?? {
    id: auth.user.id,
    display_name: displayName,
    username: base,
    bio: "",
    avatar_url: null,
    role: "member",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

/** Message shown when an admin action runs while the service-role key is
 *  missing/invalid: the dashboard must fail loudly, never render a fake-empty
 *  shell or claim a silent success. */
export const SERVICE_UNAVAILABLE_MESSAGE = "خدمة الإدارة غير مفعّلة — مفتاح الخدمة غير مضبوط";

/** Probe whether the service client works (one cheap categories read).
 *  Throws a 503 when the service-role key is dead. */
export async function assertServiceAvailable(service: SupabaseClient): Promise<void> {
  const { error } = await service.from("categories").select("id").limit(1);
  if (error) throw new ApiError(503, SERVICE_UNAVAILABLE_MESSAGE);
}

/** Require an admin: verified user whose profiles.role is 'admin'.
 *  The role is read server-side (service client); never trust the client. */
export async function requireAdmin(
  anon: SupabaseClient,
  service: SupabaseClient,
  auth: RequestAuth,
  adminOnlyMessage = "للإدارة فقط",
): Promise<ProfileRow> {
  const userId = requireUserId(auth);
  const profile = await fetchProfile(service, userId);
  if (profile) {
    if (profile.role !== "admin") throw new ApiError(403, adminOnlyMessage);
    return profile;
  }
  // Service read failed (key missing/invalid, or the row does not exist yet).
  // Fall back to the anon client once (profiles are publicly readable) to
  // tell "not admin" (403) from "service unavailable" (503): a genuine admin
  // with a dead service client gets the honest 503 instead of a fake-empty
  // dashboard or a silent success downstream.
  const viaAnon = await fetchProfile(anon, userId);
  if (viaAnon?.role === "admin") throw new ApiError(503, SERVICE_UNAVAILABLE_MESSAGE);
  throw new ApiError(403, adminOnlyMessage);
}

/** Owner-or-admin check for a pack. Returns "owner" | "admin", or throws. */
export async function requirePackAccess(
  service: SupabaseClient,
  auth: RequestAuth,
  ownerId: string,
  notOwnerMessage: string,
): Promise<"owner" | "admin"> {
  const userId = requireUserId(auth);
  if (ownerId === userId) return "owner";
  const profile = await fetchProfile(service, userId);
  if (profile?.role === "admin") return "admin";
  throw forbidden(notOwnerMessage);
}
