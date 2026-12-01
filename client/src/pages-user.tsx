// Profile page (edit profile, my packs, favorites) and Admin dashboard
// (stats + storage usage, review queue, users, reports, categories, settings).

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
BarChart3, Check, Cloud, Download, Eye, Flag, HardDrive, Heart, LogIn, LogOut, Pencil, Plus,
Search, Settings2, ShieldCheck, Sticker as StickerIcon, Trash2, UploadCloud, UserPlus, Users, X,
} from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./fields";
import { fileToB64, formatBytes, sniffImageKind, useApp, type Sticker } from "./lib";
import {
  createCloudPack, deleteCloudPack, fetchCloudProfile, fetchMyCloudPacks,
  updateCloudPackStatus, uploadCloudAvatar, uploadCloudSticker, useCloud,
  type CloudPack, type CloudProfile,
} from "./supabase";
import { CategoryIcon, EmptyState, PackCard, SkeletonGrid, StickerLightbox, StickerTile } from "./components";


const FREE_STORAGE_BUDGET = 1024 * 1024 * 1024; // 1 GB free-tier reference budget

/* --------------------------- Supabase cloud card --------------------------- */
/* Email/password Auth against Supabase, the auto-created profile row, the
 * user's own cloud packs, and real Storage uploads (stickers + avatar).
 * When the env vars are missing it renders a clear not-configured notice
 * and nothing else changes — the local app keeps working. */

