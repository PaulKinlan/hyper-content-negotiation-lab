/**
 * Canvas movie-reel player for `application/vnd.aifocus.storyboard+json`.
 *
 * Draws each storyboard scene on a 2D canvas with burned-in captions, plays it
 * in real time with requestAnimationFrame, optionally speaks scene narration
 * with speechSynthesis, optionally mixes a decoded WAV soundtrack through Web
 * Audio, and records the canvas to WebM with captureStream() + MediaRecorder.
 * All text is drawn with fillText; nothing is parsed as HTML.
 */

/**
 * @typedef {"title" | "summary" | "section" | "links" | "outro"} SceneTheme
 * @typedef {{
 *   index: number;
 *   start: number;
 *   end: number;
 *   duration: number;
 *   headline: string;
 *   beat: string;
 *   narration: string;
 *   theme: SceneTheme;
 *   accent: string;
 *   bullets: string[];
 * }} Scene
 * @typedef {{ scheme: string; background: string; surface: string; ink: string; accent: string; muted: string }} ReelTheme
 * @typedef {{ title: string; source: string; url: string; totalDuration: number; theme: ReelTheme; scenes: Scene[] }} Storyboard
 * @typedef {{ start: number; end: number; text: string }} Cue
 * @typedef {{ ok: true; mimeType: string; reason: "" } | { ok: false; mimeType: ""; reason: string }} RecordingSupport
 *
 * @typedef {{
 *   cues?: Cue[];
 *   voiceover?: boolean;
 *   captions?: boolean;
 *   onScene?: (index: number, scene: Scene) => void;
 *   onTime?: (t: number) => void;
 *   onCaption?: (text: string) => void;
 *   onStateChange?: (playing: boolean) => void;
 * }} ReelPlayerOptions
 *
 * @typedef {{
 *   storyboard: Storyboard;
 *   duration: number;
 *   play(): void;
 *   pause(): void;
 *   seek(t: number): void;
 *   isPlaying(): boolean;
 *   currentTime(): number;
 *   setVoiceover(on: boolean): void;
 *   setCues(cues: Cue[]): void;
 *   setCaptionsVisible(on: boolean): void;
 *   setSoundtrack(buffer: AudioBuffer | null, audioContext: AudioContext | null): void;
 *   recordWebm(): Promise<Blob>;
 *   stopRecording(): void;
 *   isRecording(): boolean;
 *   destroy(): void;
 * }} ReelPlayer
 */

const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SCENE_THEMES = ["title", "summary", "section", "links", "outro"];

/** @type {ReelTheme} */
export const DEFAULT_REEL_THEME = {
  scheme: "dark",
  background: "#1c1a17",
  surface: "#25221e",
  ink: "#e8e4dc",
  accent: "#60a5fa",
  muted: "#b3aca0",
};

/**
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 */
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** @param {number} x */
function easeOut(x) {
  return 1 - (1 - x) * (1 - x) * (1 - x);
}

/**
 * @param {unknown} v
 * @param {string} fallback
 * @returns {string}
 */
function safeColor(v, fallback) {
  if (typeof v !== "string") return fallback;
  const s = v.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
  if (/^(rgb|hsl)a?\([\d\s.,%/]+\)$/i.test(s)) return s;
  return fallback;
}

/**
 * @param {unknown} v
 * @param {number} [max]
 * @returns {string}
 */
function safeText(v, max = 400) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/**
 * Validate and normalize storyboard JSON. Idempotent: passing an already
 * normalized storyboard returns an equivalent copy. Returns null when there
 * are no usable scenes.
 * @param {unknown} raw
 * @returns {Storyboard | null}
 */
