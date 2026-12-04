-- ============================================================================
-- StickerHub — storage bucket size limits, v30 (Phase 3.3, H-10 residual)
-- Run ONCE in the Supabase Dashboard → SQL Editor, project
-- gaecvgfuiacnzdoxthgw, AFTER the v30 Worker deploy is live and verified.
-- It is IDEMPOTENT: safe to re-run.
--
-- What this fixes (audit A-H1 / H-10 residual): the three Storage buckets
-- have no file_size_limit, so they are bounded only by Supabase's platform
-- default — a direct-Storage upload could push oversized bytes and exhaust
-- the free-tier 1 GB quota. The v30 client no longer writes rows or files
-- directly (all writes go through Worker actions, which enforce the caps
-- server-side); this closes the remaining direct-Storage hole at the
-- database layer.
--
-- Limits (bytes) — each bucket is bounded at the LARGEST Worker-enforced
-- cap that targets it, so the Worker's own legitimate uploads are never
-- rejected:
--   sticker-images  5,242,880  (5 MB) — stickers cap 2 MB AND audio cap
--     5 MB: attachAudio uploads audio files into this bucket
--     (worker/src/actions.ts, settings.maxAudioBytes 5242880). A 2 MB
--     limit here would break sound stickers with audio over 2 MB — the
--     plan's literal 2,097,152 was NOT applied for this bucket, see the
--     Phase 3.3 implementation log. The 2 MB sticker cap is still
--     enforced by the Worker (addSticker / addGallerySticker).
--   sticker-packs  10,485,760  (10 MB) — Worker uploadPackZip cap.
--   user-avatars    2,097,152  (2 MB) — Worker uploadAvatar cap.
--
-- What is NOT touched:
--   * RLS policies (the own-folder upload policy is unchanged; the Worker
--     upload path is unaffected — its caps are <= these limits).
--   * No data is deleted; existing objects are kept (the limit applies to
--     NEW uploads only).
-- Verification (run after the UPDATEs, expect the three rows below):
-- ============================================================================

update storage.buckets set file_size_limit = 5242880 where id = 'sticker-images';
update storage.buckets set file_size_limit = 10485760 where id = 'sticker-packs';
update storage.buckets set file_size_limit = 2097152 where id = 'user-avatars';

select id, file_size_limit from storage.buckets
where id in ('sticker-images', 'sticker-packs', 'user-avatars')
order by id;
-- Expected:
--   sticker-images | 5242880
--   sticker-packs  | 10485760
--   user-avatars   | 2097152
