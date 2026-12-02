-- StickerHub security hotfix: prevent authenticated users from promoting themselves.
-- Run this migration in Supabase SQL Editor on existing deployments.
-- The signup trigger creates profiles; server-side Worker updates are unaffected.
begin;

revoke insert, update on table public.profiles from authenticated;
grant select on table public.profiles to anon, authenticated;
grant update (display_name, username, bio, avatar_url)
  on table public.profiles to authenticated;

commit;