function SupabaseCard() {
  const { t, toast, confirm } = useApp();
  const { config, client, session, user } = useCloud();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<CloudProfile | null>(null);
  const [myPacks, setMyPacks] = useState<CloudPack[]>([]);
  const [newPackName, setNewPackName] = useState("");
  const [newPackDesc, setNewPackDesc] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const stickerFileRef = useRef<HTMLInputElement>(null);
  const targetPackRef = useRef<number | null>(null);
  const avatarRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!user) {
      setProfile(null);
      setMyPacks([]);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const [p, packs] = await Promise.all([fetchCloudProfile(user.id), fetchMyCloudPacks(user.id)]);
        if (alive) {
          setProfile(p);
          setMyPacks(packs);
        }
      } catch (e) {
        if (alive) toast((e as Error).message, "err");
      }
    })();
    return () => {
      alive = false;
    };
  }, [user, reloadKey, toast]);

  const authSubmit = async () => {
    if (!client || !email.trim() || password.length < 6) return;
    setBusy(true);
    try {
      if (mode === "signup") {
        const { data, error } = await client.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { display_name: displayName.trim(), username: username.trim() } },
        });
        if (error) throw error;
        if (!data.session) toast(t.cloudCheckEmail);
        else toast(t.saved);
      } else {
        const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
        toast(t.saved);
      }
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  const createPack = async () => {
    if (!user || !newPackName.trim()) return;
    setBusy(true);
    try {
      await createCloudPack({ ownerId: user.id, name: newPackName.trim(), description: newPackDesc.trim(), status: "published" });
      setNewPackName("");
      setNewPackDesc("");
      setReloadKey((k) => k + 1);
      toast(t.cloudPackCreated);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  const onStickerFile = async (f: File) => {
    if (!user || targetPackRef.current == null) return;
    const sniff = await sniffImageKind(f);
    if (!sniff.ok) {
      toast(t.fileBadType, "err");
      return;
    }
    setBusy(true);
    try {
      await uploadCloudSticker({
        userId: user.id,
        packId: targetPackRef.current,
        blob: f,
        name: f.name.replace(/\.[^.]+$/, ""),
        emoji: "",
        kind: sniff.kind,
        sortOrder: 99,
      });
      setReloadKey((k) => k + 1);
      toast(t.cloudStickerUploaded);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  const onAvatarFile = async (f: File) => {
    if (!user) return;
    setBusy(true);
    try {
      await uploadCloudAvatar({ userId: user.id, file: f });
      setReloadKey((k) => k + 1);
      toast(t.cloudAvatarDone);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass mt-6 rounded-[2rem] p-6">
      <h2 className="flex items-center gap-2 text-lg font-black">
        <Cloud size={19} className="text-[#8EB69B]" /> {t.cloudTitle}
      </h2>

      {config === undefined && <div className="skeleton mt-4 h-10 w-full" />}

      {config === null && (
        <div className="mt-3">
          <p className="font-black text-[#FFC531]">{t.cloudNotConfigured}</p>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{t.cloudNotConfiguredHint}</p>
        </div>
      )}

      {config && !session && (
        <div className="mt-4 space-y-3">
          <div className="glass-soft inline-flex rounded-full p-1">
            <button type="button" className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-bold ${mode === "signin" ? "btn-primary" : ""}`} onClick={() => setMode("signin")}>
              <LogIn size={14} /> {t.cloudSignIn}
            </button>
            <button type="button" className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-bold ${mode === "signup" ? "btn-primary" : ""}`} onClick={() => setMode("signup")}>
              <UserPlus size={14} /> {t.cloudSignUp}
            </button>
          </div>
          {mode === "signup" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-bold">
                {t.cloudDisplayName}
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={60} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" autoComplete="name" />
              </label>
              <label className="block text-sm font-bold">
                {t.cloudUsername}
                <input value={username} onChange={(e) => setUsername(e.target.value)} maxLength={30} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" dir="ltr" autoComplete="username" />
              </label>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-bold">
              {t.cloudEmail}
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" dir="ltr" autoComplete="email" />
            </label>
            <label className="block text-sm font-bold">
              {t.cloudPassword}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={72} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" dir="ltr" autoComplete={mode === "signup" ? "new-password" : "current-password"} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary rounded-full px-6 py-2.5 text-sm" disabled={busy || !email.trim() || password.length < 6} onClick={() => void authSubmit()}>
              {mode === "signup" ? t.cloudSignUp : t.cloudSignIn}
            </button>
            <span className="text-xs leading-relaxed text-[var(--dim)]">{t.cloudNeedSignIn}</span>
          </div>
        </div>
      )}

      {config && session && user && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            {profile?.avatarUrl ? (
              <img src={profile.avatarUrl} alt="" className="h-11 w-11 rounded-full border border-[#8EB69B]/50 object-cover" />
            ) : (
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] font-black text-white">
                {(profile?.displayName ?? user.email ?? "?").slice(0, 1)}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-extrabold">{profile?.displayName || user.email}</p>
              <p className="truncate text-xs text-[var(--dim)]">
                {t.cloudSignedInAs} {user.email}
                {profile?.username ? ` · @${profile.username}` : ""}
              </p>
            </div>
            <button type="button" className="glass-soft flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold" disabled={busy} onClick={() => avatarRef.current?.click()}>
              <UploadCloud size={13} /> {t.cloudAvatarBtn}
            </button>
            <input ref={avatarRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={t.cloudAvatarBtn}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void onAvatarFile(f); e.target.value = ""; }} />
            <button type="button" className="glass-soft flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold text-[#f87171]"
              onClick={async () => { await client?.auth.signOut(); }}>
              <LogOut size={13} /> {t.cloudSignOut}
            </button>
          </div>

          <div className="border-t border-white/10 pt-4">
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <input value={newPackName} onChange={(e) => setNewPackName(e.target.value)} maxLength={80} placeholder={t.packName} aria-label={t.packName} className="glass-soft rounded-xl px-3 py-2 text-sm outline-none" />
              <input value={newPackDesc} onChange={(e) => setNewPackDesc(e.target.value)} maxLength={300} placeholder={t.packDesc} aria-label={t.packDesc} className="glass-soft rounded-xl px-3 py-2 text-sm outline-none" />
              <button type="button" className="btn-accent flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm" disabled={busy || !newPackName.trim()} onClick={() => void createPack()}>
                <Plus size={15} /> {t.cloudCreatePack}
              </button>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-black">{t.cloudMyPacks} ({myPacks.length})</h3>
            {myPacks.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--dim)]">{t.cloudEmpty}</p>
            ) : (
              <div className="mt-2 space-y-2">
                {myPacks.map((p) => (
                  <div key={p.id} className="glass-soft flex flex-wrap items-center gap-2 rounded-2xl px-3.5 py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{p.name}</span>
                      <span className="block text-[11px] text-[var(--dim)]">{p.stickerCount} {t.stickersCount} · {p.status}</span>
                    </span>
                    <button type="button" className="btn-primary flex items-center gap-1 rounded-full px-3 py-1.5 text-xs" disabled={busy}
                      onClick={() => { targetPackRef.current = p.id; stickerFileRef.current?.click(); }}>
                      <UploadCloud size={12} /> {t.cloudUploadStickerBtn}
                    </button>
                    <button type="button" className="glass-soft rounded-full px-3 py-1.5 text-xs font-bold" disabled={busy}
                      onClick={async () => {
                        try {
                          await updateCloudPackStatus(p.id, p.status === "published" ? "draft" : "published");
                          setReloadKey((k) => k + 1);
                          toast(t.saved);
                        } catch (e) { toast((e as Error).message, "err"); }
                      }}>
                      {p.status === "published" ? t.cloudUnpublish : t.cloudPublish}
                    </button>
                    <button type="button" aria-label={t.delete} className="glass-soft flex h-8 w-8 items-center justify-center rounded-full text-[#f87171]" disabled={busy}
                      onClick={async () => {
                        if (!(await confirm(t.deleteConfirm))) return;
                        try {
                          await deleteCloudPack(p.id);
                          setReloadKey((k) => k + 1);
                          toast(t.saved);
                        } catch (e) { toast((e as Error).message, "err"); }
                      }}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <input ref={stickerFileRef} type="file" accept="image/png,image/webp,image/jpeg" className="hidden" aria-label={t.cloudUploadStickerBtn}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void onStickerFile(f); e.target.value = ""; }} />
          </div>
        </div>
      )}
    </div>
  );
}

export function ProfilePage() {
  const { t, user, go, toast } = useApp();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"mine" | "favorites">("mine");
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [bio, setBio] = useState(user?.bio ?? "");
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [lightbox, setLightbox] = useState<Sticker | null>(null);

  // Auth-gated queries: never fire them while logged out — the server
  // answers 401 ("يجب تسجيل الدخول أولاً") and every failure used to pop
  // the same toast, once per retry, on every visit to this page.
  const statsQ = useQuery({ queryKey: ["profile-stats"], queryFn: () => api.getProfileStats({}), enabled: !!user });
  const mineQ = useQuery({ queryKey: ["packs-mine"], queryFn: () => api.listPacks({ query: "", type: "all", sort: "newest", categoryId: null, scope: "mine", limit: 40 }), enabled: !!user });
  const favPacksQ = useQuery({ queryKey: ["packs-fav"], queryFn: () => api.listPacks({ query: "", type: "all", sort: "newest", categoryId: null, scope: "favorites", limit: 40 }), enabled: !!user && tab === "favorites" });
  const favStickersQ = useQuery({ queryKey: ["stickers-fav"], queryFn: () => api.listStickers({ query: "", type: "all", sort: "newest", scope: "favorites", limit: 48 }), enabled: !!user && tab === "favorites" });

  const saveMut = useMutation({
    mutationFn: async () => {
      // Login-gated: the edit form is hidden while logged out, and the
      // server rejects unauthenticated updates too — this guard keeps the
      // call from ever firing without a session.
      if (!user) throw new Error(t.errorGeneric);
      const avatar = avatarFile ? await fileToB64(avatarFile) : undefined;
      return api.updateProfile({ displayName: displayName.trim(), username: username.trim(), bio: bio.trim(), avatar });
    },
    onSuccess: () => { queryClient.invalidateQueries(); setEditing(false); toast(t.saved); },
    onError: (e) => toast((e as Error).message, "err"),
  });

  const statusLabel = (s: string) =>
    ({ draft: t.statusDraft, pending: t.statusPending, published: t.statusPublished, rejected: t.statusRejected } as Record<string, string>)[s] ?? s;

  return (
    <div className="fade-up mx-auto max-w-3xl">
      <div className="glass rounded-[2rem] p-6">
        <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-start">
          {user?.avatarUrl ? (
            <img src={user.avatarUrl} alt={user.displayName} className="h-24 w-24 rounded-full border-2 border-[#25D366]/50 object-cover" />
          ) : (
            <span className="flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-4xl font-black text-white">
              {(user?.displayName ?? "?").slice(0, 1)}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-black">{user?.displayName}</h1>
            <p className="font-bold text-[#8EB69B]">@{user?.username}</p>
            {user?.bio && <p className="mt-1 text-sm text-[var(--dim)]">{user.bio}</p>}
            {statsQ.data && (
              <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
                <span className="glass-soft rounded-full px-3 py-1 text-xs font-bold">{statsQ.data.myPacks} {t.packsCount} · {statsQ.data.publishedPacks} {t.statusPublished}</span>
                <span className="glass-soft flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold"><Download size={12} /> {statsQ.data.totalDownloads} — {t.profileStatsDownloads}</span>
                <span className="glass-soft flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold"><Heart size={12} /> {statsQ.data.totalLikes} — {t.profileStatsLikes}</span>
              </div>
            )}
          </div>
          {/* Edit affordance is login-gated: no edit button (and no edit
              form, see below) is shown while logged out. */}
          {user && (
            <button type="button" className="glass-soft flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold" onClick={() => setEditing((v) => !v)}>
              <Pencil size={14} /> {t.edit}
            </button>
          )}
        </div>

        {user && editing && (
          <div className="fade-up mt-5 space-y-3 border-t border-white/10 pt-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-bold">
                {t.displayName}
                <input {...FIELDS.updateProfile.displayName} value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" />
              </label>
              <label className="block text-sm font-bold">
                {t.username}
                <input {...FIELDS.updateProfile.username} value={username} onChange={(e) => setUsername(e.target.value)} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" dir="ltr" />
              </label>
            </div>
            <label className="block text-sm font-bold">
              {t.bio}
              <textarea {...FIELDS.updateProfile.bio} value={bio} onChange={(e) => setBio(e.target.value)} rows={2} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" />
            </label>
            <label className="glass-soft inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-sm font-bold">
              {t.changeAvatar}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={t.changeAvatar}
                onChange={(e) => setAvatarFile(e.target.files?.[0] ?? null)} />
            </label>
            {avatarFile && <span className="ms-2 text-xs font-bold text-[var(--dim)]">{avatarFile.name}</span>}
            <div>
              <button type="button" className="btn-primary rounded-full px-6 py-2.5 text-sm" disabled={saveMut.isPending || !displayName.trim() || username.trim().length < 2} onClick={() => saveMut.mutate()}>
                {t.save}
              </button>
            </div>
          </div>
        )}
      </div>

      <SupabaseCard />

      <div className="glass-soft mt-6 inline-flex rounded-full p-1">
        <button type="button" className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "mine" ? "btn-primary" : ""}`} onClick={() => setTab("mine")}>{t.myPacks}</button>
        <button type="button" className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "favorites" ? "btn-primary" : ""}`} onClick={() => setTab("favorites")}>{t.myFavorites}</button>
      </div>

      <div className="mt-5">
        {tab === "mine" && (
          <>
            {mineQ.isPending && <SkeletonGrid count={4} />}
            {mineQ.data && mineQ.data.packs.length === 0 && (
              <EmptyState text={t.noMyPacks} action={
                <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "maker" })}>{t.heroCtaMaker}</button>
              } />
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {(mineQ.data?.packs ?? []).map((p) => (
                <div key={p.id} className="relative">
                  <PackCard pack={p} />
                  <span className={`absolute end-2 top-2 mt-8 rounded-full px-2 py-0.5 text-[11px] font-black ${p.status === "published" ? "bg-[#25D366] text-[#04150a]" : p.status === "rejected" ? "bg-[#dc2626] text-white" : "bg-[#FFC531] text-[#231a00]"}`}>
                    {statusLabel(p.status)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        {tab === "favorites" && (
          <>
            {favPacksQ.data && favPacksQ.data.packs.length > 0 && (
              <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {favPacksQ.data.packs.map((p) => <PackCard key={p.id} pack={p} />)}
              </div>
            )}
            {favStickersQ.data && favStickersQ.data.stickers.length > 0 && (
              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
                {favStickersQ.data.stickers.map((s) => <StickerTile key={s.id} sticker={s} onOpen={setLightbox} />)}
              </div>
            )}
            {favPacksQ.data && favStickersQ.data && favPacksQ.data.packs.length === 0 && favStickersQ.data.stickers.length === 0 && (
              <EmptyState text={t.emptyStickers} />
            )}
          </>
        )}
      </div>
      {lightbox && <StickerLightbox sticker={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

/* ---------------------------------- admin ---------------------------------- */

export function AdminPage() {
  const { t, toast, confirm, categories, settings, user, go } = useApp();
  const queryClient = useQueryClient();
  const dashQ = useQuery({ queryKey: ["admin-dash"], queryFn: () => api.adminGetDashboard({}), enabled: !!user });
  const [catNameAr, setCatNameAr] = useState("");
  const [catNameEn, setCatNameEn] = useState("");
  const [catIcon, setCatIcon] = useState("sparkles");
  const [editingCat, setEditingCat] = useState<number | null>(null);
  const [maxStickers, setMaxStickers] = useState(settings?.maxStickersPerPack ?? 30);
  const [maxStickerBytes, setMaxStickerBytes] = useState(settings?.maxStickerBytes ?? 2097152);
  const [maxAudioBytes, setMaxAudioBytes] = useState(settings?.maxAudioBytes ?? 5242880);
  const [reportFilter, setReportFilter] = useState<"all" | "open" | "resolved" | "dismissed">("all");
  const [userQuery, setUserQuery] = useState("");
  const [banningId, setBanningId] = useState<string | null>(null);
  const [banReasonInput, setBanReasonInput] = useState("");

  const reviewMut = useMutation({
    mutationFn: async (args: { packId: number; action: "publish" | "reject" | "feature" | "unfeature" }) => api.adminReviewPack(args),
    onSuccess: () => { queryClient.invalidateQueries(); toast(t.saved); },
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
                {p.coverUrl && <img src={p.coverUrl} alt="" className="h-full w-full object-contain p-1" />}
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
                    <button type="button" aria-label={t.adminDeleteUser} className="glass-soft flex h-8 w-8 items-center justify-center rounded-full text-[#f87171]"
                      disabled={isSelf || lastAdmin || deleteUserMut.isPending}
                      title={isSelf ? t.adminDeleteSelf : lastAdmin ? t.adminDeleteLast : undefined}
                      onClick={async () => { if (await confirm(t.adminDeleteUserConfirm)) deleteUserMut.mutate(u.id); }}>
                      <Trash2 size={14} />
                    </button>
                  </div>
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
                  <p className="mt-0.5 text-xs text-[var(--dim)]">{r.packName ?? ""} · {reportStatusLabel(r.status)} · {new Date(r.createdAt).toLocaleDateString()}</p>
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
