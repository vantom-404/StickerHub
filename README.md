<div align="center">

<img src="https://raw.githubusercontent.com/vantom-404/StickerHub/main/client/public/favicon.svg" alt="StickerHub logo" width="104" height="104" />

# StickerHub

### Create · Customize · Discover · Share

**A browser-based workspace for creating, organizing, and sharing WhatsApp sticker packs.**

منصة ويب لإنشاء ملصقات واتساب وتخصيصها وتنظيمها ومشاركتها، بواجهة تدعم العربية والإنجليزية.

<br />

[![React](https://img.shields.io/badge/React-19-00D8FF?style=for-the-badge&logo=react&logoColor=0D1117)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-7-8B5CF6?style=for-the-badge&logo=vite&logoColor=white)](https://vite.dev/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3FCF8E?style=for-the-badge&logo=supabase&logoColor=0D1117)](https://supabase.com/)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://www.cloudflare.com/)

[![GitHub stars](https://img.shields.io/github/stars/vantom-404/StickerHub?style=for-the-badge&logo=github&color=7C3AED&label=STARS)](https://github.com/vantom-404/StickerHub/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/vantom-404/StickerHub?style=for-the-badge&logo=github&color=06B6D4&label=FORKS)](https://github.com/vantom-404/StickerHub/network/members)
[![GitHub issues](https://img.shields.io/github/issues/vantom-404/StickerHub?style=for-the-badge&logo=github&color=F59E0B&label=ISSUES)](https://github.com/vantom-404/StickerHub/issues)
[![Last commit](https://img.shields.io/github/last-commit/vantom-404/StickerHub?style=for-the-badge&logo=git&color=10B981)](https://github.com/vantom-404/StickerHub/commits/main)

[**🚀 Live Demo**](https://hub.stikora.workers.dev) · [**⌘ Repository**](https://github.com/vantom-404/StickerHub) · [**＋ Feature Request**](https://github.com/vantom-404/StickerHub/issues/new) · [**🐞 Report a Bug**](https://github.com/vantom-404/StickerHub/issues/new)

</div>

---

## Contents

- [About](#-about)
- [Showcase](#-showcase)
- [Features](#-features)
- [Sticker Maker](#-sticker-maker)
- [Export and audio](#-export-and-audio)
- [Video frame cropping](#-video-frame-cropping)
- [Technology](#-technology)
- [Architecture](#-architecture)
- [Getting started](#-getting-started)
- [Configuration](#-configuration)
- [Deployment](#-deployment)
- [Recent platform capabilities](#-recent-platform-capabilities)
- [Branding and PWA](#-branding-and-pwa)
- [Security](#-security)
- [Project structure](#-project-structure)
- [Limitations](#-limitations)
- [License](#-license)

## 🌟 About

StickerHub brings sticker discovery, pack management, and sticker creation together in one responsive web application. Browse packs, upload your own media, design custom stickers, and export your work for use with compatible WhatsApp sticker-import applications.

**Designed for a bilingual experience**
- Arabic interface with right-to-left (RTL) layout.
- English interface with left-to-right (LTR) layout.
- Responsive experience for desktop and mobile.
- Dark interface with a modern, glass-inspired visual style.

## 📸 Showcase

<div align="center">

### CREATE WITHOUT LIMITS
**From a photo to a personalized sticker pack — all in one workflow.**

<img src="docs/screenshots/ai-sticker-maker.gif" alt="StickerHub Maker workflow" width="880" />

<sub>01 / Upload &nbsp; • &nbsp; 02 / Remove background &nbsp; • &nbsp; 03 / Design &nbsp; • &nbsp; 04 / Publish</sub>

</div>

### Explore the experience

| DISCOVER | CREATE |
|:---:|:---:|
| <img src="docs/screenshots/home-desktop.png" alt="StickerHub home dashboard" width="100%" /> | <img src="docs/screenshots/maker-edit.png" alt="StickerHub creative editor" width="100%" /> |
| **Find packs, browse categories, and explore community content.** | **Personalize stickers with text, borders, shadows, and templates.** |

| SOUND STICKER STUDIO | MOBILE READY |
|:---:|:---:|
| <img src="docs/screenshots/sound-sticker.png" alt="StickerHub Sound Sticker Maker" width="100%" /> | <img src="docs/screenshots/home-mobile.png" alt="StickerHub mobile interface" width="100%" /> |
| **Create audio-associated stickers and crop video frames.** | **A responsive experience on smaller screens.** |

<details>
<summary><strong>View all application screenshots</strong></summary>

| Explore | Categories |
|:---:|:---:|
| <img src="docs/screenshots/explore.png" alt="Explore screen" width="100%" /> | <img src="docs/screenshots/categories.png" alt="Categories screen" width="100%" /> |
| Maker upload | Background removal |
| <img src="docs/screenshots/maker-upload.png" alt="Maker upload" width="100%" /> | <img src="docs/screenshots/maker-background-removal.png" alt="Background removal" width="100%" /> |

</details>

## ✨ Features

| Feature area | What it offers |
| --- | --- |
| **Explore** | Search, categories, filters for static / animated / audio-associated content, and sorting by newest or popularity |
| **Sticker packs** | Pack details, cover, owner information, sticker count, animated previews, and audio playback |
| **Uploads** | Drag and drop, multiple image files, file validation, audio association, and in-browser audio recording |
| **Sticker editor** | Canvas editing, borders, shadows, text, emoji, templates, undo / redo, zoom, and before/after comparison |
| **Sound video cropping** | Interactive crop selection, aspect-ratio presets, percentage-based positioning, and 512 × 512 cropped export |
| **Pack management** | Name, description, category, cover image, sticker ordering, drafts, and publishing |
| **Profiles** | Published packs, favorites, and download counts |
| **Administration** | Statistics, pack review, user and category management, reports, storage visibility, and free-tier usage |
| **Bilingual UI** | Arabic RTL, English LTR, responsive layouts, and a dark visual theme |

## 🪄 Sticker Maker

The Maker guides users through a five-step creation process.

1. **Choose images** — add up to 30 photos in JPG, PNG, or WebP format.
2. **Prepare the background** — use the available AI or local in-browser background-removal path, with a keep-original fallback.
3. **Customize the sticker** — add borders, shadows, Arabic or English text, and emoji. Available editor styles include:
   - White Border
   - Black Border
   - Neon Glow
   - Cartoon
   - Meme
   - Minimal
4. **Build the pack** — define the pack name, description, category, cover, and sticker order. Save a draft or publish it.
5. **Preview and export** — review the result and export the generated pack files.

The editor also includes undo / redo, zoom controls, and before/after comparison. Advanced AI background removal is optional; local editing does not require a paid AI API.

## 📦 Export and audio

### WhatsApp sticker export

The export workflow generates:
- WebP sticker images at **512 × 512**.
- Transparent backgrounds where supported by the source image and editing workflow.
- A tray icon.
- A `manifest.json` file.
- A downloadable ZIP archive containing the generated pack files.

> **Important:** The ZIP archive is not a native WhatsApp import package. To add the exported stickers to WhatsApp, use a compatible third-party sticker-import application and follow that application's import instructions.

### Audio-associated stickers

StickerHub can associate audio with sticker content. Audio is stored as a separate platform file and is **not** a native WhatsApp audio-sticker format. The sticker image and its associated audio can be downloaded or shared separately.

### Sound Sticker Maker

The platform also supports sound-sticker creation and importing supported public video links from TikTok, Facebook, X, Instagram, YouTube, and direct MP4 URLs. Import availability depends on each source platform, its access restrictions, and the current implementation.

### Video frame cropping

The Sound Sticker Maker includes **spatial frame cropping (v17)**, allowing you to choose exactly which part of a source video appears in the exported sound sticker.

- **Interactive crop selection:** drag the selection area to reposition it and use its corner handle to resize it.
- **Aspect-ratio presets:** Free, Square (1:1), Portrait (9:16), and Classic (4:5).
- **Precise positioning:** adjust X (left), Y (top), width, and height using percentage values.
- **Sticker-sized output:** the selected region is rendered to a 512 × 512 canvas using contain-fit scaling.
- **Clip and crop work together:** clip controls define *when* the video plays; the crop selection defines *where* the frame is taken from.
- **Audio-aware export:** cropped video is re-encoded through a canvas stream, while the selected audio mode is retained in the export workflow. A full-length original video with no active crop can still use the original-file download path.

The crop controls are available in both Arabic and English. Disabling crop resets the selection to the full frame.

> **Output note:** non-square crop regions are fitted into the square 512 × 512 output canvas; unused space is filled with black rather than stretching or distorting the selected image.

## 🧰 Technology

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 7 |
| UI and styling | Tailwind CSS 4, Lucide React |
| Data fetching | TanStack Query |
| Validation | Zod |
| Database and authentication | Supabase PostgreSQL, Supabase Auth, Row Level Security |
| API | Cloudflare Workers |
| Server-side workflows | Supabase Edge Functions |
| Object storage | Cloudflare R2 |
| Image processing | Browser Canvas API and Web Workers |
| ORM / data tooling | Drizzle ORM |

Image resizing, cropping, WebP conversion, and compression are designed to run in the browser. Cloudflare Workers are used for lightweight API and upload-signing tasks rather than heavy image processing.

## 🏗 Architecture

StickerHub separates the browser application, data services, server-side workflows, and object storage.

```mermaid
flowchart TD
    USER[Desktop / Mobile Browser]
    APP[React + TypeScript + Vite]
    IMAGE[Canvas API + Web Workers]
    AUTH[Supabase Auth]
    DB[(Supabase PostgreSQL + RLS)]
    EDGE[Supabase Edge Functions]
    WORKER[Cloudflare Worker]
    R2[(Cloudflare R2)]

    USER --> APP
    APP --> IMAGE
    APP --> AUTH
    AUTH --> DB
    APP --> DB
    APP --> EDGE
    APP --> WORKER
    WORKER -->|Signed upload URL| APP
    APP -->|Direct media upload| R2
    WORKER -->|Controlled media delivery| R2
```

### Typical media upload flow

1. The browser prepares the image using local processing tools.
2. The frontend requests an upload URL from the Worker.
3. The Worker validates the requested media type and size before issuing the URL.
4. The browser uploads the file directly to R2.
5. Pack and sticker metadata is stored in Supabase.

The exact enabled flows depend on the deployment configuration and provisioned services.

## 💻 Getting started

### Prerequisites

- Node.js and npm.
- A modern web browser.
- A Supabase project for remote authentication and database features. Supabase configuration is optional when trying the local-storage fallback.

### 1. Clone the repository

```bash
git clone https://github.com/vantom-404/StickerHub.git
cd StickerHub
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create your local environment file:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Add the public Supabase settings if you want to connect a Supabase project.

### 4. Start the development server

```bash
npm run dev
```

Vite will print the local development URL in the terminal.

### Available scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Build the production frontend |
| `npm run preview` | Preview the production build locally |
| `npm run typecheck` | Run TypeScript checks for client and Worker |
| `npm run typecheck:worker` | Run Worker TypeScript checks |
| `npm run dev:worker` | Run the Cloudflare Worker locally with Wrangler |
| `npm run test:worker` | Run the Worker test suite |

## 🔐 Configuration

### Frontend environment variables

| Variable | Purpose | Visibility |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL | Public |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key | Public |
| `VITE_API_BASE` | Cloudflare Worker API base URL | Public |

### Worker configuration

Configure the following values as server-side settings or secrets. **Never expose them through frontend variables or commit them to Git.**

| Setting | Purpose |
| --- | --- |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role credential |
| `R2_ACCOUNT_ID` | Cloudflare account identifier |
| `R2_BUCKET` | R2 bucket name |
| `R2_ACCESS_KEY_ID` | R2 API access key |
| `R2_SECRET_ACCESS_KEY` | R2 API secret |

Example Wrangler secret commands:

```bash
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
```

For deployment-specific values and setup details, see [`deploy/README.md`](deploy/README.md) and [`.env.example`](.env.example).

## 🚀 Deployment

StickerHub includes deployment guidance for the following services.

| Component | Service | Responsibility |
| --- | --- | --- |
| Frontend | Cloudflare Pages | Hosts the built React application |
| Database and authentication | Supabase | PostgreSQL, authentication, and Row Level Security |
| Object storage | Cloudflare R2 | Stores original and processed media, covers, and ZIP packages |
| Lightweight API | Cloudflare Workers | Validates upload requests and provides signed upload URLs |
| Server-side workflows | Supabase Edge Functions | Runs configured server-side operations |

### Deployment checklist

1. Create a Supabase project and apply the SQL schema from the `deploy/` directory.
2. Configure the required authentication providers in Supabase.
3. Create a private Cloudflare R2 bucket and an appropriately scoped API token.
4. Configure and deploy the Worker using the files in `deploy/`.
5. Add the public frontend environment variables to Cloudflare Pages.
6. Connect the GitHub repository, set the build command to `npm run build`, and set the output directory to `dist`.
7. Deploy and verify sign-up, pack creation, media upload, export, and the WhatsApp import workflow.

For complete service-specific instructions, limits, and configuration notes, see **[`deploy/README.md`](deploy/README.md)**.

### Branded confirmation emails

StickerHub sends branded Arabic confirmation emails through a Supabase Auth **Send Email hook** implemented as a Supabase Edge Function using Gmail SMTP.

- Function: [`supabase/functions/send-email/`](supabase/functions/send-email/)
- Email template: [`stickerhub-email-template/confirm-signup.html`](stickerhub-email-template/confirm-signup.html)
- Setup guide: [`supabase/functions/send-email/README.md`](supabase/functions/send-email/README.md)

Required Edge Function secrets:
- `GMAIL_USER`
- `GMAIL_APP_PASSWORD`
- `SEND_EMAIL_HOOK_SECRET`

Deploy the function with JWT verification disabled as described in its setup guide, then enable the Send Email hook in Supabase Authentication → Hooks. Keep all SMTP credentials and hook secrets out of source control.

## 🆕 Recent platform capabilities

- **Sound-sticker creation** with separately associated audio.
- **Video-link import** for supported public sources, including TikTok, Facebook, X, Instagram, YouTube, and direct MP4 links.
- **Administration and moderation** tools for platform management and user moderation.
- **Branded confirmation email** using a Supabase Auth hook and a Supabase Edge Function.

Feature availability can depend on source-platform restrictions and deployment configuration.

## 🎨 Branding and PWA

The repository includes custom branding and installable web-app metadata:

| Asset | Repository path |
| --- | --- |
| SVG favicon | [`client/public/favicon.svg`](client/public/favicon.svg) |
| Web app manifest | [`client/public/manifest.webmanifest`](client/public/manifest.webmanifest) |
| App icons | PNG and maskable icons referenced by the manifest |

The application also includes a dark browser theme color and a branded loading screen. The HTML entry point defines page metadata for search and social previews, including title, description, canonical URL, Open Graph, and Twitter card metadata.

## 🛡 Security

- Keep Supabase service-role credentials and R2 secrets on the server only.
- Expose only the required Supabase publishable key to the frontend.
- Enable and review Row Level Security policies for user-owned records.
- Keep the R2 bucket private when using controlled delivery or signed upload URLs.
- Apply least-privilege permissions to Cloudflare API tokens.
- Never commit real `.env` files, access tokens, SMTP credentials, or private keys.

## 🗂 Project structure

Selected repository paths:

```text
StickerHub/
├── client/
│   └── public/
│       ├── favicon.svg
│       └── manifest.webmanifest
├── deploy/
│   ├── README.md
│   ├── supabase-schema.sql
│   ├── worker.ts
│   └── wrangler.toml
├── docs/
│   └── screenshots/
├── stickerhub-email-template/
│   └── confirm-signup.html
├── supabase/
│   └── functions/
│       └── send-email/
├── worker/
│   └── test/
├── package.json
└── .env.example
```

This is a selected overview, not an exhaustive listing of every application module.

## ⚠️ Limitations and notes

- Exported ZIP files require a compatible third-party sticker-import application; WhatsApp does not directly install the ZIP.
- Associated audio is stored separately and is not a native WhatsApp audio-sticker format.
- Advanced AI background removal is optional; local image editing remains available.
- Without Supabase configuration, the app can use its local-storage fallback, but remote account and database features are unavailable.
- Video-link imports depend on the source platform's availability, access restrictions, and implementation.
- Provider free-tier quotas and product features can change over time.

## 📄 License

The project describes itself as free to use and adapt for personal projects. Review the repository's license files before redistributing or using the code in commercial products. If no formal license file is present, reuse and redistribution permissions may be legally limited.

---

<div align="center">

### StickerHub

**Create something worth sharing.**

[Live Demo](https://hub.stikora.workers.dev) · [GitHub Repository](https://github.com/vantom-404/StickerHub) · [Report an Issue](https://github.com/vantom-404/StickerHub/issues)

<sub>Built with React, TypeScript, Supabase, and Cloudflare.</sub>

</div>
