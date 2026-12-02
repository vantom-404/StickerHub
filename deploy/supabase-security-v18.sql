-- ============================================================================
-- StickerHub — security hardening migration v18
-- Run ONCE in the Supabase Dashboard → SQL Editor, project
-- gaecvgfuiacnzdoxthgw. Paste the whole file and Run. It is IDEMPOTENT:
-- every statement is safe to re-run (DROP ... IF EXISTS / CREATE OR
-- REPLACE / IF NOT EXISTS / ON CONFLICT DO NOTHING). If any statement
-- errors, fix the cause and re-run the file — already-applied sections
-- are skipped cleanly by their own guards.
--
-- What this fixes (audit findings, 2026-12-02):
--   S1 CRITICAL — any authenticated user could UPDATE their own profiles
--      row to role='admin' via direct REST (the "users update own
--      profile" policy restricts the ROW, not the COLUMNS) and the Worker
--      trusts profiles.role as the sole admin signal = full admin
--      takeover. Fixed with a BEFORE UPDATE trigger that rejects any
--      change to role / banned / ban_reason unless the caller is
--      service_role.
--   S2 CRITICAL (same flaw, INSERT side) — a user could INSERT their own
--      profile row with role='admin'. Fixed by tightening the INSERT
--      policy's WITH CHECK.
--   S3 HIGH — members could self-publish any pack via direct REST
--      (status='published'), bypassing the admin review queue. Fixed by
--      a draft/pending-only INSERT/UPDATE policy. Prerequisite met in
--      v18: the members-gallery instant publish now writes through the
--      Worker SERVICE client, the client direct path creates "pending",
--      and Worker updatePack only lets owners set draft/pending — so
--      every legitimate 'published' write bypasses RLS legitimately.
--   S4 HIGH — profiles (incl. role, banned, ban_reason) enumerable by
--      anon. Column-level REVOKE removes banned/ban_reason from the
--      anon/authenticated roles; role stays readable (separate decision).
--   S5 MEDIUM — storage object listing is public; object names leak user
--      UUIDs / pack ids / timestamps. The public SELECT policy on
--      storage.objects is dropped; direct public-URL downloads are
--      unaffected (public buckets bypass RLS for direct GETs).
--   S6 MEDIUM — new usernames defaulted to the email local-part
--      (handle_new_user), a partial email disclosure when combined with
--      public profiles. Default is now 'user_' + id prefix.
--   S7 INFO — no audit-log table existed. Creates security_events
--      (service-role only, like app_settings) for future use.
--   S8 FORWARD DEFENSE — seeds app_metadata.is_admin=true for the
--      verified owner admin. v18 still trusts profiles.role; a later
--      version may switch the admin check to app_metadata.
--   S9 OMITTED (see commented section) — revoking anon INSERT on
--      downloads would BREAK anonymous download recording, which the
--      client AND the Worker both do through the anon client.
--
-- What this does NOT change:
--   * app_settings (RLS, no policies, service-role only) — untouched.
--   * The sticker_audio FOR ALL policy (LOW, no action needed).
--   * Any service_role grant (service_role bypasses RLS by design; the
--     trigger in S1 is the one control that also binds service_role
--     callers, and it explicitly exempts service_role).
--   * No data is deleted and no existing username is changed.
--
-- OPERATIONAL NOTE (S1): the guard exempts ONLY service_role. A role
-- change made by hand in the SQL Editor runs as postgres with no JWT, so
-- auth.role() is not 'service_role' and the trigger will BLOCK it too.
-- That is intentional: change roles only through the Worker admin action
-- (adminSetUserRole, service client). If a role must ever be changed by
-- hand in SQL, disable the trigger first and re-enable it immediately:
--   ALTER TABLE public.profiles DISABLE TRIGGER
--     trg_profiles_guard_privileged_columns;
--   -- ... the UPDATE ...
--   ALTER TABLE public.profiles ENABLE TRIGGER
--     trg_profiles_guard_privileged_columns;
-- ============================================================================

-- ============================================================== S1: guard ==
-- BEFORE UPDATE trigger on profiles: rejects any change to the privileged
-- columns role / banned / ban_reason unless the caller is service_role.
--
-- Why a trigger and not just a policy: RLS policies on profiles restrict
-- WHICH row a user may update, but a policy cannot forbid updating
-- specific columns of an allowed row (a WITH CHECK on the new row would
-- still let a user write role='admin' if the check only re-states
-- id = auth.uid()). The trigger inspects OLD vs NEW and raises.
--
-- Why service_role is exempt: the Worker admin action (adminSetUserRole)
-- and the ban mirror (mirrorBanState) both update these columns through
-- the SERVICE client. service_role bypasses RLS but NOT triggers, so
-- without this exemption admin role changes would break. auth.role()
-- reads the JWT role claim, which SECURITY DEFINER does not change, so
-- the check sees the real caller even inside this definer function.
--
-- The two ADD COLUMN lines duplicate deploy/supabase-admin-moderation.sql
-- (v13, already live) so this file is self-sufficient if it is ever run
-- on a database where the v13 migration was missed; they are no-ops when
-- the columns already exist. They MUST run before the function is
-- created, because the function references NEW.banned / NEW.ban_reason.
alter table public.profiles
  add column if not exists banned boolean not null default false;
alter table public.profiles
  add column if not exists ban_reason text;

create or replace function public.guard_profile_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() = 'service_role' then
    return new;
  end if;
  if new.role is distinct from old.role
     or new.banned is distinct from old.banned
     or new.ban_reason is distinct from old.ban_reason then
    raise exception 'role/banned changes require admin';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_guard_privileged_columns on public.profiles;
create trigger trg_profiles_guard_privileged_columns
  before update on public.profiles
  for each row execute function public.guard_profile_privileged_columns();

-- Verification (run after applying; all are read-only except the last two,
-- which are wrapped in a transaction that is rolled back):
--   SELECT tgname FROM pg_trigger
--     WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal;
--   -- expect: trg_profiles_guard_privileged_columns (plus trg_profiles_touch)
--   SELECT routine_name FROM information_schema.routines
--     WHERE routine_schema = 'public'
--       AND routine_name = 'guard_profile_privileged_columns';
--   -- Guard behaviour check (safe: everything is rolled back):
--   BEGIN;
--   UPDATE public.profiles SET bio = 'v18 guard test' WHERE id = (
--     SELECT id FROM public.profiles LIMIT 1);
--   -- expect: 1 row updated (non-privileged column is allowed)
--   ROLLBACK;
--   BEGIN;
--   UPDATE public.profiles SET role = 'admin' WHERE id = (
--     SELECT id FROM public.profiles WHERE role = 'member' LIMIT 1);
--   -- expect: ERROR "role/banned changes require admin" (nothing changes)
--   ROLLBACK;
--   NOTE: run the two BEGIN blocks in the SQL Editor as written; the second
--   block errors on purpose. If the SQL Editor stops the script at the
--   error, re-run the ROLLBACK alone to leave no open transaction.

-- ================================================== S2: profiles INSERT ====
-- Tighten the INSERT policy: a user may only insert their OWN row, as a
-- plain member, never banned, never with a ban reason. This closes the
-- INSERT side of the same privilege-escalation hole S1 closes for UPDATE
-- (previously WITH CHECK (id = auth.uid()) let a user insert
-- role='admin').
-- The trigger-created rows are unaffected: handle_new_user runs SECURITY
-- DEFINER, so its inserts bypass RLS entirely. The Worker's
-- getOwnProfile backfill upsert uses the service client, also unaffected.
drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile" on public.profiles
  for insert with check (
    id = auth.uid()
    and role = 'member'
    and (banned is null or banned = false)
    and ban_reason is null
  );

-- Verification:
--   SELECT policyname, cmd, with_check FROM pg_policies
--     WHERE schemaname = 'public' AND tablename = 'profiles'
--     ORDER BY policyname;
--   -- expect: "users insert own profile" with_check contains
--   --   role = 'member' AND (banned IS NULL OR banned = false)
--   --   AND ban_reason IS NULL

-- ================================================== S3: pack status ========
-- LIVE in v18 — prerequisite met (2026-12-02, coordinator): the members-
-- gallery instant publish now writes through the Worker SERVICE client
-- (addGallerySticker: pack insert/update + sticker insert via
-- ctx.service; the caller is authenticated + ban-checked), the client
-- direct path creates packs as "pending" (createCloudPack /
-- syncPackToCloud) and its toggle only submits for review, and Worker
-- updatePack only lets owners set draft/pending. So every legitimate
-- 'published' write bypasses RLS through the service client
-- (addGallerySticker, adminReviewPack), while any direct-REST attempt
-- to publish is rejected by this policy.
--
-- Reasoning note (verify live at application time): in a policy WITH
-- CHECK, an unqualified reference to the table (sticker_packs) denotes
-- the NEW (proposed) row, while the subquery `SELECT p.status FROM
-- public.sticker_packs p WHERE p.id = sticker_packs.id` reads the
-- CURRENT (old) row by id — so the UPDATE check allows draft/pending,
-- or any update that leaves status exactly as it was. Live test after
-- applying: member creates pack as draft (OK), member updates only the
-- name of a published pack (OK, status unchanged), member flips a draft
-- to published via REST (must be REJECTED), admin publishes via
-- adminReviewPack (OK, service client bypasses RLS), gallery sticker
-- add still publishes instantly (OK, service client).
drop policy if exists "owners insert own packs" on public.sticker_packs;
create policy "owners insert own packs" on public.sticker_packs
  for insert with check (owner_id = auth.uid() and status in ('draft', 'pending'));
drop policy if exists "owners update own packs" on public.sticker_packs;
create policy "owners update own packs" on public.sticker_packs
  for update using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and (
      status in ('draft', 'pending')
      or status = (select p.status from public.sticker_packs p where p.id = sticker_packs.id)
    )
  );
