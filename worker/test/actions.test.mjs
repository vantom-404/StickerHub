// Worker API tests — run against a local `wrangler dev` server backed by
// the mocked Supabase layer (worker/test/mock-supabase.mjs).
// Run via: npm run test:worker   (starts mock + wrangler dev, runs this file)
// Or directly with WORKER_URL set: node --test worker/test/actions.test.mjs
//
// Seed (mock): pack 1 = published (owner), pack 2 = draft (owner),
// pack 3 = published (other). Sticker 1,2 in pack 1 (audio on sticker 1),
// sticker 3 in pack 2, sticker 4 in pack 3. Categories: 1, 2.

import test from "node:test";
import assert from "node:assert/strict";

const WORKER_URL = process.env.WORKER_URL ?? "http://127.0.0.1:8787";
const OWNER = "test-token-owner";
const ADMIN = "test-token-admin";
const OTHER = "test-token-other";
const INVALID = "test-token-invalid";

const PACK_PUBLISHED = 1;
const PACK_DRAFT = 2;
const PACK_OTHER = 3;
const STICKER_1 = 1;
const STICKER_2 = 2;
const STICKER_OTHER = 4;
const OTHER_ID = "33333333-3333-4333-8333-333333333333";

// Base64 fixtures with REAL magic bytes (v18 magic-byte sniffing rejects
// anything else): a minimal WebP ("RIFF....WEBP"), a minimal JPEG
// (FF D8 FF), and OggS audio. The trailing filler is arbitrary.
const IMG_B64 = "UklGRhAAAABXRUJQdGlueS1pbWFnZS1ieXRlcw=="; // WebP
const JPEG_B64 = "/9j/4AAQSkZJRgABdGlueS1pbWFnZS1ieXRlcw=="; // JPEG
const AUDIO_B64 = "T2dnU3RpbnktYXVkaW8tYnl0ZXM="; // OggS
// Mismatched bytes: PNG magic sent with a WebP mimeType (must 400).
const PNG_B64 = "iVBORw0KGgp0aW55LWltYWdlLWJ5dGVz";

async function call(action, args = {}, token) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${WORKER_URL}/api/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ action, args }),
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

function expectError(t, message) {
  t.assert.equal(typeof message, "string");
  t.assert.ok(message.length > 0);
}

/* (1) public read of published packs without login */
test("(1) public reads work anonymously", async (t) => {
  const boot = await call("getBootstrap", {});
  t.assert.equal(boot.status, 200);
  t.assert.equal(boot.body.user, null);
  t.assert.equal(boot.body.categories.length, 2);
  t.assert.deepEqual(boot.body.settings, {
    maxStickersPerPack: 30,
    maxStickerBytes: 2097152,
    maxAudioBytes: 5242880,
  });

  const list = await call("listPacks", {});
  t.assert.equal(list.status, 200);
  const ids = list.body.packs.map((p) => p.id);
  t.assert.ok(ids.includes(PACK_PUBLISHED));
  t.assert.ok(ids.includes(PACK_OTHER));
  t.assert.ok(!ids.includes(PACK_DRAFT));

  const home = await call("getHome", {});
  t.assert.equal(home.status, 200);
  t.assert.equal(home.body.totals.packs, 2);
  t.assert.equal(home.body.latest.length, 2);

  const pack = await call("getPack", { packId: PACK_PUBLISHED });
  t.assert.equal(pack.status, 200);
  t.assert.equal(pack.body.pack.id, PACK_PUBLISHED);
  t.assert.equal(pack.body.stickers.length, 2);
  t.assert.equal(pack.body.isOwner, false);
  t.assert.equal(pack.body.stickers[0].audio?.mimeType, "audio/ogg");
});

/* (2) owner-only edit/delete */
test("(2) owner-only edit/delete: owner succeeds, non-owner blocked", async (t) => {
  const created = await call("createPack", { name: "Owner Test Pack", publish: "draft" }, OWNER);
  t.assert.equal(created.status, 200);
  const packId = created.body.packId;
  t.assert.equal(typeof packId, "number");

  const updOther = await call("updatePack", { packId, name: "Hacked" }, OTHER);
  t.assert.equal(updOther.status, 403);
  expectError(t, updOther.body.error);

  const delOther = await call("deletePack", { packId }, OTHER);
  t.assert.equal(delOther.status, 403);

  const updOwner = await call("updatePack", { packId, name: "Owner Test Pack 2" }, OWNER);
  t.assert.equal(updOwner.status, 200);
  t.assert.deepEqual(updOwner.body, { ok: true });

  const delOwner = await call("deletePack", { packId }, OWNER);
  t.assert.equal(delOwner.status, 200);

  const gone = await call("getPack", { packId }, OWNER);
  t.assert.equal(gone.status, 400);
  // v18 (LOW-2): one generic message for "nonexistent" and "unpublished".
  t.assert.equal(gone.body.error, "الحزمة غير موجودة أو غير منشورة بعد");
});

