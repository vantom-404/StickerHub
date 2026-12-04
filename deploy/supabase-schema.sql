-- ============================================================================
-- StickerHub — complete Supabase (PostgreSQL) schema
-- Run this whole file once in the Supabase Dashboard → SQL Editor.
--
-- Creates: profiles (auto-created from Auth signups), categories,
-- sticker_packs, stickers, sticker_audio, favorites, likes, downloads,
-- reports — with foreign keys, indexes, updated-at triggers, Row Level
-- Security policies, and the Storage buckets sticker-images / sticker-packs /
-- user-avatars with their storage policies.
--
-- Access model:
--   * Published packs and their stickers are readable by everyone,
--     including anonymous (not signed-in) visitors.
--   * Only a pack's owner can create / edit / delete it and its stickers.
--   * Users manage only their own favorites, likes, downloads and reports.
--   * Storage uploads are limited to the signed-in user's own folder
--     (object keys start with "<auth user id>/"), reads are public.
-- The file is idempotent: it can be re-run safely.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles --
-- One row per Supabase Auth user. Created automatically by the trigger on
-- auth.users below; can also be inserted by the user themselves.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  username text not null unique,
  bio text not null default '',
  avatar_url text,
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Auto-create a profile row for every new Auth signup. display_name and
-- username come from the signup metadata (options.data) when provided,
-- otherwise they are derived from the email address.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base_username text;
  final_username text;
begin
  base_username := coalesce(
    nullif(new.raw_user_meta_data ->> 'username', ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'user'
  );
  final_username := base_username;
  begin
    insert into public.profiles (id, display_name, username, avatar_url)
    values (
      new.id,
      coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), base_username),
      final_username,
      new.raw_user_meta_data ->> 'avatar_url'
    );
  exception when unique_violation then
    -- Username already taken: retry with a short suffix from the user id.
    final_username := base_username || '_' || substr(new.id::text, 1, 6);
    insert into public.profiles (id, display_name, username, avatar_url)
    values (
      new.id,
      coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), base_username),
      final_username,
      new.raw_user_meta_data ->> 'avatar_url'
    )
    on conflict (id) do nothing;
  end;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill profiles for Auth users that signed up before this trigger
-- existed (safe to re-run).
insert into public.profiles (id, display_name, username)
select
  u.id,
  coalesce(nullif(u.raw_user_meta_data ->> 'display_name', ''), split_part(u.email, '@', 1)),
  coalesce(nullif(u.raw_user_meta_data ->> 'username', ''), split_part(u.email, '@', 1))
    || '_' || substr(u.id::text, 1, 6)
from auth.users u
on conflict (id) do nothing;

-- -------------------------------------------------------------- categories --

