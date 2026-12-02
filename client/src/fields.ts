// Static form-field props for the client inputs, transcribed from the
// server action Zod schemas (server/src/actions.ts). This replaces the
// build-time field macro from the host SDK: Vite has no Bun macro,
// so the limits are written out once here and spread onto the inputs with
// `{...FIELDS.<action>.<field>}` exactly as before. Keep the numbers in sync
// with the server schemas — they are the same validation limits.

export const FIELDS = {
  createPack: {
    name: { maxLength: 80, required: true },
    description: { maxLength: 500 },
  },
  addSticker: {
    name: { maxLength: 60 },
  },
  reportContent: {
    reason: { maxLength: 300, required: true },
  },
  addGallerySticker: {
    name: { maxLength: 60 },
    emoji: { maxLength: 8 },
  },
  getGallery: {
    query: { maxLength: 100 },
  },
  listPacks: {
    query: { maxLength: 100 },
  },
  updateProfile: {
    displayName: { maxLength: 60, required: true },
    username: { maxLength: 30, required: true },
    bio: { maxLength: 200 },
  },
  adminSaveCategory: {
    nameAr: { maxLength: 40, required: true },
    nameEn: { maxLength: 40, required: true },
  },
  adminListStorage: {
    prefix: { maxLength: 200 },
  },
  adminDeleteStorageFile: {
    key: { maxLength: 500, required: true },
  },
  adminUpdateSettings: {
    maxStickersPerPack: { type: "number", min: 3, max: 100, required: true },
    maxStickerBytes: { type: "number", min: 102400, max: 10485760, required: true },
    maxAudioBytes: { type: "number", min: 102400, max: 20971520, required: true },
  },
} as const;
