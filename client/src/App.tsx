// StickerHub app shell: bootstrap (profile/categories/settings), top nav,
// mobile bottom nav, language toggle (Arabic RTL default / English LTR).

import { lazy, Suspense, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Compass, Home, Images, LayoutGrid, ShieldCheck, UploadCloud, User, Wand2 } from "lucide-react";
import { api, onApiError } from "./api";
import { AppProvider, routeUrl, useApp, type Route } from "./lib";
import { dicts, type Lang } from "./i18n";
import { Footer, NotFoundView } from "./components";
import { useCloud } from "./supabase";
import { HomePage, ExplorePage, CategoriesPage } from "./pages-main";
import { GalleryPage } from "./pages-gallery";
import { PackDetailPage } from "./pages-pack";
import { ProfilePage } from "./pages-user";

// Heavy routes are split out of the first paint (H-7).
const MakerPage = lazy(() => import("./Maker").then((m) => ({ default: m.MakerPage })));
const UploadPage = lazy(() => import("./pages-upload").then((m) => ({ default: m.UploadPage })));
const AdminPage = lazy(() => import("./pages-admin").then((m) => ({ default: m.AdminPage })));

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="skeleton h-16 w-16 !rounded-full" />
    </div>
  );
}

function Shell() {
  const { t, lang, setLang, route, go, user, dir, toast } = useApp();

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  // Recovery-link arrival (?recovery=1) must land on the Account page,
  // where the new-password form lives — not on Home (v22, finding #1:
  // the form showed only after the user clicked 'حسابي'). Runs once.
  const { recoveryMode } = useCloud();
  const recoveryRedirectedRef = useRef(false);
  useEffect(() => {
    if (recoveryMode && !recoveryRedirectedRef.current) {
      recoveryRedirectedRef.current = true;
      if (route.name !== "profile") go({ name: "profile" });
    }
  }, [recoveryMode, route.name, go]);

  // Local API error handler: show the action's own error message as a toast.
  // (Replaces the host's failure-notice hook.) Identical errors are
  // throttled to one toast per 15 s: every failed query fires the handler
  // once per React Query retry, so an outage used to re-show the same red
  // toast over and over until it read as a permanent banner (v22, finding
  // #4). The first occurrence still surfaces immediately; different
  // messages are never suppressed.
  const lastApiErrorRef = useRef<{ message: string; at: number } | null>(null);
  useEffect(
    () =>
      onApiError((message) => {
        const now = Date.now();
        const last = lastApiErrorRef.current;
        if (last && last.message === message && now - last.at < 15_000) return;
        lastApiErrorRef.current = { message, at: now };
        toast(message, "err");
      }),
    [toast],
  );

  const navItems: Array<{ route: Route; label: string; icon: React.ReactNode; key: string }> = [
    { route: { name: "home" }, label: t.home, icon: <Home size={20} />, key: "home" },
    { route: { name: "explore" }, label: t.explore, icon: <Compass size={20} />, key: "explore" },
    { route: { name: "gallery" }, label: t.gallery, icon: <Images size={20} />, key: "gallery" },
    { route: { name: "maker" }, label: t.maker, icon: <Wand2 size={20} />, key: "maker" },
    { route: { name: "upload" }, label: t.upload, icon: <UploadCloud size={20} />, key: "upload" },
    { route: { name: "categories" }, label: t.navCategories, icon: <LayoutGrid size={20} />, key: "categories" },
    { route: { name: "profile" }, label: t.profile, icon: <User size={20} />, key: "profile" },
  ];
  const mobileNavItems = navItems.filter((i) => ["home", "explore", "gallery", "maker", "profile"].includes(i.key));
  const isActive = (key: string) =>
    route.name === key || (key === "explore" && route.name === "pack");

  return (
    <div dir={dir} className="min-h-screen">
      {/* Top bar */}
      <header className="glass sticky top-0 z-50 pt-safe">
        <div className="mx-auto flex max-w-6xl items-center gap-1 px-4 py-2.5 md:px-6">
          <nav className="hidden flex-1 items-center gap-1 md:flex" aria-label="main">
            {navItems.map((item) => (
              <a
                key={item.key}
                href={routeUrl(item.route)}
                onClick={(e) => {
                  e.preventDefault();
                  go(item.route);
                }}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold transition ${
                  isActive(item.key) ? "bg-[#25D366] text-[#04150a]" : "text-[var(--dim)] hover:bg-white/5 hover:text-white"
                }`}
              >
                {item.icon}
                {item.label}
              </a>
            ))}
            {user?.role === "admin" && (
              <a
                href={routeUrl({ name: "admin" })}
                onClick={(e) => {
                  e.preventDefault();
                  go({ name: "admin" });
                }}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold transition ${
                  route.name === "admin" ? "bg-[#35577D] text-white" : "text-[var(--dim)] hover:bg-white/5 hover:text-white"
                }`}
              >
                <ShieldCheck size={18} /> {t.navAdmin}
              </a>
            )}
          </nav>
          <span className="flex-1 text-sm font-black md:hidden">
            <span className="text-[#25D366]">●</span> {t.appTagline}
          </span>
          <div className="flex items-center gap-2">
            {user?.role === "admin" && (
              <a
                href={routeUrl({ name: "admin" })}
                aria-label={t.navAdmin}
                onClick={(e) => {
                  e.preventDefault();
                  go({ name: "admin" });
                }}
                className={`flex h-9 w-9 items-center justify-center rounded-full md:hidden ${route.name === "admin" ? "bg-[#35577D] text-white" : "glass-soft"}`}
              >
                <ShieldCheck size={17} />
              </a>
            )}
            <button
              type="button"
              className="glass-soft rounded-full px-3.5 py-1.5 text-sm font-black"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              aria-label={`${t.langToggle} — ${t.langSwitch}`}
            >
              {t.langToggle}
            </button>
            <a
              href={routeUrl({ name: "profile" })}
              className="hidden items-center gap-2 md:flex"
              onClick={(e) => {
                e.preventDefault();
                go({ name: "profile" });
              }}
              aria-label={t.profile}
            >
              {user?.avatarUrl ? (
                <img src={user.avatarUrl} alt="" className="h-9 w-9 rounded-full border border-[#25D366]/50 object-cover" />
              ) : user?.displayName ? (
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-sm font-black text-white">
                  {user.displayName.slice(0, 1)}
                </span>
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-sm font-black text-white">
                  <User size={18} />
                </span>
              )}
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-28 pt-5 md:px-6 md:pb-12">
        <Suspense fallback={<RouteFallback />}>
          {route.name === "home" && <HomePage />}
          {route.name === "explore" && (
            <ExplorePage
              key={`${route.categoryId ?? "all"}-${route.query ?? ""}`}
              initialCategoryId={route.categoryId ?? null}
              initialQuery={route.query ?? ""}
            />
          )}
          {route.name === "gallery" && <GalleryPage />}
          {route.name === "pack" && <PackDetailPage key={route.packId} packId={route.packId} />}
          {route.name === "upload" && <UploadPage />}
          {route.name === "maker" && <MakerPage key={route.sound ? "sound" : "pack"} />}
          {route.name === "categories" && <CategoriesPage />}
          {route.name === "profile" && <ProfilePage />}
          {route.name === "admin" && <AdminPage />}
          {route.name === "notFound" && <NotFoundView />}
        </Suspense>
      </main>

      <Footer />

      {/* Mobile bottom nav */}
      <nav className="glass fixed inset-x-0 bottom-0 z-50 pb-safe md:hidden" aria-label="mobile">
        <div className="grid grid-cols-5">
          {mobileNavItems.map((item) => (
            <a
              key={item.key}
              href={routeUrl(item.route)}
              onClick={(e) => {
                e.preventDefault();
                go(item.route);
              }}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-bold ${
                isActive(item.key) ? "text-[#25D366]" : "text-[var(--dim)]"
              }`}
            >
              {item.icon}
              {item.label}
            </a>
          ))}
        </div>
      </nav>
    </div>
  );
}

export function App() {
  const bootstrap = useQuery({ queryKey: ["bootstrap"], queryFn: () => api.getBootstrap({}) });
  if (bootstrap.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="skeleton h-16 w-16 !rounded-full" />
      </div>
    );
  }
  if (bootstrap.isError) {
    // Language for the error screen: same rule as the provider (?lang= wins,
    // then the saved preference, then Arabic).
    const param = new URLSearchParams(window.location.search).get("lang");
    const lang: Lang = param === "ar" || param === "en" ? param : ((localStorage.getItem("sh-lang") as Lang) || "ar");
    const t = dicts[lang];
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
        <p className="text-lg font-bold">{t.errorGeneric}</p>
        <button
          type="button"
          className="btn-primary rounded-full px-5 py-2.5 text-sm font-bold"
          onClick={() => void bootstrap.refetch()}
        >
          {t.retry}
        </button>
      </div>
    );
  }
  const data = bootstrap.data;
  return (
    <AppProvider
      user={data?.user ?? null}
      categories={data?.categories ?? []}
      settings={data?.settings ?? null}
    >
      <Shell />
    </AppProvider>
  );
}