-- Verification after applying:
--   select policyname, cmd, with_check from pg_policies
--     where schemaname = 'public' and tablename = 'sticker_packs'
--     order by policyname;

-- ============================================ S4: hide ban columns =========
-- Column-level REVOKE: anon and authenticated may no longer SELECT the
-- banned / ban_reason columns of profiles at all (a 42501 before RLS is
-- even evaluated). The "profiles are public" SELECT policy still exposes
-- the row's other columns; role stays readable (separate decision, the
-- audit only asked to hide the ban columns here).
--
-- SAFE because grep (2026-12-02) confirms NO anon/authenticated code
-- reads these columns:
--   * Browser client fetchCloudProfile (client/src/supabase.ts ~213)
--     selects exactly: id, display_name, username, bio, avatar_url, role.
--   * Worker fetchProfile (worker/src/auth.ts ~47), called with the ANON
--     client first in getOwnProfile, selects exactly: id, display_name,
--     username, bio, avatar_url, role, created_at, updated_at.
--   * The `banned` / `ban_reason` values the admin dashboard shows come
--     from the WORKER admin action (adminGetUsers), which reads profiles
--     with select("*") via ctx.SERVICE (actions.ts ~1153) and updates the
--     mirror via the SERVICE client (mirrorBanState, ~1466) — the
--     service_role keeps its own grant; this REVOKE names only
--     anon/authenticated and does not touch it.
--   * The `banned` fields in client/src/api.ts / pages-user.tsx are
--     populated from the Worker admin response, not from a direct
--     profiles read.
-- NOTE: after this REVOKE, any anon/authenticated `select("*")` on
-- profiles would fail with 42501 — none exists in the codebase, but if
-- a future client query does select("*"), it must list columns
-- explicitly instead.
revoke select (banned, ban_reason) on public.profiles from anon, authenticated;

