// AnyFormat Reader: one URL, four representations selected with the Accept header.
// Read (text/html), Poster (image/png), Listen (audio/wav), Watch Reel (storyboard JSON + text/vtt).

import { renderSafeArticle } from "../lib/article-view.js";
import { createReelPlayer, normalizeStoryboard, parseVtt, supportsWebmRecording } from "../lib/reel-player.js";

/** @typedef {"read" | "poster" | "listen" | "watch"} Mode */
/** @typedef {{ kind: "doc", slug: string, title: string } | { kind: "url", url: string, title: string }} Source */
/** @typedef {{ start: number, end: number, text: string }} Cue */
/** @typedef {{ time: number, label: string }} Chapter */

const MODES = /** @type {const} */ (["read", "poster", "listen", "watch"]);

/** @type {Record<Mode, string>} */
const ACCEPT = {
  read: "text/html",
  poster: "image/png",
  listen: "audio/wav",
  watch: "application/vnd.aifocus.storyboard+json",
};

/** @type {Record<Mode, string>} */
const LOADING_COPY = {
  read: "Preparing the reading view…",
  poster: "Rendering the poster…",
  listen: "Generating the audio summary…",
  watch: "Building the reel…",
};

const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return /** @type {T} */ (node);
}

/**
 * Create an element with optional class and text.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Append children with appendChild (Element.append collides with Workers types).
 * @template {Node} P
 * @param {P} parent
 * @param {...Node} children
 * @returns {P}
 */
function put(parent, ...children) {
  for (const child of children) parent.appendChild(child);
  return parent;
}

/** @param {number} bytes */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** @param {number} seconds */
function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** @param {string} url */
function shortUrl(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "")}`;
  } catch {
    return url;
  }
}

/* ------------------------------------------------------------------ */
/* Embed bridge                                                        */
/* ------------------------------------------------------------------ */

function initEmbedMode() {
  const params = new URLSearchParams(window.location.search);
  let isFramed = false;
  try {
    isFramed = window.self !== window.top;
  } catch {
    isFramed = true;
  }
  if (params.get("embed") !== "1" && !isFramed) return;
  document.documentElement.dataset.embed = "1";

  let rafId = 0;
  let lastHeight = 0;
  const emit = () => {
    rafId = 0;
    const height = Math.ceil(document.documentElement.scrollHeight);
    if (height > 0 && height !== lastHeight) {
      lastHeight = height;
      window.parent.postMessage({ type: "aifocus:lab-height", height }, "*");
    }
  };
  const schedule = () => {
    if (!rafId) rafId = window.requestAnimationFrame(emit);
  };
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
  }
  window.addEventListener("load", schedule);
  window.addEventListener("resize", schedule);
  schedule();
}

/* ------------------------------------------------------------------ */
/* Fetching                                                            */
/* ------------------------------------------------------------------ */

class FriendlyError extends Error {
  /**
   * @param {string} title
   * @param {string} detail
   * @param {{ retry?: boolean, status?: number }} [opts]
   */
  constructor(title, detail, opts = {}) {
    super(title);
    this.title = title;
    this.detail = detail;
    this.retry = opts.retry ?? true;
    this.status = opts.status ?? 0;
  }
}

/**
 * Turn an error response into plain-language copy.
 * @param {Response} res
 * @param {Mode | "text"} mode
 */
async function errorFromResponse(res, mode) {
  /** @type {{ error?: string, code?: string }} */
  let body = {};
  try {
    const text = await res.text();
    body = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  const serverMessage = typeof body.error === "string" ? body.error : "";
  const code = typeof body.code === "string" ? body.code : "";
  const status = res.status;

  if (status === 400 && code === "SSRF_BLOCKED") {
    return new FriendlyError(
      "That address can't be opened.",
      `Only public https:// pages are allowed. Local, private-network, and non-https addresses are blocked. ${serverMessage}`.trim(),
      { retry: false, status }
    );
  }
  if (status === 400) {
    return new FriendlyError(
      "That doesn't look like a usable address.",
      serverMessage || "Check the URL and try again.",
      { retry: false, status }
    );
  }
  if (status === 404) {
    return new FriendlyError("Not found.", serverMessage || "This article or page does not exist.", { retry: false, status });
  }
  if (status === 406) {
    const label = mode === "text" ? "this" : mode;
    return new FriendlyError(
      `This page isn't available in ${label} mode.`,
      serverMessage || "The server has no representation for that format. Try another mode.",
      { retry: false, status }
    );
  }
  if (status === 413) {
    return new FriendlyError("That page is too large to convert.", serverMessage || "Try a shorter page.", { retry: false, status });
  }
  if (status === 429) {
    return new FriendlyError("Too many requests.", "Wait a few seconds, then try again.", { status });
  }
  if (status === 502 || status === 504) {
    return new FriendlyError(
      "The page couldn't be fetched.",
      `The site did not respond or returned an error, so there is nothing to convert. Check the address or try again later. ${serverMessage}`.trim(),
      { status }
    );
  }
  return new FriendlyError(
    "Something went wrong.",
    serverMessage || `The server returned HTTP ${status}.`,
    { status }
  );
}

