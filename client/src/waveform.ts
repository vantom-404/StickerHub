// v31 — waveform for the SoundMaker trim timeline.
//
// computeWaveformPeaks() decodes the audio track of a video/audio blob
// with the Web Audio API (no new deps) and reduces it to per-bucket peak
// levels. drawWaveform() paints those peaks on a canvas, highlighting the
// selected clip region so the waveform IS the trim control visually.
//
// Graceful by design: decodeAudioData fails on files with no audio track
// or an undecodable codec — callers treat that as "no waveform" and keep
// the plain sliders, never as an error.

export interface WaveformPeaks {
  /** Peak level (0..1) per bucket, left to right across the full file. */
  levels: number[];
  /** Duration of the decoded audio in seconds. */
  duration: number;
}

/** Decode a video/audio blob and return per-bucket peaks (default 160). */
export async function computeWaveformPeaks(blob: Blob, buckets = 160): Promise<WaveformPeaks | null> {
  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new AC();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (!buf || buf.length === 0 || buf.duration <= 0) return null;
    // Mix all channels down: the peak of the loudest channel per bucket.
    const perBucket = Math.max(1, Math.floor(buf.length / buckets));
    const levels: number[] = [];
    for (let b = 0; b < buckets; b++) {
      const start = b * perBucket;
      const end = Math.min(buf.length, start + perBucket);
      let peak = 0;
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = start; i < end; i += 4) {
          const v = Math.abs(data[i] ?? 0);
          if (v > peak) peak = v;
        }
      }
      levels.push(Math.min(1, peak));
    }
    return { levels, duration: buf.duration };
  } catch {
    return null;
  } finally {
    await ctx?.close().catch(() => undefined);
  }
}

export interface WaveformDrawOpts {
  /** Clip start in seconds (highlight region start). */
  clipStart: number;
  /** Clip end in seconds (highlight region end). */
  clipEnd: number;
  /** Full media duration in seconds (the peaks span this). */
  duration: number;
  /** Current playback position in seconds, or null to hide the playhead. */
  playhead: number | null;
}

/** Paint peaks + clip highlight + playhead on a canvas. */
export function drawWaveform(
  canvas: HTMLCanvasElement,
  peaks: WaveformPeaks,
  opts: WaveformDrawOpts,
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = canvas.clientWidth || canvas.width;
  const cssH = canvas.clientHeight || canvas.height;
  if (cssW <= 0 || cssH <= 0) return;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const dur = Math.max(0.001, opts.duration);
  const clipX0 = (Math.max(0, opts.clipStart) / dur) * w;
  const clipX1 = (Math.min(dur, opts.clipEnd) / dur) * w;
  // Clip region highlight.
  ctx.fillStyle = "rgba(37, 211, 102, 0.16)";
  ctx.fillRect(clipX0, 0, Math.max(1, clipX1 - clipX0), h);
  // Peaks: one bar per bucket, mirrored around the middle.
  const n = peaks.levels.length;
  const barW = w / n;
  for (let i = 0; i < n; i++) {
    const x = i * barW;
    const inClip = x + barW / 2 >= clipX0 && x + barW / 2 <= clipX1;
    const lvl = Math.max(0.06, peaks.levels[i] ?? 0);
    const barH = lvl * (h * 0.86);
    const y = (h - barH) / 2;
    ctx.fillStyle = inClip ? "#25D366" : "rgba(148, 163, 184, 0.55)";
    ctx.fillRect(x + Math.max(0.5, barW * 0.12), y, Math.max(1, barW * 0.76), barH);
  }
  // Clip edges.
  ctx.fillStyle = "#25D366";
  ctx.fillRect(clipX0 - 1, 0, 2, h);
  ctx.fillRect(clipX1 - 1, 0, 2, h);
  // Playhead.
  if (opts.playhead !== null && opts.playhead >= 0) {
    const px = (Math.min(dur, opts.playhead) / dur) * w;
    ctx.fillStyle = "#F8FAFC";
    ctx.fillRect(px - 1, 0, 2, h);
  }
}
