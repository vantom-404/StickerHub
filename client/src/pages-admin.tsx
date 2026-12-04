// Admin dashboard (stats + storage usage, review queue, users, reports,
// categories, settings). Split out of pages-user.tsx in v22 so the admin
// code lazy-loads instead of shipping on first paint (H-7).

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3, Check, Cloud, Download, Eye, Flag, Folder, HardDrive, Heart, KeyRound, Pencil, Plus,
  Search, Settings2, ShieldCheck, Sticker as StickerIcon, Trash2, Users, X,
} from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./fields";
import { formatBytes, useApp } from "./lib";
import { CategoryIcon, EmptyState, SafeImg, SkeletonGrid } from "./components";

const FREE_STORAGE_BUDGET = 1024 * 1024 * 1024; // 1 GB free-tier reference budget

/* ---------------------------------- admin ---------------------------------- */

export function AdminPage() {
  const { t, toast, confirm, categories, settings, user, go } = useApp();
  const queryClient = useQueryClient();
  const dashQ = useQuery({ queryKey: ["admin-dash"], queryFn: () => api.adminGetDashboard({}), enabled: !!user });
  // Reports + stats come from the single admin-dash query: refetch it when
  // the admin view mounts (a report filed elsewhere must not sit stale
  // behind the cache) and whenever the admin switches the Reports filter,
  // which is the interaction that re-opens the Reports section (v22,
  // finding #6 — the data was always fine, only the refetch was missing).
  useEffect(() => {
    if (!user) return;
    queryClient.invalidateQueries({ queryKey: ["admin-dash"] });
  }, [user, queryClient]);
  const [catNameAr, setCatNameAr] = useState("");
  const [catNameEn, setCatNameEn] = useState("");
  const [catIcon, setCatIcon] = useState("sparkles");
  const [editingCat, setEditingCat] = useState<number | null>(null);
  const [maxStickers, setMaxStickers] = useState(settings?.maxStickersPerPack ?? 30);
  const [maxStickerBytes, setMaxStickerBytes] = useState(settings?.maxStickerBytes ?? 2097152);
  const [maxAudioBytes, setMaxAudioBytes] = useState(settings?.maxAudioBytes ?? 5242880);
  const [reportFilter, setReportFilter] = useState<"all" | "open" | "resolved" | "dismissed">("all");
  // Re-fetch the dashboard (reports + stats) when the admin switches the
  // Reports filter — the interaction that re-opens the Reports section
  // (v22, finding #6). The first run is skipped: mount already refetches.
  const firstFilterRun = useRef(true);
  useEffect(() => {
    if (firstFilterRun.current) {
      firstFilterRun.current = false;
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["admin-dash"] });
  }, [reportFilter, queryClient]);
  // Inline confirm for the per-user password reset (v22, finding #5):
  // the shared confirm dialog's red button says "نعم، احذف" (t.confirmDelete),
  // which is wrong for sending a reset link — this row has its own "أرسل"
  // button instead. The shared dialog is untouched, so delete flows keep
  // saying "نعم، احذف".
  const [resetPwUserId, setResetPwUserId] = useState<string | null>(null);
  const [userQuery, setUserQuery] = useState("");
  const [banningId, setBanningId] = useState<string | null>(null);
  const [banReasonInput, setBanReasonInput] = useState("");

  const reviewMut = useMutation({
    mutationFn: async (args: { packId: number; action: "publish" | "reject" | "feature" | "unfeature" }) => api.adminReviewPack(args),
    onSuccess: (data) => {
      queryClient.invalidateQueries();
      toast(t.saved);
      // Publish-time WhatsApp warnings (warn only — the publish already
      // succeeded): name the failing rules so the admin can fix the pack.
      const warnings = data?.whatsappWarnings ?? [];
      if (warnings.length > 0) {
        const labels: Record<string, string> = {
          count: t.waRuleCount,
          dimensions: t.waRuleDimensions,
          staticSize: t.waRuleStaticSize,
          animatedSize: t.waRuleAnimatedSize,
          mixed: t.waRuleMixed,
          emoji: t.waRuleEmoji,
        };
        const list = warnings.map((w) => labels[w] ?? w).join("، ");
        toast(t.waAdminPublishWarn.replace("{list}", list), "err");
      }
    },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const deletePackMut = useMutation({
    mutationFn: async (packId: number) => api.deletePack({ packId }),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const reportMut = useMutation({
    mutationFn: async (args: { reportId: number; status: "resolved" | "dismissed" }) => api.adminResolveReport(args),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => toast((e as Error).message, "err"),
  });
  const catMut = useMutation({
    mutationFn: async () => api.adminSaveCategory({ id: editingCat, nameAr: catNameAr.trim(), nameEn: catNameEn.trim(), icon: catIcon }),
    onSuccess: () => { queryClient.invalidateQueries(); setCatNameAr(""); setCatNameEn(""); setEditingCat(null); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const catDelMut = useMutation({
    mutationFn: async (id: number) => api.adminDeleteCategory({ id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => toast((e as Error).message, "err"),
  });
  const settingsMut = useMutation({
    mutationFn: async () => api.adminUpdateSettings({ maxStickersPerPack: maxStickers, maxStickerBytes, maxAudioBytes }),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.settingsSaved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const roleMut = useMutation({
    mutationFn: async (args: { userId: string; role: "admin" | "member" }) => api.adminSetUserRole(args),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const banMut = useMutation({
    mutationFn: async (args: { userId: string; reason: string }) => api.adminBanUser(args),
    onSuccess: () => { queryClient.invalidateQueries(); setBanningId(null); setBanReasonInput(""); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const unbanMut = useMutation({
    mutationFn: async (userId: string) => api.adminUnbanUser({ userId }),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  const deleteUserMut = useMutation({
    mutationFn: async (userId: string) => api.adminDeleteUser({ userId }),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  // v20: per-user password reset (recovery email, never the password itself).
  const resetPwMut = useMutation({
    mutationFn: async (userId: string) => api.adminResetUserPassword({ userId }),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.adminResetPasswordSent); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  // v20: Storage file manager state.
  const [storageBucket, setStorageBucket] = useState<"sticker-images" | "sticker-packs" | "user-avatars">("sticker-images");
  const [storagePrefix, setStoragePrefix] = useState("");
  const storageQ = useQuery({
    queryKey: ["admin-storage", storageBucket, storagePrefix],
    queryFn: () => api.adminListStorage({ bucket: storageBucket, prefix: storagePrefix, limit: 50, offset: 0 }),
    enabled: !!user,
  });
  const delFileMut = useMutation({
    mutationFn: async (args: { bucket: "sticker-images" | "sticker-packs" | "user-avatars"; key: string }) =>
      api.adminDeleteStorageFile(args),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });
  // v20: security-events feed.
  const secEventsQ = useQuery({
    queryKey: ["admin-security-events"],
    queryFn: () => api.adminListSecurityEvents({ limit: 20 }),
    enabled: !!user,
  });

  if (!user) return <EmptyState text={t.adminLoginRequired} />;
  if (dashQ.isPending) return <SkeletonGrid count={4} aspect="aspect-video" />;
  if (dashQ.isError || !dashQ.data) return <EmptyState text={(dashQ.error as Error)?.message ?? t.errorGeneric} />;
  const d = dashQ.data;
  const adminCount = d.users.filter((u) => u.role === "admin").length;
  const filteredUsers = d.users.filter((u) => {
    const q = userQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      u.displayName.toLowerCase().includes(q) ||
      u.username.toLowerCase().includes(q) ||
      (u.email ?? "").toLowerCase().includes(q)
    );
  });
  const filteredReports = d.reports.filter((r) => reportFilter === "all" || r.status === reportFilter);
  const reportStatusLabel = (s: string) =>
    s === "open" ? t.adminFilterOpen : s === "resolved" ? t.adminFilterResolved : s === "dismissed" ? t.adminFilterDismissed : s;
  const storagePct = Math.min(100, Math.round((d.stats.storageBytes / FREE_STORAGE_BUDGET) * 100));

  const statCards = [
    { icon: <Users size={18} />, label: t.adminUsers, value: d.stats.users },
    { icon: <BarChart3 size={18} />, label: t.statPacks, value: d.stats.packs },
    { icon: <StickerIcon size={18} />, label: t.statStickers, value: d.stats.stickers },
    { icon: <Check size={18} />, label: t.statusPublished, value: d.stats.publishedPacks },
    { icon: <Download size={18} />, label: t.statDownloads, value: d.stats.downloads },
    { icon: <Heart size={18} />, label: t.likes, value: d.stats.likes },
    { icon: <Flag size={18} />, label: t.adminReports, value: d.stats.openReports },
  ];

  return (
    <div className="fade-up">
      <h1 className="flex items-center gap-2 text-2xl font-black md:text-3xl">
        <ShieldCheck className="text-[#25D366]" /> {t.adminTitle}
      </h1>

      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
        {statCards.map((c, i) => (
          <div key={i} className="glass rounded-3xl p-4 text-center">
            <span className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-[#25D366]/15 text-[#25D366]">{c.icon}</span>
            <p className="mt-2 text-2xl font-black">{c.value}</p>
            <p className="text-[11px] font-bold text-[var(--dim)]">{c.label}</p>
          </div>
        ))}
      </div>

      {/* Storage / free-tier usage */}
      <div className="glass mt-4 rounded-3xl p-5">
        <h2 className="flex items-center gap-2 text-base font-black"><HardDrive size={17} className="text-[#8EB69B]" /> {t.adminSettings} — Storage</h2>
        <div className="mt-3 flex items-center gap-3">
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-white/10">
            <div className={`h-full rounded-full ${storagePct >= 80 ? "bg-[#dc2626]" : "bg-[#25D366]"}`} style={{ width: `${Math.max(2, storagePct)}%` }} />
          </div>
          <span className="text-sm font-black">{formatBytes(d.stats.storageBytes)} / 1 GB</span>
        </div>
        <p className="mt-2 text-xs font-bold text-[var(--dim)]">
          {d.stats.storageSource === "real" ? t.adminStorageReal : t.adminStorageEstimated}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
          {storagePct >= 80
            ? "⚠ التخزين يقترب من حد الخطة المجانية — احذف الحزم القديمة أو ارفع الحدود بحذر."
            : "التخزين الحالي ضمن حدود الخطة المجانية. تتم معالجة الصور (تغيير الحجم، WebP، إزالة الخلفية الأساسية) داخل متصفح المستخدم لتقليل تكلفة الخادم إلى الصفر."}
        </p>
        <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-[var(--dim)]">
          <Cloud size={13} className="mt-0.5 shrink-0" />
          بنية صفرية التكلفة: استضافة وتخزين وقاعدة بيانات على خطط مجانية، ومعالجة الصور في المتصفح (Canvas) دون خوادم مدفوعة أو واجهات ذكاء اصطناعي مدفوعة. ملفات النشر الجاهزة (SQL + Cloudflare Pages/Workers/R2 + README) موجودة في مجلد deploy داخل المشروع.
        </p>

        {/* Storage file manager (v20): browse buckets and delete orphaned files */}
        <div className="mt-4 border-t border-white/10 pt-4">
          <h3 className="text-sm font-black">{t.adminStorageTitle}</h3>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(["sticker-images", "sticker-packs", "user-avatars"] as const).map((b) => (
              <button key={b} type="button" className={`rounded-full px-3 py-1 text-xs font-bold ${storageBucket === b ? "btn-primary" : "glass-soft"}`}
                onClick={() => { setStorageBucket(b); setStoragePrefix(""); }}>
                {b}
              </button>
            ))}
          </div>
          {storagePrefix && (
            <button type="button" className="glass-soft mt-2 rounded-full px-3 py-1 text-xs font-bold"
              onClick={() => setStoragePrefix(storagePrefix.split("/").slice(0, -1).join("/"))}>
              ← {t.adminStorageBack} · {storagePrefix}
            </button>
          )}
          <div className="mt-2 space-y-1.5">
            {storageQ.isPending && <p className="text-sm text-[var(--dim)]">…</p>}
            {storageQ.data && storageQ.data.entries.length === 0 && <p className="text-sm text-[var(--dim)]">{t.adminStorageEmpty}</p>}
            {storageQ.data?.entries.map((f) => (
              <div key={f.key} className="glass-soft flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2 text-sm">
                {f.isFolder ? (
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-start font-bold"
                    onClick={() => setStoragePrefix(f.key)}>
                    <Folder size={14} className="shrink-0" /> {f.name}/
                  </button>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate font-bold">{f.name}</span>
                    <span className="text-xs text-[var(--dim)]">{formatBytes(f.size)}</span>
                    {f.referencedBy && (
                      <span className="rounded-full bg-[#FFC531]/20 px-2 py-0.5 text-[11px] font-bold text-[#FFC531]">{t.adminStorageReferenced}</span>
                    )}
                    <button type="button" aria-label={t.adminStorageDeleteFile}
                      className="glass-soft flex h-8 w-8 items-center justify-center rounded-full text-[#f87171]"
                      disabled={delFileMut.isPending || !!f.referencedBy}
                      title={f.referencedBy ? t.adminStorageReferenced : t.adminStorageDeleteFile}
                      onClick={async () => { if (await confirm(t.adminStorageDeleteConfirm)) delFileMut.mutate({ bucket: storageBucket, key: f.key }); }}>
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Pending review */}
      <h2 className="mb-3 mt-8 text-xl font-black">{t.adminPending} ({d.pendingPacks.length})</h2>
      {d.pendingPacks.length === 0 ? (
        <EmptyState text={t.adminNoPending} />
      ) : (
        <div className="space-y-2.5">
          {d.pendingPacks.map((p) => (
            <div key={p.id} className="glass flex flex-wrap items-center gap-3 rounded-3xl p-3">
              <div className="checker h-16 w-16 shrink-0 overflow-hidden rounded-2xl">
                {p.coverUrl && <SafeImg src={p.coverUrl} alt="" width={512} height={512} className="h-full w-full object-contain p-1" />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-extrabold">{p.name}</p>
                <p className="text-xs text-[var(--dim)]">{t.by} {p.ownerName} · {p.stickerCount} {t.stickersCount}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="glass-soft flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-bold" onClick={() => go({ name: "pack", packId: p.id })}>
                  <Eye size={13} /> {t.adminViewPack}
                </button>
                <button type="button" className="btn-primary rounded-full px-3.5 py-1.5 text-xs" onClick={() => reviewMut.mutate({ packId: p.id, action: "publish" })}>{t.approve}</button>
                <button type="button" className="rounded-full bg-[#dc2626]/85 px-3.5 py-1.5 text-xs font-bold text-white" onClick={() => reviewMut.mutate({ packId: p.id, action: "reject" })}>{t.reject}</button>
                <button type="button" className="glass-soft rounded-full px-3.5 py-1.5 text-xs font-bold" onClick={() => reviewMut.mutate({ packId: p.id, action: p.isFeatured ? "unfeature" : "feature" })}>
                  {p.isFeatured ? t.unfeature : t.feature}
                </button>
                <button type="button" aria-label={t.delete} className="glass-soft flex h-8 w-8 items-center justify-center rounded-full text-[#f87171]"
                  onClick={async () => { if (await confirm(t.deleteConfirm)) deletePackMut.mutate(p.id); }}>
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        {/* Users */}
        <div className="glass rounded-3xl p-5">
          <h2 className="flex items-center gap-2 text-base font-black"><Users size={17} /> {t.adminUsers} ({d.users.length})</h2>
          <div className="glass-soft mt-3 flex items-center gap-2 rounded-xl px-3 py-2">
            <Search size={15} className="shrink-0 text-[var(--dim)]" />
            <input value={userQuery} onChange={(e) => setUserQuery(e.target.value)} maxLength={100} placeholder={t.adminSearchUsers} aria-label={t.adminSearchUsers} className="w-full bg-transparent text-sm outline-none" />
          </div>
          <div className="mt-3 space-y-2">
            {filteredUsers.length === 0 && <p className="text-sm text-[var(--dim)]">—</p>}
            {filteredUsers.map((u) => {
              const isSelf = u.id === user?.id;
              const lastAdmin = u.role === "admin" && adminCount <= 1;
              return (
                <div key={u.id} className="glass-soft rounded-2xl px-3.5 py-2.5 text-sm">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] font-black text-white">{u.displayName.slice(0, 1)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold">{u.displayName}</span>
                      <span className="block truncate text-xs text-[var(--dim)]" dir="ltr">@{u.username}{u.email ? ` · ${u.email}` : ""}</span>
                      <span className="block text-xs text-[var(--dim)]">{t.adminJoined} {new Date(u.createdAt).toLocaleDateString()} · {u.packCount} {t.packsCount}</span>
                      {u.banned && (
                        <span className="mt-1 block text-xs font-bold text-[#f87171]">
                          {t.adminBanned}{u.bannedUntil ? ` · ${t.adminBannedUntil} ${new Date(u.bannedUntil).toLocaleDateString()}` : ""}
                          {u.banReason ? ` — ${t.adminBanReason}: ${u.banReason}` : ""}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 rounded-full bg-white/8 px-2 py-0.5 text-[11px] font-bold">{u.role === "admin" ? t.adminRoleAdmin : t.adminRoleMember}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {u.role === "admin" ? (
                      <button type="button" className="glass-soft rounded-full px-3 py-1 text-xs font-bold" disabled={isSelf || lastAdmin || roleMut.isPending}
                        title={isSelf ? t.adminDemoteSelf : lastAdmin ? t.adminDemoteLast : undefined}
                        onClick={async () => { if (await confirm(t.adminRoleConfirm)) roleMut.mutate({ userId: u.id, role: "member" }); }}>
                        {t.adminDemote}
                      </button>
                    ) : (
                      <button type="button" className="glass-soft rounded-full px-3 py-1 text-xs font-bold" disabled={roleMut.isPending}
                        onClick={async () => { if (await confirm(t.adminRoleConfirm)) roleMut.mutate({ userId: u.id, role: "admin" }); }}>
                        {t.adminPromote}
                      </button>
                    )}
                    {u.banned ? (
                      <button type="button" className="rounded-full bg-[#25D366]/85 px-3 py-1 text-xs font-bold text-[#04150a]" disabled={unbanMut.isPending}
                        onClick={() => unbanMut.mutate(u.id)}>
                        {t.adminUnban}
                      </button>
                    ) : (
                      <button type="button" className="rounded-full bg-[#FFC531]/85 px-3 py-1 text-xs font-bold text-[#231a00]" disabled={isSelf || banMut.isPending}
                        title={isSelf ? t.adminBanSelf : undefined}
                        onClick={() => { setBanningId(u.id); setBanReasonInput(""); }}>
                        {t.adminBan}
                      </button>
                    )}
                    <button type="button" className="glass-soft flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold" disabled={resetPwMut.isPending}
                      title={t.adminResetPassword}
                      onClick={() => setResetPwUserId(u.id)}>
                      <KeyRound size={12} /> {t.adminResetPassword}
                    </button>
                    <button type="button" aria-label={t.adminDeleteUser} className="glass-soft flex h-8 w-8 items-center justify-center rounded-full text-[#f87171]"
                      disabled={isSelf || lastAdmin || deleteUserMut.isPending}
                      title={isSelf ? t.adminDeleteSelf : lastAdmin ? t.adminDeleteLast : undefined}
                      onClick={async () => { if (await confirm(t.adminDeleteUserConfirm)) deleteUserMut.mutate(u.id); }}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                  {/* Password-reset confirm (finding #5): its own red button
                      labeled "أرسل" — the shared confirm dialog would say
                      "نعم، احذف" here, which is wrong for sending a link. */}
                  {resetPwUserId === u.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/10 pt-2">
                      <p className="min-w-0 flex-1 text-xs font-bold leading-relaxed">{t.adminResetPasswordConfirm}</p>
                      <button type="button" className="rounded-full bg-[#dc2626]/85 px-4 py-2 text-xs font-bold text-white" disabled={resetPwMut.isPending}
                        onClick={() => { setResetPwUserId(null); resetPwMut.mutate(u.id); }}>
                        {t.adminResetPasswordSend}
                      </button>
                      <button type="button" className="glass-soft rounded-full px-4 py-2 text-xs font-bold" onClick={() => setResetPwUserId(null)}>
                        {t.cancel}
                      </button>
                    </div>
                  )}
                  {banningId === u.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/10 pt-2">
                      <input value={banReasonInput} onChange={(e) => setBanReasonInput(e.target.value)} maxLength={200} placeholder={t.adminBanReasonPh} aria-label={t.adminBanReason} className="glass-soft min-w-0 flex-1 rounded-xl px-3 py-2 text-sm outline-none" />
                      <button type="button" className="rounded-full bg-[#dc2626]/85 px-4 py-2 text-xs font-bold text-white" disabled={banMut.isPending}
                        onClick={() => banMut.mutate({ userId: u.id, reason: banReasonInput.trim() })}>
                        {t.adminBanConfirm}
                      </button>
                      <button type="button" className="glass-soft rounded-full px-4 py-2 text-xs font-bold" onClick={() => { setBanningId(null); setBanReasonInput(""); }}>
                        {t.cancel}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <h2 className="mt-6 flex items-center gap-2 text-base font-black"><BarChart3 size={17} /> {t.adminActivity}</h2>
          <div className="mt-3 space-y-1.5">
            {d.recentDownloads.length === 0 && <p className="text-sm text-[var(--dim)]">—</p>}
            {d.recentDownloads.map((dl) => (
              <p key={dl.id} className="flex items-center justify-between text-xs font-bold text-[var(--dim)]">
                <span className="flex items-center gap-1.5"><Download size={12} /> {dl.packName ?? "—"} · {dl.kind}</span>
                <span>{new Date(dl.createdAt).toLocaleString()}</span>
              </p>
            ))}
          </div>
          {/* Security events feed (v20): audit trail from the v18 security_events table */}
          <h2 className="mt-6 flex items-center gap-2 text-base font-black"><ShieldCheck size={17} /> {t.adminSecurityLog}</h2>
          <div className="mt-3 space-y-1.5">
            {secEventsQ.data && secEventsQ.data.events.length === 0 && <p className="text-sm text-[var(--dim)]">{t.adminSecurityEmpty}</p>}
            {secEventsQ.data?.events.map((ev) => (
              <p key={ev.id} className="flex items-center justify-between gap-2 text-xs font-bold text-[var(--dim)]">
                <span className="truncate">{ev.eventType}{ev.ip ? ` · ${ev.ip}` : ""}</span>
                <span className="shrink-0">{new Date(ev.createdAt).toLocaleString()}</span>
              </p>
            ))}
          </div>
        </div>

        {/* Reports + categories + settings */}
        <div className="space-y-4">
          <div className="glass rounded-3xl p-5">
            <h2 className="flex items-center gap-2 text-base font-black"><Flag size={17} /> {t.adminReports}</h2>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {(["all", "open", "resolved", "dismissed"] as const).map((f) => (
                <button key={f} type="button" className={`rounded-full px-3 py-1 text-xs font-bold ${reportFilter === f ? "btn-primary" : "glass-soft"}`}
                  onClick={() => setReportFilter(f)}>
                  {f === "all" ? t.adminFilterAll : f === "open" ? t.adminFilterOpen : f === "resolved" ? t.adminFilterResolved : t.adminFilterDismissed}
                </button>
              ))}
            </div>
            <div className="mt-3 space-y-2">
              {filteredReports.length === 0 && <p className="text-sm text-[var(--dim)]">—</p>}
              {filteredReports.map((r) => (
                <div key={r.id} className="glass-soft rounded-2xl px-3.5 py-2.5 text-sm">
                  <p className="font-bold">{r.reason}</p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">{r.reporterName ? `${t.adminReportedBy} ${r.reporterName} · ` : ""}{r.packName ?? ""} · {reportStatusLabel(r.status)} · {new Date(r.createdAt).toLocaleDateString()}</p>
                  {r.status === "open" && (
                    <div className="mt-2 flex gap-1.5">
                      <button type="button" className="btn-primary rounded-full px-3 py-1 text-xs" onClick={() => reportMut.mutate({ reportId: r.id, status: "resolved" })}>{t.resolve}</button>
                      <button type="button" className="glass-soft rounded-full px-3 py-1 text-xs font-bold" onClick={() => reportMut.mutate({ reportId: r.id, status: "dismissed" })}>{t.dismiss}</button>
                      {r.packId && (
                        <button type="button" className="rounded-full bg-[#dc2626]/85 px-3 py-1 text-xs font-bold text-white"
                          onClick={async () => { if (await confirm(t.deleteConfirm)) deletePackMut.mutate(r.packId as number); }}>
                          {t.delete}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="glass rounded-3xl p-5">
            <h2 className="text-base font-black">{t.adminCategories}</h2>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {categories.map((c) => (
                <span key={c.id} className="glass-soft flex items-center gap-1.5 rounded-full py-1 pe-1.5 ps-3 text-xs font-bold">
                  <CategoryIcon icon={c.icon} size={13} /> {c.nameAr}
                  <button type="button" aria-label={t.edit} className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10"
                    onClick={() => { setEditingCat(c.id); setCatNameAr(c.nameAr); setCatNameEn(c.nameEn); setCatIcon(c.icon); }}>
                    <Pencil size={11} />
                  </button>
                  <button type="button" aria-label={t.delete} className="flex h-6 w-6 items-center justify-center rounded-full bg-[#dc2626]/70 text-white"
                    onClick={async () => { if (await confirm(t.deleteConfirm)) catDelMut.mutate(c.id); }}>
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <input {...FIELDS.adminSaveCategory.nameAr} value={catNameAr} onChange={(e) => setCatNameAr(e.target.value)} placeholder={t.catNameAr} aria-label={t.catNameAr} className="glass-soft rounded-xl px-3 py-2 text-sm outline-none" />
              <input {...FIELDS.adminSaveCategory.nameEn} value={catNameEn} onChange={(e) => setCatNameEn(e.target.value)} placeholder={t.catNameEn} aria-label={t.catNameEn} className="glass-soft rounded-xl px-3 py-2 text-sm outline-none" dir="ltr" />
            </div>
            <select value={catIcon} onChange={(e) => setCatIcon(e.target.value)} aria-label="icon" className="glass-soft mt-2 w-full rounded-xl px-3 py-2 text-sm outline-none">
              {["sparkles", "heart", "laugh", "message-circle", "smile", "moon-star", "party-popper", "cat", "gamepad-2", "volume-2", "music", "star"].map((ic) => (
                <option key={ic} value={ic}>{ic}</option>
              ))}
            </select>
            <button type="button" className="btn-primary mt-3 flex items-center gap-1.5 rounded-full px-4 py-2 text-sm" disabled={!catNameAr.trim() || !catNameEn.trim() || catMut.isPending} onClick={() => catMut.mutate()}>
              <Plus size={15} /> {editingCat ? t.save : t.addCategory}
            </button>
          </div>

          <div className="glass rounded-3xl p-5">
            <h2 className="flex items-center gap-2 text-base font-black"><Settings2 size={17} /> {t.adminSettings}</h2>
            <div className="mt-3 space-y-3">
              <label className="block text-sm font-bold">
                {t.maxStickersPerPack}
                <input {...FIELDS.adminUpdateSettings.maxStickersPerPack} type="number" value={maxStickers} onChange={(e) => setMaxStickers(Number(e.target.value))} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" />
              </label>
              <label className="block text-sm font-bold">
                {t.maxStickerSize}
                <input {...FIELDS.adminUpdateSettings.maxStickerBytes} type="number" value={maxStickerBytes} onChange={(e) => setMaxStickerBytes(Number(e.target.value))} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" />
              </label>
              <label className="block text-sm font-bold">
                {t.maxAudioSize}
                <input {...FIELDS.adminUpdateSettings.maxAudioBytes} type="number" value={maxAudioBytes} onChange={(e) => setMaxAudioBytes(Number(e.target.value))} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" />
              </label>
              <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" disabled={settingsMut.isPending} onClick={() => settingsMut.mutate()}>
                {t.save}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
