// StickerHub server actions: profiles, categories, packs, stickers, audio,
// favorites, likes, downloads, reports, admin, settings, AI background removal.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { PrivilegedContracts } from "@space/privileged";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import * as schema from "./schema";

type Db = ReturnType<Ctx["db"]>;

const MAX_IMAGE_B64 = 8_000_000; // ~6MB decoded
const MAX_AUDIO_B64 = 7_000_000; // ~5MB decoded

async function ensureUser(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const existing = await db.select().from(schema.users).limit(1);
  const first = existing[0];
  if (first) return first;
  const inserted = await db
    .insert(schema.users)
    .values({ displayName: "مستخدم StickerHub", username: "sticker_fan", role: "admin", bio: "" })
    .returning();
  const user = inserted[0];
  if (!user) throw new Error("failed to create profile");
  return user;
}

async function blobUrl(ctx: Ctx, key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

const audioShape = z.object({
  url: z.string(),
  durationSec: z.number(),
  mimeType: z.string(),
}).nullable();

const stickerShape = z.object({
  id: z.number(),
  packId: z.number(),
  name: z.string(),
  url: z.string().nullable(),
  kind: z.enum(["static", "animated"]),
  emoji: z.string(),
  width: z.number(),
  height: z.number(),
  sizeBytes: z.number(),
  likeCount: z.number(),
  downloadCount: z.number(),
  liked: z.boolean(),
  isFavorite: z.boolean(),
  audio: audioShape,
});

const galleryStickerShape = stickerShape.extend({
  packName: z.string(),
  ownerName: z.string(),
  ownerUsername: z.string(),
  isGalleryPack: z.boolean(),
});

const GALLERY_PACK_NAME = "معرض الأعضاء";
const GALLERY_PACK_DESC = "حزمة المعرض الجماعي — ستيكرات جاهزة يضيفها الأعضاء مباشرة إلى معرض StickerHub وتظهر فوراً للجميع.";

const packSummaryShape = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  categoryId: z.number().nullable(),
  categoryNameAr: z.string().nullable(),
  categoryNameEn: z.string().nullable(),
  coverUrl: z.string().nullable(),
  status: z.enum(["draft", "pending", "published", "rejected"]),
  isFeatured: z.boolean(),
  downloadCount: z.number(),
  likeCount: z.number(),
  stickerCount: z.number(),
  ownerName: z.string(),
  ownerUsername: z.string(),
  liked: z.boolean(),
  isFavorite: z.boolean(),
  hasAudio: z.boolean(),
  hasAnimated: z.boolean(),
  previewUrls: z.array(z.string()),
  createdAt: z.string(),
});

type StickerRow = typeof schema.stickers.$inferSelect;
type PackRow = typeof schema.stickerPacks.$inferSelect;

async function shapeStickers(ctx: Ctx, db: Db, rows: StickerRow[], userId: number) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const audios = await db.select().from(schema.stickerAudio).where(inArray(schema.stickerAudio.stickerId, ids));
  const favs = await db.select().from(schema.favorites).where(and(eq(schema.favorites.userId, userId), inArray(schema.favorites.stickerId, ids)));
  const lks = await db.select().from(schema.likes).where(and(eq(schema.likes.userId, userId), inArray(schema.likes.stickerId, ids)));
  const favSet = new Set(favs.map((f) => f.stickerId));
  const likeSet = new Set(lks.map((l) => l.stickerId));
  const out = [];
  for (const r of rows) {
    const audioRow = audios.find((a) => a.stickerId === r.id);
    out.push({
      id: r.id,
      packId: r.packId,
      name: r.name,
      url: await blobUrl(ctx, r.blobKey),
      kind: r.kind,
      emoji: r.emoji,
      width: r.width,
      height: r.height,
      sizeBytes: r.sizeBytes,
      likeCount: r.likeCount,
      downloadCount: r.downloadCount,
      liked: likeSet.has(r.id),
      isFavorite: favSet.has(r.id),
      audio: audioRow
        ? { url: (await blobUrl(ctx, audioRow.blobKey)) ?? "", durationSec: audioRow.durationSec, mimeType: audioRow.mimeType }
        : null,
    });
  }
  return out;
}

async function shapePacks(ctx: Ctx, db: Db, rows: PackRow[], userId: number) {
  const out = [];
  for (const p of rows) {
    const owner = await db.select().from(schema.users).where(eq(schema.users.id, p.ownerId)).limit(1);
    const cat = p.categoryId
      ? await db.select().from(schema.categories).where(eq(schema.categories.id, p.categoryId)).limit(1)
      : [];
    const sts = await db
      .select()
      .from(schema.stickers)
      .where(eq(schema.stickers.packId, p.id))
      .orderBy(asc(schema.stickers.sortOrder), asc(schema.stickers.id));
    const audios = sts.length
      ? await db.select().from(schema.stickerAudio).where(inArray(schema.stickerAudio.stickerId, sts.map((s) => s.id)))
      : [];
    const fav = await db.select().from(schema.favorites).where(and(eq(schema.favorites.userId, userId), eq(schema.favorites.packId, p.id))).limit(1);
    const lk = await db.select().from(schema.likes).where(and(eq(schema.likes.userId, userId), eq(schema.likes.packId, p.id))).limit(1);
    const previewUrls: string[] = [];
    for (const s of sts.slice(0, 4)) {
      const u = await blobUrl(ctx, s.blobKey);
      if (u) previewUrls.push(u);
    }
    out.push({
      id: p.id,
      name: p.name,
      description: p.description,
      categoryId: p.categoryId,
      categoryNameAr: cat[0]?.nameAr ?? null,
      categoryNameEn: cat[0]?.nameEn ?? null,
      coverUrl: await blobUrl(ctx, p.coverBlobKey),
      status: p.status,
      isFeatured: p.isFeatured,
      downloadCount: p.downloadCount,
      likeCount: p.likeCount,
      stickerCount: sts.length,
      ownerName: owner[0]?.displayName ?? "",
      ownerUsername: owner[0]?.username ?? "",
      liked: lk.length > 0,
      isFavorite: fav.length > 0,
      hasAudio: audios.length > 0,
      hasAnimated: sts.some((s) => s.kind === "animated"),
      previewUrls,
      createdAt: p.createdAt.toISOString(),
    });
  }
  return out;
}

