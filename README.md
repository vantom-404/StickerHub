<div align="center">

# 🎨 StickerHub

### Create · Organize · Share WhatsApp Sticker Packs

**A bilingual-friendly sticker platform with a browser-based maker and export workflow.**

[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Pages%20%7C%20Workers-F38020?logo=cloudflare&logoColor=white)](https://www.cloudflare.com/)
[![Supabase](https://img.shields.io/badge/Backend-Supabase-3FCF8E?logo=supabase&logoColor=white)](https://supabase.com/)

[Repository](https://github.com/vantom-404/StickerHub) · [Issues](https://github.com/vantom-404/StickerHub/issues)

</div>

---

# StickerHub

> StickerHub – Free WhatsApp stickers platform: create, upload and share sticker packs with AI Sticker Maker, animated & audio stickers, and WhatsApp-ready ZIP export. Deploy free on Cloudflare Pages + Supabase + R2.

منصة مجانية لإنشاء ورفع وتنظيم ومشاركة ملصقات WhatsApp، مع صانع ملصقات بالذكاء الاصطناعي وتصدير حزم جاهزة للاستيراد في واتساب.

## ✨ Features

- **Home & Explore:** search, filters (static / animated / with audio), sort by newest and most popular
- **Sticker Packs:** pack details, cover, owner, sticker count, animated preview, audio player
- **Upload:** drag & drop, multiple stickers at once, real file-type validation, audio linking (MP3 / OGG / WebM), browser audio recording
- **AI Sticker Maker (5-step wizard):**
  1. Upload up to 30 photos (JPG / PNG / WebP)
  2. Background removal (AI or local in-browser, with keep-original fallback)
  3. Canvas editor: border, shadow, text (Arabic & English), emoji, templates (White Border, Black Border, Neon Glow, Cartoon, Meme, Minimal), undo / redo, zoom, compare
  4. Create the pack: name, description, category, cover, order, draft or publish
  5. Preview, export and publish
- **WhatsApp Export:** 512×512 WebP stickers, transparent background, tray icon, `manifest.json`, and a real ZIP download. The ZIP itself is not directly importable by WhatsApp — import it through a supported sticker-import app, as explained in the app.
- **Audio stickers:** audio is a separate platform file, not a native WhatsApp audio sticker. A sticker and its audio can be shared/downloaded as two separate files.
- **Profile & Favorites:** published packs, favorites, download counts
- **Admin Dashboard:** stats, pack review before publishing, users, categories, reports, storage and free-tier usage
- **Design:** dark mode by default, glassmorphism, minimal UI, Arabic RTL + English LTR, responsive on mobile and desktop

## 🛠 Tech Stack

- **Frontend:** React + TypeScript + Vite + Tailwind CSS, Framer Motion, Lucide Icons
- **Backend:** Cloudflare Workers (lightweight API) + Supabase Edge Functions
- **Database & Auth:** Supabase Free — PostgreSQL, Supabase Auth, Row Level Security
- **Storage:** Cloudflare R2 Free Tier — originals, processed WebP stickers, covers, ZIP packages
- **Image processing:** in-browser with Canvas and Web Workers (resize, crop, WebP conversion, compression). No permanently running Python server and no paid AI APIs required.

## 💸 Free Hosting — Zero Cost

This project is deployable entirely free, with no paid hosting, APIs, VPS or domain:

| Layer | Free service |
| --- | --- |
| Frontend | Cloudflare Pages (`*.pages.dev`, HTTPS, auto-deploy from GitHub) |
| Database & Auth | Supabase Free (PostgreSQL + Auth + RLS) |
| Storage | Cloudflare R2 Free Tier |
| Backend | Cloudflare Workers / Supabase Edge Functions |

See `deploy/` in the app project for the Supabase SQL schema, Cloudflare Pages / Workers / R2 setup instructions, `.env.example`, and the full README with deployment steps.

## 🚀 Quick start (free deploy)

1. Create a Supabase Free project and run the SQL schema from `deploy/`.
2. Create a Cloudflare R2 bucket (Free Tier) and set the keys in `.env` (see `.env.example`).
3. Connect this repo to Cloudflare Pages and deploy from `main`.
4. Open the app, create an account, and try the AI Sticker Maker with your own photos.

## 📦 WhatsApp import

1. Create a pack in the Maker and download the ZIP.
2. Open a supported sticker-import app on Android / iOS.
3. Import the ZIP / WebP stickers from the pack and add it to WhatsApp.

## 📄 License

Free to use and adapt for personal projects.
