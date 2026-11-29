-- StickerHub — Supabase (PostgreSQL) schema for the free-hosting deployment.
-- Run in the Supabase SQL editor. Mirrors the app's data model with RLS.

create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  username text not null unique,
  bio text not null default '',
  avatar_url text,
  role text not null default 'member' check (role in ('admin','member')),
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id bigint generated always as identity primary key,
  name_ar text not null,
  name_en text not null,
  icon text not null default 'sparkles',
  sort_order int not null default 0
);

create table if not exists public.sticker_packs (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.users (id) on delete cascade,
  name text not null,
  description text not null default '',
  category_id bigint references public.categories (id),
  cover_key text,               -- R2 object key
  status text not null default 'draft'
    check (status in ('draft','pending','published','rejected')),
  is_featured boolean not null default false,
  download_count int not null default 0,
  like_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.stickers (
  id bigint generated always as identity primary key,
  pack_id bigint not null references public.sticker_packs (id) on delete cascade,
  name text not null default '',
  object_key text not null,     -- R2 object key (WebP 512x512)
  mime_type text not null,
  kind text not null default 'static' check (kind in ('static','animated')),
  width int not null default 512,
  height int not null default 512,
  size_bytes int not null default 0,
  emoji text not null default '',
  sort_order int not null default 0,
  like_count int not null default 0,
  download_count int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.sticker_audio (
  id bigint generated always as identity primary key,
  sticker_id bigint not null references public.stickers (id) on delete cascade,
  object_key text not null,     -- R2 object key (mp3/ogg/webm)
  mime_type text not null,
  duration_sec real not null default 0,
  size_bytes int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.favorites (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.users (id) on delete cascade,
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.likes (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.users (id) on delete cascade,
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.downloads (
  id bigint generated always as identity primary key,
  user_id uuid references public.users (id),
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  kind text not null default 'pack_zip',
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id bigint generated always as identity primary key,
  reporter_id uuid references public.users (id),
  pack_id bigint references public.sticker_packs (id) on delete cascade,
  sticker_id bigint references public.stickers (id) on delete cascade,
  reason text not null,
  status text not null default 'open' check (status in ('open','resolved','dismissed')),
  created_at timestamptz not null default now()
);

create index if not exists idx_packs_status on public.sticker_packs (status);
create index if not exists idx_stickers_pack on public.stickers (pack_id);
create index if not exists idx_audio_sticker on public.sticker_audio (sticker_id);

-- Row Level Security
alter table public.users enable row level security;
alter table public.sticker_packs enable row level security;
alter table public.stickers enable row level security;
alter table public.sticker_audio enable row level security;
alter table public.favorites enable row level security;
alter table public.likes enable row level security;
alter table public.downloads enable row level security;
alter table public.reports enable row level security;
alter table public.categories enable row level security;

create policy "packs are public when published" on public.sticker_packs
  for select using (status = 'published' or owner_id = auth.uid());
create policy "owners manage their packs" on public.sticker_packs
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "stickers follow their pack" on public.stickers
  for select using (exists (select 1 from public.sticker_packs p
    where p.id = pack_id and (p.status = 'published' or p.owner_id = auth.uid())));
create policy "owners manage their stickers" on public.stickers
  for all using (exists (select 1 from public.sticker_packs p
    where p.id = pack_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.sticker_packs p
    where p.id = pack_id and p.owner_id = auth.uid()));
create policy "users manage own favorites" on public.favorites
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "users manage own likes" on public.likes
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "users create own reports" on public.reports
  for insert with check (reporter_id = auth.uid());
create policy "categories are public" on public.categories for select using (true);
create policy "profiles are public" on public.users for select using (true);
create policy "users edit own profile" on public.users
  for update using (id = auth.uid()) with check (id = auth.uid());

insert into public.categories (name_ar, name_en, icon, sort_order) values
  ('حب ورومانسية','Love & Romance','heart',1),
  ('ضحك وكوميديا','Funny & Comedy','laugh',2),
  ('تعبيرات وردود','Reactions','message-circle',3),
  ('أنمي','Anime','sparkles',4),
  ('شخصيات كرتونية','Cartoon Characters','smile',5),
  ('إسلاميات','Islamic','moon-star',6),
  ('أعياد ومناسبات','Holidays & Events','party-popper',7),
  ('حيوانات','Animals','cat',8),
  ('ألعاب','Gaming','gamepad-2',9),
  ('ملصقات صوتية','Audio Stickers','volume-2',10)
on conflict do nothing;