-- Verification (as the postgres superuser in the SQL Editor this still
-- shows the columns — the revoke binds anon/authenticated, not postgres):
--   SELECT grantee, privilege_type, is_grantable
--     FROM information_schema.column_privileges
--     WHERE table_schema = 'public' AND table_name = 'profiles'
--       AND column_name IN ('banned', 'ban_reason')
--     ORDER BY grantee, column_name;
--   -- expect: NO rows for grantee anon / authenticated on these columns
--   -- (service_role / postgres keep theirs).
--   -- Live check afterwards: as a signed-in user, fetch any profile via
--   -- the REST API asking for banned — expect 42501 / column error;
--   -- the normal profile fetch (id, display_name, username, bio,
--   -- avatar_url, role) must still work, and the admin dashboard's user
--   -- list must still show ban state.

-- ========================================= S5: block storage listing =======
-- Drop the public SELECT policy on storage.objects. For PUBLIC buckets,
-- direct downloads via the public URL do NOT check RLS, so existing
-- image / ZIP / avatar URLs keep working — but the storage LIST endpoint
-- DOES check the SELECT policy, so dropping it stops anyone (anon or
-- signed-in) from enumerating object keys, which today leak user UUIDs,
-- pack ids and timestamps.
--
-- SAFE because grep (2026-12-02) confirms every read in the codebase
-- uses public URLs, never the Storage download/list API:
--   * client/src/supabase.ts:292/332/352 — all reads via
--     .getPublicUrl(...) (sticker images, pack ZIPs, avatars).
--   * No .download() and no createSignedUrl-for-download anywhere in
--     client/src or worker/src. (worker/src/index.ts:131-133 uses
--     createSignedUploadUrl — an UPLOAD url, unaffected by a SELECT
--     policy drop. Uploads use .upload(), i.e. the INSERT policy,
--     also unaffected.)
--   * The ONLY .list() call in the codebase is the admin storage meter
--     (worker/src/actions.ts:1489, sumBucketBytes), which lists via the
--     SERVICE client — service_role bypasses RLS, so the meter keeps
--     working.
-- ROLLBACK (if a direct-URL download ever breaks, re-create the policy):
--   create policy "stickerhub buckets are public" on storage.objects
--     for select using (bucket_id in ('sticker-images', 'sticker-packs',
--     'user-avatars'));
drop policy if exists "stickerhub buckets are public" on storage.objects;

