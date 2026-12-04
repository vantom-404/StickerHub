// Per-route SEO metadata (Phase 2.2).
//
// Before this phase every client route kept the static homepage <title> /
// description from index.html, so tabs, bookmarks, history and shared
// links all read as the homepage. The Worker already rewrites the head
// server-side for direct loads of published pack pages (title
// `${pack.name} – StickerHub`, 404 + X-Robots-Tag: noindex for missing
// packs); this module mirrors that behaviour for in-app (SPA) navigation,
// where no new HTML is served.
//
// Design: `Shell` (App.tsx) applies `routeMeta(route, t, lang,
// categories)` on every route/language change. Pages with async data
// (the pack page) set a module-level override via `setMetaOverride`,
// which the Shell effect honours so a late bootstrap/categories change
// never clobbers a loaded pack title. The pack page clears the override
// on unmount, so navigating away restores the base route metadata.

import type { Dict, Lang } from "./i18n";
import type { Category, Pack, Route } from "./lib";

export interface PageMeta {
  title: string;
  description: string;
  noindex?: boolean;
}

function setMetaContent(attr: "name" | "property", key: string, value: string): void {
  let el = document.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", value);
}

/** A client-side robots tag for noindex routes. The Worker already sends
 *  X-Robots-Tag: noindex on 404 responses; this covers SPA navigation to
 *  the same views (and the admin page, which is not a public page). */
function setRobotsNoindex(noindex: boolean): void {
  const existing = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
  if (noindex) {
    if (existing) {
      existing.setAttribute("content", "noindex");
    } else {
      const el = document.createElement("meta");
      el.setAttribute("name", "robots");
      el.setAttribute("content", "noindex");
      document.head.appendChild(el);
    }
  } else if (existing) {
    existing.remove();
  }
}

/** Write title + description (+ og/twitter mirrors) into the document head. */
export function applyMeta(meta: PageMeta): void {
  document.title = meta.title;
  setMetaContent("name", "description", meta.description);
  setMetaContent("property", "og:title", meta.title);
  setMetaContent("property", "og:description", meta.description);
  setMetaContent("name", "twitter:title", meta.title);
  setMetaContent("name", "twitter:description", meta.description);
  setRobotsNoindex(meta.noindex === true);
}

/* ------------------------- per-route override ------------------------- */

let metaOverride: PageMeta | null = null;

/** Subscribers are re-run whenever the override is set or cleared.
 *  This is what makes the ordering safe: when a pack page unmounts and
 *  clears its override, the Shell re-applies the base metadata for the
 *  route it is now on — regardless of whether the cleanup ran before or
 *  after the Shell's own route-change effect in that commit. Without
 *  this, a stale pack-404 title could survive a navigation (the Shell
 *  effect had already applied the still-set override and nothing
 *  re-applied afterwards). */
const overrideListeners = new Set<() => void>();

export function subscribeMetaOverride(fn: () => void): () => void {
  overrideListeners.add(fn);
  return () => {
    overrideListeners.delete(fn);
  };
}

function notifyMetaOverrideChanged(): void {
  overrideListeners.forEach((fn) => fn());
}

export function getMetaOverride(): PageMeta | null {
  return metaOverride;
}

/** Set (and immediately apply) an override, or pass null to clear it. */
export function setMetaOverride(meta: PageMeta | null): void {
  metaOverride = meta;
  if (meta) applyMeta(meta);
  notifyMetaOverrideChanged();
}

export function clearMetaOverride(): void {
  if (metaOverride === null) return;
  metaOverride = null;
  notifyMetaOverrideChanged();
}

const SUFFIX = "– StickerHub";

/** Base metadata for a route. Pack routes return the neutral loading
 *  title — the pack page replaces it with the real pack once loaded. */
export function routeMeta(route: Route, t: Dict, lang: Lang, categories: Category[]): PageMeta {
  switch (route.name) {
    case "home":
      return { title: t.seoHomeTitle, description: t.seoHomeDesc };
    case "explore": {
      const cat = route.categoryId ? categories.find((c) => c.id === route.categoryId) : undefined;
      const catName = cat ? (lang === "ar" ? cat.nameAr : cat.nameEn) : null;
      const q = route.query?.trim();
      if (q) {
        return {
          title: t.seoQueryTitle.replace("{query}", q),
          description: catName ? t.seoCategoryDesc.replace("{category}", catName) : t.seoExploreDesc,
        };
      }
      if (catName) {
        return { title: `${catName} ${SUFFIX}`, description: t.seoCategoryDesc.replace("{category}", catName) };
      }
      return { title: `${t.exploreTitle} ${SUFFIX}`, description: t.seoExploreDesc };
    }
    case "gallery":
      return { title: `${t.galleryTitle} ${SUFFIX}`, description: t.gallerySubtitle };
    case "pack":
      return { title: t.seoPackLoadingTitle, description: t.seoHomeDesc };
    case "upload":
      return { title: `${t.uploadTitle} ${SUFFIX}`, description: t.uploadSubtitle };
    case "maker":
      return route.sound
        ? { title: t.seoSoundTitle, description: t.seoSoundDesc }
        : { title: `${t.makerTitle} ${SUFFIX}`, description: t.seoMakerDesc };
    case "categories":
      return { title: `${t.categoriesTitle} ${SUFFIX}`, description: t.seoCategoriesDesc };
    case "creator":
      return { title: t.seoCreatorTitle, description: t.seoCreatorDesc };
    case "profile":
      return {
        title: `${route.tab === "favorites" ? t.myFavorites : route.tab === "following" ? t.followingTab : t.profile} ${SUFFIX}`,
        description: t.seoProfileDesc,
      };
    case "admin":
      return { title: `${t.navAdmin} ${SUFFIX}`, description: t.seoAdminDesc, noindex: true };
    case "notFound":
      return { title: t.seoNotFoundTitle, description: t.seoNotFoundDesc, noindex: true };
  }
}

/** Pack metadata from real pack data — same title format the Worker
 *  serves for direct loads (`${name} – StickerHub`). The description is
 *  the pack's own description (trimmed to 160 chars) or a localized
 *  fallback when the pack has none. */
export function packMeta(pack: Pack, t: Dict): PageMeta {
  const desc = pack.description.trim()
    ? pack.description.trim().slice(0, 160)
    : t.seoPackDescFallback.replace("{name}", pack.name);
  return { title: `${pack.name} ${SUFFIX}`, description: desc };
}

/** Metadata for a pack URL that resolves to nothing (deleted / never
 *  existed / not visible). Mirrors the Worker's 404 + noindex. */
export function packNotFoundMeta(t: Dict): PageMeta {
  return { title: t.seoNotFoundTitle, description: t.seoNotFoundDesc, noindex: true };
}

/** Creator metadata from real creator data — same title format as packs
 *  (`${name} – StickerHub`). The description is the creator's own bio
 *  (trimmed to 160 chars) or the localized fallback when they have none. */
export function creatorMeta(creator: { displayName: string; bio: string }, t: Dict): PageMeta {
  const desc = creator.bio.trim() ? creator.bio.trim().slice(0, 160) : t.seoCreatorDesc;
  return { title: `${creator.displayName} ${SUFFIX}`, description: desc };
}