export function normalizeStoryboard(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const themeRec = /** @type {Record<string, unknown>} */ (rec.theme && typeof rec.theme === "object" ? rec.theme : {});
  /** @type {ReelTheme} */
  const theme = {
    scheme: themeRec.scheme === "light" ? "light" : themeRec.scheme === "dark" ? "dark" : DEFAULT_REEL_THEME.scheme,
    background: safeColor(themeRec.background, DEFAULT_REEL_THEME.background),
    surface: safeColor(themeRec.surface, DEFAULT_REEL_THEME.surface),
    ink: safeColor(themeRec.ink, DEFAULT_REEL_THEME.ink),
    accent: safeColor(themeRec.accent, DEFAULT_REEL_THEME.accent),
    muted: safeColor(themeRec.muted, DEFAULT_REEL_THEME.muted),
  };
  const rawScenes = Array.isArray(rec.scenes) ? rec.scenes : [];
  /** @type {Scene[]} */
  const scenes = [];
  let cursor = 0;
  for (const item of rawScenes.slice(0, 60)) {
    if (!item || typeof item !== "object") continue;
    const s = /** @type {Record<string, unknown>} */ (item);
    const startNum = Number(s.start);
    const start = Number.isFinite(startNum) && startNum >= 0 ? startNum : cursor;
    const durNum = Number(s.duration);
    const endNum = Number(s.end);
    const duration =
      Number.isFinite(durNum) && durNum > 0
        ? durNum
        : Number.isFinite(endNum) && endNum > start
          ? endNum - start
          : 5;
    const themeName =
      typeof s.theme === "string" && SCENE_THEMES.includes(s.theme) ? /** @type {SceneTheme} */ (s.theme) : "section";
    scenes.push({
      index: scenes.length,
      start,
      end: start + duration,
      duration,
      headline: safeText(s.headline, 160),
      beat: safeText(s.beat, 320),
      narration: safeText(s.narration, 1200),
      theme: themeName,
      accent: safeColor(s.accent, theme.accent),
      bullets: Array.isArray(s.bullets) ? s.bullets.map((b) => safeText(b, 160)).filter(Boolean).slice(0, 6) : [],
    });
    cursor = start + duration;
  }
  if (!scenes.length) return null;
  const totalNum = Number(rec.totalDuration);
  const lastEnd = Math.max(...scenes.map((s) => s.end));
  return {
    title: safeText(rec.title, 200) || "Untitled",
    source: safeText(rec.source, 300),
    url: safeText(rec.url, 300),
    totalDuration: Number.isFinite(totalNum) && totalNum >= lastEnd ? totalNum : lastEnd,
    theme,
    scenes,
  };
}

/**
 * @param {string} stamp
 * @returns {number}
 */
function parseVttTime(stamp) {
  const parts = stamp.trim().split(":");
  let sec = 0;
  for (const p of parts) sec = sec * 60 + Number(p.replace(",", "."));
  return Number.isFinite(sec) ? sec : 0;
}

/**
 * Minimal WebVTT cue parser: timing line + payload, tags stripped. A leading
 * `<b>…</b>` line (the scene headline in this lab's VTT) is dropped because
 * the canvas already draws the headline.
 * @param {string} text
 * @returns {Cue[]}
 */
export function parseVtt(text) {
  /** @type {Cue[]} */
  const cues = [];
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) continue;
    const [a, b] = lines[timingIdx].split("-->");
    const end = parseVttTime((b || "").trim().split(/\s+/)[0] || "0");
    let payloadLines = lines.slice(timingIdx + 1);
    if (payloadLines.length > 1 && /^<b>[^<]*<\/b>$/.test(payloadLines[0].trim())) {
      payloadLines = payloadLines.slice(1);
    }
    const payload = payloadLines
      .join(" ")
      .replace(/<[^>]*>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
    if (payload) cues.push({ start: parseVttTime(a || "0"), end, text: payload });
  }
  return cues;
}

/**
 * Split long cues into ~90-character chunks (preferring sentence breaks) so
 * captions advance during a scene. Time is allotted by chunk length.
 * @param {Cue[]} cues
 * @returns {Cue[]}
 */
export function chunkCues(cues) {
  /** @type {Cue[]} */
  const out = [];
  for (const cue of cues) {
    const sentences = cue.text.match(/[^.!?]+[.!?]*\s*/g) || [cue.text];
    /** @type {string[]} */
    const chunks = [];
    for (const sentence of sentences) {
      const words = sentence.trim().split(/\s+/).filter(Boolean);
      let line = "";
      for (const word of words) {
        if (line && `${line} ${word}`.length > 90) {
          chunks.push(line);
          line = word;
        } else {
          line = line ? `${line} ${word}` : word;
        }
      }
      if (line) chunks.push(line);
    }
    const total = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
    let start = cue.start;
    for (const chunk of chunks) {
      const end = start + ((cue.end - cue.start) * chunk.length) / total;
      out.push({ start, end, text: chunk });
      start = end;
    }
  }
  return out;
}

/**
 * Captions derived from scene narration, for when no text/vtt is available.
 * @param {Storyboard} sb
 * @returns {Cue[]}
 */
export function cuesFromStoryboard(sb) {
  return sb.scenes.map((s) => ({ start: s.start, end: s.end, text: s.narration || s.beat || s.headline }));
}

/**
 * Detect canvas WebM recording support.
 * @returns {RecordingSupport}
 */
