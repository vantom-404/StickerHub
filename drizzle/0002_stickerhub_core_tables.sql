DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  display_name TEXT NOT NULL,
  username TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  avatar_blob_key TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'sparkles',
  sort_order INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE sticker_packs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category_id INTEGER REFERENCES categories(id),
  cover_blob_key TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  is_featured INTEGER NOT NULL DEFAULT 0,
  download_count INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE stickers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id INTEGER NOT NULL REFERENCES sticker_packs(id),
  name TEXT NOT NULL DEFAULT '',
  blob_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'static',
  width INTEGER NOT NULL DEFAULT 512,
  height INTEGER NOT NULL DEFAULT 512,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  emoji TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  download_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE sticker_audio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sticker_id INTEGER NOT NULL REFERENCES stickers(id),
  blob_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  duration_sec REAL NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  pack_id INTEGER REFERENCES sticker_packs(id),
  sticker_id INTEGER REFERENCES stickers(id),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE likes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  pack_id INTEGER REFERENCES sticker_packs(id),
  sticker_id INTEGER REFERENCES stickers(id),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  pack_id INTEGER REFERENCES sticker_packs(id),
  sticker_id INTEGER REFERENCES stickers(id),
  kind TEXT NOT NULL DEFAULT 'pack_zip',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER REFERENCES users(id),
  pack_id INTEGER REFERENCES sticker_packs(id),
  sticker_id INTEGER REFERENCES stickers(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_packs_status ON sticker_packs(status);
--> statement-breakpoint
CREATE INDEX idx_packs_owner ON sticker_packs(owner_id);
--> statement-breakpoint
CREATE INDEX idx_stickers_pack ON stickers(pack_id);
--> statement-breakpoint
CREATE INDEX idx_audio_sticker ON sticker_audio(sticker_id);
--> statement-breakpoint
CREATE INDEX idx_favorites_user ON favorites(user_id);
--> statement-breakpoint
CREATE INDEX idx_likes_user ON likes(user_id);
--> statement-breakpoint
INSERT INTO categories (name_ar, name_en, icon, sort_order) VALUES
  ('حب ورومانسية', 'Love & Romance', 'heart', 1),
  ('ضحك وكوميديا', 'Funny & Comedy', 'laugh', 2),
  ('تعبيرات وردود', 'Reactions', 'message-circle', 3),
  ('أنمي', 'Anime', 'sparkles', 4),
  ('شخصيات كرتونية', 'Cartoon Characters', 'smile', 5),
  ('إسلاميات', 'Islamic', 'moon-star', 6),
  ('أعياد ومناسبات', 'Holidays & Events', 'party-popper', 7),
  ('حيوانات', 'Animals', 'cat', 8),
  ('ألعاب', 'Gaming', 'gamepad-2', 9),
  ('ملصقات صوتية', 'Audio Stickers', 'volume-2', 10);
--> statement-breakpoint
INSERT INTO app_settings (key, value) VALUES ('max_stickers_per_pack', '30'), ('max_sticker_bytes', '2097152'), ('max_audio_bytes', '5242880');
