// Sound sticker maker: pick a short video, keep its original audio or
// attach/record an audio file, preview it WITH sound, and export an MP4
// to use in WhatsApp's own sticker editor.
//
// Honest by design: WhatsApp itself creates sound stickers inside its
// editor from a video + audio track. StickerHub packs and ZIP exports do
// NOT carry sound, and this step never claims otherwise — it only prepares
// the video file WhatsApp's editor needs.
//
// Everything runs in the browser (no server transcoding, no paid APIs):
// - original audio: the source video file is downloaded as-is.
// - attached/recorded audio: the video track (video.captureStream) and the
//   audio track (AudioContext -> MediaStreamDestination) are combined into
//   one MediaStream and recorded with MediaRecorder, preferring an MP4
//   container and falling back to WebM with an honest note.

import { useEffect, useRef, useState } from "react";
import { Download, Film, Link2, Music, Pause, Play, Volume2, X } from "lucide-react";
import { downloadBlob, formatBytes, useApp } from "./lib";
import { AudioRecorder } from "./pages-pack";

const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_SOUND_SECONDS = 10;

const LINK_PLATFORMS = ["TikTok", "Facebook", "X", "Instagram", "YouTube"] as const;

type ResolveResult =
  | { ok: true; platform: string; title?: string; thumbnail?: string; videoUrl: string; proxyUrl: string; size?: number }
  | { ok: false; platform: string; reason: string; title?: string; thumbnail?: string };

/** Detect the platform from a pasted URL (for the chips highlight). */
function detectLinkPlatform(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const h = u.hostname.toLowerCase();
  if (h.includes("tiktok")) return "TikTok";
  if (h.includes("facebook") || h === "fb.watch") return "Facebook";
  if (h === "x.com" || h.includes("twitter")) return "X";
  if (h.includes("instagram") || h === "instagr.am") return "Instagram";
  if (h.includes("youtube") || h === "youtu.be") return "YouTube";
  if (/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(u.pathname)) return "Direct";
  return null;
}

/** Download the resolved video bytes: direct fetch first (fast when the
 *  host sends CORS headers), Worker proxy fallback otherwise. */
async function fetchVideoBytes(directUrl: string, proxyUrl: string): Promise<Blob> {
  try {
    const r = await fetch(directUrl, { mode: "cors" });
    const ct = r.headers.get("content-type") || "";
    if (r.ok && ct.startsWith("video/")) return await r.blob();
    throw new Error("direct fetch failed");
  } catch {
    const r = await fetch(proxyUrl);
    if (!r.ok) throw new Error("proxy fetch failed");
    const blob = await r.blob();
    if (!blob.type.startsWith("video/")) throw new Error("proxy did not return a video");
    return blob;
  }
}

// Only accept MP4 when the browser can record it with explicit H.264 +
// AAC codecs. A bare "video/mp4" is NOT accepted: on codec-limited builds
// (e.g. open-source Chromium) the recorder then silently muxes VP9/Opus
// into an .mp4 file, which is not the MP4 WhatsApp's editor expects.
// When no H.264 MP4 is available we fall back to WebM and show the
// honest WebM note instead of shipping a misleading .mp4.
const MP4_MIMES = [
  'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
  'video/mp4;codecs="avc1.640028,mp4a.40.2"',
  'video/mp4;codecs="avc1.4d002a,mp4a.40.2"',
];
const WEBM_MIMES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];

// captureStream() is missing from this TS DOM lib — cast through a
// minimal structural type instead of `any`.
function captureStreamOf(el: HTMLVideoElement): MediaStream {
  const withCapture = el as unknown as { captureStream: () => MediaStream };
  return withCapture.captureStream();
}

function pickRecorderMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of [...MP4_MIMES, ...WEBM_MIMES]) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  return "";
}

