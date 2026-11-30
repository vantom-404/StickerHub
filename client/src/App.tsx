// StickerHub app shell: bootstrap (profile/categories/settings), top nav,
// mobile bottom nav, language toggle (Arabic RTL default / English LTR).

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Compass, Home, Images, LayoutGrid, ShieldCheck, UploadCloud, User, Wand2 } from "lucide-react";
import { api, onApiError } from "./api";
import { AppProvider, useApp, type Route } from "./lib";
import { HomePage, ExplorePage, CategoriesPage } from "./pages-main";
import { GalleryPage } from "./pages-gallery";
import { PackDetailPage, UploadPage } from "./pages-pack";
import { MakerPage } from "./Maker";
import { ProfilePage, AdminPage } from "./pages-user";

function Shell() {
  const { t, lang, setLang, route, go, user, dir, toast } = useApp();

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  // Local API error handler: show the action's own error message as a toast.
  // (Replaces the host's failure-notice hook.)
  useEffect(() => onApiError((message) => toast(message, "err")), [toast]);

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
              <button
                key={item.key}
                type="button"
                onClick={() => go(item.route)}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold transition ${
                  isActive(item.key) ? "bg-[#25D366] text-[#04150a]" : "text-[var(--dim)] hover:bg-white/5 hover:text-white"
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
            {user?.role === "admin" && (
              <button
                type="button"
                onClick={() => go({ name: "admin" })}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold transition ${
                  route.name === "admin" ? "bg-[#35577D] text-white" : "text-[var(--dim)] hover:bg-white/5 hover:text-white"
                }`}
              >
                <ShieldCheck size={18} /> {t.navAdmin}
              </button>
            )}
          </nav>
          <span className="flex-1 text-sm font-black md:hidden">
            <span className="text-[#25D366]">●</span> {t.appTagline}
          </span>
          <div className="flex items-center gap-2">
            {user?.role === "admin" && (
              <button
                type="button"
                aria-label={t.navAdmin}
                onClick={() => go({ name: "admin" })}
                className={`flex h-9 w-9 items-center justify-center rounded-full md:hidden ${route.name === "admin" ? "bg-[#35577D] text-white" : "glass-soft"}`}
              >
                <ShieldCheck size={17} />
              </button>
            )}
            <button
              type="button"
              className="glass-soft rounded-full px-3.5 py-1.5 text-sm font-black"
              onClick={() => setLang(lang === "ar" ? "en" : "ar")}
              aria-label="language"
            >
              {t.langToggle}
            </button>
            <button type="button" className="hidden items-center gap-2 md:flex" onClick={() => go({ name: "profile" })} aria-label={t.profile}>
              {user?.avatarUrl ? (
                <img src={user.avatarUrl} alt="" className="h-9 w-9 rounded-full border border-[#25D366]/50 object-cover" />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-sm font-black text-white">
                  {(user?.displayName ?? "?").slice(0, 1)}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-28 pt-5 md:px-6 md:pb-12">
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
        {route.name === "maker" && <MakerPage />}
        {route.name === "categories" && <CategoriesPage />}
        {route.name === "profile" && <ProfilePage />}
        {route.name === "admin" && <AdminPage />}
      </main>

      {/* Mobile bottom nav */}
      <nav className="glass fixed inset-x-0 bottom-0 z-50 pb-safe md:hidden" aria-label="mobile">
        <div className="grid grid-cols-5">
          {mobileNavItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => go(item.route)}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-bold ${
                isActive(item.key) ? "text-[#25D366]" : "text-[var(--dim)]"
              }`}
            >
              {item.icon}
              {item.label}
            </button>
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
