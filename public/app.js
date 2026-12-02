import { highlightElement } from "./lib/syntax-highlight.js";
import { renderSafeArticle, safeHref } from "./lib/article-view.js";
import {
  createReelPlayer,
  cuesFromStoryboard,
  normalizeStoryboard,
  parseVtt,
  supportsWebmRecording,
} from "./lib/reel-player.js";

/**
 * Universal Reader client.
 *
 * Every representation shown on this page comes from a real fetch() against the
 * same endpoint with a different Accept header (or a documented query parameter).
 * All untrusted content is rendered with createElement/textContent or blob: URLs.
 *
 * @typedef {import("./lib/syntax-highlight.js").HighlightLanguage} HighlightLanguage
 * @typedef {"article" | "poster" | "vector" | "audio" | "reel" | "markdown" | "jsonld" | "json"} ReaderFormat
 * @typedef {"article" | "image" | "audio" | "reel" | "code"} ViewKind
 * @typedef {{ label: string; accept: string; alias: string; kind: ViewKind; ext: string }} FormatSpec
 * @typedef {{ kind: "builtin" | "remote"; target: string }} Source
 *
 * @typedef {{
 *   url: string;
 *   requestHeaders: Array<[string, string]>;
 *   status: number;
 *   statusText: string;
 *   ok: boolean;
 *   contentType: string;
 *   bytes: number;
 *   durationMs: number;
 *   headers: Array<[string, string]>;
 *   blob: Blob;
 * }} FetchResult
 *
 * @typedef {import("./lib/reel-player.js").Storyboard} Storyboard
 * @typedef {import("./lib/reel-player.js").Cue} Cue
 * @typedef {import("./lib/reel-player.js").ReelPlayer} ReelPlayer
 *
 * @typedef {{ title: string; start: number | null }} Chapter
 * @typedef {"proactive" | "reactive" | "hints" | "deferred" | "client"} MechKey
 */

const STORYBOARD_TYPE = "application/vnd.aifocus.storyboard+json";
const AIFOCUS_ESSAY_URL = "https://aifoc.us/hyper-content-negotiation/";
const DEFAULT_SLUG = "hyper-content-negotiation";
const MAX_CODE_CHARS = 200_000;

/** @type {Record<ReaderFormat, FormatSpec>} */
const FORMATS = {
  article: { label: "Article", accept: "text/html", alias: "html", kind: "article", ext: "html" },
  poster: { label: "Poster", accept: "image/png", alias: "png", kind: "image", ext: "png" },
  vector: { label: "Vector Card", accept: "image/svg+xml", alias: "svg", kind: "image", ext: "svg" },
  audio: { label: "Audio", accept: "audio/wav", alias: "wav", kind: "audio", ext: "wav" },
  reel: { label: "Movie Reel", accept: STORYBOARD_TYPE, alias: "storyboard", kind: "reel", ext: "json" },
  markdown: { label: "Markdown", accept: "text/markdown", alias: "markdown", kind: "code", ext: "md" },
  jsonld: { label: "JSON-LD", accept: "application/ld+json", alias: "jsonld", kind: "code", ext: "jsonld" },
  json: { label: "JSON", accept: "application/json", alias: "json", kind: "code", ext: "json" },
};

/** @type {ReaderFormat[]} */
const FORMAT_ORDER = ["article", "poster", "vector", "audio", "reel", "markdown", "jsonld", "json"];

/** Response headers worth surfacing next to every fetch. */
const KEY_HEADERS = [
  "x-negotiated-format",
  "vary",
  "content-location",
  "preference-applied",
  "accept-ch",
  "x-client-hints-received",
  "x-audio-duration-sec",
  "x-audio-chapters",
  "x-image-dimensions",
  "x-theme",
  "x-storyboard-scenes",
  "x-storyboard-duration-sec",
  "retry-after",
  "location",
  "cache-control",
];

/** @type {Record<number, string>} */
const STATUS_TEXT = {
  200: "OK",
  202: "Accepted",
  300: "Multiple Choices",
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  406: "Not Acceptable",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  500: "Internal Server Error",
  502: "Bad Gateway",
  504: "Gateway Timeout",
};

/* ------------------------------------------------------------------ */
/* Embed mode                                                          */
/* ------------------------------------------------------------------ */

/**
 * Detect ?embed=1 or framing, collapse standalone chrome, and report document
 * height to the host page via rAF-throttled ResizeObserver.
 */
function initEmbedMode() {
  const params = new URLSearchParams(window.location.search);
  let isFramed = false;
  try {
    isFramed = window.self !== window.top;
  } catch {
    isFramed = true;
  }
  const isEmbedded = params.get("embed") === "1" || isFramed;
  if (!isEmbedded) return;

  document.documentElement.dataset.embed = "1";

  let rafId = 0;
  let lastHeight = 0;
  const emitHeight = () => {
    rafId = 0;
    const height = Math.ceil(document.documentElement.scrollHeight);
    if (height > 0 && height !== lastHeight) {
      lastHeight = height;
      window.parent.postMessage({ type: "aifocus:lab-height", height }, "*");
    }
  };
  const scheduleEmit = () => {
    if (rafId) return;
    rafId = window.requestAnimationFrame(emitHeight);
  };

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(scheduleEmit);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
  }
  window.addEventListener("load", scheduleEmit);
  window.addEventListener("resize", scheduleEmit);
  document.addEventListener("toggle", scheduleEmit, true);
  scheduleEmit();
}

initEmbedMode();

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new (...args: any[]) => T} ctor
 * @returns {T}
 */
function requireEl(id, ctor) {
  const el = document.getElementById(id);
  if (!(el instanceof ctor)) {
    throw new Error(`Missing required element #${id}`);
  }
  return el;
}

/**
 * Create an element with an optional class name and text content.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * Appends child nodes via Node.prototype.appendChild. Avoids the declaration
 * overlap between DOM Element.append and the Workers HTMLRewriter Element type
 * under checkJs.
 * @param {Node} parent
 * @param {...(Node | null | undefined | false)} children
 */
function appendNodes(parent, ...children) {
  for (const child of children) {
    if (child) parent.appendChild(child);
  }
}

const els = {
  liveStatus: requireEl("live-status", HTMLElement),
  errorBanner: requireEl("error-banner", HTMLElement),
  errorCode: requireEl("error-code", HTMLElement),
  errorMessage: requireEl("error-message", HTMLElement),
  builtinDocs: requireEl("builtin-docs", HTMLElement),
  urlForm: requireEl("url-form", HTMLFormElement),
  urlInput: requireEl("url-input", HTMLInputElement),
  aifocusBtn: requireEl("aifocus-btn", HTMLButtonElement),
  endpointDisplay: requireEl("endpoint-display", HTMLElement),
  sourceTitle: requireEl("source-title", HTMLElement),
  readerPanel: requireEl("reader-panel", HTMLElement),
  readerMeta: requireEl("reader-meta", HTMLElement),
  readerNote: requireEl("reader-note", HTMLElement),
  readerWire: requireEl("reader-wire", HTMLElement),
  viewArticle: requireEl("view-article", HTMLElement),
  articleOut: requireEl("article-out", HTMLElement),
  viewImage: requireEl("view-image", HTMLElement),
  imageOut: requireEl("image-out", HTMLImageElement),
  imageCaption: requireEl("image-caption", HTMLElement),
  imageDownload: requireEl("image-download", HTMLAnchorElement),
  viewAudio: requireEl("view-audio", HTMLElement),
  audioOut: requireEl("audio-out", HTMLAudioElement),
  audioDownload: requireEl("audio-download", HTMLAnchorElement),
  speakBtn: requireEl("speak-btn", HTMLButtonElement),
  speakNote: requireEl("speak-note", HTMLElement),
  audioDuration: requireEl("audio-duration", HTMLElement),
  audioChaptersRaw: requireEl("audio-chapters-raw", HTMLElement),
  audioChapters: requireEl("audio-chapters", HTMLElement),
  viewReel: requireEl("view-reel", HTMLElement),
  reelCanvas: requireEl("reel-canvas", HTMLCanvasElement),
  reelCaption: requireEl("reel-caption", HTMLElement),
  reelPlay: requireEl("reel-play", HTMLButtonElement),
  reelScrub: requireEl("reel-scrub", HTMLInputElement),
  reelTime: requireEl("reel-time", HTMLElement),
  reelVoice: requireEl("reel-voice", HTMLInputElement),
  reelSoundtrack: requireEl("reel-soundtrack", HTMLInputElement),
  reelScenes: requireEl("reel-scenes", HTMLElement),
  reelRecord: requireEl("reel-record", HTMLButtonElement),
  reelRecordNote: requireEl("reel-record-note", HTMLElement),
  reelRecordOut: requireEl("reel-record-out", HTMLElement),
  reelVideo: requireEl("reel-video", HTMLVideoElement),
  reelDownload: requireEl("reel-download", HTMLAnchorElement),
  viewCode: requireEl("view-code", HTMLElement),
  codeLabel: requireEl("code-label", HTMLElement),
  codeOut: requireEl("code-out", HTMLElement),
  copyCodeBtn: requireEl("copy-code-btn", HTMLButtonElement),
  mechPanel: requireEl("mech-panel", HTMLElement),
  mechTitle: requireEl("mech-title", HTMLElement),
  mechDesc: requireEl("mech-desc", HTMLElement),
  mechTradeoff: requireEl("mech-tradeoff", HTMLElement),
  mechControls: requireEl("mech-controls", HTMLElement),
  mechRun: requireEl("mech-run", HTMLButtonElement),
  mechRequest: requireEl("mech-request", HTMLElement),
  mechResponse: requireEl("mech-response", HTMLElement),
  mechResult: requireEl("mech-result", HTMLElement),
  compareCaption: requireEl("compare-caption", HTMLElement),
  compareBody: requireEl("compare-body", HTMLElement),
  mediaBody: requireEl("media-body", HTMLElement),
  fidelitySummary: requireEl("fidelity-summary", HTMLElement),
  fidelityGrid: requireEl("fidelity-grid", HTMLElement),
  fidelityNotes: requireEl("fidelity-notes", HTMLElement),
  strictRun: requireEl("strict-run", HTMLButtonElement),
  strictOut: requireEl("strict-out", HTMLElement),
  probePrompt: requireEl("probe-prompt", HTMLInputElement),
  probeRun: requireEl("probe-run", HTMLButtonElement),
  probeOut: requireEl("probe-out", HTMLElement),
  probeMeta: requireEl("probe-meta", HTMLElement),
  curlList: requireEl("curl-list", HTMLElement),
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  /** @type {Source} */
  source: { kind: "builtin", target: DEFAULT_SLUG },
  /** @type {ReaderFormat} */
  format: "article",
  /** @type {MechKey} */
  mech: "proactive",
  readerSeq: 0,
  mechSeq: 0,
  compareSeq: 0,
  /** @type {AbortController | null} */
  readerAbort: null,
  /** @type {string[]} */
  readerUrls: [],
  /** @type {string[]} */
  mechUrls: [],
  /** @type {Map<string, Storyboard>} */
  storyboards: new Map(),
  docTitle: "",
};