async function getSettings(db: Db) {
  const rows = await db.select().from(schema.appSettings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    maxStickersPerPack: Number(map.get("max_stickers_per_pack") ?? "30") || 30,
    maxStickerBytes: Number(map.get("max_sticker_bytes") ?? "2097152") || 2097152,
    maxAudioBytes: Number(map.get("max_audio_bytes") ?? "5242880") || 5242880,
  };
}

function decodeBase64(dataBase64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(dataBase64, "base64"));
}

const okResponse = z.object({ ok: z.literal(true) });

const cloudConfigResponse = z.object({
  supabaseUrl: z.string().nullable(),
  supabasePublishableKey: z.string().nullable(),
});

export const Actions = {
  getBootstrap: defineAction({
    description: "Returns the current profile, categories, and app settings.",
    request: z.object({}),
    response: z.object({
      user: z.object({
        id: z.number(),
        displayName: z.string(),
        username: z.string(),
        bio: z.string(),
        avatarUrl: z.string().nullable(),
        role: z.enum(["admin", "member"]),
      }),
      categories: z.array(z.object({ id: z.number(), nameAr: z.string(), nameEn: z.string(), icon: z.string() })),
      settings: z.object({ maxStickersPerPack: z.number(), maxStickerBytes: z.number(), maxAudioBytes: z.number() }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const cats = await db.select().from(schema.categories).orderBy(asc(schema.categories.sortOrder), asc(schema.categories.id));
      return {
        user: {
          id: user.id,
          displayName: user.displayName,
          username: user.username,
          bio: user.bio,
          avatarUrl: await blobUrl(ctx, user.avatarBlobKey),
          role: user.role,
        },
        categories: cats.map((c) => ({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn, icon: c.icon })),
        settings: await getSettings(db),
      };
    },
  }),

  getCloudConfig: defineAction({
    description: "Returns the public Supabase connection config (project URL and publishable key) read from environment variables via a privileged host function, or nulls when Supabase is not configured.",
    request: z.object({}),
    response: cloudConfigResponse,
    privileged: [PrivilegedContracts.getSupabaseEnvConfig],
    handler: async (ctx): Promise<z.infer<typeof cloudConfigResponse>> => {
      return ctx.executePrivileged(PrivilegedContracts.getSupabaseEnvConfig, {});
    },
  }),

  updateProfile: defineAction({
    description: "Updates the current user's display name, username, and bio, optionally with a new avatar image.",
    request: z.object({
      displayName: z.string().trim().min(1).max(60),
      username: z.string().trim().min(2).max(30),
      bio: z.string().max(200).default(""),
      avatar: z.object({ dataBase64: z.string().max(MAX_IMAGE_B64), mimeType: z.string() }).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      let avatarKey = user.avatarBlobKey;
      if (args.avatar) {
        const bytes = decodeBase64(args.avatar.dataBase64);
        avatarKey = `avatars/${user.id}-${Date.now()}`;
        await ctx.blobs.put(avatarKey, bytes, { contentType: args.avatar.mimeType });
      }
      await db
        .update(schema.users)
        .set({ displayName: args.displayName, username: args.username.replace(/\s+/g, "_"), bio: args.bio, avatarBlobKey: avatarKey })
        .where(eq(schema.users.id, user.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  getHome: defineAction({
    description: "Returns home page data: latest, most downloaded, most liked and featured packs, recent stickers, and totals.",
    request: z.object({}),
    response: z.object({
      latest: z.array(packSummaryShape),
      topDownloaded: z.array(packSummaryShape),
      topLiked: z.array(packSummaryShape),
      featured: z.array(packSummaryShape),
      recentStickers: z.array(stickerShape),
      totals: z.object({ packs: z.number(), stickers: z.number(), downloads: z.number(), users: z.number() }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const published = eq(schema.stickerPacks.status, "published");
      const latest = await db.select().from(schema.stickerPacks).where(published).orderBy(desc(schema.stickerPacks.id)).limit(8);
      const topDl = await db.select().from(schema.stickerPacks).where(published).orderBy(desc(schema.stickerPacks.downloadCount), desc(schema.stickerPacks.id)).limit(8);
      const topLk = await db.select().from(schema.stickerPacks).where(published).orderBy(desc(schema.stickerPacks.likeCount), desc(schema.stickerPacks.id)).limit(8);
      const feat = await db.select().from(schema.stickerPacks).where(and(published, eq(schema.stickerPacks.isFeatured, true))).orderBy(desc(schema.stickerPacks.id)).limit(6);
      const publishedIds = (await db.select({ id: schema.stickerPacks.id }).from(schema.stickerPacks).where(published)).map((r) => r.id);
      const recentStickerRows = publishedIds.length
        ? await db.select().from(schema.stickers).where(inArray(schema.stickers.packId, publishedIds)).orderBy(desc(schema.stickers.id)).limit(12)
        : [];
      const packCount = await db.select({ n: sql<number>`count(*)` }).from(schema.stickerPacks).where(published);
      const stickerCount = publishedIds.length
        ? await db.select({ n: sql<number>`count(*)` }).from(schema.stickers).where(inArray(schema.stickers.packId, publishedIds))
        : [{ n: 0 }];
      const dlSum = await db.select({ n: sql<number>`coalesce(sum(download_count),0)` }).from(schema.stickerPacks);
      const userCount = await db.select({ n: sql<number>`count(*)` }).from(schema.users);
      return {
        latest: await shapePacks(ctx, db, latest, user.id),
        topDownloaded: await shapePacks(ctx, db, topDl, user.id),
        topLiked: await shapePacks(ctx, db, topLk, user.id),
        featured: await shapePacks(ctx, db, feat, user.id),
        recentStickers: await shapeStickers(ctx, db, recentStickerRows, user.id),
        totals: {
          packs: packCount[0]?.n ?? 0,
          stickers: stickerCount[0]?.n ?? 0,
          downloads: dlSum[0]?.n ?? 0,
          users: userCount[0]?.n ?? 0,
        },
      };
    },
  }),

  listPacks: defineAction({
    description: "Lists packs with search, category, type filters and sorting for the Explore page.",
    request: z.object({
      query: z.string().max(100).default(""),
      categoryId: z.number().int().positive().nullable().default(null),
      type: z.enum(["all", "static", "animated", "audio"]).default("all"),
      sort: z.enum(["newest", "popular", "liked"]).default("newest"),
      scope: z.enum(["public", "mine", "favorites"]).default("public"),
      limit: z.number().int().positive().max(60).default(30),
    }),
    response: z.object({ packs: z.array(packSummaryShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      let rows: PackRow[];
      if (args.scope === "mine") {
        rows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.ownerId, user.id)).orderBy(desc(schema.stickerPacks.id));
      } else if (args.scope === "favorites") {
        const favs = await db.select().from(schema.favorites).where(and(eq(schema.favorites.userId, user.id), sql`${schema.favorites.packId} is not null`));
        const ids = favs.map((f) => f.packId).filter((x): x is number => x != null);
        rows = ids.length
          ? await db.select().from(schema.stickerPacks).where(and(eq(schema.stickerPacks.status, "published"), inArray(schema.stickerPacks.id, ids)))
          : [];
      } else {
        const conds = [eq(schema.stickerPacks.status, "published")];
        if (args.categoryId) conds.push(eq(schema.stickerPacks.categoryId, args.categoryId));
        rows = await db.select().from(schema.stickerPacks).where(and(...conds));
      }
      let shaped = await shapePacks(ctx, db, rows, user.id);
      const q = args.query.trim().toLowerCase();
      if (q) shaped = shaped.filter((p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q));
      if (args.type === "animated") shaped = shaped.filter((p) => p.hasAnimated);
      if (args.type === "audio") shaped = shaped.filter((p) => p.hasAudio);
      if (args.type === "static") shaped = shaped.filter((p) => !p.hasAnimated);
      if (args.sort === "popular") shaped.sort((a, b) => b.downloadCount - a.downloadCount);
      else if (args.sort === "liked") shaped.sort((a, b) => b.likeCount - a.likeCount);
      else shaped.sort((a, b) => b.id - a.id);
      return { packs: shaped.slice(0, args.limit) };
    },
  }),

  listStickers: defineAction({
    description: "Lists individual stickers across published packs with search and type filters.",
    request: z.object({
      query: z.string().max(100).default(""),
      type: z.enum(["all", "static", "animated", "audio"]).default("all"),
      sort: z.enum(["newest", "popular", "liked"]).default("newest"),
      scope: z.enum(["public", "favorites"]).default("public"),
      limit: z.number().int().positive().max(80).default(40),
    }),
    response: z.object({ stickers: z.array(stickerShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const publishedIds = (await db.select({ id: schema.stickerPacks.id }).from(schema.stickerPacks).where(eq(schema.stickerPacks.status, "published"))).map((r) => r.id);
      if (publishedIds.length === 0) return { stickers: [] };
      let rows = await db.select().from(schema.stickers).where(inArray(schema.stickers.packId, publishedIds));
      if (args.scope === "favorites") {
        const favs = await db.select().from(schema.favorites).where(and(eq(schema.favorites.userId, user.id), sql`${schema.favorites.stickerId} is not null`));
        const ids = new Set(favs.map((f) => f.stickerId));
        rows = rows.filter((r) => ids.has(r.id));
      }
      let shaped = await shapeStickers(ctx, db, rows, user.id);
      const q = args.query.trim().toLowerCase();
      if (q) shaped = shaped.filter((s) => s.name.toLowerCase().includes(q) || s.emoji.includes(q));
      if (args.type === "animated") shaped = shaped.filter((s) => s.kind === "animated");
      if (args.type === "static") shaped = shaped.filter((s) => s.kind === "static");
      if (args.type === "audio") shaped = shaped.filter((s) => s.audio != null);
      if (args.sort === "popular") shaped.sort((a, b) => b.downloadCount - a.downloadCount);
      else if (args.sort === "liked") shaped.sort((a, b) => b.likeCount - a.likeCount);
      else shaped.sort((a, b) => b.id - a.id);
      return { stickers: shaped.slice(0, args.limit) };
    },
  }),

  getGallery: defineAction({
    description: "Returns the members gallery: every sticker from published packs (including the community gallery packs) enriched with pack and contributor info, plus gallery totals.",
    request: z.object({
      query: z.string().max(100).default(""),
      type: z.enum(["all", "static", "animated", "audio"]).default("all"),
      sort: z.enum(["newest", "popular", "liked"]).default("newest"),
      limit: z.number().int().positive().max(120).default(60),
    }),
    response: z.object({
      stickers: z.array(galleryStickerShape),
      totals: z.object({ stickers: z.number(), members: z.number(), downloads: z.number() }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const published = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.status, "published"));
      if (published.length === 0) return { stickers: [], totals: { stickers: 0, members: 0, downloads: 0 } };
      const packById = new Map(published.map((p) => [p.id, p]));
      const publishedIds = published.map((p) => p.id);
      const rows = await db.select().from(schema.stickers).where(inArray(schema.stickers.packId, publishedIds));
      const base = await shapeStickers(ctx, db, rows, user.id);
      // Enrich with pack + contributor info
      const ownerCache = new Map<number, { displayName: string; username: string }>();
      const enriched = [];
      for (const s of base) {
        const pack = packById.get(s.packId);
        let owner = pack ? ownerCache.get(pack.ownerId) : undefined;
        if (pack && !owner) {
          const orow = await db.select().from(schema.users).where(eq(schema.users.id, pack.ownerId)).limit(1);
          owner = { displayName: orow[0]?.displayName ?? "", username: orow[0]?.username ?? "" };
          ownerCache.set(pack.ownerId, owner);
        }
        enriched.push({
          ...s,
          packName: pack?.name ?? "",
          ownerName: owner?.displayName ?? "",
          ownerUsername: owner?.username ?? "",
          isGalleryPack: pack?.name === GALLERY_PACK_NAME,
        });
      }
      let filtered = enriched;
      const q = args.query.trim().toLowerCase();
      if (q) filtered = filtered.filter((s) => s.name.toLowerCase().includes(q) || s.emoji.includes(q) || s.packName.toLowerCase().includes(q) || s.ownerName.toLowerCase().includes(q));
      if (args.type === "animated") filtered = filtered.filter((s) => s.kind === "animated");
      if (args.type === "static") filtered = filtered.filter((s) => s.kind === "static");
      if (args.type === "audio") filtered = filtered.filter((s) => s.audio != null);
      if (args.sort === "popular") filtered.sort((a, b) => b.downloadCount - a.downloadCount);
      else if (args.sort === "liked") filtered.sort((a, b) => b.likeCount - a.likeCount);
      else filtered.sort((a, b) => b.id - a.id);
      const memberIds = new Set(published.map((p) => p.ownerId));
      const totalDownloads = enriched.reduce((sum, s) => sum + s.downloadCount, 0);
      return {
        stickers: filtered.slice(0, args.limit),
        totals: { stickers: enriched.length, members: memberIds.size, downloads: totalDownloads },
      };
    },
  }),

  addGallerySticker: defineAction({
    description: "Adds one ready-made sticker directly to the members gallery: finds or creates the current user's published community gallery pack and stores the sticker there so it appears in the gallery immediately.",
    request: z.object({
      name: z.string().trim().max(60).default(""),
      emoji: z.string().max(8).default(""),
      dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
      mimeType: z.string().max(60),
      kind: z.enum(["static", "animated"]).default("static"),
      width: z.number().int().positive().max(4096).default(512),
      height: z.number().int().positive().max(4096).default(512),
    }),
    response: z.object({ stickerId: z.number(), packId: z.number(), url: z.string().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const settings = await getSettings(db);
      const bytes = decodeBase64(args.dataBase64);
      if (bytes.byteLength > settings.maxStickerBytes) throw new Error("حجم الملصق أكبر من الحد المسموح");
      // Find or create this user's gallery pack (published immediately)
      let packRows = await db
        .select()
        .from(schema.stickerPacks)
        .where(and(eq(schema.stickerPacks.ownerId, user.id), eq(schema.stickerPacks.name, GALLERY_PACK_NAME)))
        .limit(1);
      let pack = packRows[0];
      if (!pack) {
        const inserted = await db
          .insert(schema.stickerPacks)
          .values({ ownerId: user.id, name: GALLERY_PACK_NAME, description: GALLERY_PACK_DESC, categoryId: null, status: "published" })
          .returning();
        pack = inserted[0];
        if (!pack) throw new Error("failed to create gallery pack");
      } else if (pack.status !== "published") {
        await db.update(schema.stickerPacks).set({ status: "published" }).where(eq(schema.stickerPacks.id, pack.id));
        pack = { ...pack, status: "published" as const };
      }
      const key = `stickers/${pack.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      const maxOrder = await db.select({ n: sql<number>`coalesce(max(sort_order), -1)` }).from(schema.stickers).where(eq(schema.stickers.packId, pack.id));
      const insertedSticker = await db
        .insert(schema.stickers)
        .values({
          packId: pack.id,
          name: args.name.trim() || "ستيكر المعرض",
          emoji: args.emoji,
          blobKey: key,
          mimeType: args.mimeType,
          kind: args.kind,
          width: args.width,
          height: args.height,
          sizeBytes: bytes.byteLength,
          sortOrder: (maxOrder[0]?.n ?? -1) + 1,
        })
        .returning({ id: schema.stickers.id });
      const row = insertedSticker[0];
      if (!row) throw new Error("failed to add gallery sticker");
      if (!pack.coverBlobKey) {
        await db.update(schema.stickerPacks).set({ coverBlobKey: key }).where(eq(schema.stickerPacks.id, pack.id));
      }
      ctx.invalidateQueries();
      return { stickerId: row.id, packId: pack.id, url: await blobUrl(ctx, key) };
    },
  }),

  getPack: defineAction({
    description: "Returns one pack with all of its stickers and audio attachments.",
    request: z.object({ packId: z.number().int().positive() }),
    response: z.object({ pack: packSummaryShape, stickers: z.array(stickerShape), isOwner: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const rows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, args.packId)).limit(1);
      const pack = rows[0];
      if (!pack) throw new Error("الحزمة غير موجودة");
      if (pack.status !== "published" && pack.ownerId !== user.id && user.role !== "admin") {
        throw new Error("الحزمة غير منشورة بعد");
      }
      const stickerRows = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.packId, pack.id))
        .orderBy(asc(schema.stickers.sortOrder), asc(schema.stickers.id));
      const shaped = await shapePacks(ctx, db, [pack], user.id);
      const summary = shaped[0];
      if (!summary) throw new Error("الحزمة غير موجودة");
      return { pack: summary, stickers: await shapeStickers(ctx, db, stickerRows, user.id), isOwner: pack.ownerId === user.id };
    },
  }),

  createPack: defineAction({
    description: "Creates a sticker pack (draft, pending review, or published) and returns its id.",
    request: z.object({
      name: z.string().trim().min(1).max(80),
      description: z.string().max(500).default(""),
      categoryId: z.number().int().positive().nullable().default(null),
      publish: z.enum(["draft", "publish"]).default("publish"),
    }),
    response: z.object({ packId: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const inserted = await db
        .insert(schema.stickerPacks)
        .values({
          ownerId: user.id,
          name: args.name,
          description: args.description,
          categoryId: args.categoryId,
          status: args.publish === "publish" ? "pending" : "draft",
        })
        .returning({ id: schema.stickerPacks.id });
      const row = inserted[0];
      if (!row) throw new Error("failed to create pack");
      ctx.invalidateQueries();
      return { packId: row.id };
    },
  }),

  updatePack: defineAction({
    description: "Updates a pack's name, description, category, cover, or status.",
    request: z.object({
      packId: z.number().int().positive(),
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().max(500).optional(),
      categoryId: z.number().int().positive().nullable().optional(),
      status: z.enum(["draft", "pending", "published"]).optional(),
      coverStickerId: z.number().int().positive().nullable().optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const rows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, args.packId)).limit(1);
      const pack = rows[0];
      if (!pack) throw new Error("الحزمة غير موجودة");
      if (pack.ownerId !== user.id && user.role !== "admin") throw new Error("لا تملك صلاحية تعديل هذه الحزمة");
      const patch: Partial<PackRow> = { updatedAt: new Date() };
      if (args.name !== undefined) patch.name = args.name;
      if (args.description !== undefined) patch.description = args.description;
      if (args.categoryId !== undefined) patch.categoryId = args.categoryId;
      if (args.status !== undefined) patch.status = args.status;
      if (args.coverStickerId !== undefined) {
        if (args.coverStickerId == null) patch.coverBlobKey = null;
        else {
          const st = await db.select().from(schema.stickers).where(eq(schema.stickers.id, args.coverStickerId)).limit(1);
          if (st[0]) patch.coverBlobKey = st[0].blobKey;
        }
      }
      await db.update(schema.stickerPacks).set(patch).where(eq(schema.stickerPacks.id, pack.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deletePack: defineAction({
    description: "Deletes a pack with all its stickers, audio, favorites, likes, and reports.",
    request: z.object({ packId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const rows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, args.packId)).limit(1);
      const pack = rows[0];
      if (!pack) throw new Error("الحزمة غير موجودة");
      if (pack.ownerId !== user.id && user.role !== "admin") throw new Error("لا تملك صلاحية حذف هذه الحزمة");
      const sts = await db.select().from(schema.stickers).where(eq(schema.stickers.packId, pack.id));
      const ids = sts.map((s) => s.id);
      if (ids.length) {
        await db.delete(schema.stickerAudio).where(inArray(schema.stickerAudio.stickerId, ids));
        await db.delete(schema.favorites).where(inArray(schema.favorites.stickerId, ids));
        await db.delete(schema.likes).where(inArray(schema.likes.stickerId, ids));
        await db.delete(schema.reports).where(inArray(schema.reports.stickerId, ids));
        await db.delete(schema.downloads).where(inArray(schema.downloads.stickerId, ids));
      }
      await db.delete(schema.favorites).where(eq(schema.favorites.packId, pack.id));
      await db.delete(schema.likes).where(eq(schema.likes.packId, pack.id));
      await db.delete(schema.reports).where(eq(schema.reports.packId, pack.id));
      await db.delete(schema.downloads).where(eq(schema.downloads.packId, pack.id));
      await db.delete(schema.stickers).where(eq(schema.stickers.packId, pack.id));
      await db.delete(schema.stickerPacks).where(eq(schema.stickerPacks.id, pack.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addSticker: defineAction({
    description: "Stores one sticker image (base64) into blob storage and adds it to a pack.",
    request: z.object({
      packId: z.number().int().positive(),
      name: z.string().max(60).default(""),
      emoji: z.string().max(8).default(""),
      dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
      mimeType: z.string().max(60),
      kind: z.enum(["static", "animated"]).default("static"),
      width: z.number().int().positive().max(4096).default(512),
      height: z.number().int().positive().max(4096).default(512),
    }),
    response: z.object({ stickerId: z.number(), url: z.string().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const settings = await getSettings(db);
      const packRows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, args.packId)).limit(1);
      const pack = packRows[0];
      if (!pack) throw new Error("الحزمة غير موجودة");
      if (pack.ownerId !== user.id && user.role !== "admin") throw new Error("لا تملك صلاحية التعديل على هذه الحزمة");
      const countRows = await db.select({ n: sql<number>`count(*)` }).from(schema.stickers).where(eq(schema.stickers.packId, pack.id));
      if ((countRows[0]?.n ?? 0) >= settings.maxStickersPerPack) {
        throw new Error(`وصلت للحد الأقصى: ${settings.maxStickersPerPack} ملصقاً في الحزمة`);
      }
      const bytes = decodeBase64(args.dataBase64);
      if (bytes.byteLength > settings.maxStickerBytes) throw new Error("حجم الملصق أكبر من الحد المسموح");
      const key = `stickers/${pack.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      const maxOrder = await db.select({ n: sql<number>`coalesce(max(sort_order), -1)` }).from(schema.stickers).where(eq(schema.stickers.packId, pack.id));
      const inserted = await db
        .insert(schema.stickers)
        .values({
          packId: pack.id,
          name: args.name,
          emoji: args.emoji,
          blobKey: key,
          mimeType: args.mimeType,
          kind: args.kind,
          width: args.width,
          height: args.height,
          sizeBytes: bytes.byteLength,
          sortOrder: (maxOrder[0]?.n ?? -1) + 1,
        })
        .returning({ id: schema.stickers.id });
      const row = inserted[0];
      if (!row) throw new Error("failed to add sticker");
      if (!pack.coverBlobKey) {
        await db.update(schema.stickerPacks).set({ coverBlobKey: key }).where(eq(schema.stickerPacks.id, pack.id));
      }
      ctx.invalidateQueries();
      return { stickerId: row.id, url: await blobUrl(ctx, key) };
    },
  }),

  updateSticker: defineAction({
    description: "Renames a sticker or changes its emoji.",
    request: z.object({
      stickerId: z.number().int().positive(),
      name: z.string().max(60).optional(),
      emoji: z.string().max(8).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.stickers).where(eq(schema.stickers.id, args.stickerId)).limit(1);
      if (!rows[0]) throw new Error("الملصق غير موجود");
      const patch: Partial<StickerRow> = {};
      if (args.name !== undefined) patch.name = args.name;
      if (args.emoji !== undefined) patch.emoji = args.emoji;
      await db.update(schema.stickers).set(patch).where(eq(schema.stickers.id, args.stickerId));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteSticker: defineAction({
    description: "Deletes one sticker and its attached audio.",
    request: z.object({ stickerId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.stickerAudio).where(eq(schema.stickerAudio.stickerId, args.stickerId));
      await db.delete(schema.favorites).where(eq(schema.favorites.stickerId, args.stickerId));
      await db.delete(schema.likes).where(eq(schema.likes.stickerId, args.stickerId));
      await db.delete(schema.reports).where(eq(schema.reports.stickerId, args.stickerId));
      await db.delete(schema.stickers).where(eq(schema.stickers.id, args.stickerId));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  reorderStickers: defineAction({
    description: "Saves a new sticker order inside a pack.",
    request: z.object({ packId: z.number().int().positive(), orderedIds: z.array(z.number().int().positive()).max(60) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      for (let i = 0; i < args.orderedIds.length; i++) {
        const id = args.orderedIds[i];
        if (id) await db.update(schema.stickers).set({ sortOrder: i }).where(eq(schema.stickers.id, id));
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  attachAudio: defineAction({
    description: "Attaches an audio file (base64 MP3/OGG/WebM) to a sticker, replacing any previous audio.",
    request: z.object({
      stickerId: z.number().int().positive(),
      dataBase64: z.string().min(10).max(MAX_AUDIO_B64),
      mimeType: z.string().max(60),
      durationSec: z.number().min(0).max(3600).default(0),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const bytes = decodeBase64(args.dataBase64);
      if (bytes.byteLength > settings.maxAudioBytes) throw new Error("حجم الملف الصوتي أكبر من الحد المسموح");
      const key = `audio/${args.stickerId}/${Date.now()}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      await db.delete(schema.stickerAudio).where(eq(schema.stickerAudio.stickerId, args.stickerId));
      await db.insert(schema.stickerAudio).values({
        stickerId: args.stickerId,
        blobKey: key,
        mimeType: args.mimeType,
        durationSec: args.durationSec,
        sizeBytes: bytes.byteLength,
      });
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  removeAudio: defineAction({
    description: "Removes the audio attached to a sticker.",
    request: z.object({ stickerId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.stickerAudio).where(eq(schema.stickerAudio.stickerId, args.stickerId));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  toggleFavorite: defineAction({
    description: "Toggles favorite on a pack or a sticker for the current user.",
    request: z.object({
      packId: z.number().int().positive().nullable().default(null),
      stickerId: z.number().int().positive().nullable().default(null),
    }),
    response: z.object({ isFavorite: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const cond = args.packId
        ? and(eq(schema.favorites.userId, user.id), eq(schema.favorites.packId, args.packId))
        : and(eq(schema.favorites.userId, user.id), eq(schema.favorites.stickerId, args.stickerId ?? -1));
      const existing = await db.select().from(schema.favorites).where(cond).limit(1);
      if (existing[0]) {
        await db.delete(schema.favorites).where(eq(schema.favorites.id, existing[0].id));
        ctx.invalidateQueries();
        return { isFavorite: false };
      }
      await db.insert(schema.favorites).values({ userId: user.id, packId: args.packId, stickerId: args.stickerId });
      ctx.invalidateQueries();
      return { isFavorite: true };
    },
  }),

  toggleLike: defineAction({
    description: "Toggles like on a pack or a sticker and updates its like counter.",
    request: z.object({
      packId: z.number().int().positive().nullable().default(null),
      stickerId: z.number().int().positive().nullable().default(null),
    }),
    response: z.object({ liked: z.boolean(), likeCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const cond = args.packId
        ? and(eq(schema.likes.userId, user.id), eq(schema.likes.packId, args.packId))
        : and(eq(schema.likes.userId, user.id), eq(schema.likes.stickerId, args.stickerId ?? -1));
      const existing = await db.select().from(schema.likes).where(cond).limit(1);
      let delta = 1;
      if (existing[0]) {
        await db.delete(schema.likes).where(eq(schema.likes.id, existing[0].id));
        delta = -1;
      } else {
        await db.insert(schema.likes).values({ userId: user.id, packId: args.packId, stickerId: args.stickerId });
      }
      let likeCount = 0;
      if (args.packId) {
        await db.update(schema.stickerPacks).set({ likeCount: sql`max(0, like_count + ${delta})` }).where(eq(schema.stickerPacks.id, args.packId));
        const rows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, args.packId)).limit(1);
        likeCount = rows[0]?.likeCount ?? 0;
      } else if (args.stickerId) {
        await db.update(schema.stickers).set({ likeCount: sql`max(0, like_count + ${delta})` }).where(eq(schema.stickers.id, args.stickerId));
        const rows = await db.select().from(schema.stickers).where(eq(schema.stickers.id, args.stickerId)).limit(1);
        likeCount = rows[0]?.likeCount ?? 0;
      }
      ctx.invalidateQueries();
      return { liked: delta === 1, likeCount };
    },
  }),

  recordDownload: defineAction({
    description: "Records a download of a pack or sticker and increments its counter.",
    request: z.object({
      packId: z.number().int().positive().nullable().default(null),
      stickerId: z.number().int().positive().nullable().default(null),
      kind: z.string().max(30).default("pack_zip"),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      await db.insert(schema.downloads).values({ userId: user.id, packId: args.packId, stickerId: args.stickerId, kind: args.kind });
      if (args.packId) {
        await db.update(schema.stickerPacks).set({ downloadCount: sql`download_count + 1` }).where(eq(schema.stickerPacks.id, args.packId));
      }
      if (args.stickerId) {
        await db.update(schema.stickers).set({ downloadCount: sql`download_count + 1` }).where(eq(schema.stickers.id, args.stickerId));
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  reportContent: defineAction({
    description: "Files a report against a pack or a sticker.",
    request: z.object({
      packId: z.number().int().positive().nullable().default(null),
      stickerId: z.number().int().positive().nullable().default(null),
      reason: z.string().trim().min(3).max(300),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      await db.insert(schema.reports).values({ reporterId: user.id, packId: args.packId, stickerId: args.stickerId, reason: args.reason });
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  getProfileStats: defineAction({
    description: "Returns profile statistics: my packs, favorites count, and total downloads of my packs.",
    request: z.object({}),
    response: z.object({
      myPacks: z.number(),
      publishedPacks: z.number(),
      favorites: z.number(),
      totalDownloads: z.number(),
      totalLikes: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      const mine = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.ownerId, user.id));
      const favs = await db.select({ n: sql<number>`count(*)` }).from(schema.favorites).where(eq(schema.favorites.userId, user.id));
      return {
        myPacks: mine.length,
        publishedPacks: mine.filter((p) => p.status === "published").length,
        favorites: favs[0]?.n ?? 0,
        totalDownloads: mine.reduce((s, p) => s + p.downloadCount, 0),
        totalLikes: mine.reduce((s, p) => s + p.likeCount, 0),
      };
    },
  }),

  getPackExport: defineAction({
    description: "Returns a pack's sticker and audio file URLs plus manifest info for building a WhatsApp-ready ZIP on the client.",
    request: z.object({ packId: z.number().int().positive() }),
    response: z.object({
      packName: z.string(),
      publisher: z.string(),
      tray: z.object({ url: z.string(), mimeType: z.string() }).nullable(),
      files: z.array(z.object({
        name: z.string(),
        stickerName: z.string(),
        emoji: z.string(),
        url: z.string(),
        mimeType: z.string(),
        audio: z.object({ url: z.string(), mimeType: z.string(), fileName: z.string() }).nullable(),
      })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const packRows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, args.packId)).limit(1);
      const pack = packRows[0];
      if (!pack) throw new Error("الحزمة غير موجودة");
      const owner = await db.select().from(schema.users).where(eq(schema.users.id, pack.ownerId)).limit(1);
      const stickerRows = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.packId, pack.id))
        .orderBy(asc(schema.stickers.sortOrder), asc(schema.stickers.id));
      const files = [];
      for (let i = 0; i < stickerRows.length; i++) {
        const s = stickerRows[i];
        if (!s) continue;
        const url = await blobUrl(ctx, s.blobKey);
        if (!url) continue;
        const ext = s.mimeType.includes("webp") ? "webp" : s.mimeType.includes("png") ? "png" : "webp";
        const audioRows = await db.select().from(schema.stickerAudio).where(eq(schema.stickerAudio.stickerId, s.id)).limit(1);
        let audio = null;
        const audioRow = audioRows[0];
        if (audioRow) {
          const audioUrl = await blobUrl(ctx, audioRow.blobKey);
          if (audioUrl) {
            const aExt = audioRow.mimeType.includes("ogg") ? "ogg" : audioRow.mimeType.includes("webm") ? "webm" : "mp3";
            audio = {
              url: audioUrl,
              mimeType: audioRow.mimeType,
              fileName: `audio_${String(i + 1).padStart(2, "0")}.${aExt}`,
            };
          }
        }
        files.push({
          name: `${String(i + 1).padStart(2, "0")}.${ext}`,
          stickerName: s.name,
          emoji: s.emoji,
          url,
          mimeType: s.mimeType,
          audio,
        });
      }
      let tray = null;
      if (pack.coverBlobKey) {
        const trayUrl = await blobUrl(ctx, pack.coverBlobKey);
        if (trayUrl) {
          const coverSticker = stickerRows.find((s) => s.blobKey === pack.coverBlobKey);
          tray = { url: trayUrl, mimeType: coverSticker?.mimeType ?? "image/webp" };
        }
      }
      return { packName: pack.name, publisher: owner[0]?.displayName ?? "StickerHub", tray, files };
    },
  }),

  removeBackground: defineAction({
    description: "Uses AI vision to isolate the main subject of an uploaded photo and returns it as a transparent PNG cutout (base64).",
    request: z.object({
      dataBase64: z.string().min(10).max(MAX_IMAGE_B64),
      mimeType: z.string(),
    }),
    response: z.object({ cutoutPngBase64: z.string() }),
    async handler(ctx, args) {
      if (args.mimeType !== "image/jpeg" && args.mimeType !== "image/png") {
        throw new Error("لإزالة الخلفية بالذكاء الاصطناعي حوّل الصورة إلى JPG أو PNG أولاً من المتصفح");
      }
      const result = await ctx.inference.complete(
        "Isolate the single main subject (person, animal, or object) in this photo and remove the entire background. Return the subject alone, tightly cropped, on a fully transparent background, as a PNG image encoded in base64. Keep the subject's original colors, details, and proportions exactly; do not add text, borders, shadows, or any new elements.",
        {
          images: [{ dataBase64: args.dataBase64, mimeType: args.mimeType as "image/jpeg" | "image/png" }],
          schema: z.object({ cutoutPngBase64: z.string() }),
        },
      );
      return { cutoutPngBase64: result.cutoutPngBase64 };
    },
  }),

  adminGetDashboard: defineAction({
    description: "Admin: platform statistics, pending packs, users, categories, reports, and recent activity.",
    request: z.object({}),
    response: z.object({
      stats: z.object({
        users: z.number(),
        packs: z.number(),
        publishedPacks: z.number(),
        pendingPacks: z.number(),
        stickers: z.number(),
        downloads: z.number(),
        likes: z.number(),
        openReports: z.number(),
        storageBytes: z.number(),
      }),
      pendingPacks: z.array(packSummaryShape),
      users: z.array(z.object({ id: z.number(), displayName: z.string(), username: z.string(), role: z.string(), packCount: z.number() })),
      reports: z.array(z.object({
        id: z.number(),
        reason: z.string(),
        status: z.string(),
        packId: z.number().nullable(),
        stickerId: z.number().nullable(),
        packName: z.string().nullable(),
        createdAt: z.string(),
      })),
      recentDownloads: z.array(z.object({ id: z.number(), kind: z.string(), packName: z.string().nullable(), createdAt: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      if (user.role !== "admin") throw new Error("هذه الصفحة للإدارة فقط");
      const count = async (table: typeof schema.users | typeof schema.stickerPacks | typeof schema.stickers | typeof schema.downloads | typeof schema.likes) => {
        const r = await db.select({ n: sql<number>`count(*)` }).from(table);
        return r[0]?.n ?? 0;
      };
      const publishedCount = await db.select({ n: sql<number>`count(*)` }).from(schema.stickerPacks).where(eq(schema.stickerPacks.status, "published"));
      const pendingRows = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.status, "pending")).orderBy(desc(schema.stickerPacks.id));
      const pendingCount = pendingRows.length;
      const openReports = await db.select({ n: sql<number>`count(*)` }).from(schema.reports).where(eq(schema.reports.status, "open"));
      const dlSum = await db.select({ n: sql<number>`count(*)` }).from(schema.downloads);
      const allUsers = await db.select().from(schema.users).orderBy(asc(schema.users.id));
      const userList = [];
      for (const u of allUsers) {
        const pc = await db.select({ n: sql<number>`count(*)` }).from(schema.stickerPacks).where(eq(schema.stickerPacks.ownerId, u.id));
        userList.push({ id: u.id, displayName: u.displayName, username: u.username, role: u.role, packCount: pc[0]?.n ?? 0 });
      }
      const reportRows = await db.select().from(schema.reports).orderBy(desc(schema.reports.id)).limit(30);
      const reportList = [];
      for (const r of reportRows) {
        let packName: string | null = null;
        if (r.packId) {
          const pr = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, r.packId)).limit(1);
          packName = pr[0]?.name ?? null;
        }
        reportList.push({
          id: r.id,
          reason: r.reason,
          status: r.status,
          packId: r.packId,
          stickerId: r.stickerId,
          packName,
          createdAt: r.createdAt.toISOString(),
        });
      }
      const dlRows = await db.select().from(schema.downloads).orderBy(desc(schema.downloads.id)).limit(15);
      const dlList = [];
      for (const d of dlRows) {
        let packName: string | null = null;
        if (d.packId) {
          const pr = await db.select().from(schema.stickerPacks).where(eq(schema.stickerPacks.id, d.packId)).limit(1);
          packName = pr[0]?.name ?? null;
        }
        dlList.push({ id: d.id, kind: d.kind, packName, createdAt: d.createdAt.toISOString() });
      }
      const stickerBytes = await db.select({ n: sql<number>`coalesce(sum(size_bytes),0)` }).from(schema.stickers);
      const audioBytes = await db.select({ n: sql<number>`coalesce(sum(size_bytes),0)` }).from(schema.stickerAudio);
      return {
        stats: {
          users: await count(schema.users),
          packs: await count(schema.stickerPacks),
          publishedPacks: publishedCount[0]?.n ?? 0,
          pendingPacks: pendingCount,
          stickers: await count(schema.stickers),
          downloads: dlSum[0]?.n ?? 0,
          likes: await count(schema.likes),
          openReports: openReports[0]?.n ?? 0,
          storageBytes: (stickerBytes[0]?.n ?? 0) + (audioBytes[0]?.n ?? 0),
        },
        pendingPacks: await shapePacks(ctx, db, pendingRows, user.id),
        users: userList,
        reports: reportList,
        recentDownloads: dlList,
      };
    },
  }),

  adminReviewPack: defineAction({
    description: "Admin: approve (publish), reject, feature/unfeature, or delete a pack.",
    request: z.object({
      packId: z.number().int().positive(),
      action: z.enum(["publish", "reject", "feature", "unfeature"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      if (user.role !== "admin") throw new Error("للإدارة فقط");
      if (args.action === "publish") {
        await db.update(schema.stickerPacks).set({ status: "published" }).where(eq(schema.stickerPacks.id, args.packId));
      } else if (args.action === "reject") {
        await db.update(schema.stickerPacks).set({ status: "rejected" }).where(eq(schema.stickerPacks.id, args.packId));
      } else if (args.action === "feature") {
        await db.update(schema.stickerPacks).set({ isFeatured: true }).where(eq(schema.stickerPacks.id, args.packId));
      } else {
        await db.update(schema.stickerPacks).set({ isFeatured: false }).where(eq(schema.stickerPacks.id, args.packId));
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  adminResolveReport: defineAction({
    description: "Admin: mark a report resolved or dismissed.",
    request: z.object({ reportId: z.number().int().positive(), status: z.enum(["resolved", "dismissed"]) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      if (user.role !== "admin") throw new Error("للإدارة فقط");
      await db.update(schema.reports).set({ status: args.status }).where(eq(schema.reports.id, args.reportId));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  adminSaveCategory: defineAction({
    description: "Admin: create or rename a category.",
    request: z.object({
      id: z.number().int().positive().nullable().default(null),
      nameAr: z.string().trim().min(1).max(40),
      nameEn: z.string().trim().min(1).max(40),
      icon: z.string().max(30).default("sparkles"),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      if (user.role !== "admin") throw new Error("للإدارة فقط");
      if (args.id) {
        await db.update(schema.categories).set({ nameAr: args.nameAr, nameEn: args.nameEn, icon: args.icon }).where(eq(schema.categories.id, args.id));
      } else {
        const maxOrder = await db.select({ n: sql<number>`coalesce(max(sort_order), 0)` }).from(schema.categories);
        await db.insert(schema.categories).values({ nameAr: args.nameAr, nameEn: args.nameEn, icon: args.icon, sortOrder: (maxOrder[0]?.n ?? 0) + 1 });
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  adminDeleteCategory: defineAction({
    description: "Admin: delete a category (packs keep existing without it).",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      if (user.role !== "admin") throw new Error("للإدارة فقط");
      await db.update(schema.stickerPacks).set({ categoryId: null }).where(eq(schema.stickerPacks.categoryId, args.id));
      await db.delete(schema.categories).where(eq(schema.categories.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  adminUpdateSettings: defineAction({
    description: "Admin: update platform limits (max stickers per pack, max file sizes).",
    request: z.object({
      maxStickersPerPack: z.number().int().min(3).max(100),
      maxStickerBytes: z.number().int().min(102400).max(10485760),
      maxAudioBytes: z.number().int().min(102400).max(20971520),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const user = await ensureUser(ctx);
      if (user.role !== "admin") throw new Error("للإدارة فقط");
      const entries: Array<[string, string]> = [
        ["max_stickers_per_pack", String(args.maxStickersPerPack)],
        ["max_sticker_bytes", String(args.maxStickerBytes)],
        ["max_audio_bytes", String(args.maxAudioBytes)],
      ];
      for (const [key, value] of entries) {
        await db.insert(schema.appSettings).values({ key, value }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value } });
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

} satisfies ActionsModule;