/* (3) non-owner cannot read a draft pack via getPack */
test("(3) draft pack is invisible to non-owners", async (t) => {
  // v18 (LOW-2): nonexistent and unpublished share one generic message.
  const generic = "الحزمة غير موجودة أو غير منشورة بعد";
  const anon = await call("getPack", { packId: PACK_DRAFT });
  t.assert.equal(anon.status, 400);
  t.assert.equal(anon.body.error, generic);

  const other = await call("getPack", { packId: PACK_DRAFT }, OTHER);
  t.assert.equal(other.status, 400);
  t.assert.equal(other.body.error, generic);

  const owner = await call("getPack", { packId: PACK_DRAFT }, OWNER);
  t.assert.equal(owner.status, 200);
  t.assert.equal(owner.body.isOwner, true);

  const missing = await call("getPack", { packId: 99999 }, OWNER);
  t.assert.equal(missing.status, 400);
  t.assert.equal(missing.body.error, generic);
});

/* (4) admin actions blocked for non-admins */
test("(4) admin actions blocked for non-admins", async (t) => {
  for (const [action, args] of [
    ["adminGetDashboard", {}],
    ["adminReviewPack", { packId: PACK_DRAFT, action: "publish" }],
    ["adminResolveReport", { reportId: 1, status: "resolved" }],
    ["adminSaveCategory", { nameAr: "x", nameEn: "y" }],
    ["adminDeleteCategory", { id: 1 }],
    ["adminUpdateSettings", { maxStickersPerPack: 10, maxStickerBytes: 1000000, maxAudioBytes: 1000000 }],
  ]) {
    const asMember = await call(action, args, OWNER);
    t.assert.equal(asMember.status, 403, `${action} as member should be 403`);
    const anon = await call(action, args);
    t.assert.equal(anon.status, 401, `${action} anonymous should be 401`);
  }

  const dash = await call("adminGetDashboard", {}, ADMIN);
  t.assert.equal(dash.status, 200);
  t.assert.equal(dash.body.stats.users, 3);
  t.assert.equal(typeof dash.body.users[0].id, "string");
  t.assert.ok(Array.isArray(dash.body.pendingPacks));
});

/* (5) auth-required actions rejected without a token */
test("(5) auth-required actions rejected without a token", async (t) => {
  for (const [action, args] of [
    ["createPack", { name: "x" }],
    ["updateProfile", { displayName: "x", username: "xx" }],
    ["toggleFavorite", { packId: PACK_PUBLISHED }],
    ["reportContent", { packId: PACK_PUBLISHED, reason: "spam content" }],
    ["getProfileStats", {}],
    ["updateSticker", { stickerId: STICKER_1, name: "x" }],
    ["addSticker", { packId: PACK_PUBLISHED, dataBase64: IMG_B64, mimeType: "image/webp" }],
  ]) {
    const r = await call(action, args);
    t.assert.equal(r.status, 401, `${action} anonymous should be 401`);
    const bad = await call(action, args, INVALID);
    t.assert.equal(bad.status, 401, `${action} with invalid token should be 401`);
  }
});