function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function SoundStickerMaker() {
  const { t, toast } = useApp();
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [hasAudioTrack, setHasAudioTrack] = useState<boolean | null>(null);
  const [audioMode, setAudioMode] = useState<"original" | "attached">("original");
  const [audioFile, setAudioFile] = useState<Blob | null>(null);
  const [audioName, setAudioName] = useState("");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [webmNote, setWebmNote] = useState(false);
  // v15 — paste a public video link (TikTok / Facebook / X / Instagram /
  // YouTube / direct video file) as the sound-sticker source.
  const [linkUrl, setLinkUrl] = useState("");
  const [linkPlatform, setLinkPlatform] = useState<string | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkDownloading, setLinkDownloading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkMeta, setLinkMeta] = useState<{ title?: string; thumbnail?: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
      void audioCtxRef.current?.close().catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickVideo = (f: File | undefined | null) => {
    if (!f) return;
    const okType = f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name);
    if (!okType) { toast(t.fileBadType, "err"); return; }
    if (f.size > MAX_VIDEO_BYTES) { toast(t.fileTooBig, "err"); return; }
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setVideoFile(f);
    setVideoUrl(URL.createObjectURL(f));
    setVideoDuration(0);
    setHasAudioTrack(null);
    setAudioMode("original");
    setAudioFile(null);
    setAudioName("");
    setAudioUrl(null);
    setPlaying(false);
    setWebmNote(false);
  };

  // v15 — resolve a pasted public video link, then download the video
  // bytes and feed them into the same pickVideo() flow as a file upload,
  // so the rest of the sound step (audio choice, preview, MP4 export)
  // works unchanged. A platform that blocks direct downloads returns an
  // honest reason instead of a fake success; the file-upload fallback
  // stays right above. Note: TikTok's signed video URLs refuse
  // server-side fetches (403 from the CDN), so TikTok links resolve to
  // the "blocked" message and the user downloads the video themselves.
  const loadFromLink = async () => {
    const raw = linkUrl.trim();
    let parsed: URL;
    try {
      parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad protocol");
    } catch {
      setLinkError(t.soundLinkBadUrl);
      return;
    }
    setLinkLoading(true);
    setLinkDownloading(false);
    setLinkError(null);
    setLinkMeta(null);
    try {
      const r = await fetch(`/api/resolveLink?url=${encodeURIComponent(raw)}`);
      const data = (await r.json()) as ResolveResult;
      if (!data.ok) {
        if (data.title || data.thumbnail) setLinkMeta({ title: data.title, thumbnail: data.thumbnail });
        // Defense in depth: TikTok's signed video URLs refuse server-side
        // fetches, so a fetch-failed on TikTok means "blocked" — tell the
        // user to download the video themselves instead of inviting a
        // retry that can never succeed. (The Worker maps this too.)
        const reason = data.reason === "fetch-failed" && data.platform === "tiktok" ? "blocked" : data.reason;
        const msg: Record<string, string> = {
          "bad-url": t.soundLinkBadUrl,
          unsupported: t.soundLinkUnsupported,
          "no-direct": t.soundLinkNoDirect,
          blocked: t.soundLinkBlocked,
          "not-found": t.soundLinkNoVideo,
          "too-big": t.soundLinkTooBig,
          "fetch-failed": t.soundLinkFailed,
        };
        setLinkError(msg[reason] ?? t.soundLinkFailed);
        return;
      }
      if (data.title || data.thumbnail) setLinkMeta({ title: data.title, thumbnail: data.thumbnail });
      setLinkDownloading(true);
      const blob = await fetchVideoBytes(data.videoUrl, data.proxyUrl);
      if (blob.size > MAX_VIDEO_BYTES) { setLinkError(t.soundLinkTooBig); return; }
      const fromUrl = decodeURIComponent(parsed.pathname.split("/").pop() || "");
      const extFromType = blob.type === "video/webm" ? "webm" : blob.type === "video/quicktime" ? "mov" : "mp4";
      const name = /\.(mp4|webm|mov|m4v)$/i.test(fromUrl) ? fromUrl : `video-from-link.${extFromType}`;
      pickVideo(new File([blob], name, { type: blob.type || "video/mp4" }));
    } catch {
      setLinkError(t.soundLinkFailed);
    } finally {
      setLinkLoading(false);
      setLinkDownloading(false);
    }
  };

  const onVideoMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    setVideoDuration(v.duration || 0);
    // Detect whether the video carries an audio track. captureStream()
    // reports the media's own tracks; wrapped in try/catch because some
    // browsers throw on a not-yet-loaded element.
    try {
      const stream = captureStreamOf(v);
      setHasAudioTrack(stream.getAudioTracks().length > 0);
    } catch {
      setHasAudioTrack(null);
    }
  };

  const pickAudioFile = (f: File | undefined | null) => {
    if (!f) return;
    const okType = f.type.startsWith("audio/") || /\.(mp3|ogg|webm|wav|m4a)$/i.test(f.name);
    if (!okType) { toast(t.fileBadType, "err"); return; }
    if (f.size > MAX_AUDIO_BYTES) { toast(t.fileTooBig, "err"); return; }
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioFile(f);
    setAudioName(f.name);
    setAudioUrl(URL.createObjectURL(f));
    setAudioMode("attached");
  };

  const onRecorded = (blob: Blob) => {
    if (blob.size > MAX_AUDIO_BYTES) { toast(t.fileTooBig, "err"); return; }
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioFile(blob);
    setAudioName("recording.webm");
    setAudioUrl(URL.createObjectURL(blob));
    setAudioMode("attached");
  };

  const clearAudio = () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioFile(null);
    setAudioName("");
    setAudioUrl(null);
    setAudioMode("original");
  };

  const togglePlay = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) {
      v.pause();
      audioRef.current?.pause();
      return;
    }
    try {
      if (audioMode === "attached" && audioRef.current) {
        audioRef.current.currentTime = v.currentTime;
        v.muted = true;
        await Promise.all([v.play(), audioRef.current.play()]);
      } else {
        v.muted = false;
        await v.play();
      }
    } catch {
      toast(t.errorGeneric, "err");
    }
  };

  const stopRecording = () => {
    if (stopTimerRef.current) { window.clearTimeout(stopTimerRef.current); stopTimerRef.current = null; }
    const rec = recRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
  };

  const exportMp4 = async () => {
    if (!videoFile || !videoRef.current) { toast(t.soundNoVideo, "err"); return; }
    setWebmNote(false);

    // Path 1 — original audio: the source video already carries the sound,
    // so download it unchanged (lossless, no re-encode).
    if (audioMode === "original") {
      const ext = videoFile.type === "video/mp4" ? "mp4" : videoFile.name.split(".").pop() || "mp4";
      const base = videoFile.name.replace(/\.[^.]+$/, "").replace(/\s+/g, "-") || "sound-sticker";
      downloadBlob(videoFile, `${base}.${ext}`);
      toast(t.soundExported);
      return;
    }

    // Path 2 — attached/recorded audio: combine the video track with the
    // audio track in the browser and record the result.
    if (!audioFile || !audioRef.current) { toast(t.soundNoVideo, "err"); return; }
    const videoEl = videoRef.current;
    const audioEl = audioRef.current;
    const mime = pickRecorderMime();
    if (mime === null) { toast(t.errorGeneric, "err"); return; }
    setExporting(true);
    let ctx: AudioContext | null = null;
    let wasLoop = true;
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) throw new Error("no-audio-context");
      ctx = new AC();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaElementSource(audioEl);
      const dest = ctx.createMediaStreamDestination();
      src.connect(dest);
      src.connect(ctx.destination);
      const vStream = captureStreamOf(videoEl);
      const vTrack = vStream.getVideoTracks()[0];
      const aTrack = dest.stream.getAudioTracks()[0];
      if (!vTrack || !aTrack) throw new Error("no-tracks");
      const combined = new MediaStream([vTrack, aTrack]);
      const rec = new MediaRecorder(combined, mime ? { mimeType: mime } : undefined);
      recRef.current = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      const done = new Promise<Blob>((resolve, reject) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType || mime || "video/webm" }));
        rec.onerror = () => reject(new Error("record"));
      });
      videoEl.currentTime = 0;
      audioEl.currentTime = 0;
      videoEl.muted = true;
      wasLoop = videoEl.loop;
      videoEl.loop = false;
      await videoEl.play();
      await audioEl.play();
      rec.start();
      const durMs = Math.min(videoDuration || MAX_SOUND_SECONDS, MAX_SOUND_SECONDS) * 1000;
      stopTimerRef.current = window.setTimeout(stopRecording, durMs);
      videoEl.addEventListener("ended", stopRecording, { once: true });
      const blob = await done;
      const isMp4 = (rec.mimeType || mime || "").includes("mp4");
      downloadBlob(blob, isMp4 ? "sound-sticker.mp4" : "sound-sticker.webm");
      if (!isMp4) setWebmNote(true);
      toast(t.soundExported);
    } catch {
      toast(t.errorGeneric, "err");
    } finally {
      stopRecording();
      videoEl.pause();
      audioEl.pause();
      videoEl.loop = wasLoop;
      void ctx?.close().catch(() => undefined);
      audioCtxRef.current = null;
      recRef.current = null;
      setExporting(false);
    }
  };

  const attached = audioMode === "attached" && audioFile;

  return (
    <div className="fade-up mx-auto max-w-3xl">
      <h2 className="flex items-center gap-2 text-xl font-black md:text-2xl">
        <Volume2 className="text-[#25D366]" /> {t.soundTitle}
      </h2>
      <p className="mt-1 text-sm text-[var(--dim)]">{t.soundSubtitle}</p>
      <div className="glass-soft mt-4 rounded-2xl p-4">
        <p className="text-sm leading-relaxed text-[#CBD5E1]">{t.soundHowItWorks}</p>
      </div>

      {/* Step 1 — pick a video */}
      <div className="glass mt-5 rounded-3xl p-5">
        {!videoUrl ? (
          <div
            className="rounded-3xl border-2 border-dashed border-white/20 p-6 text-center"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); pickVideo(e.dataTransfer.files?.[0]); }}
          >
            <Film size={34} className="mx-auto text-[#25D366]" />
            <p className="mt-2 text-sm font-extrabold">{t.soundPickVideo}</p>
            <p className="mt-1 text-xs text-[var(--dim)]">{t.soundVideoHint}</p>
            <button type="button" className="btn-primary mt-3 rounded-full px-5 py-2 text-sm" onClick={() => videoInputRef.current?.click()}>
              {t.soundPickVideo}
            </button>
            <input ref={videoInputRef} type="file" accept="video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.webm,.mov,.m4v" className="hidden" aria-label={t.soundPickVideo}
              onChange={(e) => { pickVideo(e.target.files?.[0]); e.target.value = ""; }} />

            {/* v15 — paste a public video link instead of uploading a file */}
            <div className="mt-5 border-t border-white/10 pt-4 text-start">
              <p className="flex items-center gap-1.5 text-sm font-extrabold">
                <Link2 size={15} className="text-[#25D366]" /> {t.soundLinkTitle}
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">{t.soundLinkHint}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {LINK_PLATFORMS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setLinkPlatform(p)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${linkPlatform === p ? "bg-[#25D366] text-[#0B1020]" : "glass-soft"}`}
                  >
                    {p}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  value={linkUrl}
                  onChange={(e) => { setLinkUrl(e.target.value); setLinkPlatform(detectLinkPlatform(e.target.value)); setLinkError(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") void loadFromLink(); }}
                  placeholder={t.soundLinkPlaceholder}
                  className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-3 py-2 text-sm"
                  dir="ltr"
                  inputMode="url"
                  aria-label={t.soundLinkTitle}
                />
                <button
                  type="button"
                  className="btn-primary shrink-0 rounded-full px-4 py-2 text-sm"
                  disabled={linkLoading || !linkUrl.trim()}
                  onClick={() => void loadFromLink()}
                >
                  {linkLoading ? (linkDownloading ? t.soundLinkDownloading : t.soundLinkLoading) : t.soundLinkLoad}
                </button>
              </div>
              {linkMeta && (linkMeta.title || linkMeta.thumbnail) && (
                <div className="mt-2 flex items-center gap-2 rounded-2xl bg-white/5 p-2">
                  {linkMeta.thumbnail && <img src={linkMeta.thumbnail} alt="" className="h-12 w-20 shrink-0 rounded-lg object-cover" />}
                  {linkMeta.title && <span className="min-w-0 flex-1 truncate text-xs font-bold">{linkMeta.title}</span>}
                </div>
              )}
              {linkError && (
                <p className="mt-2 rounded-xl bg-[#FF4D4D]/15 px-3 py-2 text-xs font-bold text-[#FF8A8A]">{linkError}</p>
              )}
              <p className="mt-2 text-[11px] text-[var(--dim)]">{t.soundLinkPermission}</p>
            </div>
          </div>
        ) : (
          <>
            <div className="mx-auto max-w-[480px] overflow-hidden rounded-3xl bg-black">
              <video
                ref={videoRef}
                src={videoUrl}
                className="max-h-[480px] w-full"
                playsInline
                loop
                controls
                muted={audioMode === "attached"}
                onLoadedMetadata={onVideoMetadata}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
              />
              {audioUrl && <audio ref={audioRef} src={audioUrl} loop preload="auto" />}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs font-bold text-[var(--dim)]">
              <span>{videoFile?.name}</span>
              <span>·</span>
              <span>{videoFile ? formatBytes(videoFile.size) : ""}</span>
              {videoDuration > 0 && (
                <>
                  <span>·</span>
                  <span>{t.soundDuration}: {fmtDuration(videoDuration)}</span>
                </>
              )}
              <button type="button" className="glass-soft rounded-full px-3 py-1" onClick={() => videoInputRef.current?.click()}>
                {t.soundChangeVideo}
              </button>
              <input ref={videoInputRef} type="file" accept="video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.webm,.mov,.m4v" className="hidden" aria-label={t.soundChangeVideo}
                onChange={(e) => { pickVideo(e.target.files?.[0]); e.target.value = ""; }} />
            </div>
            {videoDuration > MAX_SOUND_SECONDS && (
              <p className="mx-auto mt-2 max-w-[480px] rounded-xl bg-[#FFC531]/15 px-3 py-2 text-center text-xs font-bold text-[#FFC531]">{t.soundLongVideo}</p>
            )}
            {hasAudioTrack === false && audioMode === "original" && (
              <p className="mx-auto mt-2 max-w-[480px] rounded-xl bg-[#FFC531]/15 px-3 py-2 text-center text-xs font-bold text-[#FFC531]">{t.soundNoAudioTrack}</p>
            )}

            {/* Step 2 — audio choice */}
            <div className="mt-5 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setAudioMode("original")}
                className={`rounded-2xl p-4 text-start ${audioMode === "original" ? "border-2 border-[#25D366] bg-[#25D366]/10" : "glass-soft border-2 border-transparent"}`}
              >
                <span className="flex items-center gap-1.5 text-sm font-black"><Music size={15} /> {t.soundKeepOriginal}</span>
                <span className="mt-1 block text-xs leading-relaxed text-[var(--dim)]">{t.soundOriginalHint}</span>
              </button>
              <div className={`rounded-2xl p-4 ${audioMode === "attached" ? "border-2 border-[#25D366] bg-[#25D366]/10" : "glass-soft border-2 border-transparent"}`}>
                <span className="flex items-center gap-1.5 text-sm font-black"><Volume2 size={15} /> {t.soundAttachAudio}</span>
                <span className="mt-1 block text-xs leading-relaxed text-[var(--dim)]">{t.soundAudioHint}</span>
                <span className="mt-2 flex flex-wrap gap-1.5">
                  <label className="glass-soft flex cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold">
                    <Music size={12} /> {t.attachAudio}
                    <input ref={audioInputRef} type="file" accept="audio/mpeg,audio/ogg,audio/webm,audio/wav,audio/x-m4a,audio/mp4,.mp3,.ogg,.webm,.wav,.m4a" className="hidden" aria-label={t.soundAttachAudio}
                      onChange={(e) => { pickAudioFile(e.target.files?.[0]); e.target.value = ""; }} />
                  </label>
                  <AudioRecorder onRecorded={onRecorded} />
                </span>
                {attached && (
                  <span className="mt-2 flex items-center gap-1 rounded-full bg-[#35577D]/25 px-2.5 py-1 text-[11px] font-bold">
                    <span className="min-w-0 flex-1 truncate">{audioName}</span>
                    <button type="button" aria-label={t.removeAudioBtn} onClick={clearAudio}>
                      <X size={11} />
                    </button>
                  </span>
                )}
              </div>
            </div>

            {/* Step 3 — preview with sound + export */}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button type="button" className="glass-soft flex items-center gap-2 rounded-full px-5 py-3 text-sm font-bold" onClick={() => void togglePlay()} disabled={exporting}>
                {playing ? <Pause size={16} /> : <Play size={16} />} {playing ? t.pauseAudio : t.playAudio}
              </button>
              <button type="button" className="btn-primary flex items-center gap-2 rounded-full px-5 py-3 text-sm" disabled={exporting || !videoFile || (audioMode === "attached" && !audioFile)} onClick={() => void exportMp4()}>
                <Download size={16} /> {exporting ? t.soundExporting : t.soundExportMp4}
              </button>
            </div>
            {webmNote && (
              <p className="mx-auto mt-3 max-w-[480px] rounded-xl bg-[#FFC531]/15 px-3 py-2 text-center text-xs font-bold text-[#FFC531]">{t.soundWebmNote}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
