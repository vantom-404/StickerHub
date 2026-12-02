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
import { logSecurityEvent } from "./audit";

/** Per-request auth state, built once in index.ts and passed to handlers. */
export interface RequestAuth {
  token: string | null;
  user: AuthUser | null;
  /** Client IP from the CF-Connecting-IP header (for audit logging). */
  ip?: string | null;
}

/** Thrown when a signed-in user has not confirmed their email yet. */
export const EMAIL_UNVERIFIED_MESSAGE = "أكّد بريدك الإلكتروني أولاً";

/** Set once the "email_confirmed_at absent" warning has been logged, so a
 *  GoTrue response shape we do not recognise warns once per isolate
 *  instead of on every authenticated request. */
let warnedEmailConfirmedAbsent = false;

export function getBearerToken(request: Request): string | null {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m?.[1]?.trim() || null;
}

export function requireUserId(auth: RequestAuth): string {
  if (!auth.user) throw unauthorized();
  assertNotBanned(auth.user);
  // Email-verification enforcement (v18): a signed-in user whose email is
  // NOT confirmed may not act. The check keys on the PRESENCE of
  // email_confirmed_at in the GoTrue response (see verifyToken): when the
  // field is present and null/empty the user is unconfirmed -> 403; when
  // the field is ABSENT entirely the shape is unknown, so the request is
  // allowed and a warning is logged once rather than locking users out on
  // an unverified assumption.
  // M-13 (v22 review): FAIL-CLOSED was considered and rejected — the
  // GoTrue User type declares `email_confirmed_at?: string` (OPTIONAL),
  // so absence is a legitimate shape (anonymous/phone users have no
  // email confirmation at all), and the field's presence cannot be
  // relied on from the type alone. The fail-open + loud-warning stands
  // as the documented remaining risk; the real gate is Supabase Auth
  // itself, which refuses sign-in before confirmation when
  // autoconfirm is off (verified live in the v18 round-2 check).
  if ("email_confirmed_at" in auth.user) {
    if (!auth.user.email_confirmed_at) throw new ApiError(403, EMAIL_UNVERIFIED_MESSAGE);
  } else if (!warnedEmailConfirmedAbsent) {
    warnedEmailConfirmedAbsent = true;
    console.warn(
      "[stickerhub] email_confirmed_at absent from the Auth response; email-verification enforcement skipped (unknown shape) — first affected user:",
      auth.user.id,
    );
  }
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
  // Banned users must not trigger profile writes: check BEFORE the
  // service-client upsert below (a banned user whose row is missing must
  // not get a fresh row written for them).
  assertNotBanned(auth.user);
  // Best-effort backfill (the PG trigger normally creates this row on
  // signup; this only covers trigger lag / pre-trigger accounts).
  // M-14: mirror the v18 S6 trigger (handle_new_user) exactly — the
  // username default is meta.username or 'user_' + id[0:8], NEVER the
  // email local-part (that was the S6 leak: a partial email disclosure
  // via the public profiles). The '_<id[0:6]>' suffix matches the S6
  // backfill statement, which always appends it.
  const meta = auth.user.user_metadata ?? {};
  const base =
    (typeof meta["username"] === "string" && meta["username"]) ||
    `user_${auth.user.id.slice(0, 8)}`;
  const displayName =
    (typeof meta["display_name"] === "string" && meta["display_name"]) || base;
  const username = `${base}_${auth.user.id.slice(0, 6)}`;
  await service
    .from("profiles")
    .upsert(
      {
        id: auth.user.id,
        display_name: displayName,
        username,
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
    username,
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
    if (profile.role !== "admin") {
      await logSecurityEvent(
        { service, userId, ip: auth.ip ?? null },
        "admin_authz_denied",
        { role: profile.role },
      );
      throw new ApiError(403, adminOnlyMessage);
    }
    return profile;
  }
  // Service read failed (key missing/invalid, or the row does not exist yet).
  // Fall back to the anon client once (profiles are publicly readable) to
  // tell "not admin" (403) from "service unavailable" (503): a genuine admin
  // with a dead service client gets the honest 503 instead of a fake-empty
  // dashboard or a silent success downstream.
  const viaAnon = await fetchProfile(anon, userId);
  if (viaAnon?.role === "admin") throw new ApiError(503, SERVICE_UNAVAILABLE_MESSAGE);
  await logSecurityEvent(
    { service, userId, ip: auth.ip ?? null },
    "admin_authz_denied",
    { role: viaAnon?.role ?? null },
  );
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
  // A non-owner needs the admin check, which reads via the service client.
  // If that client is dead the honest answer is 503 (service unavailable),
  // not a misleading 403 — probe first so "service dead" and "not admin"
  // stay distinguishable.
  await assertServiceAvailable(service);
  const profile = await fetchProfile(service, userId);
  if (profile?.role === "admin") return "admin";
  throw forbidden(notOwnerMessage);
}
