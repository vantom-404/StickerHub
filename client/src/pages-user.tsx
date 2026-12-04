// Profile page (edit profile, my packs, favorites). The Admin dashboard
// lives in pages-admin.tsx so it lazy-loads (v22, H-7).

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
Cloud, Download, Eye, EyeOff, Heart, LogIn, LogOut, Pencil, Plus,
Trash2, UploadCloud, User, UserPlus,
} from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./fields";
import { fileToB64, sniffImageKind, useApp, type Sticker } from "./lib";
import {
  createCloudPack, deleteCloudPack, fetchCloudProfile, fetchMyCloudPacks,
  stripRecoveryMarkerFromUrl, updateCloudPackStatus, uploadCloudAvatar, uploadCloudSticker, useCloud,
  type CloudPack, type CloudProfile,
} from "./supabase";
import { EmptyState, CreatorRow, PackCard, SkeletonGrid, StickerLightbox, StickerTile } from "./components";


/* Password field with a show/hide eye button (v20). The button toggles the
 * input type only; the value never leaves the field. */
function PasswordInput(props: {
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
}) {
  const { t } = useApp();
  const [show, setShow] = useState(false);
  return (
    <span className="relative mt-1 block">
      <input
        type={show ? "text" : "password"}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        maxLength={72}
        className="glass-soft w-full rounded-xl px-3 py-2 pe-10 ps-8 text-sm outline-none"
        dir="ltr"
        autoComplete={props.autoComplete}
      />
      <button
        type="button"
        aria-label={show ? t.hidePassword : t.showPassword}
        title={show ? t.hidePassword : t.showPassword}
        className="absolute end-1 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--dim)] hover:text-[var(--text)]"
        onClick={() => setShow((v) => !v)}
      >
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </span>
  );
}

/* --------------------------- Supabase cloud card --------------------------- */
/* Email/password Auth against Supabase, the auto-created profile row, the
 * user's own cloud packs, and real Storage uploads (stickers + avatar).
 * When the env vars are missing it renders a clear not-configured notice
 * and nothing else changes — the local app keeps working. */

