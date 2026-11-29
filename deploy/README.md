# StickerHub — Free Hosting Deployment (Zero-Cost)

StickerHub is deployable end-to-end on free tiers. No paid APIs, no VPS, no
paid domain, no paid AI subscription are required.

## Zero-cost architecture

| Layer | Free service | Notes |
|---|---|---|
| Frontend | Cloudflare Pages (free) | React + Vite + TypeScript build, auto-deploy from GitHub, free `*.pages.dev` subdomain, HTTPS included |
| Database | Supabase Free | PostgreSQL, 500 MB database, Row Level Security |
| Auth | Supabase Auth (free) | Email / OAuth sign-in, JWT sessions |
| File storage | Cloudflare R2 Free Tier | 10 GB storage, zero egress fees. Private bucket + controlled public delivery via a Worker or signed URLs |
| Lightweight API | Cloudflare Workers (free) | 100k requests/day free. Validation, presigned R2 upload URLs, metadata endpoints |
| Heavier API tasks | Supabase Edge Functions (free) | Deno functions for pack export manifests, moderation hooks |
| Image processing | **In the browser** | Canvas API: resize to 512×512, crop, WebP conversion, compression, stroke/shadow/text rendering. Chroma-key background removal locally; advanced AI removal is optional and off by default |

Rules that keep it free:

- Never do heavy image processing inside Workers (CPU limits + cost). The
  browser does it; the server only stores results.
- Never expose R2/Supabase service credentials in frontend code. The frontend
  only receives short-lived presigned upload URLs from a Worker.
- Uploads go: browser → presigned URL → R2 (original + processed WebP +
  cover + ZIP). Metadata goes to Supabase Postgres.
- Watch free-tier limits in the Admin dashboard (storage usage bar) and warn
  users before limits are reached.

## Deployment steps

1. **Fork / push this project to GitHub.**
2. **Supabase**
   - Create a free project at supabase.com.
   - Open the SQL editor and run `supabase-schema.sql` from this folder
     (creates profiles — auto-filled by a trigger on every Auth signup —
     categories, sticker_packs, stickers, sticker_audio, favorites, likes,
     downloads, reports, indexes, RLS policies, and the Storage buckets
     `sticker-images`, `sticker-packs`, `user-avatars` with their policies).
   - Enable Auth providers you want (email by default).
   - The app reads its connection from environment variables only:
     `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (see the
     project-root `.env.example`, names only). When they are missing, the
     app shows a clear "Supabase not configured" notice and keeps running
     on its local storage. Published packs are readable without signing
     in; only a pack's owner can edit or delete it (RLS).
3. **Cloudflare R2**
   - Create a bucket named `stickerhub` (private).
   - Create an R2 API token with Object Read & Write on that bucket.
   - (Optional) attach a custom subdomain or serve through the Worker for
     controlled public delivery.
4. **Cloudflare Worker (API)**
   - `wrangler deploy` with `wrangler.toml` from this folder.
   - Set secrets: `wrangler secret put R2_ACCESS_KEY_ID`,
     `R2_SECRET_ACCESS_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.
   - The Worker exposes `POST /api/presign` (returns a presigned PUT URL)
     and validates file type/size before issuing it.
5. **Cloudflare Pages (frontend)**
   - Connect the GitHub repo. Build command: `bun run build` (or
     `npm run build`), output directory: `dist`.
   - Set environment variables from `.env.example` (public keys only:
     `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_BASE`).
   - Deploy — you get `https://stickerhub.pages.dev` with HTTPS.
6. **Verify**: sign up, create a pack in the Maker, upload, export the ZIP,
   and import it with a sticker importer app (Sticker Maker / WStick).

## Free-tier limits to watch

- Supabase Free: 500 MB DB, 1 GB file storage (we use R2 instead), projects
  pause after 1 week of inactivity.
- R2 Free: 10 GB-month storage, 1M Class A / 10M Class B operations.
- Workers Free: 100k requests/day, 10 ms CPU per request — keep handlers
  thin; all image work stays in the browser.
- Pages Free: 500 builds/month, unlimited static requests.

Every infrastructure piece is replaceable (S3-compatible storage, any
Postgres, any static host) without rewriting the application: the frontend
talks to a small REST surface and presigned uploads only.
