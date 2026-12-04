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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { downloadBlob, fileToB64, formatBytes, useApp } from "./lib";
import { computeWaveformPeaks, drawWaveform, type WaveformPeaks } from "./waveform";
import { exportAnimatedWebp, type AnimatedWebpResult } from "./animatedWebp";
import { AudioRecorder } from "./components";
import {
  CROP_ASPECTS,
  CROP_OUTPUT,
  CropMagnifier,
  CropOverlay,
  CropPreviewCanvas,
  FULL_CROP,
  measureContainBox,
  useCropTool,
} from "./cropTool";
import { drawCropRegion } from "./cropMath";

const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_SOUND_SECONDS = 10;

const LINK_PLATFORMS = ["TikTok", "Facebook", "X", "Instagram", "YouTube"] as const;

// v17 — spatial crop: a rectangle over the video frame, stored as fractions
// of the frame (0..1). The v16 clip picks WHEN (start + duration); the crop
// picks WHERE. Both apply to the export: trim first, then crop the trimmed
// clip. The crop is drawn onto a 512x512 canvas (contain-fit, black bars
// only when the region is not square) so the exported file is always the
// 512x512 sticker size with no distortion.
// v23 — the crop state, overlay and previews live in ./cropTool (shared
// with the Maker image crop): rule-of-thirds grid, 8 handles, arrow-key
// nudging, 2× magnifier, live 512 preview, safe-area corner guides.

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
  const { t, toast, go, user } = useApp();
  const queryClient = useQueryClient();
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
  // v31 — volume (preview + MP4 export), waveform, animated WebP, save-to-pack.
  const [volume, setVolume] = useState(1);
  const [wavePeaks, setWavePeaks] = useState<WaveformPeaks | null>(null);
  const [waveLoading, setWaveLoading] = useState(false);
  const [webpExporting, setWebpExporting] = useState(false);
  const [webpProgress, setWebpProgress] = useState<{ done: number; total: number } | null>(null);
  const [webpResult, setWebpResult] = useState<AnimatedWebpResult | null>(null);
  const [webpTooBig, setWebpTooBig] = useState(false);
  const [saveTarget, setSaveTarget] = useState("new");
  const [savePackName, setSavePackName] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedPackId, setSavedPackId] = useState<number | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);
  const didDefaultPackRef = useRef(false);
  // v31 — the user's own packs for the save-to-pack picker (Worker action
  // listPacks, same as the profile page; fetched only when signed in).
  const myPacksQ = useQuery({
    queryKey: ["packs-mine-sound"],
    queryFn: () =>
      api.listPacks({ query: "", type: "all", sort: "newest", categoryId: null, scope: "mine", limit: 40 }),
    enabled: !!user && !!videoUrl,
  });
  // v16 — clip selection: start + duration (1–10 s) applied to both export
  // paths. Default: start 0, duration min(videoDuration, 10).
  const [clipStart, setClipStartState] = useState(0);
  const [clipDuration, setClipDurationState] = useState(0);
  const previewTimerRef = useRef<number | null>(null);
  // v23 — crop state/overlay live in ./cropTool (shared with Maker).
  // cropBox is the rendered video content box (px, inside the wrapper) so
  // the overlay lines up with the picture even when the element letterboxes.
  const {
    cropEnabled,
    crop,
    cropAspect,
    cropActive,
    setCrop,
    setCropField,
    toggleCrop,
    disableCrop,
    applyCropAspect,
    nudge: nudgeCrop,
  } = useCropTool();
  const [cropBox, setCropBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const videoWrapRef = useRef<HTMLDivElement>(null);
  // v23 — magnifier follows the pointer over the overlay (null = crop
  // centre); videoTick re-draws the live previews as the video plays.
  const [magnifierAt, setMagnifierAt] = useState<{ x: number; y: number } | null>(null);
  const [videoTick, setVideoTick] = useState(0);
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
  // L-9: track the CURRENT object URLs in a ref so the unmount cleanup
  // revokes the live URLs, not the empty ones captured at mount.
  const urlsRef = useRef<{ video: string | null; audio: string | null }>({ video: null, audio: null });
  useEffect(() => {
    urlsRef.current = { video: videoUrl, audio: audioUrl };
  }, [videoUrl, audioUrl]);

  useEffect(() => {
    return () => {
      if (urlsRef.current.video) URL.revokeObjectURL(urlsRef.current.video);
      if (urlsRef.current.audio) URL.revokeObjectURL(urlsRef.current.audio);
      if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
      void audioCtxRef.current?.close().catch(() => undefined);
    };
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
    setClipStartState(0);
    setClipDurationState(0);
    setHasAudioTrack(null);
    setAudioMode("original");
    setAudioFile(null);
    setAudioName("");
    setAudioUrl(null);
    setPlaying(false);
    setWebmNote(false);
    setVolume(1);
    setWavePeaks(null);
    setWebpResult(null);
    setWebpTooBig(false);
    setSavedPackId(null);
    setSaveTarget("new");
    didDefaultPackRef.current = false;
    disableCrop();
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
    const dur = v.duration || 0;
    setVideoDuration(dur);
    // v16 — clip defaults: whole video when it fits, first 10 s otherwise.
    setClipStartState(0);
    setClipDurationState(Math.min(dur, MAX_SOUND_SECONDS));
    // v17 — measure the rendered picture box once layout settles, so the
    // crop overlay lines up with the video picture.
    requestAnimationFrame(() => measureCropBox());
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

  // v16 — clip helpers. Start and duration are clamped so the clip always
  // stays inside the video (start in [0, duration-1], duration in
  // [1, min(10, duration-start)]). Moving the start seeks the preview to
  // the clip start so the user sees exactly what will be exported.
  const setClipStart = (raw: number) => {
    const start = Number.isFinite(raw)
      ? Math.min(Math.max(0, raw), Math.max(0, videoDuration - 1))
      : 0;
    setClipStartState(start);
    const maxDur = Math.min(MAX_SOUND_SECONDS, Math.max(1, videoDuration - start));
    if (clipDuration > maxDur) setClipDurationState(maxDur);
    const v = videoRef.current;
    if (v && Number.isFinite(v.duration)) {
      try { v.currentTime = Math.min(start, Math.max(0, v.duration - 0.1)); } catch { /* ignore */ }
    }
  };

  const setClipDuration = (raw: number) => {
    const maxDur = Math.min(MAX_SOUND_SECONDS, Math.max(1, videoDuration - clipStart));
    const dur = Number.isFinite(raw) ? Math.min(Math.max(1, raw), maxDur) : maxDur;
    setClipDurationState(dur);
  };

  // v31 — tap the waveform to move the clip start (original-audio mode
  // only: there the waveform times ARE the video times). Attached audio
  // always plays from 0, so its waveform is display-only.
  const onWaveformClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (audioMode !== "original" || !wavePeaks) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setClipStart(frac * (wavePeaks.duration || videoDuration));
  };

  // v23 — crop helpers live in ./cropTool (useCropTool above). The rect is
  // clamped so it always stays inside the frame (min side 5%).

  // Measure where the video picture actually renders inside its element
  // (the element can letterbox when max-h caps a wide video).
  const measureCropBox = () => {
    const v = videoRef.current;
    const wrap = videoWrapRef.current;
    if (!v || !wrap) return;
    setCropBox(measureContainBox(v, wrap));
  };

  // Re-measure the picture box on window resize while a video is loaded.
  useEffect(() => {
    if (!videoUrl) return;
    const onResize = () => measureCropBox();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [videoUrl]);

  // v31 — volume applies to the preview elements live (video + attached
  // audio). The export path applies it through a GainNode instead, so the
  // preview level is the exported level.
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume, videoUrl, audioUrl]);

  // v31 — decode the audio track into waveform peaks whenever the source
  // changes: the video's own audio in "original" mode, the attached /
  // recorded file in "attached" mode. A decode failure (no audio track,
  // undecodable codec) just means no waveform — the sliders keep working.
  useEffect(() => {
    let cancelled = false;
    setWavePeaks(null);
    if (!videoFile) return;
    if (audioMode === "attached" && !audioFile) return;
    const src = audioMode === "attached" && audioFile ? audioFile : videoFile;
    setWaveLoading(true);
    void computeWaveformPeaks(src).then((p) => {
      if (cancelled) return;
      setWavePeaks(p);
      setWaveLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [videoFile, audioFile, audioMode]);

  // v31 — redraw the waveform when the peaks, the clip, or the playhead
  // moves. In "attached" mode the peaks span the audio file (which always
  // plays from 0), so the highlight is [0, clipDuration]; in "original"
  // mode the peaks span the video, so the highlight is the clip itself.
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas || !wavePeaks) return;
    const dur = wavePeaks.duration || videoDuration;
    if (dur <= 0) return;
    drawWaveform(canvas, wavePeaks, {
      clipStart: audioMode === "attached" ? 0 : clipStart,
      clipEnd: audioMode === "attached" ? clipDuration : clipStart + clipDuration,
      duration: dur,
      playhead: audioMode === "original" ? videoTick : null,
    });
  }, [wavePeaks, clipStart, clipDuration, videoDuration, videoTick, audioMode]);

  // v31 — smart default for the save-to-pack picker: the user's most
  // recent pack, so saving is one tap; "new pack" stays one tap away.
  // Runs once per packs load, never overrides a choice the user made.
  useEffect(() => {
    const packs = myPacksQ.data?.packs;
    if (!packs || didDefaultPackRef.current) return;
    didDefaultPackRef.current = true;
    const first = packs[0];
    if (first) setSaveTarget(String(first.id));
  }, [myPacksQ.data]);

  // v23 — drag/resize/keyboard handling lives in ./cropTool (CropOverlay).
  // Enabling crop re-measures the picture box once layout settles, so the
  // overlay lines up even if the video size changed since metadata load.
  const onToggleCrop = () => {
    toggleCrop();
    requestAnimationFrame(() => measureCropBox());
  };

  // Source for the live 512 preview + 2× magnifier: the video element.
  const getVideoSource = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return null;
    return { el: v as unknown as CanvasImageSource, w: v.videoWidth, h: v.videoHeight };
  };

  const previewClip = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    try {
      v.currentTime = clipStart;
      v.muted = audioMode === "attached";
      if (audioMode === "attached" && audioRef.current) {
        audioRef.current.currentTime = 0;
        await Promise.all([v.play(), audioRef.current.play()]);
      } else {
        await v.play();
      }
      previewTimerRef.current = window.setTimeout(() => {
        v.pause();
        audioRef.current?.pause();
      }, Math.max(500, clipDuration * 1000));
    } catch {
      toast(t.errorGeneric, "err");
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
    const videoEl = videoRef.current;
    // v16 — the clip is the whole video only when it starts at 0 and
    // covers the full duration (or the video already fits in 10 s).
    const wholeClip = clipStart <= 0.05 && clipDuration >= videoDuration - 0.05;
    // v17 — a crop is active only when the selector is on and the rect is
    // not the full frame. A cropped export must be re-encoded, so the
    // lossless whole-file download below is skipped whenever crop is on.
    const cropOn =
      cropEnabled && !(crop.x <= 0.001 && crop.y <= 0.001 && crop.w >= 0.999 && crop.h >= 0.999);

    // Path 1a — original audio, whole video, no crop, full volume: the
    // source video already carries the sound, so download it unchanged
    // (lossless, no re-encode). A lowered volume needs the re-encode
    // path below, where the GainNode applies it.
    if (audioMode === "original" && wholeClip && !cropOn && volume >= 0.999) {
      const ext = videoFile.type === "video/mp4" ? "mp4" : videoFile.name.split(".").pop() || "mp4";
      const base = videoFile.name.replace(/\.[^.]+$/, "").replace(/\s+/g, "-") || "sound-sticker";
      downloadBlob(videoFile, `${base}.${ext}`);
      toast(t.soundExported);
      return;
    }

    // Path 1b / 2 — a clip is selected, or an audio file is attached:
    // record the selected clip in the browser with MediaRecorder.
    // Original audio: the video's own audio track (from captureStream).
    // Attached/recorded audio: the audio element through an AudioContext.
    // On codec-limited browsers the recorder falls back to WebM and the
    // UI shows the honest WebM note instead of a misleading .mp4.
    if (audioMode === "attached" && (!audioFile || !audioRef.current)) { toast(t.soundNoVideo, "err"); return; }
    const audioEl = audioRef.current;
    const mime = pickRecorderMime();
    if (mime === null) { toast(t.errorGeneric, "err"); return; }
    setExporting(true);
    let ctx: AudioContext | null = null;
    let wasLoop = true;
    let drawStop: (() => void) | null = null;
    try {
      const vStream = captureStreamOf(videoEl);
      let vTrack = vStream.getVideoTracks()[0];
      if (!vTrack) throw new Error("no-tracks");
      // v17 — crop on: draw the selected frame region onto a 512x512
      // canvas (contain-fit, black bars only for non-square regions) and
      // record the canvas stream instead of the full frame. The draw loop
      // runs while recording so every recorded frame is the cropped one.
      if (cropOn) {
        const canvas = document.createElement("canvas");
        canvas.width = CROP_OUTPUT;
        canvas.height = CROP_OUTPUT;
        const cctx = canvas.getContext("2d");
        if (!cctx) throw new Error("no-canvas");
        let raf = 0;
        let running = true;
        const drawFrame = () => {
          if (!running) return;
          const vw = videoEl.videoWidth;
          const vh = videoEl.videoHeight;
          // v23 — same factored math as the live 512 preview, so the
          // export can never drift from what the preview showed.
          if (vw && vh) drawCropRegion(cctx, videoEl, vw, vh, crop, CROP_OUTPUT);
          raf = requestAnimationFrame(drawFrame);
        };
        drawFrame();
        drawStop = () => {
          running = false;
          cancelAnimationFrame(raf);
        };
        const canvasStream = canvas.captureStream(30);
        const canvasTrack = canvasStream.getVideoTracks()[0];
        if (!canvasTrack) throw new Error("no-tracks");
        vTrack = canvasTrack;
      }
      let aTrack: MediaStreamTrack | undefined;
      // v31 — volume: when the slider is below full, route the audio
      // through a GainNode so the exported file carries the preview
      // level. At full volume the direct path below is unchanged.
      const applyVolume = volume < 0.999;
      if (audioMode === "attached" && audioEl) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) throw new Error("no-audio-context");
        ctx = new AC();
        audioCtxRef.current = ctx;
        const src = ctx.createMediaElementSource(audioEl);
        const dest = ctx.createMediaStreamDestination();
        if (applyVolume) {
          // The element's own volume is the preview control; during the
          // export the GainNode is the single volume control, so the
          // element is set to full to avoid applying the level twice.
          audioEl.volume = 1;
          const gain = ctx.createGain();
          gain.gain.value = volume;
          src.connect(gain);
          gain.connect(dest);
          gain.connect(ctx.destination);
        } else {
          src.connect(dest);
          src.connect(ctx.destination);
        }
        aTrack = dest.stream.getAudioTracks()[0];
        if (!aTrack) throw new Error("no-tracks");
      } else if (applyVolume) {
        // Original audio at a lowered volume: tap the captured stream
        // through a GainNode. (captureStream carries the raw media audio,
        // unaffected by the element's volume, so the gain is applied once.)
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) throw new Error("no-audio-context");
        ctx = new AC();
        audioCtxRef.current = ctx;
        const streamSrc = ctx.createMediaStreamSource(vStream);
        const dest = ctx.createMediaStreamDestination();
        const gain = ctx.createGain();
        gain.gain.value = volume;
        streamSrc.connect(gain);
        gain.connect(dest);
        aTrack = dest.stream.getAudioTracks()[0];
        if (!aTrack) throw new Error("no-tracks");
      } else {
        // Original audio: keep the video's own audio track, if it has one.
        aTrack = vStream.getAudioTracks()[0];
      }
      const combined = new MediaStream(aTrack ? [vTrack, aTrack] : [vTrack]);
      const rec = new MediaRecorder(combined, mime ? { mimeType: mime } : undefined);
      recRef.current = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      const done = new Promise<Blob>((resolve, reject) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType || mime || "video/webm" }));
        rec.onerror = () => reject(new Error("record"));
      });
      videoEl.currentTime = clipStart;
      if (audioEl) audioEl.currentTime = 0;
      videoEl.muted = audioMode === "attached";
      wasLoop = videoEl.loop;
      videoEl.loop = false;
      await videoEl.play();
      if (audioMode === "attached" && audioEl) await audioEl.play();
      rec.start();
      const durMs = Math.max(500, clipDuration * 1000);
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
      drawStop?.();
      videoEl.pause();
      audioEl?.pause();
      // v31 — the export may have set the audio element to full volume
      // (GainNode carried the level instead); restore the slider level.
      if (audioEl) audioEl.volume = volume;
      videoEl.loop = wasLoop;
      void ctx?.close().catch(() => undefined);
      audioCtxRef.current = null;
      recRef.current = null;
      setExporting(false);
    }
  };

  // v31 — animated WebP export: the selected clip as a silent 512×512
  // animated sticker (same quality ladder as the app, ≤500 KB). The
  // result is kept in state so save-to-pack can reuse it without
  // re-exporting. Honest wording throughout: WebP carries NO sound.
  const exportWebp = async (): Promise<AnimatedWebpResult | null> => {
    const videoEl = videoRef.current;
    if (!videoFile || !videoEl) { toast(t.soundNoVideo, "err"); return null; }
    if (webpExporting) return null;
    setWebpExporting(true);
    setWebpTooBig(false);
    setWebpProgress({ done: 0, total: 1 });
    const wasLoop = videoEl.loop;
    try {
      videoEl.pause();
      audioRef.current?.pause();
      videoEl.loop = false;
      const cropOn =
        cropEnabled && !(crop.x <= 0.001 && crop.y <= 0.001 && crop.w >= 0.999 && crop.h >= 0.999);
      const result = await exportAnimatedWebp({
        video: videoEl,
        start: clipStart,
        duration: clipDuration,
        crop: cropOn ? crop : FULL_CROP,
        onProgress: (done, total) => setWebpProgress({ done, total }),
      });
      setWebpResult(result);
      if (result.overLimit) {
        setWebpTooBig(true);
        toast(t.soundWebpTooBig, "err");
      } else {
        downloadBlob(result.blob, "sound-sticker.webp");
        toast(t.soundWebpExported);
      }
      return result;
    } catch {
      toast(t.soundWebpFailed, "err");
      return null;
    } finally {
      videoEl.loop = wasLoop;
      try { videoEl.currentTime = clipStart; } catch { /* ignore */ }
      setWebpExporting(false);
      setWebpProgress(null);
    }
  };

  // v31 — save the exported WebP into the user's pack, through the same
  // Worker actions the Maker uses (createPack / addSticker / updatePack)
  // — no direct REST writes. A new pack is created as a draft, so a
  // one-sticker pack is never silently published; the cover is set only
  // for a brand-new pack, never changed on an existing one.
  const saveToPack = async () => {
    if (!user) return;
    if (!videoRef.current) { toast(t.soundNoVideo, "err"); return; }
    if (saving || webpExporting) return;
    setSaving(true);
    try {
      let result = webpResult;
      if (result?.overLimit) { toast(t.soundSavePackTooBig, "err"); return; }
      if (!result) {
        result = await exportWebp();
        if (!result) return;
        if (result.overLimit) { toast(t.soundSavePackTooBig, "err"); return; }
      }
      const isNew = saveTarget === "new";
      let packId: number;
      if (isNew) {
        const name = savePackName.trim() || t.soundSavePackDefaultName;
        ({ packId } = await api.createPack({ name, publish: "draft" }));
      } else {
        packId = Number(saveTarget);
        if (!Number.isFinite(packId)) throw new Error("bad-pack");
      }
      const { dataBase64 } = await fileToB64(result.blob);
      const stickerName = (videoFile?.name || "sound-sticker").replace(/\.[^.]+$/, "") || "sound-sticker";
      const { stickerId } = await api.addSticker({
        packId,
        name: stickerName,
        emoji: "🔊",
        dataBase64,
        mimeType: "image/webp",
        kind: "animated",
        width: 512,
        height: 512,
      });
      if (isNew) await api.updatePack({ packId, coverStickerId: stickerId });
      queryClient.invalidateQueries();
      setSavedPackId(packId);
      toast(t.soundSavePackDone);
    } catch {
      toast(t.soundSavePackFailed, "err");
    } finally {
      setSaving(false);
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
                  {linkMeta.thumbnail && <img src={linkMeta.thumbnail} alt="" referrerPolicy="no-referrer" className="h-12 w-20 shrink-0 rounded-lg object-cover" />}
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
            <div ref={videoWrapRef} className="relative mx-auto max-w-[480px] overflow-hidden rounded-3xl bg-black">
              <video
                ref={videoRef}
                src={videoUrl}
                className="max-h-[480px] w-full"
                playsInline
                loop
                controls
                muted={audioMode === "attached"}
                onLoadedMetadata={onVideoMetadata}
                onTimeUpdate={(e) => setVideoTick(e.currentTarget.currentTime)}
                onSeeked={(e) => setVideoTick(e.currentTarget.currentTime)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
              />
              {audioUrl && <audio ref={audioRef} src={audioUrl} loop preload="auto" />}
              {/* v23 — crop overlay (./cropTool): draggable selection with
                  rule-of-thirds grid, 8 touch-friendly handles, safe-area
                  corner guides and arrow-key nudging. The masks dim the
                  area outside the selection; the overlay lets clicks
                  through except on the selection and its handles, so the
                  native video controls stay usable. */}
              {cropEnabled && videoDuration > 0 && cropBox.width > 0 && (
                <CropOverlay
                  box={cropBox}
                  crop={crop}
                  aspect={cropAspect}
                  frameWidth={videoRef.current?.videoWidth ?? 0}
                  frameHeight={videoRef.current?.videoHeight ?? 0}
                  onChange={setCrop}
                  onNudge={nudgeCrop}
                  onHoverPoint={setMagnifierAt}
                  labels={{ area: t.cropAreaLabel, move: t.cropMoveLabel, resize: t.cropResizeLabel }}
                />
              )}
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
            {/* v16 — clip selection: start + duration (1–10 s) */}
            {videoDuration > 0 && (
              <div className="mx-auto mt-4 max-w-[480px] rounded-2xl bg-white/5 p-4 text-start">
                <p className="text-sm font-black">{t.soundClipTitle}</p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.soundClipHint}</p>
                {/* v31 — waveform of the audio track on the trim timeline;
                    the green region is the clip that will be exported.
                    Tap it (original-audio mode) to move the clip start. */}
                <div className="mt-3">
                  <p className="text-xs font-bold">{t.soundWaveformTitle}</p>
                  {waveLoading ? (
                    <p className="mt-1 text-[11px] text-[var(--dim)]">{t.soundWaveformLoading}</p>
                  ) : wavePeaks ? (
                    <>
                      <canvas
                        ref={waveCanvasRef}
                        className={`mt-1 w-full rounded-xl bg-black/40 ${audioMode === "original" ? "cursor-pointer" : ""}`}
                        style={{ height: 64 }}
                        onClick={onWaveformClick}
                        aria-label={t.soundWaveformTitle}
                      />
                      {audioMode === "original" && (
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">{t.soundWaveformHint}</p>
                      )}
                    </>
                  ) : null}
                </div>
                <div className="mt-3">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold">
                    <label htmlFor="clip-start">{t.soundClipStart}</label>
                    <span className="flex items-center gap-1">
                      <input type="number" id="clip-start" min={0} max={Math.max(0, videoDuration - 1)} step={0.1}
                        value={Number(clipStart.toFixed(1))}
                        onChange={(e) => setClipStart(parseFloat(e.target.value))}
                        className="w-16 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-center text-xs" aria-label={t.soundClipStart} />
                      <span className="text-[var(--dim)]">{t.soundClipSeconds}</span>
                    </span>
                  </div>
                  <input type="range" min={0} max={Math.max(0, videoDuration - 1)} step={0.1} value={clipStart}
                    onChange={(e) => setClipStart(parseFloat(e.target.value))}
                    className="mt-1 w-full" aria-label={t.soundClipStart} />
                </div>
                <div className="mt-2">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold">
                    <label htmlFor="clip-duration">{t.soundClipDuration}</label>
                    <span className="flex items-center gap-1">
                      <input type="number" id="clip-duration" min={1} max={Math.min(MAX_SOUND_SECONDS, videoDuration - clipStart)} step={0.1}
                        value={Number(clipDuration.toFixed(1))}
                        onChange={(e) => setClipDuration(parseFloat(e.target.value))}
                        className="w-16 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-center text-xs" aria-label={t.soundClipDuration} />
                      <span className="text-[var(--dim)]">{t.soundClipSeconds}</span>
                    </span>
                  </div>
                  <input type="range" min={1} max={Math.min(MAX_SOUND_SECONDS, videoDuration - clipStart)} step={0.1} value={clipDuration}
                    onChange={(e) => setClipDuration(parseFloat(e.target.value))}
                    className="mt-1 w-full" aria-label={t.soundClipDuration} />
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--dim)]">
                    {fmtDuration(clipStart)} – {fmtDuration(Math.min(videoDuration, clipStart + clipDuration))}
                  </span>
                  <button type="button" className="glass-soft rounded-full px-3 py-1.5 text-xs font-bold" onClick={() => void previewClip()}>
                    {t.soundClipPreview}
                  </button>
                </div>
              </div>
            )}
            {/* v17 — spatial crop: pick WHERE in the frame (the clip above
                picks WHEN). The export shows only the selected region. */}
            {videoDuration > 0 && (
              <div className="mx-auto mt-4 max-w-[480px] rounded-2xl bg-white/5 p-4 text-start">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-black">{t.soundCropTitle}</p>
                  <button
                    type="button"
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${cropEnabled ? "glass-soft" : "btn-primary"}`}
                    onClick={onToggleCrop}
                  >
                    {cropEnabled ? t.soundCropReset : t.soundCropEnable}
                  </button>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.soundCropHint}</p>
                {cropEnabled && (
                  <>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {CROP_ASPECTS.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => applyCropAspect(a.id)}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${cropAspect === a.id ? "bg-[#25D366] text-[#0B1020]" : "glass-soft"}`}
                        >
                          {a.id === "free" ? t.soundCropFree : a.id === "1:1" ? t.soundCropSquare : a.id === "9:16" ? t.soundCropPortrait : t.soundCropClassic}
                        </button>
                      ))}
                    </div>
                    <div className="mt-3 grid grid-cols-4 gap-2 text-xs font-bold">
                      {([
                        ["x", t.soundCropX, Math.round(crop.x * 1000) / 10, (v: number) => setCropField("x", v)],
                        ["y", t.soundCropY, Math.round(crop.y * 1000) / 10, (v: number) => setCropField("y", v)],
                        ["w", t.soundCropW, Math.round(crop.w * 1000) / 10, (v: number) => setCropField("w", v)],
                        ["h", t.soundCropH, Math.round(crop.h * 1000) / 10, (v: number) => setCropField("h", v)],
                      ] as const).map(([key, label, value, set]) => (
                        <label key={key} className="block">
                          <span className="text-[var(--dim)]">{label}</span>
                          <span className="mt-1 flex items-center gap-1">
                            <input
                              type="number"
                              min={key === "w" || key === "h" ? 5 : 0}
                              max={100}
                              step={0.1}
                              value={value}
                              onChange={(e) => set(parseFloat(e.target.value))}
                              className="w-full min-w-0 rounded-lg border border-white/15 bg-white/5 px-1 py-1 text-center text-xs"
                              aria-label={label}
                            />
                            <span className="text-[var(--dim)]">{t.soundCropPercent}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                    {/* v23 — live 512 preview + 2× magnifier + hints. The
                        preview uses the exact export math, so it shows what
                        the export will contain; the magnifier follows the
                        pointer (crop centre otherwise) for precise edges
                        on small frames. */}
                    <div className="mt-3 flex items-start justify-center gap-4">
                      <div className="text-center">
                        <CropPreviewCanvas
                          getSource={getVideoSource}
                          crop={crop}
                          redrawKey={videoTick}
                          className="h-28 w-28 rounded-xl border border-white/15 bg-black object-contain"
                        />
                        <p className="mt-1 text-[11px] font-bold text-[var(--dim)]">{t.cropPreview}</p>
                      </div>
                      <div className="text-center">
                        <CropMagnifier
                          getSource={getVideoSource}
                          center={magnifierAt ?? { x: crop.x + crop.w / 2, y: crop.y + crop.h / 2 }}
                          crop={crop}
                          redrawKey={videoTick}
                          className="h-20 w-[150px] rounded-xl border border-white/15 bg-black"
                        />
                        <p className="mt-1 text-[11px] font-bold text-[var(--dim)]">{t.cropMagnifier}</p>
                      </div>
                    </div>
                    <p className="mt-2 text-center text-[11px] leading-relaxed text-[var(--dim)]">{t.cropSafeHint}</p>
                    <p className="mt-1 text-center text-[11px] leading-relaxed text-[var(--dim)]">{t.cropKeysHint}</p>
                    {cropActive && (
                      <p className="mt-2 text-xs font-bold text-[#25D366]">{t.soundCropActive}</p>
                    )}
                  </>
                )}
              </div>
            )}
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

            {/* v31 — volume: preview level, and the exported MP4 audio level. */}
            <div className="mx-auto mt-4 max-w-[480px]">
              <div className="flex items-center justify-between gap-2 text-xs font-bold">
                <label htmlFor="sound-volume" className="flex items-center gap-1.5">
                  <Volume2 size={14} className="text-[#25D366]" /> {t.soundVolume}
                </label>
                <span>{Math.round(volume * 100)}%</span>
              </div>
              <input
                id="sound-volume"
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(volume * 100)}
                onChange={(e) => setVolume(Number(e.target.value) / 100)}
                className="mt-1 w-full"
                aria-label={t.soundVolume}
              />
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">{t.soundVolumeHint}</p>
            </div>

            {/* Step 3 — preview with sound + export */}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button type="button" className="glass-soft flex items-center gap-2 rounded-full px-5 py-3 text-sm font-bold" onClick={() => void togglePlay()} disabled={exporting}>
                {playing ? <Pause size={16} /> : <Play size={16} />} {playing ? t.pauseAudio : t.playAudio}
              </button>
              <button type="button" className="btn-primary flex items-center gap-2 rounded-full px-5 py-3 text-sm" disabled={exporting || !videoFile || (audioMode === "attached" && !audioFile)} onClick={() => void exportMp4()}>
                <Download size={16} /> {exporting ? t.soundExporting : t.soundExportMp4}
              </button>
              {/* v31 — animated WebP export (silent sticker; sound stays in MP4). */}
              <button type="button" className="glass-soft flex items-center gap-2 rounded-full px-5 py-3 text-sm font-bold" disabled={exporting || webpExporting || saving || !videoFile} onClick={() => void exportWebp()}>
                <Download size={16} /> {webpExporting && webpProgress ? `${t.soundExportingWebp} ${webpProgress.done}/${webpProgress.total}` : t.soundExportWebp}
              </button>
            </div>
            {webmNote && (
              <p className="mx-auto mt-3 max-w-[480px] rounded-xl bg-[#FFC531]/15 px-3 py-2 text-center text-xs font-bold text-[#FFC531]">{t.soundWebmNote}</p>
            )}
            {webpTooBig && (
              <p className="mx-auto mt-3 max-w-[480px] rounded-xl bg-[#FFC531]/15 px-3 py-2 text-center text-xs font-bold text-[#FFC531]">{t.soundWebpTooBig}</p>
            )}
            {webpResult && !webpTooBig && (
              <p className="mx-auto mt-3 max-w-[480px] rounded-xl bg-[#25D366]/15 px-3 py-2 text-center text-xs font-bold text-[#25D366]">{t.soundWebpNoSound}</p>
            )}

            {/* v31 — Step 4: save the animated sticker into the user's pack. */}
            <div className="mx-auto mt-5 max-w-[480px] rounded-2xl bg-white/5 p-4 text-start">
              <p className="text-sm font-black">{t.soundSavePackTitle}</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.soundSavePackHint}</p>
              {!user ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold">{t.soundSavePackNeedLogin}</span>
                  <button type="button" className="btn-primary rounded-full px-4 py-2 text-xs" onClick={() => go({ name: "profile" })}>
                    {t.soundSavePackGoLogin}
                  </button>
                </div>
              ) : (
                <>
                  <div className="mt-3 flex gap-2">
                    <select
                      value={saveTarget}
                      onChange={(e) => { setSaveTarget(e.target.value); setSavedPackId(null); }}
                      className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-3 py-2 text-sm"
                      aria-label={t.soundSavePackTitle}
                    >
                      <option value="new">{t.soundSavePackNew}</option>
                      {(myPacksQ.data?.packs ?? []).map((p) => (
                        <option key={p.id} value={String(p.id)}>
                          {p.name} ({p.stickerCount})
                        </option>
                      ))}
                    </select>
                    <button type="button" className="btn-primary shrink-0 rounded-full px-4 py-2 text-sm" disabled={saving || webpExporting || exporting} onClick={() => void saveToPack()}>
                      {saving ? t.soundSavePackSaving : t.soundSavePackButton}
                    </button>
                  </div>
                  {saveTarget === "new" && (
                    <>
                      <input
                        value={savePackName}
                        onChange={(e) => setSavePackName(e.target.value)}
                        placeholder={t.soundSavePackDefaultName}
                        className="mt-2 w-full rounded-full border border-white/15 bg-white/5 px-3 py-2 text-sm"
                        aria-label={t.soundSavePackName}
                      />
                      <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">{t.soundSavePackDraftNote}</p>
                    </>
                  )}
                  {savedPackId !== null && (
                    <p className="mt-2 flex flex-wrap items-center gap-2 text-xs font-bold text-[#25D366]">
                      {t.soundSavePackDone}
                      <button type="button" className="glass-soft rounded-full px-3 py-1" onClick={() => go({ name: "pack", packId: savedPackId })}>
                        {t.soundSavePackView}
                      </button>
                    </p>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