create table if not exists public.categories (
  id bigint generated always as identity primary key,
  name_ar text not null,
  name_en text not null,
  icon text not null default 'sparkles',
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------- sticker_packs --

create table if not exists public.sticker_packs (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  description text not null default '',
  category_id bigint references public.categories (id) on delete set null,
  cover_url text,          -- public URL of the cover image (Supabase Storage)
  cover_object_key text,   -- object key inside its bucket
  zip_url text,            -- public URL of the exported pack ZIP
  zip_object_key text,     -- object key inside the sticker-packs bucket
  status text not null default 'draft'
    check (status in ('draft', 'pending', 'published', 'rejected')),
  is_featured boolean not null default false,
  download_count int not null default 0,
  like_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- --------------------------------------------------------------- stickers ---

create table if not exists public.stickers (
  id bigint generated always as identity primary key,
  pack_id bigint not null references public.sticker_packs (id) on delete cascade,
  name text not null default '',
  image_url text,                              -- public URL (Supabase Storage)
  object_key text not null,                    -- object key inside the bucket
  bucket text not null default 'sticker-images',
  mime_type text not null default 'image/webp',
  kind text not null default 'static' check (kind in ('static', 'animated')),
  width int not null default 512,
  height int not null default 512,
  size_bytes int not null default 0,
  emoji text not null default '',
  sort_order int not null default 0,
  like_count int not null default 0,
  download_count int not null default 0,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------ sticker_audio --

create table if not exists public.sticker_audio (
  id bigint generated always as identity primary key,
  sticker_id bigint not null references public.stickers (id) on delete cascade,
  audio_url text,
  object_key text not null,
  bucket text not null default 'sticker-images',
  mime_type text not null,
  duration_sec real not null default 0,
  size_bytes int not null default 0,
  created_at timestamptz not null default now()
);

-- -------------------------------------------------------------- favorites ---

create table if not exists public.favorites (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (pack_id is not null or sticker_id is not null)
);

-- ------------------------------------------------------------------ likes ---

create table if not exists public.likes (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (pack_id is not null or sticker_id is not null)
);

-- ---------------------------------------------------------------- follows ---
-- v34 (Phase 4.1): one row per "A follows B". A user cannot follow
-- themselves (CHECK + Worker 400); the unique pair makes duplicate
-- follows impossible. Follows are publicly readable (like profiles);
-- a user manages only rows where they are the follower.

create table if not exists public.follows (
  id bigint generated always as identity primary key,
  follower_id uuid not null references public.profiles (id) on delete cascade,
  following_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (follower_id <> following_id)
);

-- -------------------------------------------------------------- downloads ---

create table if not exists public.downloads (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles (id) on delete set null,
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  kind text not null default 'pack_zip',
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- reports ---

create table if not exists public.reports (
  id bigint generated always as identity primary key,
  reporter_id uuid references public.profiles (id) on delete set null,
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  reason text not null,
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- indexes ---

create index if not exists idx_profiles_username on public.profiles (username);
create index if not exists idx_packs_owner on public.sticker_packs (owner_id);
create index if not exists idx_packs_status on public.sticker_packs (status);
create index if not exists idx_packs_category on public.sticker_packs (category_id);
create index if not exists idx_packs_created on public.sticker_packs (created_at desc);
create index if not exists idx_stickers_pack on public.stickers (pack_id);
create index if not exists idx_stickers_pack_order on public.stickers (pack_id, sort_order);
create index if not exists idx_audio_sticker on public.sticker_audio (sticker_id);
create index if not exists idx_favorites_user on public.favorites (user_id);
create index if not exists idx_favorites_pack on public.favorites (pack_id);
create unique index if not exists uq_favorites_user_pack
  on public.favorites (user_id, pack_id) where pack_id is not null;
create unique index if not exists uq_favorites_user_sticker
  on public.favorites (user_id, sticker_id) where sticker_id is not null;
create index if not exists idx_likes_user on public.likes (user_id);
create unique index if not exists uq_likes_user_pack
  on public.likes (user_id, pack_id) where pack_id is not null;
create unique index if not exists uq_likes_user_sticker
  on public.likes (user_id, sticker_id) where sticker_id is not null;
create unique index if not exists uq_follows_pair
  on public.follows (follower_id, following_id);
create index if not exists idx_follows_follower on public.follows (follower_id);
create index if not exists idx_follows_following on public.follows (following_id);
create index if not exists idx_downloads_pack on public.downloads (pack_id);
create index if not exists idx_downloads_created on public.downloads (created_at desc);
create index if not exists idx_reports_status on public.reports (status);

-- ------------------------------------------------------- updated_at touch ---

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_touch on public.profiles;
create trigger trg_profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_packs_touch on public.sticker_packs;
create trigger trg_packs_touch
  before update on public.sticker_packs
  for each row execute function public.touch_updated_at();

-- ============================================================ RLS policies ==

alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.sticker_packs enable row level security;
alter table public.stickers enable row level security;
alter table public.sticker_audio enable row level security;
alter table public.favorites enable row level security;
alter table public.likes enable row level security;
alter table public.follows enable row level security;
alter table public.downloads enable row level security;
alter table public.reports enable row level security;

-- profiles: readable by everyone; a user inserts/edits only their own row.
drop policy if exists "profiles are public" on public.profiles;
create policy "profiles are public" on public.profiles
  for select using (true);
drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile" on public.profiles
  for insert with check (id = auth.uid());
drop policy if exists "users update own profile" on public.profiles;
create policy "users update own profile" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- categories: public read.
drop policy if exists "categories are public" on public.categories;
create policy "categories are public" on public.categories
  for select using (true);

-- sticker_packs: published packs are public (including anonymous visitors);
-- owners also see their own drafts. Only the owner can write.
drop policy if exists "published packs are public" on public.sticker_packs;
create policy "published packs are public" on public.sticker_packs
  for select using (status = 'published' or owner_id = auth.uid());
drop policy if exists "owners insert own packs" on public.sticker_packs;
create policy "owners insert own packs" on public.sticker_packs
  for insert with check (owner_id = auth.uid());
drop policy if exists "owners update own packs" on public.sticker_packs;
create policy "owners update own packs" on public.sticker_packs
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "owners delete own packs" on public.sticker_packs;
create policy "owners delete own packs" on public.sticker_packs
  for delete using (owner_id = auth.uid());

-- stickers: visible when their pack is published or owned by the viewer;
-- only the pack owner can write.
drop policy if exists "stickers follow their pack" on public.stickers;
create policy "stickers follow their pack" on public.stickers
  for select using (exists (
    select 1 from public.sticker_packs p
    where p.id = pack_id and (p.status = 'published' or p.owner_id = auth.uid())
  ));
drop policy if exists "pack owners insert stickers" on public.stickers;
create policy "pack owners insert stickers" on public.stickers
  for insert with check (exists (
    select 1 from public.sticker_packs p
    where p.id = pack_id and p.owner_id = auth.uid()
  ));
drop policy if exists "pack owners update stickers" on public.stickers;
create policy "pack owners update stickers" on public.stickers
  for update using (exists (
    select 1 from public.sticker_packs p
    where p.id = pack_id and p.owner_id = auth.uid()
  )) with check (exists (
    select 1 from public.sticker_packs p
    where p.id = pack_id and p.owner_id = auth.uid()
  ));
drop policy if exists "pack owners delete stickers" on public.stickers;
create policy "pack owners delete stickers" on public.stickers
  for delete using (exists (
    select 1 from public.sticker_packs p
    where p.id = pack_id and p.owner_id = auth.uid()
  ));

-- sticker_audio: same rule as stickers, through the sticker's pack.
drop policy if exists "audio follows its sticker" on public.sticker_audio;
create policy "audio follows its sticker" on public.sticker_audio
  for select using (exists (
    select 1 from public.stickers s
    join public.sticker_packs p on p.id = s.pack_id
    where s.id = sticker_id and (p.status = 'published' or p.owner_id = auth.uid())
  ));
drop policy if exists "pack owners manage audio" on public.sticker_audio;
create policy "pack owners manage audio" on public.sticker_audio
  for all using (exists (
    select 1 from public.stickers s
    join public.sticker_packs p on p.id = s.pack_id
    where s.id = sticker_id and p.owner_id = auth.uid()
  )) with check (exists (
    select 1 from public.stickers s
    join public.sticker_packs p on p.id = s.pack_id
    where s.id = sticker_id and p.owner_id = auth.uid()
  ));

-- favorites / likes: each user manages only their own rows.
drop policy if exists "users manage own favorites" on public.favorites;
create policy "users manage own favorites" on public.favorites
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "users manage own likes" on public.likes;
create policy "users manage own likes" on public.likes
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- follows: publicly readable (like profiles); each user manages only
-- rows where they are the follower.
drop policy if exists "follows are public" on public.follows;
create policy "follows are public" on public.follows
  for select using (true);
drop policy if exists "users manage own follows" on public.follows;
create policy "users manage own follows" on public.follows
  for all using (follower_id = auth.uid()) with check (follower_id = auth.uid());

-- downloads: anyone may record a download (anonymous rows have user_id null);
-- a signed-in user sees only their own download rows.
drop policy if exists "anyone records downloads" on public.downloads;
create policy "anyone records downloads" on public.downloads
  for insert with check (user_id is null or user_id = auth.uid());
drop policy if exists "users read own downloads" on public.downloads;
create policy "users read own downloads" on public.downloads
  for select using (user_id = auth.uid());

-- reports: signed-in users file reports as themselves and read their own.
drop policy if exists "users create own reports" on public.reports;
create policy "users create own reports" on public.reports
  for insert with check (reporter_id = auth.uid());
drop policy if exists "users read own reports" on public.reports;
create policy "users read own reports" on public.reports
  for select using (reporter_id = auth.uid());

-- ======================================================== storage buckets ==

-- v30 (Phase 3.3, H-10 residual): bound each bucket at the largest
-- Worker-enforced cap that targets it, so a direct-Storage upload can
-- never exceed what the Worker itself would accept. sticker-images
-- carries audio too (attachAudio, max 5 MB) — NOT 2 MB: a 2 MB limit
-- here would reject the Worker's own legitimate audio uploads
-- (worker/src/actions.ts attachAudio, settings.maxAudioBytes 5242880).
-- user-avatars: only avatars, Worker cap 2 MB. sticker-packs: only
-- ZIPs, Worker cap 10 MB. NOTE: `on conflict do nothing` means this
-- only applies to fresh installs — existing projects need the UPDATE in
-- deploy/supabase-storage-limits-v30.sql (dashboard step).
insert into storage.buckets (id, name, public, file_size_limit)
values
  ('sticker-images', 'sticker-images', true, 5242880),
  ('sticker-packs', 'sticker-packs', true, 10485760),
  ('user-avatars', 'user-avatars', true, 2097152)
on conflict (id) do nothing;

-- Public read for the three StickerHub buckets.
drop policy if exists "stickerhub buckets are public" on storage.objects;
create policy "stickerhub buckets are public" on storage.objects
  for select using (bucket_id in ('sticker-images', 'sticker-packs', 'user-avatars'));

-- Signed-in users upload only into their own folder: "<uid>/...".
drop policy if exists "users upload to own folder" on storage.objects;
create policy "users upload to own folder" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('sticker-images', 'sticker-packs', 'user-avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists "users update own files" on storage.objects;
create policy "users update own files" on storage.objects
  for update to authenticated
  using (
    bucket_id in ('sticker-images', 'sticker-packs', 'user-avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id in ('sticker-images', 'sticker-packs', 'user-avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists "users delete own files" on storage.objects;
create policy "users delete own files" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('sticker-images', 'sticker-packs', 'user-avatars')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ------------------------------------------------------------ seed data -----

insert into public.categories (name_ar, name_en, icon, sort_order) values
  ('حب ورومانسية', 'Love & Romance', 'heart', 1),
  ('ضحك وكوميديا', 'Funny & Comedy', 'laugh', 2),
  ('تعبيرات وردود', 'Reactions', 'message-circle', 3),
  ('أنمي', 'Anime', 'sparkles', 4),
  ('شخصيات كرتونية', 'Cartoon Characters', 'smile', 5),
  ('إسلاميات', 'Islamic', 'moon-star', 6),
  ('أعياد ومناسبات', 'Holidays & Events', 'party-popper', 7),
  ('حيوانات', 'Animals', 'cat', 8),
  ('ألعاب', 'Gaming', 'gamepad-2', 9),
  ('ملصقات صوتية', 'Audio Stickers', 'volume-2', 10)
on conflict do nothing;

-- ------------------------------------------- table privileges (RLS) -------
-- RLS policies alone are not enough: the anon/authenticated roles also need
-- table privileges, otherwise every API call fails with 42501 permission
-- denied before RLS is even evaluated. The grants below match the policies
-- exactly (least privilege — RLS still enforces row-level access).

grant usage, select on all sequences in schema public to anon, authenticated;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated;

grant select on public.categories to anon, authenticated;

grant select on public.profiles to anon, authenticated;
-- IMPORTANT: profile writes are column-scoped. A table-level UPDATE grant
-- would let any authenticated user change role='member' to role='admin'.
-- Profile rows are created by the SECURITY DEFINER signup trigger; users
-- may only edit their public profile fields.
revoke insert, update on public.profiles from authenticated;
grant update (display_name, username, bio, avatar_url)
  on public.profiles to authenticated;

grant select on public.sticker_packs to anon;
grant select, insert, update, delete on public.sticker_packs to authenticated;

grant select on public.stickers to anon;
grant select, insert, update, delete on public.stickers to authenticated;

grant select on public.sticker_audio to anon;
grant select, insert, update, delete on public.sticker_audio to authenticated;

grant select, insert, update, delete on public.favorites to authenticated;
grant select, insert, update, delete on public.likes to authenticated;

grant select on public.follows to anon, authenticated;
grant select, insert, delete on public.follows to authenticated;

grant insert on public.downloads to anon;
grant select, insert on public.downloads to authenticated;

grant select, insert on public.reports to authenticated;