function SupabaseCard() {
  const { t, toast, confirm } = useApp();
  const { config, client, session, user, recoveryMode, setRecoveryMode } = useCloud();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [forgotOpen, setForgotOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<CloudProfile | null>(null);
  const [myPacks, setMyPacks] = useState<CloudPack[]>([]);
  const [newPackName, setNewPackName] = useState("");
  const [newPackDesc, setNewPackDesc] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const stickerFileRef = useRef<HTMLInputElement>(null);
  const targetPackRef = useRef<number | null>(null);
  const avatarRef = useRef<HTMLInputElement>(null);
  // In-flight guard for createPack(): the button is disabled while `busy`,
  // but the guard also blocks a second invocation from any other path
  // until the first run resolves (v22, finding #2).
  const createPackBusyRef = useRef(false);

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

  const sendReset = async () => {
    if (!client || !email.trim()) return;
    setBusy(true);
    try {
      const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
        // ?recovery=1 marks the landing so the app opens the new-password form
        // directly after the PKCE code exchange (v20 recovery fix).
        redirectTo: `${window.location.origin}/?recovery=1`,
      });
      if (error) throw error;
      toast(t.cloudForgotSent);
      setForgotOpen(false);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  const setNewPasswordSubmit = async () => {
    if (!client || newPassword.length < 6) return;
    if (newPassword !== confirmPassword) {
      toast(t.cloudPasswordMismatch, "err");
      return;
    }
    setBusy(true);
    try {
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) throw error;
      toast(t.cloudPasswordUpdated);
      setNewPassword("");
      setConfirmPassword("");
      setRecoveryMode(false);
      stripRecoveryMarkerFromUrl();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  const createPack = async () => {
    if (!user || !newPackName.trim() || createPackBusyRef.current) return;
    createPackBusyRef.current = true;
    setBusy(true);
    try {
      await createCloudPack({ ownerId: user.id, name: newPackName.trim(), description: newPackDesc.trim(), status: "pending" });
      setNewPackName("");
      setNewPackDesc("");
      setReloadKey((k) => k + 1);
      toast(t.cloudPackSubmitted);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
      createPackBusyRef.current = false;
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
    // Magic-byte check, same as stickers: never trust file.type alone (v18/F8).
    const sniff = await sniffImageKind(f);
    if (!sniff.ok) {
      toast(t.fileBadType, "err");
      return;
    }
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
    <div className="glass mt-6 rounded-[2rem] p-6" id="auth-card">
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

      {config && recoveryMode && (
        <div className="mt-4 space-y-3">
          <p className="text-sm font-black">{t.cloudSetNewPassword}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-bold">
              {t.cloudNewPassword}
              <PasswordInput value={newPassword} onChange={setNewPassword} autoComplete="new-password" />
            </label>
            <label className="block text-sm font-bold">
              {t.cloudConfirmPassword}
              <PasswordInput value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" />
            </label>
          </div>
          <button type="button" className="btn-primary rounded-full px-6 py-2.5 text-sm" disabled={busy || newPassword.length < 6 || confirmPassword.length < 6} onClick={() => void setNewPasswordSubmit()}>
            {t.cloudSetNewPassword}
          </button>
        </div>
      )}

      {config && !recoveryMode && !session && (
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
              <PasswordInput value={password} onChange={setPassword} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary rounded-full px-6 py-2.5 text-sm" disabled={busy || !email.trim() || password.length < 6} onClick={() => void authSubmit()}>
              {mode === "signup" ? t.cloudSignUp : t.cloudSignIn}
            </button>
            <span className="text-xs leading-relaxed text-[var(--dim)]">{t.cloudNeedSignIn}</span>
          </div>
          {mode === "signin" && (
            <div>
              <button type="button" className="text-xs font-bold text-[#8EB69B] underline" onClick={() => setForgotOpen((v) => !v)}>
                {t.cloudForgotPassword}
              </button>
              {forgotOpen && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button type="button" className="btn-primary rounded-full px-5 py-2 text-sm" disabled={busy || !email.trim()} onClick={() => void sendReset()}>
                    {t.cloudForgotSend}
                  </button>
                  <span className="text-xs text-[var(--dim)]">{t.cloudForgotHint}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {config && !recoveryMode && session && user && (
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
              onClick={async () => {
                await client?.auth.signOut();
                // Drop every cached query (bootstrap, admin-dash, packs-mine,
                // favorites) so no stale identity/role survives (v18/F6).
                // Local maker drafts (sh-maker-*) are deliberately kept.
                queryClient.invalidateQueries();
              }}>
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
                          // "Publish" is now "submit for review": the Worker
                          // path can only set pending (v18/F3); unpublish
                          // (published → draft) is unchanged.
                          const next = p.status === "published" ? "draft" : "pending";
                          await updateCloudPackStatus(p.id, next);
                          setReloadKey((k) => k + 1);
                          toast(next === "pending" ? t.cloudSubmittedForReview : t.saved);
                        } catch (e) { toast((e as Error).message, "err"); }
                      }}>
                      {p.status === "published" ? t.cloudUnpublish : t.cloudSubmitReview}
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

export function ProfilePage({ initialTab = "mine" }: { initialTab?: "mine" | "favorites" | "following" }) {
  const { t, user, go, toast } = useApp();
  const { client: sbClient, user: cloudUser } = useCloud();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"mine" | "favorites" | "following">(initialTab);
  // 2.1: follow the route's tab param (e.g. the bottom-nav Favorites item
  // opens /profile?tab=favorites) when it changes.
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [username, setUsername] = useState(user?.username ?? "");
  const [bio, setBio] = useState(user?.bio ?? "");
  const [email, setEmail] = useState("");
  // M-16: honest pending state after an email-change request — set only on
  // success, cleared when the edit form closes. It never claims a second
  // confirmation email will arrive.
  const [emailChangePending, setEmailChangePending] = useState(false);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [lightbox, setLightbox] = useState<Sticker | null>(null);

  // Prefill the email field with the signed-in Supabase account email when
  // the edit form opens (v18/F5).
  useEffect(() => {
    if (editing && cloudUser?.email) setEmail(cloudUser.email);
  }, [editing, cloudUser]);

  // Auth-gated queries: never fire them while logged out — the server
  // answers 401 ("يجب تسجيل الدخول أولاً") and every failure used to pop
  // the same toast, once per retry, on every visit to this page.
  const statsQ = useQuery({ queryKey: ["profile-stats"], queryFn: () => api.getProfileStats({}), enabled: !!user });
  const mineQ = useQuery({ queryKey: ["packs-mine"], queryFn: () => api.listPacks({ query: "", type: "all", sort: "newest", categoryId: null, scope: "mine", limit: 40 }), enabled: !!user });
  const favPacksQ = useQuery({ queryKey: ["packs-fav"], queryFn: () => api.listPacks({ query: "", type: "all", sort: "newest", categoryId: null, scope: "favorites", limit: 40 }), enabled: !!user && tab === "favorites" });
  const favStickersQ = useQuery({ queryKey: ["stickers-fav"], queryFn: () => api.listStickers({ query: "", type: "all", sort: "newest", scope: "favorites", limit: 48 }), enabled: !!user && tab === "favorites" });
  // v34 (Phase 4.1): the creators the user follows — real Worker list,
  // auth-gated like the other profile queries (never fires logged out).
  const followingQ = useQuery({ queryKey: ["following", user?.id ?? null], queryFn: () => api.listFollowing({ userId: user!.id }), enabled: !!user && tab === "following" });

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

  // Email change goes through Supabase Auth (confirmation link to the new
  // address); the local profile fields keep their existing save path.
  // M-16: on success show an honest pending state (toast + inline note):
  // "check your inbox for the confirmation link" — no claim that a second
  // email will arrive.
  const emailChangePendingText = t.emailChangePending;
  const saveProfile = async () => {
    if (sbClient && cloudUser?.email && email.trim() && email.trim() !== cloudUser.email) {
      try {
        const { error } = await sbClient.auth.updateUser({ email: email.trim() });
        if (error) throw error;
        setEmailChangePending(true);
        toast(emailChangePendingText);
      } catch (e) {
        toast((e as Error).message, "err");
        return;
      }
    }
    saveMut.mutate();
  };

  const statusLabel = (s: string) =>
    ({ draft: t.statusDraft, pending: t.statusPending, published: t.statusPublished, rejected: t.statusRejected } as Record<string, string>)[s] ?? s;

  return (
    <div className="fade-up mx-auto max-w-3xl">
      <div className="glass rounded-[2rem] p-6">
        <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-start">
          {user?.avatarUrl ? (
            <img src={user.avatarUrl} alt={user.displayName} className="h-24 w-24 rounded-full border-2 border-[#25D366]/50 object-cover" />
          ) : user?.displayName ? (
            <span className="flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-4xl font-black text-white">
              {user.displayName.slice(0, 1)}
            </span>
          ) : (
            /* L-25: guest avatar is a person icon, never a literal "?". */
            <span className="flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-white" aria-label={t.profile}>
              <User size={44} />
            </span>
          )}
          <div className="min-w-0 flex-1">
            {/* M-19: the logged-out H1 is a real heading (t.profile), never empty. */}
            <h1 className="text-2xl font-black">{user?.displayName || t.profile}</h1>
            {user?.username && <p className="font-bold text-[#8EB69B]">@{user.username}</p>}
            {user?.bio && <p className="mt-1 text-sm text-[var(--dim)]">{user.bio}</p>}
            {statsQ.data && (
              <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
                <span className="glass-soft rounded-full px-3 py-1 text-xs font-bold">{statsQ.data.myPacks} {t.packsCount} · {statsQ.data.publishedPacks} {t.statusPublished}</span>
                {/* v34 (Phase 4.1): how many creators the user follows. */}
                <span className="glass-soft rounded-full px-3 py-1 text-xs font-bold">{statsQ.data.following} {t.profileStatsFollowing}</span>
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
            {cloudUser && (
              <label className="block text-sm font-bold">
                {t.cloudEmail}
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} className="glass-soft mt-1 w-full rounded-xl px-3 py-2 text-sm outline-none" dir="ltr" autoComplete="email" />
              </label>
            )}
            {/* M-16: inline pending note after an email-change request. */}
            {emailChangePending && (
              <p className="rounded-xl bg-[#FFC531]/15 px-3 py-2 text-xs font-bold leading-relaxed text-[#FFC531]">
                {emailChangePendingText}
              </p>
            )}
            <label className="glass-soft inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-sm font-bold">
              {t.changeAvatar}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={t.changeAvatar}
                onChange={(e) => setAvatarFile(e.target.files?.[0] ?? null)} />
            </label>
            {avatarFile && <span className="ms-2 text-xs font-bold text-[var(--dim)]">{avatarFile.name}</span>}
            <div>
              <button type="button" className="btn-primary rounded-full px-6 py-2.5 text-sm" disabled={saveMut.isPending || !displayName.trim() || username.trim().length < 2} onClick={() => void saveProfile()}>
                {t.save}
              </button>
            </div>
          </div>
        )}
      </div>

      <SupabaseCard />

      <div className="glass-soft mt-6 inline-flex flex-wrap rounded-full p-1">
        <button type="button" className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "mine" ? "btn-primary" : ""}`} onClick={() => setTab("mine")}>{t.myPacks}</button>
        <button type="button" className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "favorites" ? "btn-primary" : ""}`} onClick={() => setTab("favorites")}>{t.myFavorites}</button>
        {/* v34 (Phase 4.1): the creators the user follows. */}
        <button type="button" className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "following" ? "btn-primary" : ""}`} onClick={() => setTab("following")}>{t.followingTab}</button>
      </div>

      <div className="mt-5">
        {tab === "mine" && (
          <>
            {/* M-22: logged out, the "my packs" query never runs (disabled) —
                so show a sign-in message instead of blank skeleton tiles. */}
            {!user && (
              <div className="glass-soft flex flex-col items-center gap-3 rounded-3xl px-6 py-10 text-center">
                <p className="text-sm font-bold text-[var(--dim)]">{t.signInToSeePacks}</p>
                <button
                  type="button"
                  className="btn-primary rounded-full px-5 py-2.5 text-sm"
                  onClick={() => document.getElementById("auth-card")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  {t.cloudSignIn}
                </button>
              </div>
            )}
            {user && mineQ.isPending && <SkeletonGrid count={4} />}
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
        {/* v34 (Phase 4.1): following list — real Worker rows. Logged out,
            the query never runs (disabled), so show the sign-in message
            like the "my packs" tab (M-22 pattern). */}
        {tab === "following" && (
          <>
            {!user && (
              <div className="glass-soft flex flex-col items-center gap-3 rounded-3xl px-6 py-10 text-center">
                <p className="text-sm font-bold text-[var(--dim)]">{t.signInToSeePacks}</p>
                <button
                  type="button"
                  className="btn-primary rounded-full px-5 py-2.5 text-sm"
                  onClick={() => document.getElementById("auth-card")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  {t.cloudSignIn}
                </button>
              </div>
            )}
            {user && followingQ.isPending && <SkeletonGrid count={4} />}
            {followingQ.data && followingQ.data.users.length === 0 && (
              <EmptyState text={t.followingEmpty} />
            )}
            <div className="space-y-2">
              {(followingQ.data?.users ?? []).map((u) => <CreatorRow key={u.id} creator={u} />)}
            </div>
          </>
        )}
      </div>
      {lightbox && <StickerLightbox sticker={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}