/** @param {number} ms @param {AbortSignal} signal */
function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

/**
 * Fetch a representation. Follows a 202 + Location async job for a few attempts.
 * @param {string} endpoint
 * @param {string} accept
 * @param {Mode | "text"} mode
 * @param {AbortSignal} signal
 * @returns {Promise<Response>}
 */
async function negotiate(endpoint, accept, mode, signal) {
  let url = endpoint;
  for (let attempt = 0; attempt < 6; attempt++) {
    /** @type {Response} */
    let res;
    try {
      res = await fetch(url, { headers: { Accept: accept }, signal });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      throw new FriendlyError("Network request failed.", "Check your connection and try again.");
    }
    if (res.status === 202) {
      const location = res.headers.get("Location");
      const retryAfter = Number(res.headers.get("Retry-After")) || 1;
      if (!location) break;
      url = location;
      await wait(Math.min(retryAfter, 5) * 1000, signal);
      continue;
    }
    if (!res.ok) throw await errorFromResponse(res, mode);
    return res;
  }
  throw new FriendlyError("Still converting.", "The conversion is taking longer than expected. Try again in a moment.");
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const ui = {
  form: /** @type {HTMLFormElement} */ (byId("url-form")),
  input: /** @type {HTMLInputElement} */ (byId("url-input")),
  hint: byId("url-hint"),
  library: byId("library-list"),
  reader: byId("reader"),
  kicker: byId("doc-kicker"),
  title: byId("doc-title"),
  modes: byId("modes"),
  stage: byId("stage"),
  served: byId("served"),
};

/** @type {HTMLButtonElement[]} */
const tabs = Array.from(ui.modes.querySelectorAll("[role=tab]"));

const state = {
  /** @type {Source | null} */
  source: null,
  /** @type {Mode} */
  mode: "read",
  /** @type {AbortController | null} */
  controller: null,
  /** @type {(() => void)[]} */
  cleanups: [],
  /** @type {string[]} */
  blobUrls: [],
};

/** @param {Source} source */
function endpointFor(source) {
  return source.kind === "doc"
    ? `/docs/${encodeURIComponent(source.slug)}`
    : `/negotiate?url=${encodeURIComponent(source.url)}`;
}

/**
 * Append the dark theme hint for visual formats when the reader uses dark mode.
 * @param {string} endpoint
 */
function themed(endpoint) {
  if (!prefersDark.matches) return endpoint;
  return `${endpoint}${endpoint.includes("?") ? "&" : "?"}theme=dark`;
}

/** @param {Blob} blob */
function trackBlobUrl(blob) {
  const url = URL.createObjectURL(blob);
  state.blobUrls.push(url);
  return url;
}

function teardownStage() {
  state.controller?.abort();
  state.controller = null;
  for (const fn of state.cleanups.splice(0)) {
    try {
      fn();
    } catch {
      /* ignore cleanup failures */
    }
  }
  for (const url of state.blobUrls.splice(0)) URL.revokeObjectURL(url);
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  ui.stage.replaceChildren();
  ui.served.textContent = "";
}

/**
 * @param {Response} res
 * @param {number} [size]
 */
function showServed(res, size) {
  const type = (res.headers.get("Content-Type") || "").split(";")[0].trim();
  const bytes = size ?? Number(res.headers.get("Content-Length") || res.headers.get("X-Content-Bytes") || 0);
  ui.served.textContent = [type && `served as ${type}`, formatBytes(bytes)].filter(Boolean).join(" · ");
}

function syncUrl() {
  const params = new URLSearchParams(window.location.search);
  params.delete("doc");
  params.delete("url");
  params.delete("mode");
  if (state.source?.kind === "doc") params.set("doc", state.source.slug);
  if (state.source?.kind === "url") params.set("url", state.source.url);
  if (state.source && state.mode !== "read") params.set("mode", state.mode);
  const qs = params.toString();
  history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
}

/* ------------------------------------------------------------------ */
/* Stage states                                                        */
/* ------------------------------------------------------------------ */

/** @param {string} message */
function showLoading(message) {
  ui.stage.setAttribute("aria-busy", "true");
  const box = el("div", "state state-loading");
  box.setAttribute("role", "status");
  put(box, el("span", "spinner"), el("span", "", message));
  ui.stage.replaceChildren(box);
}

/**
 * @param {unknown} err
 * @param {() => void} retry
 */
function showError(err, retry) {
  ui.stage.setAttribute("aria-busy", "false");
  const friendly = err instanceof FriendlyError
    ? err
    : new FriendlyError("Something went wrong.", err instanceof Error ? err.message : String(err));
  const box = el("div", "state state-error");
  box.setAttribute("role", "alert");
  put(box, el("p", "state-title", friendly.title), el("p", "state-detail", friendly.detail));
  const actions = el("div", "state-actions");
  if (friendly.retry) {
    const again = el("button", "btn", "Try again");
    again.type = "button";
    again.addEventListener("click", retry);
    put(actions, again);
  }
  if (state.source?.kind === "url") {
    const edit = el("button", "btn btn-quiet", "Edit address");
    edit.type = "button";
    edit.addEventListener("click", () => {
      ui.input.focus();
      ui.input.select();
    });
    put(actions, edit);
  }
  if (actions.childElementCount) put(box, actions);
  ui.stage.replaceChildren(box);
}

function doneLoading() {
  ui.stage.setAttribute("aria-busy", "false");
}

/* ------------------------------------------------------------------ */
/* Modes                                                               */
/* ------------------------------------------------------------------ */

/**
 * @param {string} endpoint
 * @param {AbortSignal} signal
 */
async function renderRead(endpoint, signal) {
  const res = await negotiate(endpoint, ACCEPT.read, "read", signal);
  const html = await res.text();
  const article = el("article", "article-view");
  const source = state.source;
  const result = renderSafeArticle(html, article, source?.kind === "url" ? { baseUrl: source.url } : {});
  const title = (result.title || "").trim();
  if (source && title && (source.kind === "url" || !source.title)) {
    source.title = title;
    ui.title.textContent = title;
  }
  // The page title is already shown above the mode switch; drop the duplicate heading.
  const first = article.querySelector("h1, h2");
  if (first && (first.textContent || "").trim() === (ui.title.textContent || "").trim()) first.remove();
  if (result.truncated) {
    put(article, el("p", "note", "This page is long, so the reading view stops early. Open the original for the rest."));
  }
  ui.stage.replaceChildren(article);
  showServed(res, new Blob([html]).size);
}

/**
 * @param {Response} res
 * @param {string} fallback
 */
function filenameFrom(res, fallback) {
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return match ? match[1] : fallback;
}

function baseName() {
  const src = state.source;
  if (!src) return "page";
  if (src.kind === "doc") return src.slug;
  try {
    const u = new URL(src.url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return (last || u.hostname).replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  } catch {
    return "page";
  }
}

/**
 * @param {string} endpoint
 * @param {AbortSignal} signal
 */
async function renderPoster(endpoint, signal) {
  const res = await negotiate(themed(endpoint), ACCEPT.poster, "poster", signal);
  const blob = await res.blob();
  const url = trackBlobUrl(blob);

  const figure = el("figure", "poster");
  const img = el("img", "poster-img");
  img.src = url;
  img.alt = `Poster summarising “${ui.title.textContent || "this page"}”`;
  img.decoding = "async";
  const dims = (res.headers.get("X-Image-Dimensions") || "").split("x").map(Number);
  if (dims.length === 2 && dims.every((n) => n > 0)) {
    img.width = dims[0];
    img.height = dims[1];
  }
  put(figure, img);

  const actions = el("div", "stage-actions");
  const download = el("a", "btn btn-primary", "Download .png");
  download.href = url;
  download.download = filenameFrom(res, `${baseName()}.png`);
  put(actions, download);
  if (prefersDark.matches) put(actions, el("span", "note", "Dark poster to match your system theme."));

  ui.stage.replaceChildren(figure, actions);
  showServed(res, blob.size);
}

/**
 * Parse `0.0=Opening; 1.3=Title; ...`.
 * @param {string} header
 * @returns {Chapter[]}
 */
function parseChapters(header) {
  return header
    .split(";")
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) return null;
      const time = Number(part.slice(0, eq).trim());
      const label = part.slice(eq + 1).trim();
      return Number.isFinite(time) && label ? { time, label } : null;
    })
    .filter(/** @returns {c is Chapter} */ (c) => c !== null);
}