/* ------------------------------------------------------------------ */
/* Generic utilities                                                   */
/* ------------------------------------------------------------------ */

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes.toLocaleString()} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * @param {number} sec
 * @returns {string}
 */
function formatClock(sec) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 */
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** @param {string} contentType */
function baseType(contentType) {
  return (contentType.split(";")[0] || "").trim().toLowerCase();
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isAbort(err) {
  return err instanceof DOMException && err.name === "AbortError";
}

/** @param {unknown} err */
function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {string} text
 * @param {"neutral" | "ok" | "warn" | "error"} [tone]
 */
function setStatus(text, tone = "neutral") {
  els.liveStatus.textContent = text;
  els.liveStatus.dataset.tone = tone;
}

/**
 * @param {string} code
 * @param {string} message
 */
function showError(code, message) {
  els.errorCode.textContent = code;
  els.errorMessage.textContent = message;
  els.errorBanner.hidden = false;
}

function clearError() {
  els.errorBanner.hidden = true;
}

/**
 * @param {string} text
 * @param {HTMLButtonElement} buttonEl
 */
async function copyText(text, buttonEl) {
  const prev = buttonEl.textContent;
  try {
    await navigator.clipboard.writeText(text);
    buttonEl.textContent = "Copied";
  } catch {
    buttonEl.textContent = "Copy failed";
  }
  setTimeout(() => {
    buttonEl.textContent = prev;
  }, 1500);
}

/**
 * Resolve a server-provided URL and keep it only if it is same-origin
 * (connect-src 'self'). Returns path + query or null.
 * @param {unknown} raw
 * @returns {string | null}
 */
function sameOriginPath(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const u = new URL(raw, window.location.href);
    if (u.origin !== window.location.origin) return null;
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Endpoints and fetch                                                 */
/* ------------------------------------------------------------------ */

/**
 * @param {Source} [source]
 * @returns {string}
 */
function endpointFor(source = state.source) {
  return source.kind === "remote"
    ? `/negotiate?url=${encodeURIComponent(source.target)}`
    : `/docs/${encodeURIComponent(source.target)}`;
}

/**
 * @param {string} endpoint
 * @param {Record<string, string>} params
 * @returns {string}
 */
function withParams(endpoint, params) {
  const u = new URL(endpoint, window.location.origin);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return `${u.pathname}${u.search}`;
}

/** @returns {string} slug for builtin pages, full URL for remote pages */
function targetParam() {
  return state.source.target;
}

/** @returns {string} filesystem-safe stem for downloads */
function fileStem() {
  if (state.source.kind === "builtin") return state.source.target;
  try {
    const u = new URL(state.source.target);
    const stem = `${u.hostname}${u.pathname}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return stem.slice(0, 60) || "page";
  } catch {
    return "page";
  }
}

/**
 * Filename from Content-Disposition, restricted to a safe character set.
 * @param {FetchResult} result
 * @param {string} fallback
 * @returns {string}
 */
function downloadName(result, fallback) {
  const cd = headerOf(result, "content-disposition");
  const m = cd.match(/filename="?([^";]+)"?/i);
  const name = m ? m[1].trim().replace(/[^A-Za-z0-9._-]+/g, "-") : "";
  return name && !name.startsWith(".") ? name.slice(0, 100) : fallback;
}

/**
 * fetch() wrapper that records the request, status, headers, size, and time.
 * @param {string} url
 * @param {Record<string, string>} [requestHeaders]
 * @param {AbortSignal} [signal]
 * @returns {Promise<FetchResult>}
 */
async function timedFetch(url, requestHeaders = {}, signal) {
  const started = performance.now();
  const res = await fetch(url, { method: "GET", headers: requestHeaders, signal });
  const blob = await res.blob();
  const durationMs = Math.round(performance.now() - started);
  /** @type {Array<[string, string]>} */
  const headers = [];
  res.headers.forEach((value, key) => {
    headers.push([key.toLowerCase(), value]);
  });
  headers.sort((a, b) => a[0].localeCompare(b[0]));
  return {
    url,
    requestHeaders: Object.entries(requestHeaders),
    status: res.status,
    statusText: res.statusText || STATUS_TEXT[res.status] || "",
    ok: res.ok,
    contentType: res.headers.get("Content-Type") || "",
    bytes: blob.size,
    durationMs,
    headers,
    blob,
  };
}

/**
 * @param {FetchResult} result
 * @param {string} name
 * @returns {string}
 */
function headerOf(result, name) {
  const key = name.toLowerCase();
  const found = result.headers.find(([k]) => k === key);
  return found ? found[1] : "";
}

/**
 * @param {FetchResult} result
 * @returns {string}
 */
function requestText(result) {
  return [`GET ${result.url} HTTP/1.1`, ...result.requestHeaders.map(([k, v]) => `${k}: ${v}`)].join("\n");
}

/**
 * @param {FetchResult} result
 * @returns {string}
 */
function responseText(result) {
  return [
    `HTTP/1.1 ${result.status} ${result.statusText}`.trimEnd(),
    ...result.headers.map(([k, v]) => `${k}: ${v}`),
  ].join("\n");
}

/**
 * @param {FetchResult[]} results
 * @returns {string}
 */
function exchangeText(results) {
  return results.map((r) => `${requestText(r)}\n\n${responseText(r)}`).join("\n\n----\n\n");
}

/**
 * @param {number} status
 * @returns {"ok" | "warn" | "error"}
 */
function statusTone(status) {
  if (status >= 200 && status < 300) return "ok";
  if ((status >= 300 && status < 400) || status === 406) return "warn";
  return "error";
}

/**
 * Render status, Content-Type, bytes, time, and key headers for a fetch.
 * @param {HTMLElement} container
 * @param {FetchResult} result
 * @param {string} [label]
 */
function renderMeta(container, result, label) {
  const strip = h("div", "meta-row");
  if (label) appendNodes(strip, h("span", "meta-label", label));

  const status = h("span", "status-badge", `${result.status} ${result.statusText}`.trim());
  status.dataset.tone = statusTone(result.status);
  appendNodes(strip, status);

  const dl = h("dl", "meta-list");
  /** @param {string} k @param {string} v */
  const add = (k, v) => {
    const item = h("div", "meta-item");
    appendNodes(item, h("dt", "", k), h("dd", "", v));
    appendNodes(dl, item);
  };
  add("Content-Type", result.contentType || "(none)");
  add("Size", formatBytes(result.bytes));
  add("Time", `${result.durationMs} ms`);
  for (const key of KEY_HEADERS) {
    const val = headerOf(result, key);
    if (val) add(key, val);
  }
  const link = headerOf(result, "link");
  if (link) {
    const count = link.split(/,\s*</).length;
    add("link", `${count} alternate${count === 1 ? "" : "s"}`);
  }
  appendNodes(strip, dl);
  appendNodes(container, strip);
}

/* ------------------------------------------------------------------ */
/* Reader                                                              */
/* ------------------------------------------------------------------ */

function revokeReaderUrls() {
  for (const url of state.readerUrls) URL.revokeObjectURL(url);
  state.readerUrls = [];
}

/**
 * @param {Blob} blob
 * @returns {string}
 */
function readerObjectUrl(blob) {
  const url = URL.createObjectURL(blob);
  state.readerUrls.push(url);
  return url;
}

/** @param {ViewKind | null} kind */
function showView(kind) {
  els.viewArticle.hidden = kind !== "article";
  els.viewImage.hidden = kind !== "image";
  els.viewAudio.hidden = kind !== "audio";
  els.viewReel.hidden = kind !== "reel";
  els.viewCode.hidden = kind !== "code";
}

/** @param {string} text */
function setReaderNote(text) {
  els.readerNote.textContent = text;
  els.readerNote.hidden = !text;
}

/**
 * @param {string} ct
 * @returns {HighlightLanguage}
 */
function langForType(ct) {
  if (ct.includes("json")) return "json";
  if (ct === "text/markdown") return "markdown";
  if (ct === "text/html" || ct === "image/svg+xml") return "html";
  return "plain";
}

/**
 * @param {string} text
 * @param {string} ct
 */
function showCode(text, ct) {
  let body = text;
  if (ct.includes("json")) {
    try {
      body = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // Leave as-is when the body is not valid JSON.
    }
  }
  let truncatedNote = "";
  if (body.length > MAX_CODE_CHARS) {
    truncatedNote = ` (showing first ${MAX_CODE_CHARS.toLocaleString()} characters)`;
    body = body.slice(0, MAX_CODE_CHARS);
  }
  els.codeLabel.textContent = `${ct || "unknown type"}${truncatedNote}`;
  highlightElement(els.codeOut, body, langForType(ct));
  showView("code");
}

function updateFormatTabs() {
  const tabs = document.querySelectorAll("[data-format-tab]");
  tabs.forEach((tab) => {
    const selected = tab.getAttribute("data-format-tab") === state.format;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.setAttribute("tabindex", selected ? "0" : "-1");
    if (selected) els.readerPanel.setAttribute("aria-labelledby", tab.id);
  });
}

async function loadReader() {
  const seq = ++state.readerSeq;
  state.readerAbort?.abort();
  const controller = new AbortController();
  state.readerAbort = controller;

  const spec = FORMATS[state.format];
  const endpoint = endpointFor();
  reelStop();
  stopSpeech();
  revokeReaderUrls();
  clearError();
  setReaderNote("");
  els.readerPanel.dataset.loading = "true";
  setStatus(`GET ${endpoint} · Accept: ${spec.accept}`);

  try {
    if (spec.kind === "reel") {
      await loadReel(seq, endpoint, controller.signal);
      return;
    }

    const result = await timedFetch(endpoint, { Accept: spec.accept }, controller.signal);
    if (seq !== state.readerSeq) return;

    els.readerMeta.replaceChildren();
    renderMeta(els.readerMeta, result);
    highlightElement(els.readerWire, exchangeText([result]), "wire");

    const ct = baseType(result.contentType);
    if (!result.ok) {
      const text = await result.blob.text();
      showCode(text, ct);
      showError(`HTTP ${result.status}`, parseErrorMessage(text) || `${endpoint} returned ${result.status}.`);
      setStatus(`${result.status} for ${spec.label}`, "error");
      return;
    }

    if (ct && ct !== spec.accept) {
      setReaderNote(
        `Requested ${spec.accept}; the server returned ${ct}. This deployment may not produce ${spec.label} yet, so the fallback representation is shown.`
      );
    }

    await renderReaderBody(result, ct, spec);
    if (seq !== state.readerSeq) return;
    setStatus(`${spec.label}: ${result.status} · ${formatBytes(result.bytes)} · ${result.durationMs} ms`, "ok");
  } catch (err) {
    if (isAbort(err) || seq !== state.readerSeq) return;
    showError("NETWORK_ERROR", errorText(err));
    setStatus("Request failed", "error");
  } finally {
    if (seq === state.readerSeq) delete els.readerPanel.dataset.loading;
  }
}

/**
 * @param {string} text
 * @returns {string}
 */
function parseErrorMessage(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const msg = /** @type {Record<string, unknown>} */ (parsed).error;
      const code = /** @type {Record<string, unknown>} */ (parsed).code;
      if (typeof msg === "string") return typeof code === "string" ? `${code}: ${msg}` : msg;
    }
  } catch {
    // Not JSON.
  }
  return "";
}

/**
 * @param {FetchResult} result
 * @param {string} ct
 * @param {FormatSpec} spec
 */
async function renderReaderBody(result, ct, spec) {
  if (ct.startsWith("image/")) {
    const url = readerObjectUrl(result.blob);
    els.imageOut.src = url;
    els.imageOut.alt = `${spec.label} representation of ${state.docTitle || "the selected page"}`;
    els.imageCaption.textContent = `${ct} · ${formatBytes(result.bytes)} · rendered from a blob: URL`;
    const ext = ct === "image/svg+xml" ? "svg" : ct.split("/")[1] || spec.ext;
    els.imageDownload.href = url;
    els.imageDownload.download = downloadName(result, `${fileStem()}.${ext}`);
    els.imageDownload.textContent = `Download .${ext}`;
    showView("image");
    return;
  }

  if (ct.startsWith("audio/")) {
    const url = readerObjectUrl(result.blob);
    els.audioOut.src = url;
    els.audioDownload.href = url;
    els.audioDownload.download = downloadName(result, `${fileStem()}.wav`);
    const duration = headerOf(result, "x-audio-duration-sec");
    const chaptersRaw = headerOf(result, "x-audio-chapters");
    els.audioDuration.textContent = duration ? `${duration} s` : "not sent";
    els.audioChaptersRaw.textContent = chaptersRaw || "not sent";
    renderChapters(parseChapters(chaptersRaw));
    showView("audio");
    return;
  }

  const text = await result.blob.text();
  if (ct === "text/html") {
    const base =
      state.source.kind === "remote" ? state.source.target : new URL(endpointFor(), window.location.origin).href;
    const { title, nodes } = renderSafeArticle(text, els.articleOut, { baseUrl: base });
    if (title) {
      state.docTitle = title;
      els.sourceTitle.textContent = title;
    }
    if (!els.articleOut.childNodes.length) {
      els.articleOut.appendChild(h("p", "field-hint", "The HTML response had no readable article content."));
    }
    if (!els.readerNote.textContent) {
      setReaderNote(
        `Rebuilt from the text/html response with an allow-list (${nodes.toLocaleString()} nodes read). Scripts, styles, forms, embeds, and remote images are dropped.`
      );
    }
    showView("article");
    return;
  }

  showCode(text, ct);
}

/**
 * Parse X-Audio-Chapters. Accepts a JSON array (strings or {title,start})
 * or a ";" / "|" separated list with optional leading seconds ("12.5 Title").
 * @param {string} raw
 * @returns {Chapter[]}
 */
function parseChapters(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => {
          if (typeof item === "string") return { title: item, start: null };
          if (item && typeof item === "object") {
            const rec = /** @type {Record<string, unknown>} */ (item);
            const title = String(rec.title ?? rec.headline ?? rec.name ?? "");
            const startVal = Number(rec.start ?? rec.startSec ?? rec.time);
            return { title, start: Number.isFinite(startVal) ? startVal : null };
          }
          return { title: String(item), start: null };
        })
        .filter((c) => c.title);
    }
  } catch {
    // Fall through to delimited parsing.
  }
  const parts = raw.split(/\s*[;|]\s*/).length > 1 ? raw.split(/\s*[;|]\s*/) : raw.split(/\s*,\s*/);
  return parts
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(\d+(?:\.\d+)?)s?\s*[:=@-]?\s*(.*)$/);
      if (m) return { title: m[2] || `Chapter at ${m[1]} s`, start: Number(m[1]) };
      const tail = part.match(/^(.*?)\s*@\s*(\d+(?:\.\d+)?)s?$/);
      if (tail) return { title: tail[1], start: Number(tail[2]) };
      return { title: part, start: null };
    });
}

/** @param {Chapter[]} chapters */
function renderChapters(chapters) {
  const items = chapters.map((ch) => {
    const li = h("li");
    if (ch.start !== null) {
      const btn = h("button", "chapter-btn", `${formatClock(ch.start)} ${ch.title}`);
      btn.type = "button";
      const start = ch.start;
      btn.addEventListener("click", () => {
        els.audioOut.currentTime = start;
        void els.audioOut.play().catch(() => undefined);
      });
      appendNodes(li, btn);
    } else {
      li.textContent = ch.title;
    }
    return li;
  });
  els.audioChapters.replaceChildren(...items);
}

/* ------------------------------------------------------------------ */
/* Speech                                                              */
/* ------------------------------------------------------------------ */

const speechSupported = typeof window.speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance === "function";
let speaking = false;

function stopSpeech() {
  if (speechSupported) window.speechSynthesis.cancel();
  speaking = false;
  els.speakBtn.textContent = "Read aloud in this browser";
}

/**
 * @param {string[]} texts
 */
function speakSequence(texts) {
  if (!speechSupported) return;
  window.speechSynthesis.cancel();
  const queue = texts.map((t) => t.trim()).filter(Boolean);
  speaking = true;
  els.speakBtn.textContent = "Stop reading";
  queue.forEach((text, i) => {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1;
    if (i === queue.length - 1) {
      u.addEventListener("end", () => stopSpeech());
    }
    window.speechSynthesis.speak(u);
  });
}

/**
 * Fetch (and cache) the storyboard for the current endpoint.
 * @param {string} endpoint
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ storyboard: Storyboard; result: FetchResult | null }>}
 */
async function getStoryboard(endpoint, signal) {
  const cached = state.storyboards.get(endpoint);
  if (cached) return { storyboard: cached, result: null };
  const result = await timedFetch(endpoint, { Accept: STORYBOARD_TYPE }, signal);
  if (!result.ok) throw new Error(`Storyboard request returned ${result.status}`);
  const raw = JSON.parse(await result.blob.text());
  const storyboard = normalizeStoryboard(raw);
  if (!storyboard) throw new Error("Storyboard response did not contain any scenes.");
  state.storyboards.set(endpoint, storyboard);
  return { storyboard, result };
}

async function onSpeakClick() {
  if (!speechSupported) return;
  if (speaking) {
    stopSpeech();
    return;
  }
  els.speakBtn.disabled = true;
  try {
    const { storyboard } = await getStoryboard(endpointFor());
    speakSequence([
      storyboard.title,
      ...storyboard.scenes.map((s) => s.narration || [s.headline, s.beat].filter(Boolean).join(". ")),
    ]);
  } catch (err) {
    els.speakNote.textContent = `Could not load narration text: ${errorText(err)}`;
  } finally {
    els.speakBtn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Movie reel: storyboard + VTT on canvas (lib/reel-player.js)         */
/* ------------------------------------------------------------------ */

/**
 * @param {unknown} v
 * @param {number} [max]
 * @returns {string}
 */
function safeText(v, max = 400) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** @type {ReelPlayer | null} */
let player = null;
let scrubbing = false;
/** @type {AudioContext | null} */
let audioCtx = null;
/** @type {{ endpoint: string; buffer: AudioBuffer } | null} */
let soundtrack = null;
let recordUrl = "";

/** Stop playback and any recording (used when leaving the tab or source). */
function reelStop() {
  if (!player) return;
  if (player.isRecording()) player.stopRecording();
  else player.pause();
}

/**
 * @param {Storyboard} sb
 * @param {Cue[]} cues
 */
function reelLoad(sb, cues) {
  player?.destroy();
  els.reelScrub.max = String(sb.totalDuration);
  els.reelScrub.step = "0.05";
  els.reelScrub.value = "0";
  els.reelCaption.textContent = "";

  const items = sb.scenes.map((scene, i) => {
    const li = h("li");
    const btn = h("button", "scene-btn");
    btn.type = "button";
    appendNodes(
      btn,
      h("span", "scene-time", formatClock(scene.start)),
      h("span", "scene-name", scene.headline || `Scene ${i + 1}`)
    );
    btn.addEventListener("click", () => player?.seek(scene.start + 0.01));
    appendNodes(li, btn);
    return li;
  });
  els.reelScenes.replaceChildren(...items);

  player = createReelPlayer(els.reelCanvas, sb, {
    cues,
    voiceover: speechSupported && els.reelVoice.checked,
    onScene: (idx) => {
      els.reelScenes.querySelectorAll("li").forEach((li, i) => li.classList.toggle("is-current", i === idx));
    },
    onTime: (t) => {
      if (!scrubbing) els.reelScrub.value = String(t);
      els.reelTime.textContent = `${formatClock(t)} / ${formatClock(sb.totalDuration)}`;
    },
    onCaption: (text) => {
      els.reelCaption.textContent = text;
    },
    onStateChange: (playing) => {
      els.reelPlay.textContent = playing ? "Pause" : "Play";
    },
  });
  els.reelPlay.textContent = "Play";
  if (els.reelSoundtrack.checked) void enableSoundtrack();
}

/**
 * @param {number} seq
 * @param {string} endpoint
 * @param {AbortSignal} signal
 */
async function loadReel(seq, endpoint, signal) {
  const [sbRes, vttRes] = await Promise.all([
    timedFetch(endpoint, { Accept: STORYBOARD_TYPE }, signal),
    timedFetch(endpoint, { Accept: "text/vtt" }, signal).catch((err) => {
      if (isAbort(err)) throw err;
      return null;
    }),
  ]);
  if (seq !== state.readerSeq) return;

  els.readerMeta.replaceChildren();
  renderMeta(els.readerMeta, sbRes, "Storyboard");
  if (vttRes) renderMeta(els.readerMeta, vttRes, "Captions");
  highlightElement(els.readerWire, exchangeText(vttRes ? [sbRes, vttRes] : [sbRes]), "wire");

  const sbType = baseType(sbRes.contentType);
  const sbText = await sbRes.blob.text();
  if (!sbRes.ok || !sbType.includes("json")) {
    showCode(sbText, sbType);
    setReaderNote(
      sbRes.ok
        ? `Requested ${STORYBOARD_TYPE}; the server returned ${sbType}. This deployment may not produce storyboards yet.`
        : ""
    );
    if (!sbRes.ok) showError(`HTTP ${sbRes.status}`, parseErrorMessage(sbText) || "Storyboard request failed.");
    setStatus("Movie reel unavailable", sbRes.ok ? "warn" : "error");
    return;
  }

  /** @type {unknown} */
  let raw = null;
  try {
    raw = JSON.parse(sbText);
  } catch {
    raw = null;
  }
  const sb = normalizeStoryboard(raw);
  if (!sb) {
    showCode(sbText, sbType);
    setReaderNote("The storyboard JSON had no usable scenes, so the raw response is shown.");
    setStatus("Movie reel unavailable", "warn");
    return;
  }
  state.storyboards.set(endpoint, sb);

  /** @type {Cue[]} */
  let cues = [];
  let cueSource = "scene narration (no text/vtt available)";
  if (vttRes && vttRes.ok && baseType(vttRes.contentType) === "text/vtt") {
    cues = parseVtt(await vttRes.blob.text());
    if (cues.length) cueSource = `text/vtt (${cues.length} cues)`;
  }
  if (!cues.length) cues = cuesFromStoryboard(sb);
  if (seq !== state.readerSeq) return;

  reelLoad(sb, cues);
  setReaderNote(
    `${sb.scenes.length} scenes, ${formatClock(sb.totalDuration)} total. Frames are drawn locally on <canvas> from the storyboard; captions from ${cueSource}.`
  );
  showView("reel");
  updateRecordUi();
  setStatus(`Movie reel: ${sb.scenes.length} scenes · ${formatBytes(sbRes.bytes)} storyboard`, "ok");
}

/* Soundtrack (server WAV through Web Audio) ------------------------- */

/** @returns {AudioContext | null} */
function ensureAudioCtx() {
  if (audioCtx) return audioCtx;
  if (typeof AudioContext !== "function") return null;
  audioCtx = new AudioContext();
  return audioCtx;
}

async function enableSoundtrack() {
  const endpoint = endpointFor();
  const ctx = ensureAudioCtx();
  if (!ctx) {
    els.reelRecordNote.textContent = "Web Audio is unavailable, so the WAV soundtrack cannot be mixed in.";
    els.reelSoundtrack.checked = false;
    return;
  }
  if (!soundtrack || soundtrack.endpoint !== endpoint) {
    els.reelSoundtrack.disabled = true;
    try {
      const res = await timedFetch(endpoint, { Accept: "audio/wav" });
      if (!res.ok || !baseType(res.contentType).startsWith("audio/")) {
        throw new Error(`audio/wav request returned ${res.status} ${baseType(res.contentType)}`);
      }
      soundtrack = { endpoint, buffer: await ctx.decodeAudioData(await res.blob.arrayBuffer()) };
    } catch (err) {
      els.reelRecordNote.textContent = `Soundtrack unavailable: ${errorText(err)}`;
      els.reelSoundtrack.checked = false;
      return;
    } finally {
      els.reelSoundtrack.disabled = false;
    }
  }
  if (soundtrack.endpoint === endpointFor() && els.reelSoundtrack.checked) {
    player?.setSoundtrack(soundtrack.buffer, ctx);
  }
}

/* Recording ---------------------------------------------------------- */

function updateRecordUi() {
  const support = supportsWebmRecording();
  if (!support.ok) {
    els.reelRecord.disabled = true;
    els.reelRecordNote.textContent = support.reason;
    return;
  }
  els.reelRecord.disabled = !player;
  if (!player || !player.isRecording()) {
    els.reelRecordNote.textContent =
      `Plays the reel from the start and records the canvas in real time as ${support.mimeType.split(";")[0]}. ` +
      "Nothing is uploaded. Keep this tab visible while recording; speechSynthesis voiceover is not captured, the WAV soundtrack is.";
  }
}

async function toggleRecording() {
  if (!player) return;
  if (player.isRecording()) {
    player.stopRecording();
    return;
  }
  const active = player;
  els.reelRecordOut.hidden = true;
  els.reelRecord.textContent = "Stop recording";
  els.reelRecordNote.textContent = "Recording… keep this tab visible until the reel finishes.";
  try {
    const blob = await active.recordWebm();
    if (recordUrl) URL.revokeObjectURL(recordUrl);
    recordUrl = URL.createObjectURL(blob);
    els.reelVideo.src = recordUrl;
    els.reelDownload.href = recordUrl;
    els.reelDownload.download = `${fileStem()}-reel.webm`;
    els.reelRecordOut.hidden = false;
    els.reelRecordNote.textContent = `Recorded ${formatBytes(blob.size)} of WebM in this browser. Nothing was uploaded.`;
  } catch (err) {
    els.reelRecordNote.textContent = errorText(err);
  } finally {
    els.reelRecord.textContent = "Record & Export .webm";
  }
}

/* ------------------------------------------------------------------ */
/* Mechanisms                                                          */
/* ------------------------------------------------------------------ */

/**
 * @type {Record<MechKey, { title: string; desc: string; tradeoff: string; button: string }>}
 */
const MECHS = {
  proactive: {
    title: "Proactive: Accept + Vary: Accept",
    desc:
      "The client lists the media types it can handle in Accept. The server picks one, returns it from the same URL, " +
      "and adds Vary: Accept so shared caches store one entry per format. This is what the reader tabs above do.",
    tradeoff: "One round trip and cacheable, but the client must list types up front and the server makes the choice.",
    button: "Send request",
  },
  reactive: {
    title: "Reactive: 300 Multiple Choices + Link",
    desc:
      "The server does not pick. GET ?mode=reactive returns 300 with a JSON list of representations (type, size, " +
      "estimated tokens, cacheability) and a Link header. The client chooses one and makes a second request.",
    tradeoff: "The client chooses with full information, such as an agent with a token budget, at the cost of an extra round trip.",
    button: "List representations",
  },
  hints: {
    title: "Preferences: Prefer, Save-Data, and Client Hints",
    desc:
      "The request carries preferences instead of a format: Prefer: return=minimal and Save-Data: on. The server reports " +
      "what it applied in Preference-Applied, advertises hints in Accept-CH, and echoes hints it received in " +
      "X-Client-Hints-Received. JavaScript cannot set Sec-CH-* headers; browsers add them after an Accept-CH opt-in.",
    tradeoff: "A small fixed vocabulary keeps cache keys bounded; a free-form header such as Accept-Prompt fragments caches and can expose personal data.",
    button: "Send with and without preferences",
  },
  deferred: {
    title: "Deferred: 202 Accepted + polling",
    desc:
      "Some formats take too long to render inside one request. Asking /api/async-transcode for video/mp4 returns " +
      "202 Accepted with Location and Retry-After; the client polls the job URL until it reports completed and links the results.",
    tradeoff: "Handles slow transforms without holding a connection open, but adds latency, server-side job state, and polling traffic.",
    button: "Start job",
  },
  client: {
    title: "Client-mediated: fetch once, transform in the browser",
    desc:
      "The client fetches one general representation (text/markdown) and derives other views locally: outline, summary, " +
      "reading time, link list. Preferences never leave the device.",
    tradeoff: "Works with any server and keeps preferences private, but transfers the whole document, costs client CPU, and the derived views are not cacheable by the server.",
    button: "Fetch Markdown and transform",
  },
};

/** @type {Record<string, HTMLInputElement | HTMLSelectElement>} */
let mechInputs = {};
/** @type {string} */
let clientMarkdown = "";

function revokeMechUrls() {
  for (const url of state.mechUrls) URL.revokeObjectURL(url);
  state.mechUrls = [];
}

/**
 * @param {string} id
 * @param {string} label
 * @param {Array<[string, string]>} options value/label pairs
 * @param {string} [value]
 */
function addSelect(id, label, options, value) {
  const wrap = h("label", "control-field");
  wrap.htmlFor = id;
  const select = h("select");
  select.id = id;
  for (const [v, text] of options) {
    const opt = h("option", "", text);
    opt.value = v;
    appendNodes(select, opt);
  }
  if (value) select.value = value;
  appendNodes(wrap, h("span", "control-label", label), select);
  appendNodes(els.mechControls, wrap);
  mechInputs[id] = select;
  return select;
}

/**
 * @param {string} id
 * @param {string} label
 * @param {boolean} checked
 */
function addCheckbox(id, label, checked) {
  const wrap = h("label", "toggle-row");
  wrap.htmlFor = id;
  const input = h("input");
  input.type = "checkbox";
  input.id = id;
  input.checked = checked;
  const span = h("span", "");
  appendNodes(span, h("code", "", label));
  appendNodes(wrap, input, span);
  appendNodes(els.mechControls, wrap);
  mechInputs[id] = input;
  return input;
}

/** @type {Array<[string, string]>} */
const ACCEPT_OPTIONS = FORMAT_ORDER.map((f) => [FORMATS[f].accept, `${FORMATS[f].accept} (${FORMATS[f].label})`]);

function buildMechControls() {
  els.mechControls.replaceChildren();
  mechInputs = {};
  if (state.mech === "proactive") {
    addSelect("mech-accept", "Accept", [
      ...ACCEPT_OPTIONS,
      ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Browser navigation Accept"],
      ["text/markdown, text/html;q=0.8", "text/markdown, text/html;q=0.8"],
    ], "text/markdown");
  } else if (state.mech === "hints") {
    addSelect("mech-accept", "Accept", [
      ["text/markdown", "text/markdown"],
      ["text/html", "text/html"],
      ["image/svg+xml", "image/svg+xml"],
      ["image/png", "image/png"],
      ["application/json", "application/json"],
    ], "text/markdown");
    addCheckbox("mech-prefer", "Prefer: return=minimal", true);
    addCheckbox("mech-savedata", "Save-Data: on", true);
    addCheckbox("mech-dark", "?theme=dark", false);
  } else if (state.mech === "client") {
    const select = addSelect("mech-transform", "Local transform", [
      ["outline", "Outline (headings)"],
      ["summary", "Summary (first paragraphs)"],
      ["stats", "Reading time and counts"],
      ["links", "Link list"],
    ], "outline");
    select.addEventListener("change", () => {
      if (clientMarkdown) renderClientTransform(clientMarkdown, 0, true);
    });
  } else if (state.mech === "deferred") {
    els.mechControls.appendChild(
      h("p", "field-hint", "Requests Accept: video/mp4 for the current page. The lab never renders MP4 synchronously.")
    );
  } else if (state.mech === "reactive") {
    els.mechControls.appendChild(
      h("p", "field-hint", "Sends Accept: application/json to ?mode=reactive, then lets you pick a representation from the 300 response.")
    );
  }
}

/** @param {string} id */
function inputValue(id) {
  const el = mechInputs[id];
  return el ? el.value : "";
}

/** @param {string} id */
function inputChecked(id) {
  const el = mechInputs[id];
  return el instanceof HTMLInputElement ? el.checked : false;
}

function selectMech() {
  const mech = MECHS[state.mech];
  document.querySelectorAll("[data-mech-tab]").forEach((tab) => {
    const selected = tab.getAttribute("data-mech-tab") === state.mech;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.setAttribute("tabindex", selected ? "0" : "-1");
    if (selected) els.mechPanel.setAttribute("aria-labelledby", tab.id);
  });
  els.mechTitle.textContent = mech.title;
  els.mechDesc.textContent = mech.desc;
  els.mechTradeoff.textContent = mech.tradeoff;
  els.mechRun.textContent = mech.button;
  els.mechRun.disabled = false;
  state.mechSeq += 1;
  clientMarkdown = "";
  revokeMechUrls();
  els.mechRequest.textContent = "Not sent yet.";
  els.mechResponse.textContent = "Not sent yet.";
  els.mechResult.replaceChildren();
  buildMechControls();
}

/**
 * @param {FetchResult[]} results
 */
function showMechWire(results) {
  highlightElement(els.mechRequest, results.map(requestText).join("\n\n"), "wire");
  highlightElement(els.mechResponse, results.map(responseText).join("\n\n"), "wire");
}

/**
 * Preview a response body (image, audio, or text) inside a container.
 * @param {HTMLElement} container
 * @param {FetchResult} result
 */
async function renderPreview(container, result) {
  const ct = baseType(result.contentType);
  if (ct.startsWith("image/")) {
    const url = URL.createObjectURL(result.blob);
    state.mechUrls.push(url);
    const img = h("img", "preview-img");
    img.src = url;
    img.alt = `Response body (${ct})`;
    appendNodes(container, img);
    return;
  }
  if (ct.startsWith("audio/")) {
    const url = URL.createObjectURL(result.blob);
    state.mechUrls.push(url);
    const audio = h("audio", "preview-audio");
    audio.controls = true;
    audio.src = url;
    appendNodes(container, audio);
    return;
  }
  let text = await result.blob.text();
  if (ct.includes("json")) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // Not JSON.
    }
  }
  const pre = h("pre", "code-view preview-code");
  pre.tabIndex = 0;
  const code = h("code");
  const clipped = text.length > 4000 ? `${text.slice(0, 4000)}\n… (${(text.length - 4000).toLocaleString()} more characters)` : text;
  highlightElement(code, clipped, langForType(ct));
  appendNodes(pre, code);
  appendNodes(container, pre);
}

/**
 * @param {string} label
 * @param {string} value
 * @returns {HTMLElement}
 */
function factRow(label, value) {
  const row = h("div", "fact-row");
  appendNodes(row, h("span", "fact-label", label), h("code", "fact-value", value || "(not sent)"));
  return row;
}

async function runMechanism() {
  const seq = ++state.mechSeq;
  revokeMechUrls();
  els.mechResult.replaceChildren();
  els.mechRun.disabled = true;
  try {
    switch (state.mech) {
      case "proactive":
        await runProactive(seq);
        break;
      case "reactive":
        await runReactive(seq);
        break;
      case "hints":
        await runHints(seq);
        break;
      case "deferred":
        await runDeferred(seq);
        break;
      case "client":
        await runClient(seq);
        break;
    }
  } catch (err) {
    if (seq === state.mechSeq) {
      els.mechResult.replaceChildren(h("p", "inline-error", `Request failed: ${errorText(err)}`));
    }
  } finally {
    if (seq === state.mechSeq) els.mechRun.disabled = false;
  }
}

/** @param {number} seq */
async function runProactive(seq) {
  const accept = inputValue("mech-accept") || "text/markdown";
  const result = await timedFetch(endpointFor(), { Accept: accept });
  if (seq !== state.mechSeq) return;
  showMechWire([result]);
  const vary = headerOf(result, "vary");
  appendNodes(
    els.mechResult,
    factRow("Content-Type", result.contentType),
    factRow("X-Negotiated-Format", headerOf(result, "x-negotiated-format")),
    factRow("Vary", vary),
    factRow("Size", formatBytes(result.bytes)),
    h(
      "p",
      "field-hint",
      vary.toLowerCase().includes("accept")
        ? "Vary includes Accept, so a shared cache keys this response on the Accept header and keeps one entry per format."
        : "Vary does not include Accept here, so a shared cache could serve this body to a client that asked for a different format."
    )
  );
  await renderPreview(els.mechResult, result);
}

/** @param {number} seq */
async function runReactive(seq) {
  const listUrl = withParams(endpointFor(), { mode: "reactive" });
  const first = await timedFetch(listUrl, { Accept: "application/json" });
  if (seq !== state.mechSeq) return;
  showMechWire([first]);

  const text = await first.blob.text();
  /** @type {unknown} */
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const reps =
    parsed && typeof parsed === "object" && Array.isArray(/** @type {Record<string, unknown>} */ (parsed).representations)
      ? /** @type {Array<Record<string, unknown>>} */ (/** @type {Record<string, unknown>} */ (parsed).representations)
      : [];

  appendNodes(
    els.mechResult,
    factRow("Status", `${first.status} ${first.statusText}`),
    factRow("Link", headerOf(first, "link") ? `${headerOf(first, "link").split(/,\s*</).length} alternates` : "")
  );

  if (!reps.length) {
    appendNodes(
      els.mechResult,
      h("p", "inline-error", first.status === 300 ? "The 300 response had no representations list." : `Expected 300 Multiple Choices, got ${first.status}.`)
    );
    await renderPreview(els.mechResult, first);
    return;
  }

  const wrap = h("div", "table-wrap");
  const table = h("table", "data-table");
  const thead = h("thead");
  const headRow = h("tr");
  for (const col of ["Format", "Content-Type", "Bytes", "Est. tokens", "Cacheable", "Description", ""]) {
    const th = h("th", "", col);
    th.scope = "col";
    appendNodes(headRow, th);
  }
  appendNodes(thead, headRow);
  const tbody = h("tbody");
  const stepOut = h("div", "mech-step");

  for (const rep of reps.slice(0, 20)) {
    const tr = h("tr");
    const contentType = safeText(rep.contentType, 120);
    const bytes = Number(rep.bytes);
    const tokens = rep.estTokens === null || rep.estTokens === undefined ? "—" : Number(rep.estTokens).toLocaleString();
    const cells = [
      safeText(rep.format, 40),
      contentType,
      Number.isFinite(bytes) ? formatBytes(bytes) : "—",
      tokens,
      rep.cacheable === true ? "yes" : rep.cacheable === false ? "no" : "—",
      safeText(rep.description, 200),
    ];
    for (const c of cells) appendNodes(tr, h("td", "", c));
    const td = h("td");
    const path = sameOriginPath(rep.url);
    if (path) {
      const btn = h("button", "mini-chip", "Request");
      btn.type = "button";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          /** @type {Record<string, string>} */
          const reqHeaders = contentType ? { Accept: contentType } : {};
          const second = await timedFetch(path, reqHeaders);
          if (seq !== state.mechSeq) return;
          showMechWire([first, second]);
          stepOut.replaceChildren(h("h4", "mech-step-title", `Second request: ${safeText(rep.format, 40)}`));
          renderMeta(stepOut, second);
          await renderPreview(stepOut, second);
        } catch (err) {
          stepOut.replaceChildren(h("p", "inline-error", errorText(err)));
        } finally {
          btn.disabled = false;
        }
      });
      appendNodes(td, btn);
    }
    appendNodes(tr, td);
    appendNodes(tbody, tr);
  }
  appendNodes(table, thead, tbody);
  appendNodes(wrap, table);
  appendNodes(els.mechResult, wrap, stepOut);
}

/** @param {number} seq */
async function runHints(seq) {
  const accept = inputValue("mech-accept") || "text/markdown";
  const dark = inputChecked("mech-dark");
  const url = dark ? withParams(endpointFor(), { theme: "dark" }) : endpointFor();
  /** @type {Record<string, string>} */
  const prefHeaders = { Accept: accept };
  if (inputChecked("mech-prefer")) prefHeaders.Prefer = "return=minimal";
  if (inputChecked("mech-savedata")) prefHeaders["Save-Data"] = "on";

  const [baseline, preferred] = await Promise.all([
    timedFetch(url, { Accept: accept }),
    timedFetch(url, prefHeaders),
  ]);
  if (seq !== state.mechSeq) return;
  showMechWire([baseline, preferred]);

  const delta = baseline.bytes ? Math.round((1 - preferred.bytes / baseline.bytes) * 100) : 0;
  appendNodes(
    els.mechResult,
    factRow("Without preferences", `${baseline.status} · ${formatBytes(baseline.bytes)}`),
    factRow("With preferences", `${preferred.status} · ${formatBytes(preferred.bytes)} (${delta >= 0 ? "-" : "+"}${Math.abs(delta)}%)`),
    factRow("Preference-Applied", headerOf(preferred, "preference-applied")),
    factRow("Accept-CH", headerOf(preferred, "accept-ch")),
    factRow("X-Client-Hints-Received", headerOf(preferred, "x-client-hints-received")),
    factRow("Vary", headerOf(preferred, "vary"))
  );
  await renderPreview(els.mechResult, preferred);
}

/** @param {number} seq */
async function runDeferred(seq) {
  const startUrl = `/api/async-transcode?${new URLSearchParams({ target: targetParam(), accept: "video/mp4" }).toString()}`;
  const first = await timedFetch(startUrl, { Accept: "video/mp4" });
  if (seq !== state.mechSeq) return;
  showMechWire([first]);

  const progressRow = h("div", "progress-row");
  const progress = h("progress", "job-progress");
  progress.max = 100;
  progress.value = 0;
  const progressLabel = h("span", "progress-label", "queued");
  appendNodes(progressRow, progress, progressLabel);
  const log = h("ol", "poll-log");
  appendNodes(
    els.mechResult,
    factRow("Status", `${first.status} ${first.statusText}`),
    factRow("Location", headerOf(first, "location")),
    factRow("Retry-After", headerOf(first, "retry-after")),
    progressRow,
    log
  );

  if (first.status !== 202 && first.status !== 200) {
    appendNodes(els.mechResult, h("p", "inline-error", `Expected 202 Accepted, got ${first.status}.`));
    await renderPreview(els.mechResult, first);
    return;
  }

  /** @param {FetchResult} res */
  const readManifest = async (res) => {
    try {
      const data = JSON.parse(await res.blob.text());
      return data && typeof data === "object" ? /** @type {Record<string, unknown>} */ (data) : null;
    } catch {
      return null;
    }
  };

  let manifest = await readManifest(first);
  let pollPath = sameOriginPath(headerOf(first, "location")) || sameOriginPath(manifest?.pollUrl);
  let retryAfter = Number(headerOf(first, "retry-after")) || 1;
  let last = first;

  for (let attempt = 1; attempt <= 40; attempt += 1) {
    const status = typeof manifest?.status === "string" ? manifest.status : "";
    const pct = Number(manifest?.progressPct);
    if (Number.isFinite(pct)) progress.value = clamp(pct, 0, 100);
    progressLabel.textContent = `${status || "unknown"}${Number.isFinite(pct) ? ` · ${Math.round(pct)}%` : ""}`;
    if (status === "completed" || !pollPath) break;

    await sleep(clamp(retryAfter, 0.5, 5) * 1000);
    if (seq !== state.mechSeq) return;
    last = await timedFetch(pollPath, { Accept: "application/json" });
    if (seq !== state.mechSeq) return;
    manifest = await readManifest(last);
    retryAfter = Number(headerOf(last, "retry-after")) || retryAfter;
    pollPath = sameOriginPath(headerOf(last, "location")) || sameOriginPath(manifest?.pollUrl) || pollPath;
    appendNodes(
      log,
      h(
        "li",
        "",
        `Poll ${attempt}: ${last.status} · ${typeof manifest?.status === "string" ? manifest.status : "?"} · ${Number(manifest?.progressPct) || 0}%${typeof manifest?.stage === "string" ? ` · ${safeText(manifest.stage, 80)}` : ""} · ${last.durationMs} ms`
      )
    );
    showMechWire([first, last]);
    if (!last.ok) break;
  }

  if (manifest?.status !== "completed") {
    appendNodes(els.mechResult, h("p", "inline-error", "The job did not report completed within 40 polls."));
    return;
  }
  progress.value = 100;

  const result = manifest.result && typeof manifest.result === "object" ? /** @type {Record<string, unknown>} */ (manifest.result) : {};
  const list = h("ul", "result-links");
  for (const [key, value] of Object.entries(result)) {
    if (key === "note") continue;
    const path = sameOriginPath(value);
    if (!path) continue;
    const li = h("li");
    const a = h("a", "", `${key}: ${path}`);
    a.href = path;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    appendNodes(li, a);
    appendNodes(list, li);
  }
  const note = safeText(result.note, 600);
  const openReel = h("button", "btn-outline", "Open the storyboard in the Movie Reel tab");
  openReel.type = "button";
  openReel.addEventListener("click", () => {
    selectFormat("reel");
    document.getElementById("reader")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  appendNodes(
    els.mechResult,
    h("h4", "mech-step-title", `Job ${safeText(manifest.jobId, 80)} completed`),
    note ? h("p", "field-hint", note) : null,
    list,
    openReel
  );
}

/**
 * @param {string} md
 * @returns {{ body: string; headings: Array<{ level: number; text: string }>; paragraphs: string[]; links: Array<{ text: string; href: string }>; words: number; codeBlocks: number }}
 */
function analyzeMarkdown(md) {
  const body = md.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const lines = body.split(/\r?\n/);
  /** @type {Array<{ level: number; text: string }>} */
  const headings = [];
  /** @type {string[]} */
  const paragraphs = [];
  let inFence = false;
  let codeBlocks = 0;
  /** @type {string[]} */
  let para = [];
  const flush = () => {
    if (para.length) paragraphs.push(para.join(" ").trim());
    para = [];
  };
  /** @type {string[]} */
  const prose = [];
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (!inFence) codeBlocks += 1;
      inFence = !inFence;
      flush();
      continue;
    }
    if (inFence) continue;
    const hm = line.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      flush();
      headings.push({ level: hm[1].length, text: hm[2].replace(/[*_`]/g, "").trim() });
      prose.push(hm[2]);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    prose.push(line);
    if (/^\s*([-*+]|\d+\.|>|\|)/.test(line)) {
      flush();
      continue;
    }
    para.push(line.trim());
  }
  flush();
  /** @type {Array<{ text: string; href: string }>} */
  const links = [];
  for (const m of body.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) {
    links.push({ text: m[1], href: m[2] });
  }
  const words = prose.join(" ").replace(/[#>*_`[\]()|-]/g, " ").split(/\s+/).filter(Boolean).length;
  return { body, headings, paragraphs, links, words, codeBlocks };
}

/**
 * @param {string} md
 * @param {number} fetchMs
 * @param {boolean} [cached]
 */
function renderClientTransform(md, fetchMs, cached = false) {
  const started = performance.now();
  const info = analyzeMarkdown(md);
  const mode = inputValue("mech-transform") || "outline";
  const out = h("div", "client-out");

  if (mode === "outline") {
    const ol = h("ul", "outline-list");
    for (const hd of info.headings.slice(0, 80)) {
      const li = h("li", `outline-l${Math.min(hd.level, 4)}`, hd.text);
      appendNodes(ol, li);
    }
    appendNodes(out, info.headings.length ? ol : h("p", "field-hint", "No headings found."));
  } else if (mode === "summary") {
    let count = 0;
    for (const p of info.paragraphs) {
      if (count > 90) break;
      const words = p.split(/\s+/);
      const take = words.slice(0, Math.max(0, 90 - count));
      count += take.length;
      appendNodes(out, h("p", "summary-para", take.join(" ") + (take.length < words.length ? " …" : "")));
    }
  } else if (mode === "stats") {
    const minutes = Math.max(1, Math.round(info.words / 230));
    appendNodes(
      out,
      factRow("Words", info.words.toLocaleString()),
      factRow("Reading time", `~${minutes} min at 230 words/min`),
      factRow("Headings", String(info.headings.length)),
      factRow("Paragraphs", String(info.paragraphs.length)),
      factRow("Code blocks", String(info.codeBlocks)),
      factRow("Links", String(info.links.length))
    );
  } else {
    const ul = h("ul", "result-links");
    for (const link of info.links.slice(0, 60)) {
      const li = h("li");
      const href = safeHref(link.href, window.location.href);
      if (href) {
        const a = h("a", "", link.text);
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        appendNodes(li, a);
      } else {
        li.textContent = link.text;
      }
      appendNodes(ul, li);
    }
    appendNodes(out, info.links.length ? ul : h("p", "field-hint", "No absolute links found."));
  }

  const ms = (performance.now() - started).toFixed(1);
  const summary = h(
    "p",
    "field-hint",
    cached
      ? `Re-transformed locally in ${ms} ms from the Markdown already fetched. 0 additional requests.`
      : `Fetched ${formatBytes(new TextEncoder().encode(md).byteLength)} of Markdown in ${fetchMs} ms, transformed locally in ${ms} ms. Change the transform to re-run it with 0 additional requests.`
  );
  els.mechResult.replaceChildren(summary, out);
}

/** @param {number} seq */
async function runClient(seq) {
  const result = await timedFetch(endpointFor(), { Accept: "text/markdown" });
  if (seq !== state.mechSeq) return;
  showMechWire([result]);
  if (!result.ok) {
    els.mechResult.replaceChildren(h("p", "inline-error", `Markdown request returned ${result.status}.`));
    return;
  }
  clientMarkdown = await result.blob.text();
  renderClientTransform(clientMarkdown, result.durationMs);
}

/* ------------------------------------------------------------------ */
/* Measurements                                                        */
/* ------------------------------------------------------------------ */

/**
 * @typedef {{ contentType: string; byteLength: number; gzipBytes: number; estTokens?: number; savedPct?: number }} SizeEntry
 * @typedef {{
 *   headings: number; paragraphs: number; blockquotes: number; codeBlocks: number;
 *   lists: number; tables: number; links: number; images: number;
 * }} ExtractionCounts
 * @typedef {{
 *   parser: string; source: ExtractionCounts; retained: ExtractionCounts; dropped: ExtractionCounts;
 *   totalSourceBlocks: number; totalRetainedBlocks: number; fidelityPct: number; notes: string[];
 * }} ExtractionAudit
 * @typedef {{
 *   mode: "builtin" | "remote";
 *   doc?: { title?: string; summary?: string };
 *   baseline?: { label: string; byteLength: number; gzipBytes: number; estTokens: number; semanticHtmlBytes?: number; truncated?: boolean };
 *   formats?: Record<string, SizeEntry>;
 *   mediaFormats?: Record<string, SizeEntry>;
 *   extractionAudit?: ExtractionAudit | null;
 * }} CompareResponse
 */

/**
 * @param {HTMLElement} tbody
 * @param {string[]} cells
 * @param {string} [className]
 */
function addRow(tbody, cells, className) {
  const tr = h("tr", className);
  cells.forEach((c, i) => {
    if (i === 0) {
      const th = h("th", "", c);
      th.scope = "row";
      appendNodes(tr, th);
    } else {
      appendNodes(tr, h("td", "", c));
    }
  });
  appendNodes(tbody, tr);
}

/** @type {Record<string, string>} */
const COMPARE_LABELS = {
  html: "HTML",
  markdown: "Markdown",
  jsonld: "JSON-LD",
  json: "JSON",
  png: "Poster (PNG)",
  svg: "Vector Card (SVG)",
  wav: "Audio (WAV)",
  vtt: "Captions (VTT)",
  storyboard: "Storyboard JSON",
};

async function loadCompare() {
  const seq = ++state.compareSeq;
  els.compareCaption.textContent = "Loading /api/compare…";
  els.compareBody.replaceChildren();
  els.mediaBody.replaceChildren();
  try {
    const res = await timedFetch(`/api/compare?${new URLSearchParams({ target: targetParam() }).toString()}`, {
      Accept: "application/json",
    });
    if (seq !== state.compareSeq) return;
    const text = await res.blob.text();
    if (!res.ok) {
      els.compareCaption.textContent = `/api/compare returned ${res.status}: ${parseErrorMessage(text) || "no details"}`;
      renderFidelity(null);
      return;
    }
    /** @type {CompareResponse} */
    const data = JSON.parse(text);
    renderCompare(data);
    renderFidelity(data.extractionAudit ?? null);
    if (data.doc?.title && !state.docTitle) {
      state.docTitle = data.doc.title;
      els.sourceTitle.textContent = data.doc.title;
    }
  } catch (err) {
    if (seq !== state.compareSeq) return;
    els.compareCaption.textContent = `/api/compare failed: ${errorText(err)}`;
  }
}

/** @param {CompareResponse} data */
function renderCompare(data) {
  const base = data.baseline;
  els.compareCaption.textContent = base
    ? `Baseline: ${base.label} (${base.byteLength.toLocaleString()} B, ${base.gzipBytes.toLocaleString()} B gzip${base.truncated ? ", truncated at 512 KiB" : ""}).`
    : "No baseline reported.";
  if (base && data.mode === "remote") {
    addRow(els.compareBody, [
      "Origin HTML (fetched)",
      "text/html",
      base.byteLength.toLocaleString(),
      base.gzipBytes.toLocaleString(),
      base.estTokens.toLocaleString(),
      "baseline",
    ], "is-baseline");
  }
  for (const [key, entry] of Object.entries(data.formats || {})) {
    const saved = typeof entry.savedPct === "number" ? entry.savedPct : null;
    const vs =
      key === "html" && data.mode === "builtin"
        ? "baseline"
        : saved === null
          ? "—"
          : saved >= 0
            ? `−${saved}%`
            : `+${Math.abs(saved)}%`;
    addRow(
      els.compareBody,
      [
        COMPARE_LABELS[key] || key,
        baseType(entry.contentType),
        entry.byteLength.toLocaleString(),
        entry.gzipBytes.toLocaleString(),
        typeof entry.estTokens === "number" ? entry.estTokens.toLocaleString() : "—",
        vs,
      ],
      key === "html" && data.mode === "builtin" ? "is-baseline" : undefined
    );
  }

  const media = data.mediaFormats ? Object.entries(data.mediaFormats) : [];
  if (!media.length) {
    const tr = h("tr");
    const td = h("td", "field-hint", "This deployment does not report media sizes yet.");
    td.colSpan = 5;
    appendNodes(tr, td);
    appendNodes(els.mediaBody, tr);
    return;
  }
  for (const [key, entry] of media) {
    const ratio = entry.byteLength ? `${((entry.gzipBytes / entry.byteLength) * 100).toFixed(0)}%` : "—";
    addRow(els.mediaBody, [
      COMPARE_LABELS[key] || key,
      baseType(entry.contentType),
      entry.byteLength.toLocaleString(),
      entry.gzipBytes.toLocaleString(),
      ratio,
    ]);
  }
}

/** @param {ExtractionAudit | null} audit */
function renderFidelity(audit) {
  els.fidelityGrid.replaceChildren();
  els.fidelityNotes.replaceChildren();
  if (!audit) {
    els.fidelitySummary.textContent =
      state.source.kind === "remote"
        ? "No extraction audit was returned for this page."
        : "Computed only for remote pages fetched through /negotiate. Load a URL above to see which headings, code blocks, lists, and tables survived conversion.";
    return;
  }
  els.fidelitySummary.textContent = `${audit.parser}: retained ${audit.totalRetainedBlocks} of ${audit.totalSourceBlocks} structured blocks (${audit.fidelityPct}%).`;
  /** @type {Array<[string, keyof ExtractionCounts]>} */
  const rows = [
    ["Headings", "headings"],
    ["Paragraphs", "paragraphs"],
    ["Code blocks", "codeBlocks"],
    ["Lists", "lists"],
    ["Tables", "tables"],
    ["Blockquotes", "blockquotes"],
    ["Links", "links"],
    ["Images", "images"],
  ];
  for (const [label, key] of rows) {
    const stat = h("div", "fidelity-stat");
    if ((audit.dropped?.[key] ?? 0) > 0 && key !== "images") stat.dataset.loss = "true";
    appendNodes(
      stat,
      h("span", "fidelity-stat-label", label),
      h("span", "fidelity-stat-val", `${audit.retained?.[key] ?? 0} / ${audit.source?.[key] ?? 0}`)
    );
    appendNodes(els.fidelityGrid, stat);
  }
  for (const note of (audit.notes || []).slice(0, 20)) {
    appendNodes(els.fidelityNotes, h("li", "", note));
  }
}

async function runStrict() {
  els.strictRun.disabled = true;
  els.strictOut.replaceChildren();
  try {
    const endpoint = endpointFor();
    const [lenient, strict] = await Promise.all([
      timedFetch(endpoint, { Accept: "video/mp4" }),
      timedFetch(withParams(endpoint, { strict: "1" }), { Accept: "video/mp4" }),
    ]);
    for (const [label, res] of /** @type {Array<[string, FetchResult]>} */ ([
      ["Default (fallback)", lenient],
      ["?strict=1", strict],
    ])) {
      const col = h("div", "edge-col");
      renderMeta(col, res, label);
      const pre = h("pre", "code-view");
      pre.tabIndex = 0;
      const code = h("code");
      highlightElement(code, `${requestText(res)}\n\n${responseText(res)}`, "wire");
      appendNodes(pre, code);
      appendNodes(col, pre);
      if (res.status === 406) await renderPreview(col, res);
      appendNodes(els.strictOut, col);
    }
  } catch (err) {
    els.strictOut.replaceChildren(h("p", "inline-error", errorText(err)));
  } finally {
    els.strictRun.disabled = false;
  }
}

/**
 * @typedef {{ varyHeader: string; requests: number; hits: number; misses: number; hitRatePct: number; uniqueCacheKeys: number }} ProbeMode
 */

async function runProbe() {
  els.probeRun.disabled = true;
  els.probeOut.replaceChildren();
  els.probeMeta.textContent = "Running 10 cache reads and writes…";
  try {
    const params = new URLSearchParams({
      mode: "both",
      target: state.source.kind === "builtin" ? state.source.target : DEFAULT_SLUG,
    });
    const prompt = els.probePrompt.value.trim();
    if (prompt) params.set("prompt", prompt);
    const res = await timedFetch(`/api/cache-probe?${params.toString()}`, { Accept: "application/json" });
    const data = JSON.parse(await res.blob.text());
    if (!res.ok) {
      els.probeMeta.textContent = `cache-probe returned ${res.status}: ${data?.error ?? "no details"}`;
      return;
    }
    /**
     * @param {string} title
     * @param {ProbeMode | undefined} stats
     * @param {"ok" | "warn"} tone
     */
    const box = (title, stats, tone) => {
      if (!stats) return null;
      const el = h("div", "probe-box");
      el.dataset.tone = tone;
      appendNodes(
        el,
        h("div", "probe-box-title", title),
        h("div", "probe-box-metrics", `${stats.hits} HIT / ${stats.misses} MISS (${stats.hitRatePct}% hit rate)`),
        h("div", "probe-box-sub", `${stats.uniqueCacheKeys} cache keys · Vary: ${stats.varyHeader} · ${stats.requests} requests`)
      );
      return el;
    };
    appendNodes(
      els.probeOut,
      box("Vary: Accept", data.coarse, "ok"),
      box("Vary: Accept, Accept-Prompt", data.prompt, "warn")
    );
    els.probeMeta.textContent = `${data.summary ?? ""} Backend: ${data.cacheBackend ?? "?"}${data.backendReason ? ` (${data.backendReason})` : ""}.`;
  } catch (err) {
    els.probeMeta.textContent = `cache-probe failed: ${errorText(err)}`;
  } finally {
    els.probeRun.disabled = false;
  }
}

function renderCurl() {
  const base = `${window.location.origin}${endpointFor()}`;
  const stem = fileStem();
  /** @type {Array<[string, string]>} */
  const rows = [
    ...FORMAT_ORDER.map((f) => {
      const spec = FORMATS[f];
      const binary = spec.kind === "image" || spec.kind === "audio";
      const out = binary ? ` -o ${stem}.${spec.ext}` : "";
      const flags = binary ? "-sS -D -" : "-i";
      return /** @type {[string, string]} */ ([
        `${spec.label} (${spec.accept})`,
        `curl ${flags} -H "Accept: ${spec.accept}" "${base}"${out}`,
      ]);
    }),
    ["Captions (text/vtt)", `curl -i -H "Accept: text/vtt" "${base}"`],
    ["Same, via ?format= alias", `curl -i "${withAbs(base, { format: "markdown" })}"`],
    ["Reactive: 300 Multiple Choices", `curl -i "${withAbs(base, { mode: "reactive" })}"`],
    ["Prefer + Save-Data", `curl -i -H "Accept: text/markdown" -H "Prefer: return=minimal" -H "Save-Data: on" "${base}"`],
    ["Strict 406", `curl -i -H "Accept: video/mp4" "${withAbs(base, { strict: "1" })}"`],
    [
      "Deferred: 202 Accepted",
      `curl -i "${window.location.origin}/api/async-transcode?${new URLSearchParams({ target: targetParam(), accept: "video/mp4" }).toString()}"`,
    ],
  ];
  const items = rows.map(([label, cmd]) => {
    const row = h("div", "curl-row");
    const head = h("div", "curl-row-head");
    const copy = h("button", "wire-btn", "Copy");
    copy.type = "button";
    copy.addEventListener("click", () => copyText(cmd, copy));
    appendNodes(head, h("span", "curl-label", label), copy);
    const pre = h("pre", "code-view curl-cmd");
    pre.tabIndex = 0;
    const code = h("code");
    highlightElement(code, cmd, "shell");
    appendNodes(pre, code);
    appendNodes(row, head, pre);
    return row;
  });
  els.curlList.replaceChildren(...items);
}

/**
 * @param {string} absUrl
 * @param {Record<string, string>} params
 */
function withAbs(absUrl, params) {
  const u = new URL(absUrl);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.href;
}

/* ------------------------------------------------------------------ */
/* Source selection and wiring                                         */
/* ------------------------------------------------------------------ */

function syncSourceUi() {
  els.endpointDisplay.textContent = endpointFor();
  els.builtinDocs.querySelectorAll("[data-builtin-slug]").forEach((btn) => {
    const active = state.source.kind === "builtin" && btn.getAttribute("data-builtin-slug") === state.source.target;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  if (state.source.kind === "remote") els.urlInput.value = state.source.target;
}

function syncLocation() {
  const params = new URLSearchParams(window.location.search);
  params.delete("doc");
  params.delete("url");
  if (state.source.kind === "remote") params.set("url", state.source.target);
  else if (state.source.target !== DEFAULT_SLUG) params.set("doc", state.source.target);
  if (state.format !== "article") params.set("format", state.format);
  else params.delete("format");
  const qs = params.toString();
  try {
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
  } catch {
    // Some sandboxed frames disallow history updates.
  }
}

/**
 * @param {Source} source
 */
function setSource(source) {
  state.source = source;
  state.docTitle = "";
  els.sourceTitle.textContent = "";
  syncSourceUi();
  syncLocation();
  renderCurl();
  state.mechSeq += 1;
  clientMarkdown = "";
  els.mechRequest.textContent = "Not sent yet.";
  els.mechResponse.textContent = "Not sent yet.";
  els.mechResult.replaceChildren();
  els.mechRun.disabled = false;
  els.strictOut.replaceChildren();
  void loadReader();
  void loadCompare();
}

/**
 * @param {string} raw
 * @returns {string | null} normalized https URL or null
 */
function validateRemoteUrl(raw) {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** @param {ReaderFormat} format */
function selectFormat(format) {
  state.format = format;
  updateFormatTabs();
  syncLocation();
  void loadReader();
}

/**
 * @param {Element[]} tabs
 * @param {(tab: Element) => void} onSelect
 */
function wireTablist(tabs, onSelect) {
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => onSelect(tab));
    tab.addEventListener("keydown", (event) => {
      if (!(event instanceof KeyboardEvent)) return;
      let next = -1;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = tabs.length - 1;
      if (next === -1) return;
      event.preventDefault();
      const target = tabs[next];
      if (target instanceof HTMLElement) {
        target.focus();
        target.click();
      }
    });
  });
}

/**
 * @param {string} value
 * @returns {value is ReaderFormat}
 */
function isReaderFormat(value) {
  return Object.prototype.hasOwnProperty.call(FORMATS, value);
}

/**
 * @param {string} value
 * @returns {value is MechKey}
 */
function isMechKey(value) {
  return Object.prototype.hasOwnProperty.call(MECHS, value);
}

function wireBuiltinButtons() {
  els.builtinDocs.querySelectorAll("[data-builtin-slug]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slug = btn.getAttribute("data-builtin-slug");
      if (slug) setSource({ kind: "builtin", target: slug });
    });
  });
}