export function supportsWebmRecording() {
  if (typeof MediaRecorder !== "function") {
    return { ok: false, mimeType: "", reason: "Recording is unavailable: this browser has no MediaRecorder API." };
  }
  if (typeof HTMLCanvasElement === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function") {
    return { ok: false, mimeType: "", reason: "Recording is unavailable: this browser has no canvas.captureStream()." };
  }
  const candidates = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm;codecs=vp9", "video/webm"];
  const mimeType = candidates.find((t) => MediaRecorder.isTypeSupported(t));
  if (!mimeType) {
    return { ok: false, mimeType: "", reason: "Recording is unavailable: this browser's MediaRecorder cannot encode WebM." };
  }
  return { ok: true, mimeType, reason: "" };
}

const speechAvailable = () =>
  typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance === "function";

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @param {number} maxLines
 * @returns {string[]}
 */
function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  /** @type {string[]} */
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else {
      line = test;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.trimEnd()}…`;
  }
  return lines;
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} hgt
 * @param {number} r
 */
function roundRectPath(ctx, x, y, w, hgt, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + hgt, r);
  ctx.arcTo(x + w, y + hgt, x, y + hgt, r);
  ctx.arcTo(x, y + hgt, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Draw one frame at time `t`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} W
 * @param {number} H
 * @param {Storyboard} sb
 * @param {number} idx
 * @param {number} t
 * @param {string} caption
 */
function drawFrame(ctx, W, H, sb, idx, t, caption) {
  const scene = sb.scenes[idx];
  const theme = sb.theme;
  const accent = scene.accent || theme.accent;
  const local = clamp((t - scene.start) / Math.max(0.01, scene.duration), 0, 1);
  const s = W / 1280;

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, W, H);
  // Slow-moving background shapes give the reel motion between text beats.
  ctx.globalAlpha = 0.2;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(W * 0.84 - local * 140 * s, H * 0.28 + Math.sin(t * 0.7) * 24 * s, 250 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 0.1;
  ctx.beginPath();
  ctx.arc(W * 0.1 + local * 90 * s, H * 0.92, 180 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Card surface and accent bar.
  ctx.save();
  ctx.globalAlpha = 0.94;
  ctx.fillStyle = theme.surface;
  roundRectPath(ctx, 64 * s, 64 * s, W - 128 * s, H - 200 * s, 22 * s);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = accent;
  ctx.fillRect(64 * s, 104 * s, 8 * s, 120 * s);
  ctx.restore();

  // Header strip.
  ctx.save();
  ctx.fillStyle = theme.muted;
  ctx.font = `600 ${22 * s}px ${SANS}`;
  ctx.fillText(`${idx + 1} / ${sb.scenes.length} · ${scene.theme.toUpperCase()}`, 104 * s, 120 * s);
  ctx.textAlign = "right";
  const sourceLabel = sb.source || sb.url;
  if (sourceLabel) {
    const [line] = wrapLines(ctx, sourceLabel, 520 * s, 1);
    ctx.fillText(line || "", W - 104 * s, 120 * s);
  }
  ctx.restore();

  const fadeIn = easeOut(clamp(local * 5, 0, 1));
  const fadeOut = 1 - clamp((local - 0.93) / 0.07, 0, 1);
  const slide = (1 - easeOut(clamp(local * 4, 0, 1))) * 28 * s;

  ctx.save();
  ctx.globalAlpha = fadeIn * fadeOut;
  ctx.fillStyle = theme.ink;
  ctx.textBaseline = "top";

  if (scene.theme === "title" || scene.theme === "outro") {
    ctx.textAlign = "center";
    ctx.font = `700 ${64 * s}px ${SANS}`;
    let y = 200 * s + slide;
    for (const line of wrapLines(ctx, scene.headline || sb.title, W - 300 * s, 3)) {
      ctx.fillText(line, W / 2, y);
      y += 76 * s;
    }
    ctx.font = `400 ${30 * s}px ${SANS}`;
    ctx.fillStyle = theme.muted;
    for (const line of wrapLines(ctx, scene.beat, W - 360 * s, 3)) {
      y += 8 * s;
      ctx.fillText(line, W / 2, y);
      y += 38 * s;
    }
    if (scene.theme === "outro" && sb.url) {
      ctx.fillStyle = accent;
      ctx.font = `600 ${26 * s}px ${SANS}`;
      const [urlLine] = wrapLines(ctx, sb.url, W - 360 * s, 1);
      ctx.fillText(urlLine || "", W / 2, Math.min(y + 24 * s, H - 230 * s));
    }
  } else {
    ctx.textAlign = "left";
    ctx.font = `700 ${52 * s}px ${SANS}`;
    let y = 160 * s + slide;
    for (const line of wrapLines(ctx, scene.headline, W - 260 * s, 2)) {
      ctx.fillText(line, 104 * s, y);
      y += 62 * s;
    }
    ctx.font = `400 ${28 * s}px ${SANS}`;
    ctx.fillStyle = theme.muted;
    y += 10 * s;
    for (const line of wrapLines(ctx, scene.beat, W - 260 * s, scene.bullets.length ? 2 : 4)) {
      ctx.fillText(line, 104 * s, y);
      y += 36 * s;
    }
    y += 14 * s;
    ctx.font = `500 ${28 * s}px ${SANS}`;
    scene.bullets.forEach((bullet, i) => {
      const appear = clamp((local - 0.12 - i * 0.12) * 6, 0, 1);
      if (appear <= 0 || y > H - 200 * s) return;
      ctx.globalAlpha = appear * fadeOut;
      ctx.fillStyle = accent;
      ctx.fillText(scene.theme === "links" ? "→" : "•", (112 - (1 - appear) * 12) * s, y);
      ctx.fillStyle = theme.ink;
      const [line] = wrapLines(ctx, bullet, W - 320 * s, 1);
      ctx.fillText(line || "", (150 - (1 - appear) * 12) * s, y);
      y += 40 * s;
    });
  }
  ctx.restore();

  // Burned-in caption so recordings include it.
  if (caption) {
    ctx.save();
    ctx.font = `500 ${28 * s}px ${SANS}`;
    const lines = wrapLines(ctx, caption, W - 260 * s, 2);
    const boxH = lines.length * 36 * s + 24 * s;
    const top = H - 120 * s - boxH / 2;
    ctx.globalAlpha = 0.82;
    ctx.fillStyle = "#000000";
    roundRectPath(ctx, 100 * s, top, W - 200 * s, boxH, 12 * s);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    lines.forEach((line, i) => ctx.fillText(line, W / 2, top + 12 * s + i * 36 * s));
    ctx.restore();
  }

  // Progress bar.
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = theme.muted;
  ctx.fillRect(0, H - 10 * s, W, 10 * s);
  ctx.globalAlpha = 1;
  ctx.fillStyle = accent;
  ctx.fillRect(0, H - 10 * s, W * clamp(t / Math.max(0.01, sb.totalDuration), 0, 1), 10 * s);
  ctx.restore();
}

/**
 * Create a player bound to `canvas`. `storyboard` may be raw JSON or an
 * already normalized storyboard. Draws the first frame immediately.
 * Throws if the storyboard has no usable scenes or the canvas has no 2D context.
 * @param {HTMLCanvasElement} canvas
 * @param {unknown} storyboard
 * @param {ReelPlayerOptions} [opts]
 * @returns {ReelPlayer}
 */
export function createReelPlayer(canvas, storyboard, opts = {}) {
  const sb = normalizeStoryboard(storyboard);
  if (!sb) throw new Error("Storyboard has no usable scenes.");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable.");

  let cues = chunkCues(opts.cues && opts.cues.length ? opts.cues : cuesFromStoryboard(sb));
  let t = 0;
  let playing = false;
  let raf = 0;
  let lastTs = 0;
  let sceneIdx = -1;
  let lastCaption = "";
  let voiceover = Boolean(opts.voiceover);
  let captionsVisible = opts.captions !== false;
  let destroyed = false;
  /** @type {AudioBuffer | null} */
  let soundBuffer = null;
  /** @type {AudioContext | null} */
  let audioCtx = null;
  /** @type {AudioBufferSourceNode | null} */
  let soundSource = null;
  /** @type {MediaStreamAudioDestinationNode | null} */
  let recordDest = null;
  /** @type {MediaRecorder | null} */
  let recorder = null;

  /** @param {number} time */
  const sceneIndexAt = (time) => {
    for (let i = sb.scenes.length - 1; i >= 0; i -= 1) {
      if (time >= sb.scenes[i].start) return i;
    }
    return 0;
  };

  /** @param {number} time */
  const captionAt = (time) => {
    if (!captionsVisible) return "";
    const cue = cues.find((c) => time >= c.start && time < c.end);
    return cue ? cue.text : "";
  };

  const speakScene = (/** @type {Scene} */ scene) => {
    if (!voiceover || !speechAvailable()) return;
    window.speechSynthesis.cancel();
    const text = scene.narration || [scene.headline, scene.beat].filter(Boolean).join(". ");
    if (text) window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  };

  const draw = () => {
    const idx = sceneIndexAt(t);
    const caption = captionAt(t);
    drawFrame(ctx, canvas.width, canvas.height, sb, idx, t, caption);
    opts.onTime?.(t);
    if (caption !== lastCaption) {
      lastCaption = caption;
      opts.onCaption?.(caption);
    }
    if (idx !== sceneIdx) {
      sceneIdx = idx;
      opts.onScene?.(idx, sb.scenes[idx]);
      if (playing) speakScene(sb.scenes[idx]);
    }
  };

  const startSound = () => {
    if (!soundBuffer || !audioCtx || t >= soundBuffer.duration) return;
    void audioCtx.resume();
    const src = audioCtx.createBufferSource();
    src.buffer = soundBuffer;
    src.connect(audioCtx.destination);
    if (recordDest) src.connect(recordDest);
    src.start(0, t);
    soundSource = src;
  };

  const stopSound = () => {
    if (!soundSource) return;
    try {
      soundSource.stop();
    } catch {
      // Already stopped.
    }
    soundSource.disconnect();
    soundSource = null;
  };

  /** @param {number} ts */
  const tick = (ts) => {
    if (!playing || destroyed) return;
    const dt = lastTs ? (ts - lastTs) / 1000 : 0;
    lastTs = ts;
    t = Math.min(sb.totalDuration, t + Math.min(dt, 0.25));
    draw();
    if (t >= sb.totalDuration) {
      player.pause();
      if (recorder && recorder.state === "recording") recorder.stop();
      return;
    }
    raf = requestAnimationFrame(tick);
  };

  /** @type {ReelPlayer} */
  const player = {
    storyboard: sb,
    duration: sb.totalDuration,
    play() {
      if (destroyed || playing) return;
      if (t >= sb.totalDuration - 0.05) t = 0;
      playing = true;
      lastTs = 0;
      sceneIdx = -1;
      startSound();
      opts.onStateChange?.(true);
      raf = requestAnimationFrame(tick);
    },
    pause() {
      if (!playing) return;
      playing = false;
      cancelAnimationFrame(raf);
      stopSound();
      if (voiceover && speechAvailable()) window.speechSynthesis.cancel();
      opts.onStateChange?.(false);
    },
    seek(time) {
      if (destroyed) return;
      t = clamp(Number.isFinite(time) ? time : 0, 0, sb.totalDuration);
      sceneIdx = -1;
      if (playing) {
        stopSound();
        startSound();
      }
      draw();
    },
    isPlaying() {
      return playing;
    },
    currentTime() {
      return t;
    },
    setVoiceover(on) {
      voiceover = on;
      if (!on && speechAvailable()) window.speechSynthesis.cancel();
      sceneIdx = -1;
    },
    setCues(next) {
      cues = chunkCues(next && next.length ? next : cuesFromStoryboard(sb));
      lastCaption = "";
      draw();
    },
    setCaptionsVisible(on) {
      captionsVisible = on;
      draw();
    },
    setSoundtrack(buffer, audioContext) {
      stopSound();
      soundBuffer = buffer;
      audioCtx = audioContext;
      if (playing) startSound();
    },
    recordWebm() {
      const support = supportsWebmRecording();
      if (!support.ok) return Promise.reject(new Error(support.reason));
      if (recorder) return Promise.reject(new Error("A recording is already in progress."));
      return new Promise((resolve, reject) => {
        const stream = canvas.captureStream(30);
        if (soundBuffer && audioCtx) {
          recordDest = audioCtx.createMediaStreamDestination();
          const track = recordDest.stream.getAudioTracks()[0];
          if (track) stream.addTrack(track);
        }
        /** @type {Blob[]} */
        const chunks = [];
        const rec = new MediaRecorder(stream, { mimeType: support.mimeType, videoBitsPerSecond: 5_000_000 });
        recorder = rec;
        rec.addEventListener("dataavailable", (event) => {
          if (event.data && event.data.size) chunks.push(event.data);
        });
        rec.addEventListener("error", () => {
          reject(new Error("MediaRecorder reported an error."));
        });
        rec.addEventListener("stop", () => {
          stream.getTracks().forEach((track) => track.stop());
          recordDest = null;
          recorder = null;
          if (chunks.length) resolve(new Blob(chunks, { type: "video/webm" }));
          else reject(new Error("Recording stopped before any frames were captured."));
        });
        player.pause();
        t = 0;
        rec.start(500);
        player.play();
      });
    },
    stopRecording() {
      if (recorder && recorder.state === "recording") recorder.stop();
      player.pause();
    },
    isRecording() {
      return Boolean(recorder && recorder.state === "recording");
    },
    destroy() {
      if (destroyed) return;
      player.stopRecording();
      stopSound();
      destroyed = true;
    },
  };

  draw();
  return player;
}