-- Verification:
--   SELECT policyname FROM pg_policies
--     WHERE schemaname = 'storage' AND tablename = 'objects'
--     ORDER BY policyname;
--   -- expect: "stickerhub buckets are public" GONE; the three
--   -- insert/update/delete "users ... own ..." policies still present.
--   -- Live checks afterwards (browser / curl with the publishable key):
--   --   1. POST .../storage/v1/object/list/sticker-images {"prefix":""}
--   --      must NOT return object names (error or empty).
--   --   2. GET a known public sticker/cover URL must still return 200.
--   --   3. Admin dashboard storage meter must still show real bytes.

-- ================================== S6: username no longer = email ========
-- handle_new_user: the username default for a new signup was the email
-- local-part (split_part(email, '@', 1)) — partial email disclosure once
-- combined with public profiles. The default is now
-- 'user_' || substr(NEW.id::text, 1, 8), e.g. user_3f9a1c2e.
-- This is the CURRENT function body from deploy/supabase-schema.sql
-- (lines ~38-72) copied verbatim with that ONE change.
-- Side effect, intended: display_name also defaults to base_username when
-- no display_name metadata is supplied, so a new user's display_name is
-- now 'user_xxxxxxxx' instead of the email local-part too. Signups that
-- pass username / display_name in options.data are unaffected, and
-- EXISTING usernames are NOT changed (no data migration).
-- The unique-violation retry (base + '_' + id prefix) is unchanged.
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
    'user_' || substr(new.id::text, 1, 8),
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

-- Backfill block (same file, the separate statement after the trigger):
-- same username-default change, so any pre-trigger Auth user who still
-- has no profile row gets 'user_xxxxxxxx_yyyyyy' instead of their email
-- local-part. Re-running is a no-op for users who already have a profile
-- (ON CONFLICT (id) DO NOTHING). display_name in this backfill is left
-- exactly as it was (email local-part fallback) — it only ever runs for
-- legacy users without a profile row, and the task scoped this change to
-- the username default.
insert into public.profiles (id, display_name, username)
select
  u.id,
  coalesce(nullif(u.raw_user_meta_data ->> 'display_name', ''), split_part(u.email, '@', 1)),
  coalesce(nullif(u.raw_user_meta_data ->> 'username', ''), 'user_' || substr(u.id::text, 1, 8))
    || '_' || substr(u.id::text, 1, 6)
from auth.users u
on conflict (id) do nothing;

-- Verification:
--   SELECT pg_get_functiondef('public.handle_new_user()'::regprocedure);
--   -- expect: the body contains 'user_' || substr(new.id::text, 1, 8)
--   -- and NO split_part(... email ...) in the base_username assignment.
--   -- Live check afterwards: sign up a fresh test user with NO username
--   -- metadata and confirm profiles.username starts with 'user_'.

-- ===================================== S7: security_events table ==========
-- Audit-log table for future security events (admin actions, rejected
-- privilege-escalation attempts, etc.). No code writes to it yet in v18;
-- the table is created now so a later Worker logger can use it without
-- another migration.
-- RLS is ENABLED with NO policies and NO grants to anon/authenticated —
-- exactly like app_settings — so only service_role (which bypasses RLS)
-- can read/write it. Do NOT add a public policy later without a review.
create table if not exists public.security_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  event_type text not null,
  details jsonb,
  ip text
);
alter table public.security_events enable row level security;