/* (6) toggleFavorite / toggleLike validation */
test("(6) toggle validation: both-null and both-set rejected", async (t) => {
  for (const action of ["toggleFavorite", "toggleLike"]) {
    const neither = await call(action, {}, OWNER);
    t.assert.equal(neither.status, 400, `${action} both-null`);
    t.assert.equal(neither.body.error, "حدد حزمة أو ملصقاً");
    const both = await call(action, { packId: PACK_PUBLISHED, stickerId: STICKER_1 }, OWNER);
    t.assert.equal(both.status, 400, `${action} both-set`);
    t.assert.equal(both.body.error, "حدد حزمة أو ملصقاً واحداً فقط");
  }

  const favOn = await call("toggleFavorite", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.equal(favOn.status, 200);
  t.assert.equal(favOn.body.isFavorite, true);
  const favOff = await call("toggleFavorite", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.equal(favOff.body.isFavorite, false);

  const likeOn = await call("toggleLike", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.equal(likeOn.status, 200);
  t.assert.equal(likeOn.body.liked, true);
  t.assert.equal(likeOn.body.likeCount, 3); // seed 2 + 1
  const likeOff = await call("toggleLike", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.equal(likeOff.body.liked, false);
  t.assert.equal(likeOff.body.likeCount, 2);
});

/* (7) getPackExport blocked for drafts to non-owners */
test("(7) getPackExport restricted like getPack", async (t) => {
  const pub = await call("getPackExport", { packId: PACK_PUBLISHED });
  t.assert.equal(pub.status, 200);
  t.assert.equal(pub.body.packName, "Published Pack");
  t.assert.equal(pub.body.publisher, "Owner User");
  t.assert.equal(pub.body.files.length, 2);
  t.assert.equal(pub.body.files[0].name, "01.webp");
  t.assert.equal(pub.body.files[0].audio?.fileName, "audio_01.ogg");
  t.assert.equal(pub.body.tray?.mimeType, "image/webp");

  const draftOther = await call("getPackExport", { packId: PACK_DRAFT }, OTHER);
  t.assert.equal(draftOther.status, 400);
  t.assert.equal(draftOther.body.error, "الحزمة غير موجودة أو غير منشورة بعد");

  const draftOwner = await call("getPackExport", { packId: PACK_DRAFT }, OWNER);
  t.assert.equal(draftOwner.status, 200);
  t.assert.equal(draftOwner.body.files.length, 1);
});

/* (8) previously-unauthenticated actions now enforce ownership */
test("(8) update/delete/reorder/audio blocked for non-owners", async (t) => {
  const updOther = await call("updateSticker", { stickerId: STICKER_1, name: "Hacked" }, OTHER);
  t.assert.equal(updOther.status, 403);

  const updOwner = await call("updateSticker", { stickerId: STICKER_1, name: "Sticker One Renamed" }, OWNER);
  t.assert.equal(updOwner.status, 200);
  await call("updateSticker", { stickerId: STICKER_1, name: "Sticker One" }, OWNER);

  const delOther = await call("deleteSticker", { stickerId: STICKER_OTHER }, OWNER);
  t.assert.equal(delOther.status, 403); // OWNER does not own pack 3

  const reOther = await call("reorderStickers", { packId: PACK_PUBLISHED, orderedIds: [STICKER_2, STICKER_1] }, OTHER);
  t.assert.equal(reOther.status, 403);

  const reBad = await call("reorderStickers", { packId: PACK_PUBLISHED, orderedIds: [STICKER_OTHER] }, OWNER);
  t.assert.equal(reBad.status, 400);
  t.assert.equal(reBad.body.error, "بعض الملصقات لا تنتمي إلى هذه الحزمة");

  const reOwner = await call("reorderStickers", { packId: PACK_PUBLISHED, orderedIds: [STICKER_2, STICKER_1] }, OWNER);
  t.assert.equal(reOwner.status, 200);
  const after = await call("getPack", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.deepEqual(after.body.stickers.map((s) => s.id), [STICKER_2, STICKER_1]);
  await call("reorderStickers", { packId: PACK_PUBLISHED, orderedIds: [STICKER_1, STICKER_2] }, OWNER);

  const attOther = await call("attachAudio", { stickerId: STICKER_1, dataBase64: AUDIO_B64, mimeType: "audio/ogg" }, OTHER);
  t.assert.equal(attOther.status, 403);

  const remOther = await call("removeAudio", { stickerId: STICKER_1 }, OTHER);
  t.assert.equal(remOther.status, 403);

  const attOwner = await call("attachAudio", { stickerId: STICKER_1, dataBase64: AUDIO_B64, mimeType: "audio/ogg", durationSec: 2 }, OWNER);
  t.assert.equal(attOwner.status, 200);
  const withAudio = await call("getPack", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.ok(withAudio.body.stickers.find((s) => s.id === STICKER_1)?.audio);

  const remOwner = await call("removeAudio", { stickerId: STICKER_1 }, OWNER);
  t.assert.equal(remOwner.status, 200);
  const noAudio = await call("getPack", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.equal(noAudio.body.stickers.find((s) => s.id === STICKER_1)?.audio, null);
});

/* (9) recordDownload works anonymously */
test("(9) anonymous downloads recorded with counters", async (t) => {
  const before = await call("getPack", { packId: PACK_PUBLISHED });
  const dlBefore = before.body.pack.downloadCount;
  const stBefore = before.body.stickers.find((s) => s.id === STICKER_1).downloadCount;

  const r1 = await call("recordDownload", { packId: PACK_PUBLISHED });
  t.assert.equal(r1.status, 200);
  t.assert.deepEqual(r1.body, { ok: true });
  const r2 = await call("recordDownload", { stickerId: STICKER_1, kind: "sticker" });
  t.assert.equal(r2.status, 200);

  const after = await call("getPack", { packId: PACK_PUBLISHED });
  t.assert.equal(after.body.pack.downloadCount, dlBefore + 1);
  t.assert.equal(after.body.stickers.find((s) => s.id === STICKER_1).downloadCount, stBefore + 1);
});

/* (10) removeBackground returns the documented unavailable error */
test("(10) removeBackground is unavailable in the standalone deployment", async (t) => {
  const r = await call("removeBackground", { dataBase64: JPEG_B64, mimeType: "image/jpeg" }, OWNER);
  t.assert.equal(r.status, 400);
  t.assert.match(r.body.error, /غير متاحة في النشر المستقل/);

  // v18: a non-allowlisted mime is rejected at validation time now.
  const badMime = await call("removeBackground", { dataBase64: IMG_B64, mimeType: "image/gif" }, OWNER);
  t.assert.equal(badMime.status, 400);
  t.assert.match(badMime.body.error, /بيانات غير صالحة: mimeType/);
});

/* extra: getBootstrap user id is a string; addSticker ownership; gallery */
test("extra: bootstrap user id is a string; addSticker + gallery flow", async (t) => {
  const boot = await call("getBootstrap", {}, OWNER);
  t.assert.equal(boot.status, 200);
  t.assert.equal(typeof boot.body.user.id, "string");
  t.assert.equal(boot.body.user.id, "11111111-1111-4111-8111-111111111111");
  t.assert.equal(boot.body.user.role, "member");

  const addOther = await call("addSticker", { packId: PACK_PUBLISHED, dataBase64: IMG_B64, mimeType: "image/webp" }, OTHER);
  t.assert.equal(addOther.status, 403);

  const add = await call("addSticker", { packId: PACK_PUBLISHED, name: "New One", dataBase64: IMG_B64, mimeType: "image/webp" }, OWNER);
  t.assert.equal(add.status, 200);
  t.assert.match(add.body.url, /\/storage\/v1\/object\/public\/sticker-images\//);
  t.assert.ok(add.body.url.endsWith(".webp"));

  const pack = await call("getPack", { packId: PACK_PUBLISHED }, OWNER);
  t.assert.equal(pack.body.stickers.length, 3);

  const del = await call("deleteSticker", { stickerId: add.body.stickerId }, OWNER);
  t.assert.equal(del.status, 200);

  const gal = await call("addGallerySticker", { name: "Gallery One", dataBase64: IMG_B64, mimeType: "image/webp" }, OWNER);
  t.assert.equal(gal.status, 200);
  t.assert.equal(typeof gal.body.packId, "number");
  const gallery = await call("getGallery", {});
  t.assert.ok(gallery.body.stickers.some((s) => s.id === gal.body.stickerId && s.isGalleryPack));
});

/* extra: admin write paths + getCloudConfig deleted + presign + /files */
test("extra: admin writes, deleted getCloudConfig, deleted presign, /files redirect", async (t) => {
  const gone = await call("getCloudConfig", {});
  t.assert.equal(gone.status, 404);

  const cat = await call("adminSaveCategory", { nameAr: "اختبار", nameEn: "Test", icon: "star" }, ADMIN);
  t.assert.equal(cat.status, 200);
  const boot = await call("getBootstrap", {});
  t.assert.equal(boot.body.categories.length, 3);
  const newCat = boot.body.categories.find((c) => c.nameEn === "Test");
  const delCat = await call("adminDeleteCategory", { id: newCat.id }, ADMIN);
  t.assert.equal(delCat.status, 200);
  const boot2 = await call("getBootstrap", {});
  t.assert.equal(boot2.body.categories.length, 2);

  const settings = await call("adminUpdateSettings", { maxStickersPerPack: 10, maxStickerBytes: 1000000, maxAudioBytes: 2000000 }, ADMIN);
  t.assert.equal(settings.status, 200);
  const boot3 = await call("getBootstrap", {});
  t.assert.equal(boot3.body.settings.maxStickersPerPack, 10);
  await call("adminUpdateSettings", { maxStickersPerPack: 30, maxStickerBytes: 2097152, maxAudioBytes: 5242880 }, ADMIN);

  const draft = await call("createPack", { name: "Review Me", publish: "publish" }, OWNER);
  t.assert.equal(draft.status, 200);
  const pub = await call("adminReviewPack", { packId: draft.body.packId, action: "publish" }, ADMIN);
  t.assert.equal(pub.status, 200);
  const visible = await call("getPack", { packId: draft.body.packId });
  t.assert.equal(visible.status, 200);
  t.assert.equal(visible.body.pack.status, "published");
  await call("deletePack", { packId: draft.body.packId }, OWNER);

  const rep = await call("reportContent", { packId: PACK_PUBLISHED, reason: "test report content" }, OWNER);
  t.assert.equal(rep.status, 200);
  const dash = await call("adminGetDashboard", {}, ADMIN);
  const report = dash.body.reports.find((r) => r.reason === "test report content");
  t.assert.ok(report);
  // v20: the dashboard shows who reported.
  t.assert.equal(report.reporterName, "Owner User");
  const res = await call("adminResolveReport", { reportId: report.id, status: "resolved" }, ADMIN);
  t.assert.equal(res.status, 200);

  // Missing ids are an honest 404 (the code throws; the old test comment
  // claiming silent success was stale — the pre-v18 run already failed here).
  const noPack = await call("adminReviewPack", { packId: 99999, action: "publish" }, ADMIN);
  t.assert.equal(noPack.status, 404);
  t.assert.equal(noPack.body.error, "الحزمة غير موجودة");
  const noReport = await call("adminResolveReport", { reportId: 99999, status: "dismissed" }, ADMIN);
  t.assert.equal(noReport.status, 404);
  t.assert.equal(noReport.body.error, "البلاغ غير موجود");

  // H-11 (v22): /api/presign was deleted — the endpoint is gone for
  // everyone, anonymous and authenticated alike.
  const presignAnon = await fetch(`${WORKER_URL}/api/presign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contentType: "image/webp", size: 1000 }),
  });
  t.assert.equal(presignAnon.status, 404);

  const presign = await fetch(`${WORKER_URL}/api/presign`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ contentType: "image/webp", size: 1000 }),
  });
  t.assert.equal(presign.status, 404);

  const files = await fetch(`${WORKER_URL}/files/sticker-images/11111111-1111-4111-8111-111111111111/1/x.webp`, { redirect: "manual" });
  t.assert.equal(files.status, 302);
  t.assert.match(files.headers.get("location") ?? "", /\/storage\/v1\/object\/public\/sticker-images\//);

  const stats = await call("getProfileStats", {}, OWNER);
  t.assert.equal(stats.status, 200);
  t.assert.ok(stats.body.myPacks >= 1);
  assert.equal(typeof stats.body.totalDownloads, "number");
});

/* v18 security tests (appended last — they mutate seed state, so they run
 * after the earlier tests). */

/* v18: owner cannot self-publish via updatePack; admin can. */
test("v18: updatePack status gate — owner cannot publish, admin can", async (t) => {
  const created = await call("createPack", { name: "Publish Gate Pack", publish: "draft" }, OWNER);
  t.assert.equal(created.status, 200);
  const packId = created.body.packId;

  const selfPub = await call("updatePack", { packId, status: "published" }, OWNER);
  t.assert.equal(selfPub.status, 403);
  t.assert.match(selfPub.body.error, /الإدارة/);

  const toPending = await call("updatePack", { packId, status: "pending" }, OWNER);
  t.assert.equal(toPending.status, 200);

  const adminPub = await call("updatePack", { packId, status: "published" }, ADMIN);
  t.assert.equal(adminPub.status, 200);
  const visible = await call("getPack", { packId });
  t.assert.equal(visible.body.pack.status, "published");
  await call("deletePack", { packId }, OWNER);
});

/* v18: cover sticker must belong to the pack. */
test("v18: updatePack coverStickerId must belong to the pack", async (t) => {
  const foreign = await call("updatePack", { packId: PACK_PUBLISHED, coverStickerId: STICKER_OTHER }, OWNER);
  t.assert.equal(foreign.status, 400);
  t.assert.match(foreign.body.error, /لا ينتمي إلى هذه الحزمة/);

  const missing = await call("updatePack", { packId: PACK_PUBLISHED, coverStickerId: 99999 }, OWNER);
  t.assert.equal(missing.status, 400);
  t.assert.match(missing.body.error, /غير موجود/);

  const ok = await call("updatePack", { packId: PACK_PUBLISHED, coverStickerId: STICKER_2 }, OWNER);
  t.assert.equal(ok.status, 200);
  const cleared = await call("updatePack", { packId: PACK_PUBLISHED, coverStickerId: null }, OWNER);
  t.assert.equal(cleared.status, 200);
  // Restore the original cover (sticker 1).
  await call("updatePack", { packId: PACK_PUBLISHED, coverStickerId: STICKER_1 }, OWNER);
});

/* v18: MIME allowlist + magic-byte sniffing on uploads. */
test("v18: mime allowlist and magic-byte sniffing", async (t) => {
  const badMime = await call(
    "addSticker",
    { packId: PACK_PUBLISHED, dataBase64: IMG_B64, mimeType: "image/gif" },
    OWNER,
  );
  t.assert.equal(badMime.status, 400);
  t.assert.match(badMime.body.error, /بيانات غير صالحة: mimeType/);

  const mismatch = await call(
    "addSticker",
    { packId: PACK_PUBLISHED, dataBase64: PNG_B64, mimeType: "image/webp" },
    OWNER,
  );
  t.assert.equal(mismatch.status, 400);
  t.assert.match(mismatch.body.error, /لا يطابق محتواه/);

  const badAudio = await call(
    "attachAudio",
    { stickerId: STICKER_1, dataBase64: AUDIO_B64, mimeType: "audio/mp4" },
    OWNER,
  );
  t.assert.equal(badAudio.status, 400);
  t.assert.match(badAudio.body.error, /لا يطابق محتواه/);
});

/* v18: recordDownload / reportContent require an existing target. */
test("v18: recordDownload and reportContent need an existing target", async (t) => {
  const dlPack = await call("recordDownload", { packId: 99999 });
  t.assert.equal(dlPack.status, 404);
  const dlSticker = await call("recordDownload", { stickerId: 99999, kind: "sticker" });
  t.assert.equal(dlSticker.status, 404);
  const dlNeither = await call("recordDownload", {});
  t.assert.equal(dlNeither.status, 400);
  t.assert.equal(dlNeither.body.error, "حدد حزمة أو ملصقاً");

  const rep = await call("reportContent", { stickerId: 99999, reason: "spam content here" }, OWNER);
  t.assert.equal(rep.status, 404);
});

/* v18: /files/ bucket allowlist and path validation. */
test("v18: /files/ rejects unknown buckets and traversal", async (t) => {
  const badBucket = await fetch(`${WORKER_URL}/files/other-bucket/abc/x.webp`, { redirect: "manual" });
  t.assert.equal(badBucket.status, 400);

  const traversal = await fetch(`${WORKER_URL}/files/sticker-images/..%2F..%2Fsecret`, { redirect: "manual" });
  t.assert.equal(traversal.status, 400);

  const malformed = await fetch(`${WORKER_URL}/files/sticker-images/%E0%A4%A`, { redirect: "manual" });
  t.assert.equal(malformed.status, 400);

  const ok = await fetch(`${WORKER_URL}/files/user-avatars/11111111-1111-4111-8111-111111111111/a.png`, { redirect: "manual" });
  t.assert.equal(ok.status, 302);
  t.assert.match(ok.headers.get("location") ?? "", /\/storage\/v1\/object\/public\/user-avatars\//);
});

/* v18: admin reads of others' drafts work via the service path. */
test("v18: admin can read another user's draft pack", async (t) => {
  const asAdmin = await call("getPack", { packId: PACK_DRAFT }, ADMIN);
  t.assert.equal(asAdmin.status, 200);
  t.assert.equal(asAdmin.body.isOwner, false);
  const exp = await call("getPackExport", { packId: PACK_DRAFT }, ADMIN);
  t.assert.equal(exp.status, 200);
  t.assert.equal(exp.body.files.length, 1);
});

/* v18: adminSetUserRole still succeeds when the Auth Admin mirror is
 * unavailable (the mock implements getUserById/recover, but not the
 * updateUserById mirror call) — best-effort, never fatal. */
test("v18: adminSetUserRole tolerates a failed app_metadata mirror", async (t) => {
  const promote = await call("adminSetUserRole", { userId: "33333333-3333-4333-8333-333333333333", role: "admin" }, ADMIN);
  t.assert.equal(promote.status, 200);
  const demote = await call("adminSetUserRole", { userId: "33333333-3333-4333-8333-333333333333", role: "member" }, ADMIN);
  t.assert.equal(demote.status, 200);
});

/* v18: anonymous link endpoints are rate-limited at 10/min/IP. */
test("v18: resolveLink rate limit (10/min/IP)", async (t) => {
  let lastStatus = 0;
  for (let i = 0; i < 11; i++) {
    const res = await fetch(`${WORKER_URL}/api/resolveLink?url=${encodeURIComponent("https://example.com/nope")}`);
    lastStatus = res.status;
    await res.text();
  }
  t.assert.equal(lastStatus, 429);
});

/* v20: admin password reset — sends the recovery email via the service
 * client; non-admins get 403; unknown users 404; no password is ever
 * returned (the response is only {ok:true}). */
test("v20: adminResetUserPassword", async (t) => {
  const asMember = await call("adminResetUserPassword", { userId: OTHER_ID }, OWNER);
  t.assert.equal(asMember.status, 403);
  const anon = await call("adminResetUserPassword", { userId: OTHER_ID });
  t.assert.equal(anon.status, 401);
  const missing = await call("adminResetUserPassword", { userId: "44444444-4444-4444-8444-444444444444" }, ADMIN);
  t.assert.equal(missing.status, 404);
  const ok = await call("adminResetUserPassword", { userId: OTHER_ID }, ADMIN);
  t.assert.equal(ok.status, 200);
  t.assert.deepEqual(ok.body, { ok: true });
});

/* v20: Storage manager — list buckets, referenced files are flagged,
 * orphans delete, referenced files are refused. */
test("v20: adminListStorage + adminDeleteStorageFile", async (t) => {
  const asMember = await call("adminListStorage", { bucket: "sticker-images" }, OWNER);
  t.assert.equal(asMember.status, 403);
  const anon = await call("adminListStorage", { bucket: "sticker-images" });
  t.assert.equal(anon.status, 401);
  const badBucket = await call("adminListStorage", { bucket: "nope" }, ADMIN);
  t.assert.equal(badBucket.status, 400);

  // Root of sticker-images: user folders + the orphan file.
  const root = await call("adminListStorage", { bucket: "sticker-images", prefix: "", limit: 50, offset: 0 }, ADMIN);
  t.assert.equal(root.status, 200);
  const orphan = root.body.entries.find((e) => e.name === "orphan.webp");
  t.assert.ok(orphan);
  t.assert.equal(orphan.referencedBy, null);
  t.assert.equal(orphan.isFolder, false);
  t.assert.ok(root.body.entries.some((e) => e.isFolder));

  // Inside the owner's pack folder: stickers are flagged as referenced.
  // Test (8) removed the seeded audio row, so the old audio.ogg is an
  // orphan by now; re-attach audio first to cover the sticker_audio
  // reference branch with a fresh row.
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const reattach = await call("attachAudio", { stickerId: STICKER_1, dataBase64: AUDIO_B64, mimeType: "audio/ogg", durationSec: 2 }, OWNER);
  t.assert.equal(reattach.status, 200);
  const packDir = await call("adminListStorage", { bucket: "sticker-images", prefix: `${ownerId}/1`, limit: 50, offset: 0 }, ADMIN);
  t.assert.equal(packDir.status, 200);
  const one = packDir.body.entries.find((e) => e.name === "sticker-one.webp");
  t.assert.ok(one);
  t.assert.equal(one.referencedBy, "sticker");
  const oldAudio = packDir.body.entries.find((e) => e.name === "audio.ogg");
  t.assert.ok(oldAudio);
  t.assert.equal(oldAudio.referencedBy, null);
  // Timestamped .ogg files, oldest first: test (8)'s attach left an orphan
  // (its row was removed), the last one is the file just re-attached above.
  const oggs = packDir.body.entries
    .filter((e) => e.name.endsWith(".ogg") && e.name !== "audio.ogg")
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  t.assert.ok(oggs.length >= 1);
  if (oggs.length > 1) t.assert.equal(oggs[0].referencedBy, null);
  const audio = oggs[oggs.length - 1];
  t.assert.equal(audio.referencedBy, "sticker");

  // Referenced file: delete is refused (400) — sticker and audio alike.
  const refuse = await call("adminDeleteStorageFile", { bucket: "sticker-images", key: `${ownerId}/1/sticker-one.webp` }, ADMIN);
  t.assert.equal(refuse.status, 400);
  const refuseAudio = await call("adminDeleteStorageFile", { bucket: "sticker-images", key: audio.key }, ADMIN);
  t.assert.equal(refuseAudio.status, 400);

  // Orphan: delete succeeds and it is gone from the listing.
  const del = await call("adminDeleteStorageFile", { bucket: "sticker-images", key: "orphan.webp" }, ADMIN);
  t.assert.equal(del.status, 200);
  t.assert.deepEqual(del.body, { ok: true });
  const after = await call("adminListStorage", { bucket: "sticker-images", prefix: "", limit: 50, offset: 0 }, ADMIN);
  t.assert.equal(after.body.entries.find((e) => e.name === "orphan.webp"), undefined);

  // Avatar: flagged as referenced, delete refused.
  const adminId = "22222222-2222-4222-8222-222222222222";
  const avatars = await call("adminListStorage", { bucket: "user-avatars", prefix: adminId, limit: 50, offset: 0 }, ADMIN);
  t.assert.equal(avatars.status, 200);
  const avatar = avatars.body.entries.find((e) => e.name === "avatar.png");
  t.assert.ok(avatar);
  t.assert.equal(avatar.referencedBy, "avatar");
  const refuseAv = await call("adminDeleteStorageFile", { bucket: "user-avatars", key: `${adminId}/avatar.png` }, ADMIN);
  t.assert.equal(refuseAv.status, 400);

  // Non-admin delete is blocked.
  const asMemberDel = await call("adminDeleteStorageFile", { bucket: "sticker-packs", key: "orphan.zip" }, OWNER);
  t.assert.equal(asMemberDel.status, 403);
});

/* v20: security-events feed — admin-only, returns the audit trail. */
test("v20: adminListSecurityEvents", async (t) => {
  const asMember = await call("adminListSecurityEvents", {}, OWNER);
  t.assert.equal(asMember.status, 403);
  const anon = await call("adminListSecurityEvents", {});
  t.assert.equal(anon.status, 401);
  const feed = await call("adminListSecurityEvents", { limit: 50 }, ADMIN);
  t.assert.equal(feed.status, 200);
  t.assert.ok(Array.isArray(feed.body.events));
  const types = feed.body.events.map((e) => e.eventType);
  t.assert.ok(types.includes("role_changed"));
  t.assert.ok(types.includes("user_banned"));
  const banned = feed.body.events.find((e) => e.eventType === "user_banned");
  t.assert.equal(typeof banned.id, "number");
  t.assert.equal(typeof banned.createdAt, "string");
});

/* v34 (Phase 4.1): follow creators — anon 401, self 400, phantom 400,
   toggle on/off, live counts, follower/following lists, no duplicates. */
test("v34: follow creators", async (t) => {
  const OWNER_ID = "11111111-1111-4111-8111-111111111111";
  const UNKNOWN_ID = "99999999-9999-4999-8999-999999999999";
  // Anonymous follow attempt is rejected (401).
  const anon = await call("toggleFollow", { userId: OWNER_ID });
  t.assert.equal(anon.status, 401);
  // Self-follow is rejected (400).
  const self = await call("toggleFollow", { userId: OTHER_ID }, OTHER);
  t.assert.equal(self.status, 400);
  // Phantom target is rejected (400) for both the write and the read.
  const phantom = await call("toggleFollow", { userId: UNKNOWN_ID }, OTHER);
  t.assert.equal(phantom.status, 400);
  const phantomCreator = await call("getCreator", { userId: UNKNOWN_ID });
  t.assert.equal(phantomCreator.status, 400);

  // Public creator view before following: real counts, not following.
  // packCount counts PUBLISHED packs only (pack 1; draft pack 2 excluded).
  const before = await call("getCreator", { userId: OWNER_ID });
  t.assert.equal(before.status, 200);
  t.assert.equal(before.body.creator.id, OWNER_ID);
  t.assert.equal(before.body.creator.displayName, "Owner User");
  t.assert.equal(before.body.creator.username, "owner_user");
  t.assert.equal(before.body.creator.followerCount, 0);
  t.assert.equal(before.body.creator.followingCount, 0);
  t.assert.equal(before.body.creator.isFollowing, false);
  // packCount counts PUBLISHED packs only. The exact number depends on
  // earlier tests in this file (the v18 admin-publish test publishes the
  // owner's draft pack), so assert the count matches the returned list
  // and that the list holds the owner's published packs, newest first.
  t.assert.equal(before.body.creator.packCount, before.body.packs.length);
  t.assert.ok(before.body.packs.length >= 1);
  t.assert.ok(before.body.packs.some((p) => p.id === PACK_PUBLISHED));
  t.assert.ok(before.body.packs.every((p) => p.ownerId === OWNER_ID));
  t.assert.ok(before.body.packs.every((p) => p.status === "published"));

  // Follow: on, then off, then on again — exactly one row, never duplicates.
  const on = await call("toggleFollow", { userId: OWNER_ID }, OTHER);
  t.assert.equal(on.status, 200);
  t.assert.deepEqual(on.body, { following: true, followerCount: 1 });
  const after = await call("getCreator", { userId: OWNER_ID }, OTHER);
  t.assert.equal(after.body.creator.followerCount, 1);
  t.assert.equal(after.body.creator.isFollowing, true);
  const followers = await call("listFollowers", { userId: OWNER_ID });
  t.assert.equal(followers.status, 200);
  t.assert.equal(followers.body.users.length, 1);
  t.assert.equal(followers.body.users[0].id, OTHER_ID);
  const following = await call("listFollowing", { userId: OTHER_ID });
  t.assert.equal(following.status, 200);
  t.assert.equal(following.body.users.length, 1);
  t.assert.equal(following.body.users[0].id, OWNER_ID);
  const stats = await call("getProfileStats", {}, OTHER);
  t.assert.equal(stats.body.following, 1);

  const off = await call("toggleFollow", { userId: OWNER_ID }, OTHER);
  t.assert.deepEqual(off.body, { following: false, followerCount: 0 });
  const onAgain = await call("toggleFollow", { userId: OWNER_ID }, OTHER);
  t.assert.deepEqual(onAgain.body, { following: true, followerCount: 1 });
  const followersAgain = await call("listFollowers", { userId: OWNER_ID });
  t.assert.equal(followersAgain.body.users.length, 1); // still one row
  // Cleanup: leave no follow rows behind for later tests.
  const cleanup = await call("toggleFollow", { userId: OWNER_ID }, OTHER);
  t.assert.deepEqual(cleanup.body, { following: false, followerCount: 0 });
  const empty = await call("listFollowers", { userId: OWNER_ID });
  t.assert.equal(empty.body.users.length, 0);
});
