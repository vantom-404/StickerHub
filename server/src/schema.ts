// StickerHub schema — mirrors the requested relational design
// (users, categories, sticker_packs, stickers, sticker_audio, favorites,
// likes, downloads, reports, app_settings) on the artifact's SQLite store.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  displayName: text("display_name").notNull(),
  username: text("username").notNull(),
  bio: text("bio").notNull().default(""),
  avatarBlobKey: text("avatar_blob_key"),
  role: text("role", { enum: ["admin", "member"] }).notNull().default("member"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  icon: text("icon").notNull().default("sparkles"),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const stickerPacks = sqliteTable("sticker_packs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerId: integer("owner_id")
    .notNull()
    .references(() => users.id),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  categoryId: integer("category_id").references(() => categories.id),
  coverBlobKey: text("cover_blob_key"),
  status: text("status", { enum: ["draft", "pending", "published", "rejected"] })
    .notNull()
    .default("draft"),
  isFeatured: integer("is_featured", { mode: "boolean" }).notNull().default(false),
  downloadCount: integer("download_count").notNull().default(0),
  likeCount: integer("like_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const stickers = sqliteTable("stickers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  packId: integer("pack_id")
    .notNull()
    .references(() => stickerPacks.id),
  name: text("name").notNull().default(""),
  blobKey: text("blob_key").notNull(),
  mimeType: text("mime_type").notNull(),
  kind: text("kind", { enum: ["static", "animated"] }).notNull().default("static"),
  width: integer("width").notNull().default(512),
  height: integer("height").notNull().default(512),
  sizeBytes: integer("size_bytes").notNull().default(0),
  emoji: text("emoji").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  likeCount: integer("like_count").notNull().default(0),
  downloadCount: integer("download_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const stickerAudio = sqliteTable("sticker_audio", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  stickerId: integer("sticker_id")
    .notNull()
    .references(() => stickers.id),
  blobKey: text("blob_key").notNull(),
  mimeType: text("mime_type").notNull(),
  durationSec: real("duration_sec").notNull().default(0),
  sizeBytes: integer("size_bytes").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const favorites = sqliteTable("favorites", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  packId: integer("pack_id").references(() => stickerPacks.id),
  stickerId: integer("sticker_id").references(() => stickers.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const likes = sqliteTable("likes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  packId: integer("pack_id").references(() => stickerPacks.id),
  stickerId: integer("sticker_id").references(() => stickers.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const downloads = sqliteTable("downloads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").references(() => users.id),
  packId: integer("pack_id").references(() => stickerPacks.id),
  stickerId: integer("sticker_id").references(() => stickers.id),
  kind: text("kind").notNull().default("pack_zip"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const reports = sqliteTable("reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  reporterId: integer("reporter_id").references(() => users.id),
  packId: integer("pack_id").references(() => stickerPacks.id),
  stickerId: integer("sticker_id").references(() => stickers.id),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["open", "resolved", "dismissed"] })
    .notNull()
    .default("open"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
