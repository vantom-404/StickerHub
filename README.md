<div align="center">

# 🎨 StickerHub

<p align="center">
  <img src="https://raw.githubusercontent.com/vantom-404/StickerHub/main/client/public/favicon.svg" alt="StickerHub" width="112" height="112" />
  <br />
  <sub><strong></strong></sub>
</p>

### Create. Customize. Share.

**A modern, browser-based platform for creating, managing, and sharing WhatsApp sticker packs.**

منصة لإنشاء الملصقات وتخصيصها وتنظيمها ومشاركتها، مع دعم العربية والإنجليزية وتجربة استخدام متجاوبة.

<br />

[![React](https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-7-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vite.dev/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3FCF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Pages%20%7C%20Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://www.cloudflare.com/)

[Explore the repository](https://github.com/vantom-404/StickerHub) · [Report a bug](https://github.com/vantom-404/StickerHub/issues) · [Request a feature](https://github.com/vantom-404/StickerHub/issues)

</div>

---

## Contents

- [Overview](#-overview)
- [Features](#-features)
- [AI Sticker Maker workflow](#-ai-sticker-maker-workflow)
- [WhatsApp export and audio notes](#-whatsapp-export-and-audio-notes)
- [Technology stack](#-technology-stack)
- [Architecture](#-architecture)
- [Run locally](#-run-locally)
- [Environment configuration](#-environment-configuration)
- [Deploy](#-deploy)
- [Free-tier considerations](#-free-tier-considerations)
- [Security](#-security)
- [Project structure](#-project-structure)
- [Known limitations](#-known-limitations)
- [License](#-license)

## 🌟 Overview

StickerHub brings sticker discovery, pack management, and sticker creation into one responsive web experience. Users can explore sticker packs, upload their own media, build custom packs in the Maker, and download files prepared for use with compatible WhatsApp sticker-import applications.

The interface is designed for both **Arabic (RTL)** and **English (LTR)**, with a dark visual theme and a mobile-friendly layout.

### What you can do

- Discover sticker packs with search, filters, and sorting.
- Create and manage packs with covers, categories, descriptions, and sticker ordering.
- Upload multiple images and associate separate audio files.
- Edit images in a canvas-based sticker editor.
- Export processed stickers and pack metadata as a ZIP archive.
- Manage platform content through an administration dashboard.

## 🖼️ Screenshots

A look at StickerHub across desktop, mobile, discovery, and sticker creation.

<div align="center">

### Home — Desktop & Mobile

<table>
  <tr>
    <td align="center" width="65%">
      <img src="docs/screenshots/home-desktop.png" alt="StickerHub home page on desktop" width="100%" />
      <br /><sub><strong>Desktop experience</strong></sub>
    </td>
    <td align="center" width="35%">
      <img src="docs/screenshots/home-mobile.png" alt="StickerHub home page on mobile" width="100%" />
      <br /><sub><strong>Mobile experience</strong></sub>
    </td>
  </tr>
</table>

### Discover stickers

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/explore.png" alt="Explore sticker packs" width="100%" />
      <br /><sub><strong>Explore</strong></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/categories.png" alt="Sticker categories" width="100%" />
      <br /><sub><strong>Categories</strong></sub>
    </td>
  </tr>
</table>

</div>

## 🎬 AI Sticker Maker — Demo

See the sticker creation workflow in action:

<div align="center">
  <img src="docs/screenshots/ai-sticker-maker.gif" alt="Animated demonstration of the StickerHub AI Sticker Maker" width="100%" />
  <br />
  <sub>AI Sticker Maker — end-to-end creation walkthrough</sub>
</div>

### Maker workflow

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/maker-upload.png" alt="Upload photos in Sticker Maker" width="100%" />
      <br /><sub><strong>1. Upload photos</strong></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/maker-background-removal.png" alt="Remove image backgrounds" width="100%" />
      <br /><sub><strong>2. Remove background</strong></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/maker-edit.png" alt="Edit and customize a sticker" width="100%" />
      <br /><sub><strong>3. Customize sticker</strong></sub>
    </td>
  </tr>
</table>

---

## ✨ Features

| Area | Capabilities |
| --- | --- |
| **Explore** | Search, filter by static / animated / audio-associated content, and sort by newest or popularity |
| **Sticker packs** | Pack details, cover, owner information, sticker count, animated preview, and audio playback |
| **Media upload** | Drag and drop, multiple files, file-type validation, audio linking (MP3 / OGG / WebM), and in-browser audio recording |
| **Pack management** | Name, description, category, cover image, sticker ordering, draft and publish workflow |
| **Profiles** | Published packs, favorites, and download counts |
| **Administration** | Statistics, pre-publication pack review, user and category management, reports, storage visibility, and free-tier usage |
| **Experience** | Dark theme, glassmorphism-inspired UI, responsive layouts, Arabic RTL, and English LTR |

## 🪄 AI Sticker Maker workflow

The Maker is organized as a five-step creation flow:

1. **Choose images** — add up to 30 photos in JPG, PNG, or WebP format.
2. **Prepare the background** — use the available AI or local in-browser background-removal path, with a keep-original fallback. Advanced AI background removal is optional; the deployment guide describes the local-first setup.
3. **Customize the sticker** — use the canvas editor to add borders, shadows, Arabic or English text, emoji, and visual templates:
   - White Border
   - Black Border
   - Neon Glow
   - Cartoon
   - Meme
   - Minimal

   The editor also provides undo / redo, zoom, and before/after comparison.
4. **Build the pack** — set its name, description, category, cover, sticker order, and whether it should remain a draft or be published.
5. **Preview and export** — review the result, export the pack, and publish when ready.

## 📦 WhatsApp export and audio notes

### Sticker pack export

The export workflow produces:

- WebP sticker images at **512 × 512**.
- Transparent backgrounds where supported by the source image and editing workflow.
- A tray icon.
- A `manifest.json` file.
- A downloadable ZIP archive containing the generated pack files.

> **Important:** The generated ZIP is not a native WhatsApp import package. Use a compatible third-party sticker-import application to add the exported stickers to WhatsApp. Follow the import instructions provided by that application.

### Audio-associated stickers

Audio is stored as a separate platform file. It is **not** a native WhatsApp audio-sticker format. The sticker image and its associated audio can be downloaded or shared as separate files.

## 🧰 Technology stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 7 |
| UI and styling | Tailwind CSS 4, Lucide React |
| Motion and interaction | Motion / animation utilities used by the application |
| Data fetching | TanStack Query |
| Validation | Zod |
| Database and authentication | Supabase PostgreSQL, Supabase Auth, Row Level Security |
| Lightweight API | Cloudflare Workers |
| Server-side workflows | Supabase Edge Functions |
| Object storage | Cloudflare R2 |
| Image processing | Browser Canvas API and Web Workers |
| ORM / data tooling | Drizzle ORM |

Image resizing, cropping, WebP conversion, and compression are designed to run in the browser. The Worker is intended for lightweight API and upload-signing tasks rather than heavy image processing.

## 🏗 Architecture

The application separates the browser experience, application data, and object storage.

```mermaid
flowchart TD
    U[User: Desktop or Mobile Browser]
    FE[React + TypeScript + Vite]
    CANVAS[Canvas API + Web Workers]
    AUTH[Supabase Auth]
    DB[(Supabase PostgreSQL + RLS)]
    EDGE[Supabase Edge Functions]
    API[Cloudflare Worker]
    R2[(Private Cloudflare R2 Bucket)]

    U --> FE
    FE --> CANVAS
    FE --> AUTH
    AUTH --> DB
    FE --> DB
    FE --> EDGE
    FE --> API
    API -->|Presigned upload URL| FE
    FE -->|Direct file upload| R2
    API -->|Controlled file delivery| R2
```

**Typical media flow**

1. The browser prepares the image using local processing tools.
2. The frontend requests an upload URL from the Worker.
3. The Worker validates the requested media type and size before issuing the URL.
4. The browser uploads the file directly to the R2 bucket.
5. Pack and sticker metadata is stored in Supabase.

The exact enabled flows depend on the deployment configuration and the services you have provisioned.

## 💻 Run locally

### Prerequisites

- Node.js and npm.
- A modern browser.
- A Supabase project for remote authentication and database features (optional for trying the local-storage fallback).

### Installation

```bash
git clone https://github.com/vantom-404/StickerHub.git
cd StickerHub
npm install
```

Create your local environment file:

```bash
cp .env.example .env
```

On Windows PowerShell, use:

```powershell
Copy-Item .env.example .env
```

Add the public Supabase settings if you want to connect a Supabase project, then start the development server:

```bash
npm run dev
```

Vite prints the local development URL in the terminal.

### Available scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Build the production frontend |
| `npm run preview` | Preview the production build locally |
| `npm run typecheck` | Run TypeScript checks for client and Worker |
| `npm run typecheck:worker` | Run TypeScript checks for the Worker |
| `npm run dev:worker` | Run the Cloudflare Worker locally with Wrangler |
| `npm run test:worker` | Run the Worker test suite |

## 🔐 Environment configuration

The frontend reads the following public variables:

| Variable | Purpose | Exposure |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL | Public |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key | Public |
| `VITE_API_BASE` | Base URL of the Cloudflare Worker API | Public |

The Worker requires server-side configuration. Set secrets using Wrangler; **never place these values in frontend variables or commit them to Git**.

| Worker setting | Purpose |
| --- | --- |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role credential |
| `R2_ACCOUNT_ID` | Cloudflare account identifier |
| `R2_BUCKET` | R2 bucket name |
| `R2_ACCESS_KEY_ID` | R2 API access key |
| `R2_SECRET_ACCESS_KEY` | R2 API secret |

Example Worker secret commands:

```bash
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
```

Refer to [`deploy/README.md`](deploy/README.md) and [`.env.example`](.env.example) for the deployment-specific configuration. Use placeholder values in documentation and keep real credentials out of commits.

## 🚀 Deploy

StickerHub includes deployment guidance for the following services:

| Component | Service | Responsibility |
| --- | --- | --- |
| Frontend | Cloudflare Pages | Hosts the built React application |
| Database and authentication | Supabase | PostgreSQL, user authentication, and Row Level Security |
| Object storage | Cloudflare R2 | Stores original and processed media, covers, and ZIP packages |
| Lightweight API | Cloudflare Workers | Validates upload requests and provides presigned upload URLs |
| Server-side functions | Supabase Edge Functions | Supports configured server-side workflows |

### Deployment outline

1. Create a Supabase project and apply the SQL schema from the `deploy/` directory.
2. Configure the required authentication providers in Supabase.
3. Create a private Cloudflare R2 bucket and an appropriately scoped API token.
4. Configure and deploy the Worker using the files in `deploy/`.
5. Add the public frontend environment variables to Cloudflare Pages.
6. Connect the GitHub repository, set the build command to `npm run build`, and set the output directory to `dist`.
7. Deploy and verify sign-up, pack creation, media upload, export, and the WhatsApp import workflow.

For the complete service-specific instructions, limits, and configuration notes, see **[`deploy/README.md`](deploy/README.md)**.

### Confirmation emails — branded template via the Send Email hook

Supabase's free plan locks the dashboard email-template editor, so
StickerHub sends its branded Arabic confirmation email through a Supabase
Auth **Send Email hook** instead of the built-in templates:

- Hook code: [`supabase/functions/send-email/`](supabase/functions/send-email/)
  (Edge Function, Gmail SMTP). Branded template:
  [`stickerhub-email-template/confirm-signup.html`](stickerhub-email-template/confirm-signup.html).
- Secrets (Edge Functions → Secrets, never in code): `GMAIL_USER`,
  `GMAIL_APP_PASSWORD`, `SEND_EMAIL_HOOK_SECRET`.
- Setup: deploy the function with JWT verification **off**, then enable the
  Send Email hook in Authentication → Hooks. Full steps:
  [`supabase/functions/send-email/README.md`](supabase/functions/send-email/README.md).

> **Free alternative to Pro/custom SMTP:** the Send Email hook is
> available on the Free plan, so this is the way to send branded
> confirmation emails without a Pro subscription or a custom SMTP
> provider. If you later upgrade to Pro (or configure custom SMTP in the
> dashboard), you can use Supabase's built-in custom-SMTP path instead
> and remove the hook.


## 🆕 Latest platform updates

The latest application update also introduces the following capabilities:

- **Sound-sticker creation:** create sticker content with associated audio.
- **Public video-link import:** import supported video sources from TikTok, Facebook, X, Instagram, YouTube, and direct MP4 links into the sound-sticker Maker. Availability depends on the source platform and its access restrictions.
- **Administration and moderation:** expanded admin dashboard capabilities for platform management and user moderation.
- **Branded confirmation email:** Arabic confirmation-email template delivered through a Supabase Auth Send Email hook, using a Supabase Edge Function and Gmail SMTP. Configure the required secrets as described in the dedicated [Send Email function guide](supabase/functions/send-email/README.md).

## 🎨 Brand assets, favicon and PWA

StickerHub includes a custom SVG favicon and installable-app metadata:

- **SVG favicon:** [`client/public/favicon.svg`](client/public/favicon.svg)
- **Web app manifest:** [`client/public/manifest.webmanifest`](client/public/manifest.webmanifest)
- **App icons:** PNG icon sizes and maskable icon referenced by the web app manifest.
- **Browser theme:** dark theme color aligned with the StickerHub interface.
- **Loading screen:** branded splash screen displayed while the application initializes.

The HTML entry point also defines the page title, description, canonical URL, Open Graph metadata, Twitter card metadata, and structured data for search and social previews.

## 💸 Free-tier considerations

The repository includes a deployment path intended to use free service tiers. Free-tier availability and quotas are controlled by the providers and may change.

- Supabase Free has database, authentication, inactivity, and project limits.
- Cloudflare R2 has storage and operation quotas.
- Cloudflare Workers has request and CPU limits.
- Cloudflare Pages has build limits.

Check the current provider pricing and quotas before deploying publicly. “Free-tier deployable” does not mean unlimited usage or a guarantee that every deployment remains at zero cost.

## 🛡 Security

- Keep Supabase service-role credentials and R2 secrets on the server only.
- Expose only the required Supabase publishable key to the frontend.
- Enable and review Row Level Security policies for user-owned records.
- Keep the R2 bucket private when using controlled delivery or signed upload URLs.
- Apply least-privilege permissions to Cloudflare API tokens.
- Never commit real `.env` files, access tokens, or private keys.

## 🗂 Project structure

The repository includes the main application and a dedicated deployment directory. Key deployment assets include:

```text
StickerHub/
├── deploy/
│   ├── README.md
│   ├── supabase-schema.sql
│   ├── worker.ts
│   └── wrangler.toml
├── worker/
│   └── test/
├── package.json
├── .env.example
└── ...
```

See the source tree for the current client components and application modules.

## ⚠️ Known limitations

- A downloaded ZIP must be imported using a compatible sticker-import application; it is not directly installed by WhatsApp.
- Audio is associated with a sticker as a separate file and is not a native WhatsApp audio sticker.
- Advanced AI background removal is optional and is not required for the local image-editing workflow.
- Cloud services require valid project configuration. Without Supabase configuration, the app can continue using its local-storage fallback, but remote account and database features are unavailable.
- Free-tier quotas and provider features can change independently of this repository.

## 📄 License

The project currently describes itself as free to use and adapt for personal projects. Review the repository's license files before redistributing or using the code in commercial products. If no formal license file is present, permissions for reuse and redistribution may be legally limited.

---

<div align="center">

**StickerHub** · Create something worth sharing.

[Back to repository](https://github.com/vantom-404/StickerHub) · [Open an issue](https://github.com/vantom-404/StickerHub/issues)

<sub>Built with React, TypeScript, Supabase, and Cloudflare.</sub>

</div>