/**
 * Build narration text from the JSON representation.
 * @param {any} data
 */
function narrationFrom(data) {
  /** @type {string[]} */
  const parts = [];
  if (typeof data?.title === "string") parts.push(data.title + ".");
  if (typeof data?.author === "string") parts.push(`By ${data.author}.`);
  if (typeof data?.summary === "string") parts.push(data.summary);
  if (Array.isArray(data?.sections)) {
    for (const section of data.sections) {
      if (typeof section?.heading === "string") parts.push(section.heading + ".");
      if (Array.isArray(section?.paragraphs)) {
        for (const p of section.paragraphs) if (typeof p === "string") parts.push(p);
      }
      if (Array.isArray(section?.blocks)) {
        for (const b of section.blocks) if (typeof b?.text === "string") parts.push(b.text);
      }
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 12000);
}

/**
 * Split long text into utterance-sized chunks (some engines stop after ~200 words).
 * @param {string} text
 */
function chunkText(text) {
  /** @type {string[]} */
  const chunks = [];
  let current = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if ((current + " " + sentence).length > 220 && current) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * @param {string} endpoint
 * @param {AbortSignal} signal
 */
async function renderListen(endpoint, signal) {
  const res = await negotiate(endpoint, ACCEPT.listen, "listen", signal);
  const blob = await res.blob();
  const url = trackBlobUrl(blob);

  const wrap = el("div", "listen");
  const audio = el("audio", "listen-audio");
  audio.controls = true;
  audio.preload = "metadata";
  audio.src = url;
  put(wrap, el("p", "listen-lede", "Audio summary"), audio);

  const chapters = parseChapters(res.headers.get("X-Audio-Chapters") || "");
  /** @type {HTMLButtonElement[]} */
  const chapterButtons = [];
  if (chapters.length) {
    const list = el("ol", "chapters");
    list.setAttribute("aria-label", "Chapters");
    for (const chapter of chapters) {
      const li = el("li");
      const btn = el("button", "chapter");
      btn.type = "button";
      put(btn, el("span", "chapter-time", formatTime(chapter.time)), el("span", "chapter-label", chapter.label));
      btn.addEventListener("click", () => {
        audio.currentTime = chapter.time;
        void audio.play().catch(() => {});
      });
      chapterButtons.push(btn);
      put(li, btn);
      put(list, li);
    }
    put(wrap, el("h3", "sub-title", "Chapters"), list);
    audio.addEventListener("timeupdate", () => {
      let active = 0;
      chapters.forEach((c, i) => {
        if (audio.currentTime + 0.05 >= c.time) active = i;
      });
      chapterButtons.forEach((b, i) => b.classList.toggle("is-active", i === active));
      chapterButtons.forEach((b, i) => {
        if (i === active) b.setAttribute("aria-current", "true");
        else b.removeAttribute("aria-current");
      });
    });
  }
  state.cleanups.push(() => {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  });

  const actions = el("div", "stage-actions");
  const download = el("a", "btn", "Download .wav");
  download.href = url;
  download.download = filenameFrom(res, `${baseName()}.wav`);
  put(actions, download);

  if ("speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function") {
    const narrate = el("button", "btn btn-primary", "Narrate full text");
    narrate.type = "button";
    narrate.setAttribute("aria-pressed", "false");
    const status = el("span", "note");
    status.setAttribute("aria-live", "polite");
    let speaking = false;
    const stop = () => {
      window.speechSynthesis.cancel();
      speaking = false;
      narrate.textContent = "Narrate full text";
      narrate.setAttribute("aria-pressed", "false");
    };
    narrate.addEventListener("click", async () => {
      if (speaking) {
        stop();
        status.textContent = "";
        return;
      }
      audio.pause();
      narrate.disabled = true;
      status.textContent = "Fetching text…";
      try {
        const textRes = await negotiate(endpoint, "application/json", "text", signal);
        const text = narrationFrom(await textRes.json());
        if (!text) throw new FriendlyError("No text to narrate.", "");
        const chunks = chunkText(text);
        speaking = true;
        narrate.textContent = "Stop narration";
        narrate.setAttribute("aria-pressed", "true");
        status.textContent = "Narrating with your device's speech voice.";
        chunks.forEach((chunk, i) => {
          const u = new SpeechSynthesisUtterance(chunk);
          if (i === chunks.length - 1) {
            u.addEventListener("end", () => {
              stop();
              status.textContent = "";
            });
          }
          window.speechSynthesis.speak(u);
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        status.textContent = err instanceof FriendlyError ? err.title : "Narration is unavailable.";
      } finally {
        narrate.disabled = false;
      }
    });
    audio.addEventListener("play", () => {
      if (speaking) stop();
    });
    put(actions, narrate, status);
  }

  put(wrap, actions);
  ui.stage.replaceChildren(wrap);
  showServed(res, blob.size);
}

/**
 * @param {string} endpoint
 * @param {AbortSignal} signal
 */
async function renderWatch(endpoint, signal) {
  const url = themed(endpoint);
  const [res, vttCues] = await Promise.all([
    negotiate(url, ACCEPT.watch, "watch", signal),
    negotiate(url, "text/vtt", "text", signal)
      .then(async (r) => parseVtt(await r.text()))
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        return /** @type {Cue[]} */ ([]);
      }),
  ]);
  const raw = await res.text();
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new FriendlyError("The reel data could not be read.", "Try again, or pick another mode.");
  }
  const storyboard = normalizeStoryboard(parsed);
  if (!storyboard) {
    throw new FriendlyError("This reel has no scenes.", "Try another mode for this page.", { retry: false });
  }

  const wrap = el("div", "watch");
  const frame = el("div", "reel-frame");
  const canvas = el("canvas", "reel-canvas");
  canvas.width = 1280;
  canvas.height = 720;
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `Animated reel: ${storyboard.title}. Space to play or pause, arrow keys to seek.`);
  put(frame, canvas);

  const controls = el("div", "reel-controls");
  const playBtn = el("button", "btn btn-primary reel-play", "Play");
  playBtn.type = "button";
  playBtn.setAttribute("aria-label", "Play reel");
  const scrub = el("input", "reel-scrub");
  scrub.type = "range";
  scrub.min = "0";
  scrub.step = "0.1";
  scrub.value = "0";
  scrub.setAttribute("aria-label", "Reel position");
  const timeLabel = el("span", "reel-time", "0:00");
  put(controls, playBtn, scrub, timeLabel);

  const toggles = el("div", "stage-actions");
  const captionBtn = el("button", "btn btn-toggle", "Captions");
  captionBtn.type = "button";
  captionBtn.setAttribute("aria-pressed", "true");
  const voiceBtn = el("button", "btn btn-toggle", "Voiceover");
  voiceBtn.type = "button";
  voiceBtn.setAttribute("aria-pressed", "false");
  if (!("speechSynthesis" in window)) voiceBtn.disabled = true;
  const exportBtn = el("button", "btn", "Export .webm");
  exportBtn.type = "button";
  const exportNote = el("span", "note");
  exportNote.setAttribute("aria-live", "polite");
  const support = supportsWebmRecording();
  if (!support.ok) {
    exportBtn.disabled = true;
    exportNote.textContent = support.reason || "Video export is not supported in this browser.";
  }
  put(toggles, captionBtn, voiceBtn, exportBtn, exportNote);

  const transcript = el("p", "visually-hidden");
  transcript.setAttribute("aria-live", "polite");

  const sceneList = el("ol", "scenes");
  sceneList.setAttribute("aria-label", "Scenes");
  /** @type {HTMLButtonElement[]} */
  const sceneButtons = [];

  put(wrap, frame, controls, toggles, transcript, el("h3", "sub-title", "Scenes"), sceneList);
  ui.stage.replaceChildren(wrap);

  let duration = storyboard.totalDuration || 0;
  let scrubbing = false;
  let captionsOn = true;
  let announceCaptions = false;

  /** @param {boolean} playing */
  const syncPlay = (playing) => {
    playBtn.textContent = playing ? "Pause" : "Play";
    playBtn.setAttribute("aria-label", playing ? "Pause reel" : "Play reel");
  };

  const reel = createReelPlayer(canvas, storyboard, {
    cues: vttCues,
    voiceover: false,
    onScene(i) {
      sceneButtons.forEach((b, j) => {
        b.classList.toggle("is-active", j === i);
        if (j === i) b.setAttribute("aria-current", "true");
        else b.removeAttribute("aria-current");
      });
    },
    onTime(t) {
      if (!scrubbing) scrub.value = String(t);
      timeLabel.textContent = `${formatTime(t)} / ${formatTime(duration)}`;
    },
    onCaption(text) {
      if (announceCaptions) transcript.textContent = text;
    },
    onStateChange(playing) {
      syncPlay(playing);
      announceCaptions = playing && captionsOn;
    },
  });
  duration = reel.duration || duration;
  scrub.max = String(duration);
  timeLabel.textContent = `0:00 / ${formatTime(duration)}`;
  state.cleanups.push(() => reel.destroy());

  storyboard.scenes.forEach((scene, i) => {
    const li = el("li");
    const btn = el("button", "chapter");
    btn.type = "button";
    put(btn, el("span", "chapter-time", formatTime(scene.start)), el("span", "chapter-label", scene.headline));
    btn.addEventListener("click", () => reel.seek(scene.start));
    if (i === 0) btn.classList.add("is-active");
    sceneButtons.push(btn);
    put(sceneList, put(li, btn));
  });

  const togglePlay = () => {
    if (reel.isRecording()) return;
    if (reel.isPlaying()) reel.pause();
    else reel.play();
  };
  playBtn.addEventListener("click", togglePlay);
  canvas.addEventListener("click", togglePlay);
  canvas.addEventListener("keydown", (event) => {
    if (event.key === " " || event.key === "k") {
      event.preventDefault();
      togglePlay();
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      if (reel.isRecording()) return;
      const delta = event.key === "ArrowRight" ? 5 : -5;
      reel.seek(Math.min(duration, Math.max(0, reel.currentTime() + delta)));
    }
  });
  scrub.addEventListener("pointerdown", () => {
    scrubbing = true;
  });
  scrub.addEventListener("input", () => {
    if (reel.isRecording()) return;
    reel.seek(Number(scrub.value));
  });
  scrub.addEventListener("change", () => {
    scrubbing = false;
  });
  captionBtn.addEventListener("click", () => {
    captionsOn = !captionsOn;
    captionBtn.setAttribute("aria-pressed", String(captionsOn));
    reel.setCaptionsVisible(captionsOn);
    announceCaptions = captionsOn && reel.isPlaying();
    if (!captionsOn) transcript.textContent = "";
  });
  voiceBtn.addEventListener("click", () => {
    const on = voiceBtn.getAttribute("aria-pressed") !== "true";
    voiceBtn.setAttribute("aria-pressed", String(on));
    reel.setVoiceover(on);
  });
  exportBtn.addEventListener("click", async () => {
    if (reel.isRecording()) {
      reel.stopRecording();
      return;
    }
    exportBtn.textContent = "Stop recording";
    scrub.disabled = true;
    playBtn.disabled = true;
    exportNote.textContent = `Recording from the start in real time (${formatTime(duration)})…`;
    try {
      const blob = await reel.recordWebm();
      const href = trackBlobUrl(blob);
      const link = el("a", "btn btn-primary", `Download .webm (${formatBytes(blob.size)})`);
      link.href = href;
      link.download = `${baseName()}.webm`;
      exportNote.replaceChildren(link);
      link.focus();
    } catch (err) {
      exportNote.textContent = `Export failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      exportBtn.textContent = "Export .webm";
      scrub.disabled = false;
      playBtn.disabled = false;
      syncPlay(reel.isPlaying());
    }
  });

  showServed(res, new Blob([raw]).size);
}

/** @type {Record<Mode, (endpoint: string, signal: AbortSignal) => Promise<void>>} */
const RENDERERS = {
  read: renderRead,
  poster: renderPoster,
  listen: renderListen,
  watch: renderWatch,
};

async function load() {
  const source = state.source;
  if (!source) return;
  teardownStage();
  const controller = new AbortController();
  state.controller = controller;
  const mode = state.mode;
  showLoading(LOADING_COPY[mode]);
  try {
    await RENDERERS[mode](endpointFor(source), controller.signal);
    if (state.controller === controller) doneLoading();
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    if (state.controller !== controller) return;
    showError(err, () => void load());
  }
}

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

/**
 * @param {Mode} mode
 * @param {{ focus?: boolean }} [opts]
 */
function selectMode(mode, opts = {}) {
  state.mode = mode;
  for (const tab of tabs) {
    const selected = tab.dataset.mode === mode;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected) {
      ui.stage.setAttribute("aria-labelledby", tab.id);
      if (opts.focus) tab.focus();
    }
  }
  syncUrl();
  void load();
}

/** @param {string | null | undefined} value @returns {value is Mode} */
function isMode(value) {
  return MODES.includes(/** @type {Mode} */ (value));
}

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    const mode = tab.dataset.mode;
    if (isMode(mode) && mode !== state.mode) selectMode(mode);
  });
}

ui.modes.addEventListener("keydown", (event) => {
  const index = tabs.findIndex((t) => t.dataset.mode === state.mode);
  let next = -1;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = tabs.length - 1;
  if (next < 0) return;
  event.preventDefault();
  const mode = tabs[next].dataset.mode;
  if (isMode(mode)) selectMode(mode, { focus: true });
});

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {Source} source
 * @param {{ focusTitle?: boolean }} [opts]
 */
function openSource(source, opts = {}) {
  state.source = source;
  ui.reader.hidden = false;
  ui.kicker.textContent = source.kind === "doc" ? "From the library" : shortUrl(source.url);
  ui.title.textContent = source.title || shortUrl(source.kind === "url" ? source.url : source.slug);
  for (const item of ui.library.querySelectorAll("button[data-slug]")) {
    const current = source.kind === "doc" && item instanceof HTMLElement && item.dataset.slug === source.slug;
    if (current) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
  }
  syncUrl();
  void load();
  if (opts.focusTitle) {
    ui.title.focus({ preventScroll: true });
    if (document.documentElement.dataset.embed !== "1") {
      ui.reader.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
}

/**
 * Validate a pasted address client-side for quick feedback; the server enforces the real policy.
 * @param {string} value
 * @returns {{ ok: true, url: string } | { ok: false, message: string }}
 */
function checkUrl(value) {
  let text = value.trim();
  if (!text) return { ok: false, message: "Paste a page address first." };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, message: "That isn't a valid web address." };
  }
  if (url.protocol !== "https:") return { ok: false, message: "Only https:// addresses can be opened." };
  return { ok: true, url: url.href };
}

/** @param {string} message */
function showHint(message) {
  ui.hint.textContent = message;
  ui.hint.hidden = !message;
  if (message) ui.input.setAttribute("aria-invalid", "true");
  else ui.input.removeAttribute("aria-invalid");
}

ui.input.setAttribute("aria-describedby", "url-hint");

ui.form.addEventListener("submit", (event) => {
  event.preventDefault();
  const result = checkUrl(ui.input.value);
  if (!result.ok) {
    showHint(result.message);
    ui.input.focus();
    return;
  }
  showHint("");
  ui.input.value = result.url;
  openSource({ kind: "url", url: result.url, title: "" }, { focusTitle: true });
});

ui.input.addEventListener("input", () => {
  if (!ui.hint.hidden) showHint("");
});

for (const chip of document.querySelectorAll("button.chip[data-url]")) {
  if (!(chip instanceof HTMLButtonElement)) continue;
  chip.addEventListener("click", () => {
    const url = chip.dataset.url || "";
    ui.input.value = url;
    showHint("");
    openSource({ kind: "url", url, title: "" }, { focusTitle: true });
  });
}

/** @type {Map<string, string>} */
const libraryTitles = new Map();

async function loadLibrary() {
  try {
    const res = await fetch("/docs", { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = /** @type {{ resources?: { slug: string, title: string }[] }} */ (await res.json());
    const resources = Array.isArray(data.resources) ? data.resources : [];
    const items = resources.map((resource) => {
      libraryTitles.set(resource.slug, resource.title);
      const li = el("li");
      const btn = el("button", "library-item");
      btn.type = "button";
      btn.dataset.slug = resource.slug;
      put(btn, el("span", "library-item-title", resource.title));
      btn.addEventListener("click", () => {
        openSource({ kind: "doc", slug: resource.slug, title: resource.title }, { focusTitle: true });
      });
      put(li, btn);
      return li;
    });
    if (items.length) ui.library.replaceChildren(...items);
    else ui.library.replaceChildren(el("li", "library-loading", "No articles available."));
    if (state.source?.kind === "doc") {
      const slug = state.source.slug;
      const title = libraryTitles.get(slug);
      if (title && !state.source.title) {
        state.source.title = title;
        ui.title.textContent = title;
      }
      for (const item of ui.library.querySelectorAll("button[data-slug]")) {
        if (item instanceof HTMLElement && item.dataset.slug === slug) item.setAttribute("aria-current", "true");
      }
    }
    return resources;
  } catch {
    ui.library.replaceChildren(el("li", "library-loading", "The article list could not be loaded. Paste an address above instead."));
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function boot() {
  initEmbedMode();
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode");
  if (isMode(mode)) {
    state.mode = mode;
    for (const tab of tabs) {
      const selected = tab.dataset.mode === mode;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) ui.stage.setAttribute("aria-labelledby", tab.id);
    }
  }
  const libraryReady = loadLibrary();
  const docParam = params.get("doc");
  const urlParam = params.get("url");
  if (docParam) {
    openSource({ kind: "doc", slug: docParam, title: "" });
  } else if (urlParam) {
    const result = checkUrl(urlParam);
    if (result.ok) {
      ui.input.value = result.url;
      openSource({ kind: "url", url: result.url, title: "" });
    }
  } else {
    void libraryReady.then((resources) => {
      if (!state.source && resources.length) {
        openSource({ kind: "doc", slug: resources[0].slug, title: resources[0].title });
      }
    });
  }

  // Re-render visual modes when the system theme changes.
  prefersDark.addEventListener("change", () => {
    if (state.source && (state.mode === "poster" || state.mode === "watch")) void load();
  });
}

boot();
