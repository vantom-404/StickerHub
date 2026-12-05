// Home, Explore, and Categories pages.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AudioWaveform, Cloud, Compass, Download, Film, Heart, Image, Search, Smartphone, Sparkles, TrendingUp, Users, Volume2, Wand2 } from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./fields";
import { COMPANION_APK_URL } from "./whatsappValidation";
import { safeExternalUrl, useApp, type Route, type Sticker } from "./lib";
import {
  fetchCloudStickers, fetchPublicCloudPacks, toggleCloudFavorite, useCloud,
} from "./supabase";
import { CategoryIcon, EmptyState, PackCard, SafeImg, SkeletonGrid, StickerLightbox, StickerTile } from "./components";


function SectionTitle({ title, action }: { title: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-3 mt-8 flex items-center justify-between">
      <h2 className="text-xl font-black">{title}</h2>
      {action}
    </div>
  );
}

/* --------------------- Supabase public cloud packs ------------------------ */
/* Published packs from Supabase, readable without signing in (RLS allows
 * anonymous select on published packs). Hidden entirely while the cloud
 * config is still loading; a clear notice shows when it is not configured. */

function CloudStickerThumb({ packId, alt }: { packId: number; alt: string }) {
  const q = useQuery({ queryKey: ["cloud-stickers", packId], queryFn: () => fetchCloudStickers(packId), staleTime: 60_000 });
  const first = q.data?.find((s) => s.imageUrl);
  if (!first?.imageUrl) {
    return (
      <div className="flex h-full items-center justify-center text-[var(--dim)]">
        <Cloud size={28} />
      </div>
    );
  }
  return <SafeImg src={first.imageUrl} alt={alt} width={512} height={512} className="h-full w-full object-contain p-2" loading="lazy" />;
}

