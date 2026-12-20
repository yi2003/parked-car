// Client-side video capture with MediaRecorder (no backend, no ffmpeg).
//
// Every frame the engine calls drawFrame() right after the WebGL render, while
// the drawing buffer is still valid, and the exporter copies it into a 2D
// composite canvas: the full view for landscape, or a 9:16 crop that follows
// the car for vertical video. The optional overlay (level banner, live
// readout, end card) is drawn on top, so the DOM HUD never ends up in the
// file. The composite's captureStream(30) is muxed with the game's Web Audio
// output when sound is on.

export type VideoAspect = 'landscape' | 'portrait';

export interface VideoOverlay {
  title: string;
  subtitle: string;
  /** Small live readout, e.g. "12 km/h · R · $350". */
  chip?: string;
  /** Result card drawn in the middle at the end of an export. */
  endCard?: { headline: string; detail: string; color: string } | null;
}

export interface VideoResult {
  blob: Blob;
  ext: 'mp4' | 'webm';
  mimeType: string;
}

// H.264/AAC MP4 first (plays everywhere: X, Shorts, TikTok), then whatever
// MP4 the browser offers (Chromium builds without H.264 mux VP9 into MP4), then WebM.
const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,opus',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
}

/** Why video capture can't run here, or null when it can. */
export function videoUnsupportedReason(): string | null {
  if (typeof MediaRecorder === 'undefined') return 'This browser has no MediaRecorder, so videos cannot be recorded here.';
  if (typeof HTMLCanvasElement === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return 'This browser cannot capture the 3D view as video.';
  if (!pickMimeType()) return 'This browser cannot encode MP4 or WebM video.';
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** parksim-<level>-<pass|fail|live>-<YYYYMMDD-HHMMSS>.<ext> */
export function videoFileName(level: string, kind: 'pass' | 'fail' | 'live', ext: string, d = new Date()): string {
  const slug = level.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'level';
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `parksim-${slug}-${kind}-${stamp}.${ext}`;
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before releasing the blob.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export class VideoExporter {
  readonly canvas = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mimeType: string;
  private started = false;
  private stopped = false;
  private focus = 0.5;
  private elapsedMs = 0;
  private lastTick = 0;

  constructor(
    private source: HTMLCanvasElement,
    readonly aspect: VideoAspect,
    private audio: MediaStreamTrack | null,
    private releaseAudio: () => void,
    private overlay: () => VideoOverlay | null,
  ) {
    const mime = pickMimeType();
    if (!mime) throw new Error(videoUnsupportedReason() ?? 'Video recording unsupported');
    this.mimeType = mime;
    this.g = this.canvas.getContext('2d', { alpha: false })!;
    this.resize();
  }

  get ext(): 'mp4' | 'webm' {
    return this.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
  }

  get hasAudio() {
    return !!this.audio;
  }

  /** Seconds of video recorded so far (pauses excluded). */
  get elapsed() {
    return this.elapsedMs / 1000;
  }

  get active() {
    return !this.stopped;
  }

  private resize() {
    const sw = this.source.width;
    const sh = this.source.height;
    if (this.aspect === 'portrait') {
      const h = sh >= 1700 ? 1920 : 1280;
      this.canvas.width = (h * 9) / 16;
      this.canvas.height = h;
    } else {
      const k = Math.min(1, 1920 / sw, 1080 / sh);
      this.canvas.width = even(sw * k);
      this.canvas.height = even(sh * k);
    }
  }

  /**
   * Copy the freshly rendered WebGL frame. `focusX` is the car's horizontal
   * screen position (0..1) used to aim the vertical crop; null keeps the last.
   * The recorder starts on the first copied frame, so files never open black.
   */
  drawFrame(focusX: number | null) {
    if (this.stopped) return;
    const sw = this.source.width;
    const sh = this.source.height;
    if (!sw || !sh) return;
    const g = this.g;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (this.aspect === 'portrait') {
      let cw = (sh * 9) / 16;
      let ch = sh;
      if (cw > sw) {
        cw = sw;
        ch = (sw * 16) / 9;
      }
      if (focusX !== null && Number.isFinite(focusX)) {
        const f = Math.min(1, Math.max(0, focusX));
        // Snap on the first frame, then follow smoothly so the crop never jitters.
        this.focus = this.started ? this.focus + (f - this.focus) * 0.12 : f;
      }
      const cx = Math.min(sw - cw / 2, Math.max(cw / 2, this.focus * sw));
      g.drawImage(this.source, cx - cw / 2, (sh - ch) / 2, cw, ch, 0, 0, W, H);
    } else {
      g.drawImage(this.source, 0, 0, sw, sh, 0, 0, W, H);
    }
    const o = this.overlay();
    if (o) this.drawOverlay(o);

    const now = performance.now();
    if (!this.started) this.begin();
    else if (this.recorder?.state === 'recording') this.elapsedMs += Math.min(250, now - this.lastTick);
    this.lastTick = now;
  }

  private begin() {
    this.started = true;
    this.stream = this.canvas.captureStream(30);
    if (this.audio) this.stream.addTrack(this.audio);
    const rec = new MediaRecorder(this.stream, { mimeType: this.mimeType, videoBitsPerSecond: 5_000_000, audioBitsPerSecond: 128_000 });
    rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    rec.onerror = (e) => console.warn('[videoExporter] MediaRecorder error', (e as Event & { error?: DOMException }).error ?? e);
    rec.start(1000);
    this.recorder = rec;
  }

  /** Tab hidden: no frames arrive, so pause instead of recording a frozen picture. */
  pause() {
    if (this.recorder?.state === 'recording') this.recorder.pause();
  }

  resume() {
    if (this.recorder?.state === 'paused') this.recorder.resume();
    this.lastTick = performance.now();
  }

  /** Finish and return the encoded file (null if nothing was captured). */
  stop(): Promise<VideoResult | null> {
    if (this.stopped) return Promise.resolve(null);
    this.stopped = true;
    const rec = this.recorder;
    if (!rec || rec.state === 'inactive') {
      this.release();
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      rec.onstop = () => {
        this.release();
        const type = this.mimeType.split(';')[0];
        const blob = new Blob(this.chunks, { type });
        this.chunks = [];
        resolve(blob.size ? { blob, ext: this.ext, mimeType: this.mimeType } : null);
      };
      rec.stop();
    });
  }

  /** Abort and throw the capture away. */
  cancel() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = () => this.release();
      this.recorder.stop();
    } else this.release();
    this.chunks = [];
  }

  private release() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
    this.releaseAudio();
    this.canvas.width = this.canvas.height = 1; // free the backing store
  }

  // -------------------------------------------------------------------------
  // Overlay (drawn into the video only)
  // -------------------------------------------------------------------------

  private drawOverlay(o: VideoOverlay) {
    const g = this.g;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const u = Math.min(W, H) / 720; // 1 unit ≈ 1 px at 720p
    const font = (w: number, px: number) => `${w} ${Math.round(px * u)}px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`;
    const panel = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
      g.beginPath();
      g.roundRect(x, y, w, h, r);
      g.fillStyle = fill;
      g.fill();
    };
    g.save();
    g.textBaseline = 'alphabetic';

    // Level banner (top-left; top-center inset in portrait so it clears the crop edge).
    g.font = font(800, 22);
    const titleW = g.measureText(o.title).width;
    g.font = font(700, 12);
    const tw = Math.max(titleW, g.measureText(o.subtitle.toUpperCase()).width + 18 * u);
    const bx = 20 * u;
    const by = (this.aspect === 'portrait' ? 70 : 20) * u;
    panel(bx, by, tw + 32 * u, 64 * u, 12 * u, 'rgba(12,18,26,0.72)');
    g.fillStyle = '#3ea6ff';
    g.beginPath();
    g.arc(bx + 22 * u, by + 21 * u, 5 * u, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#93a4b6';
    g.font = font(700, 12);
    g.fillText(o.subtitle.toUpperCase(), bx + 34 * u, by + 25 * u);
    g.fillStyle = '#ffffff';
    g.font = font(800, 22);
    g.fillText(o.title, bx + 16 * u, by + 52 * u);

    if (o.chip) {
      g.font = font(700, 18);
      const cw = g.measureText(o.chip).width + 28 * u;
      const cy = H - (this.aspect === 'portrait' ? 150 : 64) * u;
      panel(bx, cy, cw, 40 * u, 10 * u, 'rgba(12,18,26,0.72)');
      g.fillStyle = '#eef3f8';
      g.fillText(o.chip, bx + 14 * u, cy + 27 * u);
    }

    if (o.endCard) {
      const e = o.endCard;
      g.textAlign = 'center';
      g.font = font(900, 44);
      const w1 = g.measureText(e.headline).width;
      g.font = font(600, 20);
      const w2 = g.measureText(e.detail).width;
      const cw = Math.min(W - 40 * u, Math.max(w1, w2) + 72 * u);
      const ch = 140 * u;
      const cx = W / 2;
      const cy = H / 2 - ch / 2;
      panel(cx - cw / 2, cy, cw, ch, 18 * u, 'rgba(12,18,26,0.84)');
      g.fillStyle = e.color;
      g.fillRect(cx - cw / 2 + 18 * u, cy + ch - 10 * u, cw - 36 * u, 4 * u);
      g.fillStyle = e.color;
      g.font = font(900, 44);
      g.fillText(e.headline, cx, cy + 66 * u);
      g.fillStyle = '#dfe7ef';
      g.font = font(600, 20);
      g.fillText(e.detail, cx, cy + 102 * u);
    }
    g.restore();
  }
}
