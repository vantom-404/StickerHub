// Supabase clients for the Worker.
//
// Two clients, created per request from Worker env:
//   * anon — SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY (+ the user's JWT when
//     present, so RLS sees auth.uid()). Used for user-scoped reads/writes
//     and public reads. In production RLS is a second safety net under the
//     code-level owner/admin checks in actions.ts.
//   * service — SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY. Bypasses RLS.
//     Used ONLY for admin/trusted operations (admin dashboard/review,
//     app_settings, existence checks that must distinguish "missing" from
//     "not visible") and never exposed to the frontend.
// No session persistence: Workers have no localStorage; auth.getUser(token)
// is called explicitly with the request's token.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AuthUser, Env } from "./types";

export interface Clients {
  anon: SupabaseClient;
  service: SupabaseClient;
}

function publishableKey(env: Env): string {
  return (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
}

export function createClients(env: Env, token: string | null): Clients {
  const url = (env.SUPABASE_URL || "").trim();
  const anon = createClient(url, publishableKey(env), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  });
  // The service-role key is a secret set via `wrangler secret put`; when it
  // is missing the client is still constructed (with an inert sentinel) so
  // public/anonymous paths keep working — admin calls then fail at the
  // Supabase call with an auth error instead of crashing the Worker.
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || "").trim() || "missing-service-role-key";
  const service = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { anon, service };
}

/** Verify the request's Bearer token against Supabase Auth.
 *  Returns the auth user, or null when absent/invalid. */
export async function verifyToken(
  anon: SupabaseClient,
  token: string | null,
): Promise<AuthUser | null> {
  if (!token) return null;
  try {
    const { data, error } = await anon.auth.getUser(token);
    if (error || !data.user) return null;
    const u = data.user;
    return {
      id: u.id,
      email: u.email ?? undefined,
      user_metadata: (u.user_metadata ?? {}) as Record<string, unknown>,
      banned_until: (u as { banned_until?: string | null }).banned_until ?? null,
    };
  } catch {
    return null;
  }
}

/** Throw a PostgREST/Supabase error as a plain Error with its message. */
export function throwIfError(error: { message: string } | null, fallback: string): void {
  if (error) throw new Error(error.message || fallback);
}

/** True when the error means "table does not exist" (e.g. app_settings was
 *  never created because deploy/supabase-app-settings.sql was not run). */
export function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = `${error.code ?? ""} ${error.message ?? ""}`;
  return msg.includes("42P01") || msg.includes("PGRST205") || /relation .* does not exist/i.test(msg);
}