-- Verification:
--   SELECT relname, relrowsecurity FROM pg_class
--     WHERE oid = 'public.security_events'::regclass;
--   -- expect: relrowsecurity = true
--   SELECT count(*) FROM pg_policies
--     WHERE schemaname = 'public' AND tablename = 'security_events';
--   -- expect: 0 policies

-- =================================== S8: seed app_metadata.is_admin =======
-- Forward defense only. Sets app_metadata.is_admin = true for the one
-- verified owner admin (appointed 2026-12-01, id + email both checked so
-- the UPDATE cannot hit the wrong user). Column name verified against
-- Supabase Auth docs: auth.users.raw_app_meta_data (jsonb) is the
-- server-controlled metadata store; jsonb_set merges the key and keeps
-- the existing keys (provider, providers, ...).
-- v18 STILL trusts profiles.role for admin checks — this seed only
-- prepares the ground so a later version can switch the admin check to
-- app_metadata (which a user cannot change themselves, unlike a profile
-- row). Re-running is a no-op (sets the same value).
update auth.users
set raw_app_meta_data = jsonb_set(
  coalesce(raw_app_meta_data, '{}'::jsonb),
  '{is_admin}',
  'true'::jsonb
)
where id = 'fb63feb9-fa51-4ebd-9bb6-54ba47a3422b'
  and email = 'maxsmas6@gmail.com';

-- Verification:
--   SELECT id, email, raw_app_meta_data ->> 'is_admin' AS is_admin
--     FROM auth.users WHERE id = 'fb63feb9-fa51-4ebd-9bb6-54ba47a3422b';
--   -- expect: one row, maxsmas6@gmail.com, is_admin = 'true'.
--   -- Also confirm the live admin still works: log in as the owner and
--   -- open the admin dashboard (it still reads profiles.role in v18).

-- ============================================ S9: downloads anon INSERT ===
-- *** OMITTED — DO NOT ADD A REVOKE HERE. ***
-- The audit brief suggested: REVOKE INSERT ON public.downloads FROM anon.
-- That would break anonymous download recording, which BOTH the client
-- and the Worker do through the ANON client:
--   * Browser client recordCloudDownload (client/src/supabase.ts:377):
--     sb.from("downloads").insert({ user_id, pack_id, kind: "pack_zip" })
--     — called from the pack page download button
--     (client/src/pages-main.tsx:126). For a signed-out visitor this
--     insert runs as role anon.
--   * Worker recordDownload (worker/src/actions.ts:1085-1103):
--     ctx.anon.from("downloads").insert(...) — ctx.anon carries the
--     user's JWT when present (role authenticated) but runs as role anon
--     for signed-out callers, so anonymous downloads through the Worker
--     need the anon INSERT grant too.
-- The existing INSERT policy ("anyone records downloads": user_id IS NULL
-- OR user_id = auth.uid()) already bounds what an anonymous insert can
-- contain. A real fix needs a different shape — e.g. route ALL download
-- recording through the Worker with the service client + rate limiting,
-- or a SECURITY DEFINER record_download() RPC — and that is a code
-- change, not a one-line revoke. Left for a follow-up; no statement
-- included here on purpose.
-- (No verification query: there is nothing to verify for an omitted step.)

-- ============================================================================
-- END of v18 migration. After running, work through the verification
-- queries above section by section, then do the live checks:
--   1. Sign up a fresh test user (no username metadata) → username
--      starts with 'user_'; profile row has role 'member'.
--   2. As that test user, try to set your own role to 'admin' via the
--      REST API / a direct update → must fail (S1 trigger / S2 policy).
--   3. As that test user, create a pack as draft (OK), update only its
--      name (OK), then try to flip it to 'published' via REST → must
--      fail (S3). Add a gallery sticker → the gallery pack still
--      publishes instantly (S3 + service client).
--   4. Log in as the owner (maxsmas6@gmail.com) → admin dashboard still
--      loads, user list still shows ban state, storage meter still shows
--      bytes (service client unaffected by S4/S5).
--   5. Open a published pack as a signed-out visitor → stickers, cover
--      and ZIP still load from their public URLs (S5 did not break
--      direct downloads).
--   6. Clean up: delete the test user in Dashboard → Authentication →
--      Users (its profiles row is deleted automatically by the trigger).
-- ============================================================================
