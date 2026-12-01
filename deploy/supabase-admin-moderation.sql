-- StickerHub admin moderation (v13) — run ONCE in the Supabase SQL Editor.
--
-- Adds the ban mirror columns on public.profiles. The ban itself lives in
-- Supabase Auth (banned_until, set via the Auth Admin API) and works without
-- this migration; these columns only mirror the state + reason onto the
-- profile row so the admin dashboard can show the reason. The Worker code
-- reads them defensively (select "*") and ignores mirror-update errors, so
-- running this late is safe — nothing breaks before or after.
--
-- Safe to re-run (IF NOT EXISTS).

alter table public.profiles
  add column if not exists banned boolean not null default false;

alter table public.profiles
  add column if not exists ban_reason text;

-- Backfill: none needed — existing rows default to banned = false.