function CloudPacksSection() {
  const { t, toast } = useApp();
  const { config, user } = useCloud();
  const [favIds, setFavIds] = useState<Set<number>>(new Set());
  const packsQ = useQuery({
    queryKey: ["cloud-public-packs"],
    queryFn: fetchPublicCloudPacks,
    enabled: !!config,
    // L-3: one fetch per load — a remount within 60 s reuses the cache
    // instead of firing the sticker_packs REST query again.
    staleTime: 60_000,
  });

  if (config === undefined) return null;

  const title = (
    <span className="flex items-center gap-2">
      <Cloud size={19} className="text-[#8EB69B]" />
      {t.cloudPacksTitle}
    </span>
  );

  if (config === null) {
    return (
      <>
        <SectionTitle title={title} />
        <div className="glass rounded-3xl p-5">
          <p className="font-black text-[#FFC531]">{t.cloudNotConfigured}</p>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{t.cloudNotConfiguredHint}</p>
        </div>
      </>
    );
  }

  const packs = packsQ.data ?? [];
  return (
    <>
      <SectionTitle title={title} />
      {packsQ.isPending ? (
        <SkeletonGrid count={4} />
      ) : packsQ.isError ? (
        <EmptyState text={(packsQ.error as Error)?.message ?? t.errorGeneric} />
      ) : packs.length === 0 ? (
        <EmptyState text={t.cloudEmpty} />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {packs.map((p) => {
            // ZIP links come from the DB: only render one when it passes the
            // https + trusted-host allow-list (v18/F8a).
            const safeZip = safeExternalUrl(p.zipUrl);
            return (
            <div key={p.id} className="glass card-hover overflow-hidden rounded-3xl">
              <div className="checker aspect-square">
                {p.coverUrl ? (
                  <SafeImg src={p.coverUrl} alt={p.name} width={512} height={512} className="h-full w-full object-contain p-2" loading="lazy" />
                ) : (
                  <CloudStickerThumb packId={p.id} alt={p.name} />
                )}
              </div>
              <div className="p-3">
                <p className="truncate text-sm font-extrabold">{p.name}</p>
                <p className="mt-0.5 truncate text-[11px] font-bold text-[var(--dim)]">
                  {t.by} {p.ownerName} · {p.stickerCount} {t.stickersCount}
                </p>
                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.myFavorites}
                    className={`flex h-8 w-8 items-center justify-center rounded-full ${favIds.has(p.id) ? "bg-[#dc2626] text-white" : "glass-soft"}`}
                    onClick={async () => {
                      if (!user) { toast(t.cloudNeedSignIn, "err"); return; }
                      try {
                        const nowFav = await toggleCloudFavorite({ userId: user.id, packId: p.id });
                        setFavIds((prev) => {
                          const next = new Set(prev);
                          if (nowFav) next.add(p.id); else next.delete(p.id);
                          return next;
                        });
                        toast(t.saved);
                      } catch (e) {
                        toast((e as Error).message, "err");
                      }
                    }}
                  >
                    <Heart size={14} />
                  </button>
                  {safeZip && (
                    <a
                      href={safeZip}
                      download
                      className="btn-primary flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs"
                      onClick={() => { void api.recordDownload({ packId: p.id, stickerId: null, kind: "pack_zip" }).catch(() => undefined); }}
                    >
                      <Download size={13} /> ZIP
                    </a>
                  )}
                  <span className="ms-auto flex items-center gap-1 text-[11px] font-bold text-[var(--dim)]">
                    <Download size={11} /> {p.downloadCount}
                  </span>
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </>
  );
}

export function HomePage() {
  const { t, go, categories, lang } = useApp();
  const [query, setQuery] = useState("");
  const [lightbox, setLightbox] = useState<Sticker | null>(null);
  const home = useQuery({ queryKey: ["home"], queryFn: () => api.getHome({}) });
  const data = home.data;

  const floatStickers = (data?.recentStickers ?? []).filter((s) => s.url).slice(0, 4);

  return (
    <div className="fade-up">
      {/* Hero — 2.1: re-toned to the concept's dark-green hero card; the
          live headline, search, CTAs, stats and preview column are unchanged. */}
      <section className="relative overflow-hidden rounded-[2rem] px-5 py-8 md:grid md:grid-cols-[1.15fr_1fr] md:items-center md:gap-8 md:px-10 md:py-12" style={{ background: "linear-gradient(135deg, #0E3B2C 0%, #0B2B22 55%, #0B1020 100%)" }}>
        <div className="relative z-10 max-w-xl">
          <span className="glass-soft inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold text-[#25D366]">
            <Sparkles size={13} /> StickerHub
          </span>
          <h1 className="mt-4 text-3xl font-black leading-snug md:text-5xl md:leading-tight">{t.heroTitle}</h1>
          <p className="mt-3 text-sm leading-relaxed text-[#CBD5E1] md:text-base">{t.heroSubtitle}</p>
          <form
            className="glass mt-5 flex items-center gap-2 rounded-full p-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              go({ name: "explore", query });
            }}
          >
            <Search size={18} className="ms-2 shrink-0 text-[var(--dim)]" />
            <input
              {...FIELDS.listPacks.query}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.heroSearchPlaceholder}
              aria-label={t.heroSearchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--dim)]"
            />
            <button type="submit" className="btn-primary shrink-0 rounded-full px-4 py-2 text-sm">
              {t.explore}
            </button>
          </form>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="btn-accent flex items-center gap-2 rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "maker" })}>
              <Wand2 size={16} /> {t.heroCtaMaker}
            </button>
            <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "gallery" })}>
              🖼️ {t.galleryTitle}
            </button>
            <button type="button" className="glass-soft rounded-full px-5 py-2.5 text-sm font-bold" onClick={() => go({ name: "explore" })}>
              {t.heroCtaExplore}
            </button>
          </div>
          {data && (
            <div className="mt-6 flex flex-wrap gap-4 text-center">
              {[
                { n: data.totals.packs, label: t.statPacks, icon: <Sparkles size={15} /> },
                { n: data.totals.stickers, label: t.statStickers, icon: <Smile2 /> },
                { n: data.totals.downloads, label: t.statDownloads, icon: <Download size={15} /> },
                { n: data.totals.users, label: t.statUsers, icon: <Users size={15} /> },
              ].map((s, i) => (
                <div key={i} className="glass-soft rounded-2xl px-4 py-2.5">
                  <div className="flex items-center justify-center gap-1 text-lg font-black text-[#25D366]">{s.icon}{s.n}</div>
                  <div className="text-[11px] font-bold text-[var(--dim)]">{s.label}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        {/* Live preview column (H-16): real stickers from the home data,
            or the site icon + a first-sticker CTA while there are none. */}
        <div className="relative z-10 mt-8 md:mt-0">
          {home.isPending ? (
            <div className="grid grid-cols-3 gap-3 md:grid-cols-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton aspect-square w-full" />
              ))}
            </div>
          ) : floatStickers.length > 0 ? (
            <div className="grid grid-cols-4 gap-3 md:grid-cols-2">
              {floatStickers.map((s, i) => (
                <div key={s.id} className="glass-soft floaty overflow-hidden rounded-3xl" style={{ animationDelay: `${i * 0.7}s` }}>
                  <SafeImg
                    src={s.url ?? ""}
                    alt={s.name || "sticker"}
                    width={512}
                    height={512}
                    className="aspect-square w-full object-contain p-2"
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 text-center">
              <img src="/og-image.jpg" alt="StickerHub" width={1200} height={630} className="w-full max-w-sm rounded-3xl border border-white/20" />
              <p className="text-sm font-bold text-[#CBD5E1]">{t.heroPreviewEmpty}</p>
              <button type="button" className="btn-accent flex items-center gap-2 rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "maker" })}>
                <Wand2 size={16} /> {t.heroCtaMaker}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Short SEO copy block (M-1). */}
      <p className="mt-5 text-center text-sm leading-relaxed text-[var(--dim)]">{t.seoIntro}</p>

      {/* 2.1: concept action cards — "What will you do today?" All four
          link to existing flows. 3.2: "Video to Sticker" now opens the
          Maker's video frame picker (pick a frame → sticker); the
          "Sound" card still opens SoundMaker. */}
      <section aria-label={t.homeActionsTitle}>
        <SectionTitle title={t.homeActionsTitle} />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {([
            { icon: <Image size={26} />, title: t.actionPhotoTitle, hint: t.actionPhotoHint, route: { name: "maker" } },
            { icon: <Film size={26} />, title: t.actionVideoTitle, hint: t.actionVideoHint, route: { name: "maker", video: true } },
            { icon: <AudioWaveform size={26} />, title: t.actionSoundTitle, hint: t.actionSoundHint, route: { name: "maker", sound: true } },
            { icon: <Compass size={26} />, title: t.actionDiscoverTitle, hint: t.actionDiscoverHint, route: { name: "explore" } },
          ] as Array<{ icon: React.ReactNode; title: string; hint: string; route: Route }>).map((a) => (
            <button key={a.title} type="button" onClick={() => go(a.route)} className="glass card-hover rounded-3xl p-5 text-center">
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#25D366]/15 text-[#25D366]">{a.icon}</span>
              <span className="mt-3 block text-base font-extrabold">{a.title}</span>
              <span className="mt-0.5 block text-xs font-bold text-[var(--dim)]">{a.hint}</span>
            </button>
          ))}
        </div>
      </section>

      {/* 2.4: App download block — APK-direct (no Play listing yet).
          Placed right after the action cards so the app is discoverable
          from the homepage, not only inside the native-add panel. The
          APK is served as a Worker asset (/downloads/); the link is a
          plain anchor so the browser downloads the file. Copy is honest:
          direct APK, Play Protect "install anyway" note, no Play claim. */}
      <section aria-label={t.appDownloadTitle} className="relative mt-8 flex flex-col gap-4 overflow-hidden rounded-[2rem] p-5 md:flex-row md:items-center md:gap-6 md:p-7" style={{ background: "linear-gradient(135deg, #0E3B2C 0%, #0B2B22 55%, #0B1020 100%)" }}>
        <img src="/icons/icon-192x192.png" alt="StickerHub" width={192} height={192} className="h-20 w-20 shrink-0 rounded-3xl border border-white/20" />
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-xl font-black md:text-2xl"><Smartphone size={21} className="shrink-0 text-[#25D366]" />{t.appDownloadTitle}</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[#CBD5E1]">{t.appDownloadSubtitle}</p>
          <p className="mt-1.5 text-xs font-bold text-[#25D366]">{t.appDownloadMeta}</p>
          <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">{t.appDownloadWhatsNew}</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.appDownloadNote}</p>
        </div>
        <a href={COMPANION_APK_URL} download="stickerhub-v1.9.0.apk" className="btn-accent flex shrink-0 items-center justify-center gap-2 rounded-full px-6 py-3 text-sm">
          <Download size={16} /> {t.appDownloadButton}
        </a>
      </section>

      {/* Categories */}
      <SectionTitle title={t.categoriesTitle} action={
        <button type="button" className="text-sm font-bold text-[#25D366]" onClick={() => go({ name: "categories" })}>{t.seeAll}</button>
      } />
      <div className="cat-fade flex gap-2.5 overflow-x-auto pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {categories.map((c) => (
          <button
            key={c.id}
            type="button"
            className="glass-soft card-hover flex shrink-0 items-center gap-2 rounded-full px-4 py-2.5 text-sm font-bold"
            onClick={() => go({ name: "explore", categoryId: c.id })}
          >
            <span className="text-[#25D366]"><CategoryIcon icon={c.icon} size={17} /></span>
            {lang === "ar" ? c.nameAr : c.nameEn}
          </button>
        ))}
      </div>

      {home.isPending && <div className="mt-8"><SkeletonGrid count={8} /></div>}
      {home.isError && <div className="mt-8"><EmptyState text={t.errorGeneric} /></div>}
      {data && (
        <>
          {/* 2.1: Most Popular first, right after the action cards — the
              concept's "الأكثر شعبية" row, fed by the real getHome data. */}
          {data.topDownloaded.length > 0 && (
            <>
              <SectionTitle title={<span className="flex items-center gap-2"><TrendingUp size={19} className="text-[#25D366]" />{t.topDownloadedTitle}</span>} />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {data.topDownloaded.map((p) => <PackCard key={p.id} pack={p} />)}
              </div>
            </>
          )}
          {data.featured.length > 0 && (
            <>
              <SectionTitle title={t.featuredTitle} />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {data.featured.map((p) => <PackCard key={p.id} pack={p} />)}
              </div>
            </>
          )}
          <SectionTitle title={t.latestTitle} action={
            <button type="button" className="text-sm font-bold text-[#25D366]" onClick={() => go({ name: "explore" })}>{t.seeAll}</button>
          } />
          {data.latest.length === 0 ? (
            <EmptyState
              text={t.emptyPacks}
              action={
                <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "maker" })}>
                  {t.heroCtaMaker}
                </button>
              }
            />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {data.latest.map((p) => <PackCard key={p.id} pack={p} />)}
            </div>
          )}
          {data.recentStickers.length > 0 && (
            <>
              <SectionTitle title={t.recentStickersTitle} action={
                <button type="button" className="text-sm font-bold text-[#25D366]" onClick={() => go({ name: "gallery" })}>{t.gallery} ←</button>
              } />
              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
                {data.recentStickers.map((s) => <StickerTile key={s.id} sticker={s} onOpen={setLightbox} />)}
              </div>
            </>
          )}
          {data.topLiked.length > 0 && (
            <>
              <SectionTitle title={<span className="flex items-center gap-2"><Heart size={19} className="text-[#8EB69B]" />{t.topLikedTitle}</span>} />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {data.topLiked.map((p) => <PackCard key={p.id} pack={p} />)}
              </div>
            </>
          )}
        </>
      )}
      <CloudPacksSection />
      {lightbox && <StickerLightbox sticker={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

function Smile2() {
  return <Sparkles size={15} />;
}

type ExploreType = "all" | "static" | "animated" | "audio";
type ExploreSort = "newest" | "popular" | "liked";

export function ExplorePage({ initialCategoryId, initialQuery }: { initialCategoryId?: number | null; initialQuery?: string }) {
  const { t, go, categories, lang } = useApp();
  const [view, setView] = useState<"packs" | "stickers">("packs");
  const [query, setQuery] = useState(initialQuery ?? "");
  const [type, setType] = useState<ExploreType>("all");
  const [sort, setSort] = useState<ExploreSort>("newest");
  const [categoryId, setCategoryId] = useState<number | null>(initialCategoryId ?? null);
  const [lightbox, setLightbox] = useState<Sticker | null>(null);

  // The "ملصقات صوتية" category has no sound packs: WhatsApp makes sound
  // stickers itself from a video. Surface the Maker's sound step here
  // instead of a fake sound-pack listing.
  const audioCategory = categories.find(
    (c) => c.nameAr === "ملصقات صوتية" || c.nameEn.toLowerCase().includes("sound"),
  );
  const isAudioCategory = audioCategory != null && categoryId === audioCategory.id;

  const packsQ = useQuery({
    queryKey: ["packs", query, type, sort, categoryId],
    queryFn: () => api.listPacks({ query, type, sort, categoryId, scope: "public", limit: 40 }),
    enabled: view === "packs",
  });
  const stickersQ = useQuery({
    queryKey: ["stickers", query, type, sort],
    queryFn: () => api.listStickers({ query, type, sort, scope: "public", limit: 48 }),
    enabled: view === "stickers",
  });

  const typeBtn = (v: ExploreType, label: string) => (
    <button
      key={v}
      type="button"
      className={`rounded-full px-4 py-2 text-sm font-bold transition ${type === v ? "btn-primary" : "glass-soft"}`}
      onClick={() => setType(v)}
    >
      {label}
    </button>
  );

  return (
    <div className="fade-up">
      <h1 className="text-2xl font-black md:text-3xl">{t.exploreTitle}</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">{t.exploreSubtitle}</p>

      <div className="glass mt-5 flex items-center gap-2 rounded-full p-1.5">
        <Search size={18} className="ms-2 shrink-0 text-[var(--dim)]" />
        <input
          {...FIELDS.listPacks.query}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.searchPlaceholder}
          aria-label={t.searchPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--dim)]"
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="glass-soft flex rounded-full p-1">
          <button type="button" className={`rounded-full px-4 py-1.5 text-sm font-bold ${view === "packs" ? "btn-primary" : ""}`} onClick={() => setView("packs")}>
            {t.viewPacks}
          </button>
          <button type="button" className={`rounded-full px-4 py-1.5 text-sm font-bold ${view === "stickers" ? "btn-primary" : ""}`} onClick={() => setView("stickers")}>
            {t.viewStickers}
          </button>
        </div>
        {typeBtn("all", t.filterAll)}
        {typeBtn("static", t.filterStatic)}
        {typeBtn("animated", t.filterAnimated)}
        {typeBtn("audio", t.filterAudio)}
        <select
          value={categoryId ?? ""}
          onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}
          aria-label={t.allCategories}
          className="glass-soft rounded-full px-3 py-2 text-sm font-bold outline-none"
        >
          <option value="">{t.allCategories}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{lang === "ar" ? c.nameAr : c.nameEn}</option>
          ))}
        </select>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as ExploreSort)}
          aria-label="sort"
          className="glass-soft rounded-full px-3 py-2 text-sm font-bold outline-none"
        >
          <option value="newest">{t.sortNewest}</option>
          <option value="popular">{t.sortPopular}</option>
          <option value="liked">{t.sortLiked}</option>
        </select>
      </div>

      {isAudioCategory && (
        <div className="glass mt-5 flex flex-col gap-3 rounded-3xl p-5 sm:flex-row sm:items-center">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#25D366]/15 text-[#25D366]">
            <Volume2 size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-black">{t.soundCategoryTitle}</h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{t.soundCategoryText}</p>
          </div>
          <button type="button" className="btn-primary shrink-0 rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "maker", sound: true })}>
            {t.soundCategoryCta}
          </button>
        </div>
      )}

      <div className="mt-6">
        {view === "packs" && (
          <>
            {packsQ.isPending && <SkeletonGrid count={8} />}
            {packsQ.data && packsQ.data.packs.length === 0 && <EmptyState text={t.emptyPacks} />}
            {packsQ.data && packsQ.data.packs.length > 0 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {packsQ.data.packs.map((p) => <PackCard key={p.id} pack={p} />)}
              </div>
            )}
          </>
        )}
        {view === "stickers" && (
          <>
            {stickersQ.isPending && <SkeletonGrid count={12} aspect="aspect-square" />}
            {stickersQ.data && stickersQ.data.stickers.length === 0 && <EmptyState text={t.emptyStickers} />}
            {stickersQ.data && stickersQ.data.stickers.length > 0 && (
              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
                {stickersQ.data.stickers.map((s) => <StickerTile key={s.id} sticker={s} onOpen={setLightbox} />)}
              </div>
            )}
          </>
        )}
      </div>
      {lightbox && <StickerLightbox sticker={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

export function CategoriesPage() {
  const { t, go, categories, lang } = useApp();
  const packsQ = useQuery({ queryKey: ["packs-all-cats"], queryFn: () => api.listPacks({ query: "", type: "all", sort: "newest", categoryId: null, scope: "public", limit: 60 }) });
  const counts = new Map<number, number>();
  for (const p of packsQ.data?.packs ?? []) {
    if (p.categoryId) counts.set(p.categoryId, (counts.get(p.categoryId) ?? 0) + 1);
  }
  // M-22: empty categories get a short line on the tile, plus one CTA below
  // the grid inviting the first publisher.
  const emptyCount = categories.filter((c) => (counts.get(c.id) ?? 0) === 0).length;
  return (
    <div className="fade-up">
      <h1 className="text-2xl font-black md:text-3xl">{t.categoriesPageTitle}</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">{t.categoriesPageSub}</p>
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {categories.map((c, i) => {
          const n = counts.get(c.id) ?? 0;
          return (
          <button
            key={c.id}
            type="button"
            className="glass card-hover rounded-3xl p-5 text-center"
            onClick={() => go({ name: "explore", categoryId: c.id })}
          >
            <span
              className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl text-white"
              style={{ background: `linear-gradient(135deg, ${i % 2 ? "#35577D" : "#25D366"}, ${i % 2 ? "#141E30" : "#159947"})` }}
            >
              <CategoryIcon icon={c.icon} size={26} />
            </span>
            <span className="mt-3 block text-base font-extrabold">{lang === "ar" ? c.nameAr : c.nameEn}</span>
            <span className="mt-0.5 block text-xs font-bold text-[var(--dim)]">
              {n} {t.packsCount}
            </span>
            {packsQ.data && n === 0 && (
              <span className="mt-1 block text-[11px] font-bold text-[#8EB69B]">{t.categoryEmpty}</span>
            )}
          </button>
          );
        })}
      </div>
      {packsQ.data && emptyCount > 0 && (
        <div className="glass-soft mt-5 flex flex-col items-center gap-3 rounded-3xl px-6 py-5 text-center sm:flex-row sm:justify-between sm:text-start">
          <p className="text-sm font-bold text-[var(--dim)]">{t.categoryEmptyCta}</p>
          <button type="button" className="btn-primary shrink-0 rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "maker" })}>
            {t.heroCtaMaker}
          </button>
        </div>
      )}
    </div>
  );
}
