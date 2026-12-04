// Creator profile page (Phase 4.1, v34): the public profile of one
// creator — avatar, name, bio, live counts, Follow button, their
// published packs, and their followers / following lists. All data comes
// from the real Worker actions (getCreator / listFollowers /
// listFollowing); no mock data, no fake buttons. Lazy-loaded like the
// other heavy routes (App.tsx).

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { User } from "lucide-react";
import { api } from "./api";
import { useApp } from "./lib";
import { CreatorRow, EmptyState, FollowButton, PackCard, SkeletonGrid } from "./components";
import { clearMetaOverride, creatorMeta, packNotFoundMeta, setMetaOverride } from "./seo";

export function CreatorProfilePage({ userId }: { userId: string }) {
  const { t, go } = useApp();
  const [tab, setTab] = useState<"packs" | "followers" | "following">("packs");
  // No retries: a 400 here means "no such user" and will never succeed
  // on retry — same rule as the pack page's getPack query.
  const creatorQ = useQuery({
    queryKey: ["creator", userId],
    queryFn: () => api.getCreator({ userId }),
    retry: false,
  });
  const creator = creatorQ.data?.creator;
  const packs = creatorQ.data?.packs ?? [];
  const followersQ = useQuery({
    queryKey: ["followers", userId],
    queryFn: () => api.listFollowers({ userId }),
    enabled: tab === "followers",
    retry: false,
  });
  const followingQ = useQuery({
    queryKey: ["following", userId],
    queryFn: () => api.listFollowing({ userId }),
    enabled: tab === "following",
    retry: false,
  });

  // Per-creator SEO metadata — real creator name once loaded, 404
  // metadata when the creator does not exist. Cleared on unmount like
  // the pack page (see seo.ts).
  useEffect(() => {
    if (creator) setMetaOverride(creatorMeta(creator, t));
    else if (creatorQ.isError) setMetaOverride(packNotFoundMeta(t));
    else setMetaOverride({ title: t.seoCreatorTitle, description: t.seoCreatorDesc });
    return () => clearMetaOverride();
  }, [creator, creatorQ.isError, creatorQ.isPending, t]);

  if (creatorQ.isPending) return <SkeletonGrid count={6} />;
  if (creatorQ.isError || !creator) {
    return (
      <EmptyState
        text={t.creatorNotFound}
        action={
          <button type="button" className="btn-primary rounded-full px-5 py-2.5 text-sm" onClick={() => go({ name: "home" })}>
            {t.home}
          </button>
        }
      />
    );
  }

  return (
    <div className="fade-up mx-auto max-w-3xl">
      <div className="glass rounded-[2rem] p-6">
        <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-start">
          {creator.avatarUrl ? (
            <img src={creator.avatarUrl} alt={creator.displayName} className="h-24 w-24 rounded-full border-2 border-[#25D366]/50 object-cover" />
          ) : (
            <span className="flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-[#35577D] to-[#25D366] text-4xl font-black text-white">
              {creator.displayName ? creator.displayName.slice(0, 1) : <User size={44} />}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-black">{creator.displayName}</h1>
            {creator.username && <p className="font-bold text-[#8EB69B]">@{creator.username}</p>}
            {creator.bio && <p className="mt-1 text-sm text-[var(--dim)]">{creator.bio}</p>}
            <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
              <span className="glass-soft rounded-full px-3 py-1 text-xs font-bold">
                {creator.packCount} {t.packsCount}
              </span>
              <span className="glass-soft rounded-full px-3 py-1 text-xs font-bold">
                {creator.followerCount} {t.followersCount}
              </span>
              <span className="glass-soft rounded-full px-3 py-1 text-xs font-bold">
                {creator.followingCount} {t.followingCountLabel}
              </span>
            </div>
          </div>
          <FollowButton userId={creator.id} />
        </div>
      </div>

      <div className="glass-soft mt-6 inline-flex flex-wrap rounded-full p-1">
        <button
          type="button"
          className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "packs" ? "btn-primary" : ""}`}
          onClick={() => setTab("packs")}
        >
          {t.creatorPacksTitle} ({creator.packCount})
        </button>
        <button
          type="button"
          className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "followers" ? "btn-primary" : ""}`}
          onClick={() => setTab("followers")}
        >
          {t.creatorFollowersTab} ({creator.followerCount})
        </button>
        <button
          type="button"
          className={`rounded-full px-5 py-2 text-sm font-bold ${tab === "following" ? "btn-primary" : ""}`}
          onClick={() => setTab("following")}
        >
          {t.creatorFollowingTab} ({creator.followingCount})
        </button>
      </div>

      <div className="mt-5">
        {tab === "packs" && (
          <>
            {packs.length === 0 ? (
              <EmptyState text={t.categoryEmpty} />
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {packs.map((p) => <PackCard key={p.id} pack={p} />)}
              </div>
            )}
          </>
        )}
        {tab === "followers" && (
          <>
            {followersQ.isPending && <SkeletonGrid count={4} />}
            {followersQ.isError && <EmptyState text={t.errorGeneric} />}
            {followersQ.data && followersQ.data.users.length === 0 && (
              <EmptyState text={t.followersEmpty} />
            )}
            <div className="space-y-2">
              {(followersQ.data?.users ?? []).map((u) => <CreatorRow key={u.id} creator={u} />)}
            </div>
          </>
        )}
        {tab === "following" && (
          <>
            {followingQ.isPending && <SkeletonGrid count={4} />}
            {followingQ.isError && <EmptyState text={t.errorGeneric} />}
            {followingQ.data && followingQ.data.users.length === 0 && (
              <EmptyState text={t.followingEmpty} />
            )}
            <div className="space-y-2">
              {(followingQ.data?.users ?? []).map((u) => <CreatorRow key={u.id} creator={u} />)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