async function loadBuiltinList() {
  try {
    const res = await fetch("/docs", { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const data = await res.json();
    /** @type {Array<{ slug?: unknown; title?: unknown }>} */
    const resources = Array.isArray(data?.resources) ? data.resources : [];
    const buttons = resources
      .filter((r) => r && typeof r.slug === "string" && /^[a-z0-9-]{1,80}$/.test(r.slug))
      .slice(0, 20)
      .map((r) => {
        const slug = String(r.slug);
        const btn = h("button", "chip", safeText(r.title, 80) || slug);
        btn.type = "button";
        btn.dataset.builtinSlug = slug;
        return btn;
      });
    if (!buttons.length) return;
    els.builtinDocs.replaceChildren(...buttons);
    wireBuiltinButtons();
    syncSourceUi();
  } catch {
    // Keep the static fallback buttons.
  }
}

function wireEvents() {
  wireBuiltinButtons();

  els.urlForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = validateRemoteUrl(els.urlInput.value);
    if (!url) {
      showError("INVALID_URL", "Enter a public https:// URL.");
      return;
    }
    setSource({ kind: "remote", target: url });
  });

  els.aifocusBtn.addEventListener("click", () => {
    els.urlInput.value = AIFOCUS_ESSAY_URL;
    setSource({ kind: "remote", target: AIFOCUS_ESSAY_URL });
  });

  wireTablist(Array.from(document.querySelectorAll("[data-format-tab]")), (tab) => {
    const fmt = tab.getAttribute("data-format-tab") || "";
    if (isReaderFormat(fmt) && fmt !== state.format) selectFormat(fmt);
  });

  wireTablist(Array.from(document.querySelectorAll("[data-mech-tab]")), (tab) => {
    const key = tab.getAttribute("data-mech-tab") || "";
    if (isMechKey(key) && key !== state.mech) {
      state.mech = key;
      selectMech();
    }
  });

  els.mechRun.addEventListener("click", () => void runMechanism());
  els.copyCodeBtn.addEventListener("click", () => copyText(els.codeOut.textContent || "", els.copyCodeBtn));

  if (speechSupported) {
    els.speakBtn.addEventListener("click", () => void onSpeakClick());
  } else {
    els.speakBtn.disabled = true;
    els.speakNote.textContent = "This browser does not expose speechSynthesis, so read-aloud is unavailable.";
    els.reelVoice.disabled = true;
  }

  els.reelPlay.addEventListener("click", () => {
    if (!player) return;
    if (player.isPlaying()) player.pause();
    else {
      void ensureAudioCtx()?.resume();
      player.play();
    }
  });
  els.reelScrub.addEventListener("pointerdown", () => {
    scrubbing = true;
  });
  els.reelScrub.addEventListener("pointerup", () => {
    scrubbing = false;
  });
  els.reelScrub.addEventListener("input", () => {
    player?.seek(Number(els.reelScrub.value));
  });
  els.reelVoice.addEventListener("change", () => {
    player?.setVoiceover(els.reelVoice.checked);
  });
  els.reelSoundtrack.addEventListener("change", () => {
    if (els.reelSoundtrack.checked) void enableSoundtrack();
    else player?.setSoundtrack(null, null);
  });
  els.reelRecord.addEventListener("click", () => void toggleRecording());

  els.strictRun.addEventListener("click", () => void runStrict());
  els.probeRun.addEventListener("click", () => void runProbe());

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && player && player.isPlaying() && !player.isRecording()) player.pause();
  });
}

function highlightStaticCodeBlocks() {
  document.querySelectorAll("pre.blueprint-code code").forEach((codeEl) => {
    if (codeEl instanceof HTMLElement) highlightElement(codeEl);
  });
}

function initFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const fmt = params.get("format") || "";
  if (isReaderFormat(fmt)) state.format = fmt;
  const remote = params.get("url");
  const doc = params.get("doc");
  if (remote) {
    const url = validateRemoteUrl(remote);
    if (url) state.source = { kind: "remote", target: url };
  } else if (doc && /^[a-z0-9-]{1,80}$/.test(doc)) {
    state.source = { kind: "builtin", target: doc };
  }
}

highlightStaticCodeBlocks();
initFromLocation();
wireEvents();
updateFormatTabs();
selectMech();
updateRecordUi();
void loadBuiltinList();
setSource(state.source);

