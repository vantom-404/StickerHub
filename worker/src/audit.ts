// Security-event audit log (v18).
//
// Every event is console.error'd as ONE structured JSON line
// {type, userId, ip, at, ...details} — Workers logs are the durable trail.
// Best-effort, it is ALSO inserted into a `security_events` table via the
// service client. That table only exists once the SQL migration for it is
// applied; until then the insert fails (table missing) and the error is
// swallowed here, so audit logging can NEVER fail a request. The table DDL
// is a separate (manual) step, not part of this Worker change.

import type { SupabaseClient } from "@supabase/supabase-js";

export interface AuditContext {
  /** Service client for the best-effort table insert. Optional: callers
   *  without a service client (e.g. the link-import handlers) still get
   *  the console line, just no table row. */
  service?: SupabaseClient;
  userId?: string | null;
  ip?: string | null;
}

export async function logSecurityEvent(
  ctx: AuditContext,
  type: string,
  details?: Record<string, unknown>,
): Promise<void> {
  const entry = {
    type,
    userId: ctx.userId ?? null,
    ip: ctx.ip ?? null,
    at: new Date().toISOString(),
    ...(details ?? {}),
  };
  console.error(`[security] ${JSON.stringify(entry)}`);
  if (!ctx.service) return;
  try {
    const { error } = await ctx.service.from("security_events").insert({
      event_type: type,
      user_id: ctx.userId ?? null,
      ip: ctx.ip ?? null,
      details: details ?? {},
    });
    // The table may not exist yet (migration not applied) — ignore.
    void error;
  } catch {
    // Never let audit logging fail the request.
  }
}
