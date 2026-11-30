-- ============================================================================
-- StickerHub — app_settings table (Phase 2, Cloudflare Worker migration)
-- Run this whole file once in the Supabase Dashboard → SQL Editor, AFTER
-- deploy/supabase-schema.sql.
--
-- Why a separate file: app_settings has NO table in supabase-schema.sql.
-- The Worker reads settings through the service-role client and falls back
-- to the defaults (maxStickersPerPack 30, maxStickerBytes 2097152,
-- maxAudioBytes 5242880) when this table is absent, so reading works
-- regardless — but adminUpdateSettings FAILS until this SQL is run.
--
-- Access model: service-role ONLY. RLS is enabled with NO policies, and no
-- grants are given to anon/authenticated, so the table is invisible to
-- direct client access. The service-role key bypasses RLS by design.
-- Idempotent: safe to re-run.
-- ============================================================================

create table if not exists public.app_settings (
  key text primary key,
  value text not null
);

alter table public.app_settings enable row level security;

-- No policies on purpose: nobody except the service role may touch it.
-- (Service role bypasses RLS; anon/authenticated get zero rows.)

-- No grants to anon/authenticated on purpose (service-role only).
-- The sequence grant is unnecessary: the table has no generated column.

insert into public.app_settings (key, value) values
  ('max_stickers_per_pack', '30'),
  ('max_sticker_bytes', '2097152'),
  ('max_audio_bytes', '5242880')
on conflict (key) do nothing;
