// Privileged host functions for StickerHub.
//
// Reading environment variables is a host-only capability, so it lives here
// behind a declared contract instead of in action code. The only values
// exposed are the PUBLIC Supabase connection settings (project URL and
// publishable key) — both are designed to ship to browsers; no secret or
// service-role key is ever read or returned.

import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";

export const PrivilegedContracts = definePrivilegedContracts({
  getSupabaseEnvConfig: {
    description:
      "Reads the public Supabase connection settings (VITE_SUPABASE_URL / SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_ANON_KEY) from the host environment. Returns nulls when unconfigured.",
    request: z.object({}),
    response: z.object({
      supabaseUrl: z.string().nullable(),
      supabasePublishableKey: z.string().nullable(),
    }),
  },
});

export const PrivilegedHandlers = definePrivilegedHandlers(PrivilegedContracts, {
  async getSupabaseEnvConfig() {
    const url = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? null;
    const key =
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? process.env.VITE_SUPABASE_ANON_KEY ?? null;
    return { supabaseUrl: url || null, supabasePublishableKey: key || null };
  },
});
