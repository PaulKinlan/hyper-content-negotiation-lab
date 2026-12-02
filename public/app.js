import { highlightElement } from "./lib/syntax-highlight.js";

/**
 * @typedef {"html" | "markdown" | "jsonld" | "json"} NegotiatedFormat
 * @typedef {"bytes" | "tokens" | "gzip"} MetricKind
 *
 * @typedef {{
 *   headings: number;
 *   paragraphs: number;
 *   blockquotes: number;
 *   codeBlocks: number;
 *   lists: number;
 *   tables: number;
 *   links: number;
 *   images: number;
 * }} ExtractionElementCounts
 *
 * @typedef {{
 *   parser: "htmlrewriter" | "structured-fallback";
 *   source: ExtractionElementCounts;
 *   retained: ExtractionElementCounts;
 *   dropped: ExtractionElementCounts;
 *   totalSourceBlocks: number;
 *   totalRetainedBlocks: number;
 *   fidelityPct: number;
 *   notes: string[];
 * }} ExtractionAudit
 *
 * @typedef {{
 *   coarseVaryHeader: string;
 *   coarseVariantCount: number;
 *   promptProvided: boolean;
 *   promptBytes: number;
 *   promptPolicy: "not-sent" | "ignored-to-prevent-vary-collapse";
 *   hypotheticalVaryHeader: string;
 *   verdict: string;
 * }} CacheKeyAnalysis
 *
 * @typedef {{
 *   format: NegotiatedFormat;
 *   contentType: string;
 *   byteLength: number;
 *   gzipBytes: number;
 *   estTokens: number;
 *   savedBytes: number;
 *   savedPct: number;
 *   gzipSavedPct: number;
 *   tokenSavedPct: number;
 *   semanticSavedPct: number;
 *   headers: Record<string, string>;
 *   body: string;
 * }} FormatMetric
 *
 * @typedef {{
 *   target: string;
 *   mode: "builtin" | "remote";
 *   canonicalUrl: string;
 *   endpointUrl: string;
 *   requestedAccept: string;
 *   strict: boolean;
 *   negotiation: {
 *     format: NegotiatedFormat;
 *     contentType: string;
 *     matchedRange: string;
 *     q: number;
 *     source: string;
 *     acceptable: boolean;
 *     wouldReturn406?: boolean;
 *   };
 *   cacheKeyAnalysis: CacheKeyAnalysis;
 *   extractionAudit: ExtractionAudit | null;
 *   doc: {
 *     slug: string;
 *     title: string;
 *     author: string;
 *     published: string;
 *     url: string;
 *     summary: string;
 *     tags: string[];
 *     headingCount: number;
 *     sectionCount: number;
 *     linkCount: number;
 *   };
 *   baseline: {
 *     label: string;
 *     byteLength: number;
 *     gzipBytes: number;
 *     estTokens: number;
 *     semanticHtmlBytes: number;
 *     semanticHtmlGzipBytes: number;
 *     semanticHtmlTokens: number;
 *     truncated: boolean;
 *   };
 *   formats: Record<NegotiatedFormat, FormatMetric>;
 *   curlExamples: Record<NegotiatedFormat, string>;
 * }} CompareResponse
 *
 * @typedef {{
 *   varyHeader: string;
 *   requests: number;
 *   hits: number;
 *   misses: number;
 *   hitRatePct: number;
 *   uniqueCacheKeys: number;
 * }} CacheProbeModeResult
 *
 * @typedef {{
 *   runId: string;
 *   target: string;
 *   mode: string;
 *   cacheBackend: "caches.default" | "in-memory-fallback";
 *   backendReason: string;
 *   requestCount: number;
 *   coarse?: CacheProbeModeResult;
 *   prompt?: CacheProbeModeResult;
 *   summary: string;
 * }} CacheProbeResponse
 *
 * @typedef {{
 *   requestPath: string;
 *   sentAccept: string;
 *   sentAcceptPrompt: string;
 *   status: number;
 *   statusText: string;
 *   format: string;
 *   source: string;
 *   acceptable: string;
 *   strict: string;
 *   matchedRange: string;
 *   vary: string;
 *   contentLocation: string;
 *   promptStatus: string;
 *   promptBytes: number;
 *   bytes: number;
 *   estTokens: number;
 *   headerEntries: Array<[string, string]>;
 *   body: string;
 * }} LiveWireResponse
 *
 * @typedef {{
 *   timestamp: string;
 *   path: string;
 *   accept: string;
 *   status: number;
 *   negotiatedFormat: string;
 *   vary: string;
 *   promptStatus: string;
 *   bytes: number;
 *   durationMs: number;
 * }} WireLogEntry
 */

/** @type {Record<NegotiatedFormat, string>} */
const FORMAT_ACCEPT_HEADERS = {
  markdown: "text/markdown",
  jsonld: "application/ld+json",
  json: "application/json",
  html: "text/html",
};

/** @type {Record<NegotiatedFormat, string>} */
const FORMAT_LABELS = {
  html: "HTML",
  markdown: "Markdown",
  jsonld: "JSON-LD",
  json: "JSON",
};

/** @type {Record<NegotiatedFormat, import("./lib/syntax-highlight.js").HighlightLanguage>} */
const FORMAT_HIGHLIGHT_LANG = {
  html: "html",
  markdown: "markdown",
  jsonld: "json",
  json: "json",
};

/** @type {readonly NegotiatedFormat[]} */
const FORMAT_ORDER = ["html", "markdown", "jsonld", "json"];

const SAMPLE_ACCEPT_PROMPT =
  "Prefer metric units, dark mode, and concise bullet summaries.";

/**
 * Detect ?embed=1 or cross-origin framing, collapse duplicate standalone chrome,
 * and report document height to the host page via rAF-throttled ResizeObserver.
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
    if (document.body) {
      observer.observe(document.body);
    }
  }
  window.addEventListener("load", scheduleEmit);
  window.addEventListener("resize", scheduleEmit);
  scheduleEmit();
}

initEmbedMode();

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

/** @type {{
 *   target: string;
 *   mode: "builtin" | "remote";
 *   activeFormat: NegotiatedFormat;
 *   activeMetric: MetricKind;
 *   acceptHeader: string;
 *   acceptPromptHeader: string;
 *   strict406: boolean;
 *   compareData: CompareResponse | null;
 *   liveWireResponse: LiveWireResponse | null;
 *   wireLog: WireLogEntry[];
 * }} */
const state = {
  target: "hyper-content-negotiation",
  mode: "builtin",
  activeFormat: "markdown",
  activeMetric: "bytes",
  acceptHeader: "text/markdown, text/html;q=0.8",
  acceptPromptHeader: "",
  strict406: false,
  compareData: null,
  liveWireResponse: null,
  wireLog: [],
};

const els = {
  liveStatus: requireEl("live-status", HTMLElement),
  remoteUrlForm: requireEl("remote-url-form", HTMLFormElement),
  remoteUrlInput: requireEl("remote-url-input", HTMLInputElement),
  acceptForm: requireEl("accept-form", HTMLFormElement),
  acceptInput: requireEl("accept-input", HTMLInputElement),
  acceptPromptInput: requireEl("accept-prompt-input", HTMLInputElement),
  strict406Toggle: requireEl("strict-406-toggle", HTMLInputElement),
  metaModeBadge: requireEl("meta-mode-badge", HTMLElement),
  metaTitle: requireEl("meta-title", HTMLElement),
  metaSummary: requireEl("meta-summary", HTMLElement),
  openCanonicalLink: requireEl("open-canonical-link", HTMLAnchorElement),
  openMarkdownLink: requireEl("open-markdown-link", HTMLAnchorElement),
  errorBanner: requireEl("error-banner", HTMLElement),
  errorCode: requireEl("error-code", HTMLElement),
  errorMessage: requireEl("error-message", HTMLElement),
  baselineCaption: requireEl("baseline-caption", HTMLElement),
  hypothesisVerdict: requireEl("hypothesis-verdict", HTMLElement),
  comparisonBars: requireEl("comparison-bars", HTMLElement),
  fidelityAuditCard: requireEl("fidelity-audit-card", HTMLElement),
  fidelityBadge: requireEl("fidelity-badge", HTMLElement),
  fidelitySummary: requireEl("fidelity-summary", HTMLElement),
  fidelityGrid: requireEl("fidelity-grid", HTMLElement),
  fidelityNotes: requireEl("fidelity-notes", HTMLElement),
  cachePolicyBadge: requireEl("cache-policy-badge", HTMLElement),
  cacheAnalysisText: requireEl("cache-analysis-text", HTMLElement),
  runCacheProbeBtn: requireEl("run-cache-probe-btn", HTMLButtonElement),
  cacheProbeResults: requireEl("cache-probe-results", HTMLElement),
  cacheProbeGrid: requireEl("cache-probe-grid", HTMLElement),
  cacheProbeMeta: requireEl("cache-probe-meta", HTMLElement),
  panelWire: requireEl("panel-wire", HTMLElement),
  wireFormatBadge: requireEl("wire-format-badge", HTMLElement),
  wireSizeSummary: requireEl("wire-size-summary", HTMLElement),
  wireRequestLine: requireEl("wire-request-line", HTMLElement),
  wireBodyCode: requireEl("wire-body-code", HTMLElement),
  wireStatusBadge: requireEl("wire-status-badge", HTMLElement),
  wireVarySummary: requireEl("wire-vary-summary", HTMLElement),
  wireMatchSummary: requireEl("wire-match-summary", HTMLElement),
  wireHeadersCode: requireEl("wire-headers-code", HTMLElement),
  curlCommandsPanel: requireEl("curl-commands-panel", HTMLElement),
  wireLogCount: requireEl("wire-log-count", HTMLElement),
  wireLogCode: requireEl("wire-log-code", HTMLElement),
  copyBodyBtn: requireEl("copy-body-btn", HTMLButtonElement),
  copyHeadersBtn: requireEl("copy-headers-btn", HTMLButtonElement),
  tryCompareBuiltin: requireEl("try-compare-builtin", HTMLButtonElement),
  tryLiveAifocus: requireEl("try-live-aifocus", HTMLButtonElement),
  tryCycleAccept: requireEl("try-cycle-accept", HTMLButtonElement),
  tryAcceptPrompt: requireEl("try-accept-prompt", HTMLButtonElement),
};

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
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(2)} KiB (${bytes.toLocaleString()} B)`;
}

/**
 * @param {string} target
 * @param {"builtin" | "remote"} mode
 * @param {boolean} [strict]
 * @returns {string}
 */
function getEndpointUrl(target, mode, strict = false) {
  const base =
    mode === "remote" || target.startsWith("http://") || target.startsWith("https://")
      ? `/negotiate?url=${encodeURIComponent(target)}`
      : `/docs/${encodeURIComponent(target)}`;
  if (!strict) return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}strict=1`;
}

/**
 * Appends child nodes using Node.prototype.appendChild to avoid declaration overlap
 * between DOM Element.append and Cloudflare HTMLRewriter Element.append under checkJs.
 * @param {HTMLElement} parent
 * @param {...Node} children
 */
function appendNodes(parent, ...children) {
  for (const child of children) {
    parent.appendChild(child);
  }
}

/**
 * @param {string} value
 * @returns {value is NegotiatedFormat}
 */
function isNegotiatedFormat(value) {
  return value === "html" || value === "markdown" || value === "jsonld" || value === "json";
}

function renderCacheKeyAnalysis() {
  const live = state.liveWireResponse;
  const serverAnalysis = state.compareData?.cacheKeyAnalysis ?? null;

  if (live && live.sentAcceptPrompt) {
    const promptBytes = live.promptBytes || new TextEncoder().encode(live.sentAcceptPrompt).byteLength;
    const statusLabel = live.promptStatus || "ignored-to-prevent-vary-collapse";
    els.cachePolicyBadge.textContent = `Accept-Prompt ignored (${promptBytes} B)`;
    els.cachePolicyBadge.dataset.tone = "warn";
    els.cacheAnalysisText.textContent =
      `Server header X-Accept-Prompt-Status: ${statusLabel} (${promptBytes} B sent, Vary: ${live.vary || "Accept"}). ` +
      `Excluding Accept-Prompt from Vary prevents 1-entry-per-prompt cache fragmentation. Run /api/cache-probe to measure HIT/MISS collapse directly.`;
    return;
  }

  if (serverAnalysis && serverAnalysis.promptProvided) {
    els.cachePolicyBadge.textContent = `Accept-Prompt ignored (${serverAnalysis.promptBytes} B)`;
    els.cachePolicyBadge.dataset.tone = "warn";
    els.cacheAnalysisText.textContent = serverAnalysis.verdict;
    return;
  }

  els.cachePolicyBadge.textContent = "Vary: Accept (4 bounded keys)";
  els.cachePolicyBadge.dataset.tone = "ok";
  els.cacheAnalysisText.textContent =
    serverAnalysis?.verdict ??
    "Coarse RFC 9110 Accept negotiation keeps shared CDN caches bounded to 4 canonical variants (html, markdown, jsonld, json).";
}

/**
 * @param {CacheProbeResponse} probe
 */
function renderCacheProbeResults(probe) {
  /** @type {HTMLElement[]} */
  const boxes = [];

  /**
   * @param {string} title
   * @param {CacheProbeModeResult} stats
   * @param {"ok" | "warn"} tone
   */
  const makeBox = (title, stats, tone) => {
    const box = document.createElement("div");
    box.className = "probe-box";
    box.dataset.tone = tone;

    const heading = document.createElement("div");
    heading.className = "probe-box-title";
    heading.textContent = title;

    const metrics = document.createElement("div");
    metrics.className = "probe-box-metrics";
    metrics.textContent = `${stats.hits} HIT / ${stats.misses} MISS (${stats.hitRatePct}% hit rate) · ${stats.uniqueCacheKeys} cache keys`;

    const sub = document.createElement("div");
    sub.className = "probe-box-sub";
    sub.textContent = `Vary: ${stats.varyHeader} across ${stats.requests} sequential requests`;

    appendNodes(box, heading, metrics, sub);
    return box;
  };

  if (probe.coarse) {
    boxes.push(makeBox("Coarse RFC 9110 Vary: Accept", probe.coarse, "ok"));
  }
  if (probe.prompt) {
    boxes.push(makeBox("Unbounded Vary: Accept, Accept-Prompt", probe.prompt, "warn"));
  }

  els.cacheProbeGrid.replaceChildren(...boxes);
  els.cacheProbeMeta.textContent = `${probe.summary} Backend: ${probe.cacheBackend} (${probe.backendReason})`;
  els.cacheProbeResults.hidden = false;
}

async function runCacheProbe() {
  const prevLabel = els.runCacheProbeBtn.textContent || "Run /api/cache-probe";
  els.runCacheProbeBtn.disabled = true;
  els.runCacheProbeBtn.textContent = "Probing cache...";

  try {
    const params = new URLSearchParams({
      mode: "both",
      target: state.mode === "builtin" ? state.target : "hyper-content-negotiation",
    });
    const promptVal = els.acceptPromptInput.value.trim() || state.acceptPromptHeader;
    if (promptVal) {
      params.set("prompt", promptVal);
    }
    const probePath = `/api/cache-probe?${params.toString()}`;
    const started = performance.now();
    const res = await fetch(probePath);
    const bodyText = await res.text();
    const durationMs = Math.round(performance.now() - started);

    /** @type {CacheProbeResponse & { error?: string; code?: string }} */
    const payload = JSON.parse(bodyText);

    addWireLogEntry({
      timestamp: new Date().toISOString().slice(11, 19),
      path: probePath,
      accept: "application/json",
      status: res.status,
      negotiatedFormat: `probe:${payload.cacheBackend || "error"}`,
      vary: "none",
      promptStatus: promptVal ? "probed" : "",
      bytes: new TextEncoder().encode(bodyText).byteLength,
      durationMs,
    });

    if (!res.ok) {
      showError(payload.code || `HTTP_${res.status}`, payload.error || "Cache probe failed.");
      return;
    }

    renderCacheProbeResults(payload);
    setStatus(
      `Cache probe: coarse ${payload.coarse?.hitRatePct ?? 0}% HIT vs prompt ${payload.prompt?.hitRatePct ?? 0}% HIT`,
      "ok"
    );
  } catch (err) {
    showError("CACHE_PROBE_ERROR", err instanceof Error ? err.message : String(err));
  } finally {
    els.runCacheProbeBtn.disabled = false;
    els.runCacheProbeBtn.textContent = prevLabel;
  }
}

/**
 * @param {ExtractionAudit | null} audit
 */
function renderFidelityAudit(audit) {
  if (!audit) {
    els.fidelityAuditCard.hidden = true;
    return;
  }

  els.fidelityAuditCard.hidden = false;
  const lossless = audit.fidelityPct >= 95 && audit.dropped.codeBlocks === 0 && audit.dropped.tables === 0;
  els.fidelityBadge.dataset.tone = lossless ? "ok" : "warn";
  els.fidelityBadge.textContent = `${audit.fidelityPct}% blocks retained (${audit.parser})`;
  els.fidelitySummary.textContent =
    `Retained ${audit.totalRetainedBlocks} of ${audit.totalSourceBlocks} structured blocks from remote HTML using ${audit.parser}.`;

  /** @type {Array<{ label: string; src: number; ret: number; drop: number }>} */
  const metrics = [
    { label: "Headings", src: audit.source.headings, ret: audit.retained.headings, drop: audit.dropped.headings },
    { label: "Paragraphs", src: audit.source.paragraphs, ret: audit.retained.paragraphs, drop: audit.dropped.paragraphs },
    { label: "Code <pre>", src: audit.source.codeBlocks, ret: audit.retained.codeBlocks, drop: audit.dropped.codeBlocks },
    { label: "Lists", src: audit.source.lists, ret: audit.retained.lists, drop: audit.dropped.lists },
    { label: "Tables", src: audit.source.tables, ret: audit.retained.tables, drop: audit.dropped.tables },
    { label: "Blockquotes", src: audit.source.blockquotes, ret: audit.retained.blockquotes, drop: audit.dropped.blockquotes },
    { label: "Links <a>", src: audit.source.links, ret: audit.retained.links, drop: audit.dropped.links },
    { label: "Images <img>", src: audit.source.images, ret: audit.retained.images, drop: audit.dropped.images },
  ];

  const cards = metrics.map((m) => {
    const stat = document.createElement("div");
    stat.className = "fidelity-stat";
    if (m.drop > 0 && m.label !== "Images <img>") {
      stat.dataset.loss = "true";
    }
    const label = document.createElement("span");
    label.className = "fidelity-stat-label";
    label.textContent = m.label;
    const val = document.createElement("span");
    val.className = "fidelity-stat-val";
    val.textContent = `${m.ret} / ${m.src}`;
    appendNodes(stat, label, val);
    return stat;
  });

  els.fidelityGrid.replaceChildren(...cards);

  const noteItems = audit.notes.map((note) => {
    const li = document.createElement("li");
    li.textContent = note;
    return li;
  });
  els.fidelityNotes.replaceChildren(...noteItems);
}

/**
 * @param {WireLogEntry} entry
 */
function addWireLogEntry(entry) {
  state.wireLog.unshift(entry);
  if (state.wireLog.length > 25) {
    state.wireLog.length = 25;
  }
  els.wireLogCount.textContent = `${state.wireLog.length} request${state.wireLog.length === 1 ? "" : "s"}`;
  const lines = state.wireLog.map((item) => {
    const promptNote = item.promptStatus ? ` | Accept-Prompt=${item.promptStatus}` : "";
    return `[${item.timestamp}] GET ${item.path} | Accept: ${item.accept} -> HTTP ${item.status} | format=${item.negotiatedFormat} | Vary=${item.vary}${promptNote} | ${item.bytes} B (${item.durationMs} ms)`;
  });
  highlightElement(els.wireLogCode, lines.join("\n"), "wire");
}

function updateBuiltinButtons() {
  document.querySelectorAll("[data-builtin-slug]").forEach((btn) => {
    const slug = btn.getAttribute("data-builtin-slug");
    const active = state.mode === "builtin" && state.target === slug;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function updateMetricButtons() {
  document.querySelectorAll("[data-metric]").forEach((btn) => {
    const metric = btn.getAttribute("data-metric");
    const active = state.activeMetric === metric;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

/**
 * @param {NegotiatedFormat} format
 */
function updateTabSelection(format) {
  state.activeFormat = format;
  const tabs = document.querySelectorAll("[data-format-tab]");
  let activeTabId = "tab-markdown";

  tabs.forEach((tab) => {
    const tabFormat = tab.getAttribute("data-format-tab");
    const isSelected = tabFormat === format;
    tab.setAttribute("aria-selected", isSelected ? "true" : "false");
    tab.setAttribute("tabindex", isSelected ? "0" : "-1");
    if (isSelected) activeTabId = tab.id;
  });

  els.panelWire.setAttribute("aria-labelledby", activeTabId);
}

/**
 * @param {CompareResponse} data
 */
function renderHypothesisVerdict(data) {
  const md = data.formats.markdown;
  const ld = data.formats.jsonld;
  const metric = state.activeMetric;
  const mdDelta = metric === "gzip" ? md.gzipSavedPct : metric === "tokens" ? md.tokenSavedPct : md.savedPct;
  const ldDelta = metric === "gzip" ? ld.gzipSavedPct : metric === "tokens" ? ld.tokenSavedPct : ld.savedPct;
  const metricLabel = metric === "gzip" ? "gzip bytes" : metric === "tokens" ? "est. tokens" : "UTF-8 bytes";
  const confirmed = md.savedPct >= 40 && ld.savedPct >= 30;
  els.hypothesisVerdict.dataset.tone = confirmed ? "ok" : "warn";

  /** @param {number} pct */
  const formatDelta = (pct) => (pct >= 0 ? `-${pct}%` : `+${Math.abs(pct)}%`);
  const semanticNote =
    `vs stripped semantic <article> HTML (${data.baseline.semanticHtmlBytes.toLocaleString()} B): Markdown is ${formatDelta(md.semanticSavedPct)}.`;

  els.hypothesisVerdict.textContent =
    `${confirmed ? "Measured reduction" : "Observed delta"} (${metricLabel}): Markdown ${formatDelta(mdDelta)}, JSON-LD ${formatDelta(ldDelta)} vs ${data.baseline.label}; ${semanticNote}`;
}

function renderComparisonBars() {
  const data = state.compareData;
  if (!data) return;

  renderHypothesisVerdict(data);

  const metric = state.activeMetric;
  const values = FORMAT_ORDER.map((fmt) => {
    const info = data.formats[fmt];
    if (metric === "tokens") return info.estTokens;
    if (metric === "gzip") return info.gzipBytes;
    return info.byteLength;
  });
  const baselineVal =
    metric === "tokens"
      ? data.baseline.estTokens
      : metric === "gzip"
        ? data.baseline.gzipBytes
        : data.baseline.byteLength;
  const maxVal = Math.max(baselineVal, ...values, 1);

  /** @type {HTMLElement[]} */
  const rows = [];

  if (data.mode === "remote") {
    const row = document.createElement("div");
    row.className = "bar-row";

    const label = document.createElement("div");
    label.className = "bar-label";
    const strong = document.createElement("strong");
    strong.textContent = "Origin HTML";
    const sub = document.createElement("code");
    sub.textContent = data.baseline.truncated ? "raw fetched (512 KiB cap)" : "raw fetched HTML";
    appendNodes(label, strong, sub);

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.setAttribute("data-format", "html");
    const rawPct = Math.round((baselineVal / maxVal) * 100);
    fill.style.width = `${Math.max(4, rawPct)}%`;
    appendNodes(track, fill);

    const stats = document.createElement("div");
    stats.className = "bar-stats";
    const valSpan = document.createElement("span");
    valSpan.textContent =
      metric === "tokens"
        ? `${data.baseline.estTokens.toLocaleString()} tok`
        : metric === "gzip"
          ? `${data.baseline.gzipBytes.toLocaleString()} B gz`
          : `${data.baseline.byteLength.toLocaleString()} B`;
    const badge = document.createElement("span");
    badge.className = "saved-badge is-baseline";
    badge.textContent = "baseline";
    appendNodes(stats, valSpan, badge);

    appendNodes(row, label, track, stats);
    rows.push(row);
  }

  for (const fmt of FORMAT_ORDER) {
    const info = data.formats[fmt];
    const currentVal =
      metric === "tokens" ? info.estTokens : metric === "gzip" ? info.gzipBytes : info.byteLength;
    const pctWidth = Math.max(3, Math.round((currentVal / maxVal) * 100));

    const row = document.createElement("div");
    row.className = "bar-row";
    if (fmt === state.activeFormat) {
      row.classList.add("is-selected");
    }

    const label = document.createElement("div");
    label.className = "bar-label";
    const strong = document.createElement("strong");
    strong.textContent = FORMAT_LABELS[fmt];
    const code = document.createElement("code");
    code.textContent = info.contentType.split(";")[0];
    appendNodes(label, strong, code);

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.setAttribute("data-format", fmt);
    fill.style.width = `${pctWidth}%`;
    appendNodes(track, fill);

    const stats = document.createElement("div");
    stats.className = "bar-stats";
    const numSpan = document.createElement("span");
    numSpan.textContent =
      metric === "tokens"
        ? `${info.estTokens.toLocaleString()} tok`
        : metric === "gzip"
          ? `${info.gzipBytes.toLocaleString()} B gz`
          : `${info.byteLength.toLocaleString()} B`;

    const badge = document.createElement("span");
    if (fmt === "html" && data.mode === "builtin") {
      badge.className = "saved-badge is-baseline";
      badge.textContent = "baseline";
    } else {
      const saved =
        metric === "tokens"
          ? info.tokenSavedPct
          : metric === "gzip"
            ? info.gzipSavedPct
            : info.savedPct;
      badge.className = "saved-badge";
      badge.textContent = saved >= 0 ? `-${saved}%` : `+${Math.abs(saved)}%`;
    }

    appendNodes(stats, numSpan, badge);
    appendNodes(row, label, track, stats);
    rows.push(row);
  }

  els.comparisonBars.replaceChildren(...rows);
}

/**
 * @param {string} statusLine
 * @param {Array<[string, string]>} headerPairs
 */
function renderHeadersHighlighted(statusLine, headerPairs) {
  const lines = [statusLine, ...headerPairs.map(([key, value]) => `${key}: ${value}`)];
  highlightElement(els.wireHeadersCode, lines.join("\n"), "wire");
}

/**
 * @param {Record<NegotiatedFormat, string>} curlExamples
 */
function renderCurlPanel(curlExamples) {
  /** @type {HTMLElement[]} */
  const rows = [];
  /** @type {readonly NegotiatedFormat[]} */
  const order = ["markdown", "jsonld", "json", "html"];
  for (const fmt of order) {
    const cmdText = curlExamples[fmt];
    const row = document.createElement("div");
    row.className = "curl-row";

    const head = document.createElement("div");
    head.className = "curl-row-head";
    const label = document.createElement("span");
    label.textContent = `${FORMAT_LABELS[fmt]} (${FORMAT_ACCEPT_HEADERS[fmt]})`;

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "wire-btn";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", async () => {
      await copyText(cmdText, copyBtn);
    });

    appendNodes(head, label, copyBtn);

    const pre = document.createElement("pre");
    pre.className = "curl-cmd";
    pre.tabIndex = 0;
    const code = document.createElement("code");
    highlightElement(code, cmdText, "shell");
    appendNodes(pre, code);

    appendNodes(row, head, pre);
    rows.push(row);
  }
  els.curlCommandsPanel.replaceChildren(...rows);
}

function renderActiveWirePanel() {
  const data = state.compareData;
  const live = state.liveWireResponse;
  if (!data) return;

  const fmt = state.activeFormat;
  const fmtInfo = data.formats[fmt];
  const showingStrict406 = Boolean(live && live.status === 406);
  const activeBody = showingStrict406
    ? live?.body ?? ""
    : live && live.format === fmt
      ? live.body
      : fmtInfo.body;
  const activeBytes = showingStrict406
    ? live?.bytes ?? 0
    : live && live.format === fmt
      ? live.bytes
      : fmtInfo.byteLength;
  const activeTokens = showingStrict406
    ? live?.estTokens ?? 0
    : live && live.format === fmt
      ? live.estTokens
      : fmtInfo.estTokens;

  els.wireFormatBadge.textContent = showingStrict406
    ? "406 application/json"
    : fmtInfo.contentType.split(";")[0];
  els.wireSizeSummary.textContent = `${formatBytes(activeBytes)} · ~${activeTokens.toLocaleString()} tokens`;
  highlightElement(
    els.wireBodyCode,
    activeBody,
    showingStrict406 ? "json" : FORMAT_HIGHLIGHT_LANG[fmt] || "plain"
  );

  if (live) {
    const promptClause = live.sentAcceptPrompt ? `  [Accept-Prompt: ${live.sentAcceptPrompt}]` : "";
    els.wireRequestLine.textContent = `GET ${live.requestPath}  [Accept: ${live.sentAccept}]${promptClause}`;
    els.wireStatusBadge.textContent = `HTTP ${live.status}`;
    els.wireVarySummary.textContent = `Vary: ${live.vary || "Accept"}`;
    const locationNote = live.contentLocation ? `, Content-Location=${live.contentLocation}` : "";
    const acceptableNote =
      live.status === 406
        ? ", strict=true -> HTTP 406 Not Acceptable"
        : live.acceptable === "false"
          ? ", acceptable=false -> HTML fallback"
          : "";
    els.wireMatchSummary.textContent = `Negotiated format: ${live.format} (source=${live.source}, matched=${live.matchedRange}${locationNote}${acceptableNote})`;
    renderHeadersHighlighted(
      `HTTP/1.1 ${live.status} ${live.statusText || (live.status === 406 ? "Not Acceptable" : "OK")}`,
      live.headerEntries
    );
  } else {
    els.wireRequestLine.textContent = `GET ${getEndpointUrl(state.target, state.mode, state.strict406)}`;
    els.wireStatusBadge.textContent = "HTTP 200";
    els.wireVarySummary.textContent = "Vary: Accept";
    els.wireMatchSummary.textContent = `Representation preview: ${fmtInfo.contentType}`;
    renderHeadersHighlighted("HTTP/1.1 200 OK", Object.entries(fmtInfo.headers));
  }

  renderCurlPanel(data.curlExamples);
  renderComparisonBars();
  renderFidelityAudit(data.extractionAudit);
  renderCacheKeyAnalysis();
}

/**
 * @param {string} acceptHeaderValue
 * @param {string} [acceptPromptValue]
 * @returns {Promise<LiveWireResponse | null>}
 */
async function fetchLiveWireRepresentation(acceptHeaderValue, acceptPromptValue = state.acceptPromptHeader) {
  const endpointPath = getEndpointUrl(state.target, state.mode, state.strict406);
  const started = performance.now();
  const trimmedPrompt = (acceptPromptValue || "").trim();

  setStatus(`Fetching ${endpointPath} with Accept: ${acceptHeaderValue}...`);
  /** @type {Record<string, string>} */
  const reqHeaders = {
    Accept: acceptHeaderValue,
  };
  if (trimmedPrompt) {
    reqHeaders["Accept-Prompt"] = trimmedPrompt;
  }

  const response = await fetch(endpointPath, {
    method: "GET",
    headers: reqHeaders,
  });

  const body = await response.text();
  const durationMs = Math.round(performance.now() - started);

  /** @type {Array<[string, string]>} */
  const headerEntries = [];
  response.headers.forEach((value, key) => {
    headerEntries.push([key, value]);
  });

  const negotiatedFormat = response.headers.get("X-Negotiated-Format") || (response.status === 406 ? "none" : "html");
  const vary = response.headers.get("Vary") || "";
  const contentLocation = response.headers.get("Content-Location") || "";
  const source = response.headers.get("X-Negotiation-Source") || "accept";
  const acceptable = response.headers.get("X-Negotiation-Acceptable") || "true";
  const strictHdr = response.headers.get("X-Negotiation-Strict") || String(state.strict406);
  const matchedRange = response.headers.get("X-Matched-Accept-Range") || acceptHeaderValue;
  const promptStatus = response.headers.get("X-Accept-Prompt-Status") || "";
  const promptBytes = Number(response.headers.get("X-Accept-Prompt-Bytes") || 0);
  const contentBytes = Number(response.headers.get("X-Content-Bytes") || new TextEncoder().encode(body).byteLength);
  const estTokens = Number(response.headers.get("X-Est-Tokens") || Math.max(1, Math.ceil(body.length / 4)));

  addWireLogEntry({
    timestamp: new Date().toISOString().slice(11, 19),
    path: endpointPath,
    accept: acceptHeaderValue,
    status: response.status,
    negotiatedFormat,
    vary: vary || "none",
    promptStatus,
    bytes: contentBytes,
    durationMs,
  });

  if (response.status === 406) {
    clearError();
    state.liveWireResponse = {
      requestPath: endpointPath,
      sentAccept: acceptHeaderValue,
      sentAcceptPrompt: trimmedPrompt,
      status: 406,
      statusText: response.statusText || "Not Acceptable",
      format: "none",
      source,
      acceptable: "false",
      strict: strictHdr,
      matchedRange,
      vary,
      contentLocation,
      promptStatus,
      promptBytes,
      bytes: contentBytes,
      estTokens,
      headerEntries,
      body,
    };
    renderActiveWirePanel();
    setStatus("HTTP 406 Not Acceptable (strict RFC 9110 mode)", "warn");
    return state.liveWireResponse;
  }

  if (!response.ok) {
    let errMsg = `HTTP ${response.status} from ${endpointPath}`;
    let errCode = `HTTP_${response.status}`;
    try {
      const parsed = JSON.parse(body);
      if (parsed.error) errMsg = String(parsed.error);
      if (parsed.code) errCode = String(parsed.code);
    } catch {
      // Keep status error message.
    }
    showError(errCode, errMsg);
    setStatus(`Blocked / Error (${errCode})`, "error");
    return null;
  }

  clearError();
  state.liveWireResponse = {
    requestPath: endpointPath,
    sentAccept: acceptHeaderValue,
    sentAcceptPrompt: trimmedPrompt,
    status: response.status,
    statusText: response.statusText,
    format: negotiatedFormat,
    source,
    acceptable,
    strict: strictHdr,
    matchedRange,
    vary,
    contentLocation,
    promptStatus,
    promptBytes,
    bytes: contentBytes,
    estTokens,
    headerEntries,
    body,
  };

  if (isNegotiatedFormat(negotiatedFormat)) {
    updateTabSelection(negotiatedFormat);
  }
  renderActiveWirePanel();
  setStatus(
    acceptable === "false"
      ? `Fallback ${negotiatedFormat.toUpperCase()} (unmatched Accept)`
      : `Negotiated ${negotiatedFormat.toUpperCase()} (${contentBytes.toLocaleString()} B)`,
    acceptable === "false" ? "warn" : "ok"
  );
  return state.liveWireResponse;
}

/**
 * @param {string} target
 * @param {"builtin" | "remote"} mode
 * @param {string} [preferredAccept]
 * @returns {Promise<boolean>}
 */
async function loadComparison(target, mode, preferredAccept) {
  state.target = target;
  state.mode = mode;
  updateBuiltinButtons();

  const acceptToUse = preferredAccept ?? state.acceptHeader;
  state.acceptHeader = acceptToUse;
  els.acceptInput.value = acceptToUse;

  setStatus(`Comparing representations for ${target}...`);
  clearError();

  try {
    const params = new URLSearchParams({
      target,
      accept: acceptToUse,
    });
    if (state.acceptPromptHeader) {
      params.set("acceptPrompt", state.acceptPromptHeader);
    }
    if (state.strict406) {
      params.set("strict", "1");
    }
    const compareUrl = `/api/compare?${params.toString()}`;
    const res = await fetch(compareUrl);
    const payload = await res.json();

    if (!res.ok) {
      addWireLogEntry({
        timestamp: new Date().toISOString().slice(11, 19),
        path: getEndpointUrl(target, mode, state.strict406),
        accept: acceptToUse,
        status: res.status,
        negotiatedFormat: payload.code || "error",
        vary: res.headers.get("Vary") || "Accept",
        promptStatus: "",
        bytes: 0,
        durationMs: 0,
      });
      showError(payload.code || `HTTP_${res.status}`, payload.error || "Comparison request failed.");
      setStatus(`Failed (${payload.code || res.status})`, "error");
      return false;
    }

    /** @type {CompareResponse} */
    const compareData = payload;
    state.compareData = compareData;
    els.metaModeBadge.textContent =
      compareData.mode === "remote" ? "Live Remote HTTPS Proxy (/negotiate)" : "Built-in Canonical Resource (/docs)";
    els.metaTitle.textContent = compareData.doc.title;
    els.metaSummary.textContent = compareData.doc.summary;

    const endpoint = getEndpointUrl(target, mode, false);
    const sep = endpoint.includes("?") ? "&" : "?";
    els.openCanonicalLink.href = endpoint;
    els.openMarkdownLink.href = `${endpoint}${sep}format=markdown`;
    els.baselineCaption.textContent =
      compareData.mode === "remote"
        ? `Baseline: raw fetched HTML (${compareData.baseline.byteLength.toLocaleString()} B raw, ${compareData.baseline.gzipBytes.toLocaleString()} B gzip${compareData.baseline.truncated ? ", truncated at 512 KiB" : ""}); stripped semantic <article>: ${compareData.baseline.semanticHtmlBytes.toLocaleString()} B.`
        : `Baseline: canonical HTML (${compareData.baseline.byteLength.toLocaleString()} B raw, ${compareData.baseline.gzipBytes.toLocaleString()} B gzip, no prose duplication); stripped semantic <article>: ${compareData.baseline.semanticHtmlBytes.toLocaleString()} B.`;

    const negotiatedFmt = compareData.negotiation?.format ?? "markdown";
    if (isNegotiatedFormat(negotiatedFmt)) {
      updateTabSelection(negotiatedFmt);
    }

    await fetchLiveWireRepresentation(acceptToUse, state.acceptPromptHeader);
    return true;
  } catch (err) {
    showError("NETWORK_ERROR", err instanceof Error ? err.message : String(err));
    setStatus("Network error", "error");
    return false;
  }
}

/**
 * @param {string} text
 * @param {HTMLButtonElement} buttonEl
 */
async function copyText(text, buttonEl) {
  try {
    await navigator.clipboard.writeText(text);
    const prev = buttonEl.textContent;
    buttonEl.textContent = "Copied";
    setTimeout(() => {
      buttonEl.textContent = prev;
    }, 1500);
  } catch {
    buttonEl.textContent = "Copy failed";
  }
}

function highlightStaticCodeBlocks() {
  document.querySelectorAll("pre.blueprint-code code").forEach((codeEl) => {
    if (codeEl instanceof HTMLElement) {
      highlightElement(codeEl);
    }
  });
}

function wireEvents() {
  document.querySelectorAll("[data-builtin-slug]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slug = btn.getAttribute("data-builtin-slug");
      if (slug) {
        loadComparison(slug, "builtin");
      }
    });
  });

  els.remoteUrlForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const rawUrl = els.remoteUrlInput.value.trim();
    if (!rawUrl) return;
    loadComparison(rawUrl, "remote");
  });

  document.querySelectorAll("[data-remote-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetUrl = btn.getAttribute("data-remote-url");
      if (!targetUrl) return;
      els.remoteUrlInput.value = targetUrl;
      loadComparison(targetUrl, "remote");
    });
  });

  els.acceptForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const headerVal = els.acceptInput.value.trim();
    if (!headerVal) return;
    state.acceptHeader = headerVal;
    state.acceptPromptHeader = els.acceptPromptInput.value.trim();
    state.strict406 = els.strict406Toggle.checked;
    fetchLiveWireRepresentation(headerVal, state.acceptPromptHeader);
  });

  els.strict406Toggle.addEventListener("change", () => {
    state.strict406 = els.strict406Toggle.checked;
    fetchLiveWireRepresentation(state.acceptHeader, state.acceptPromptHeader);
  });

  document.querySelectorAll("[data-accept-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.getAttribute("data-accept-preset");
      if (!preset) return;
      els.acceptInput.value = preset;
      state.acceptHeader = preset;
      state.acceptPromptHeader = els.acceptPromptInput.value.trim();
      state.strict406 = els.strict406Toggle.checked;
      fetchLiveWireRepresentation(preset, state.acceptPromptHeader);
    });
  });

  document.querySelectorAll("[data-metric]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const metric = btn.getAttribute("data-metric");
      if (metric !== "bytes" && metric !== "tokens" && metric !== "gzip") return;
      state.activeMetric = metric;
      updateMetricButtons();
      renderComparisonBars();
    });
  });

  const tabs = Array.from(document.querySelectorAll("[data-format-tab]")).filter(
    (el) => el instanceof HTMLElement
  );
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => {
      const fmt = tab.getAttribute("data-format-tab");
      if (!fmt || !isNegotiatedFormat(fmt)) return;
      const acceptVal = FORMAT_ACCEPT_HEADERS[fmt];
      els.acceptInput.value = acceptVal;
      state.acceptHeader = acceptVal;
      updateTabSelection(fmt);
      fetchLiveWireRepresentation(acceptVal, state.acceptPromptHeader);
    });

    tab.addEventListener("keydown", (event) => {
      if (!(event instanceof KeyboardEvent)) return;
      let nextIdx = -1;
      if (event.key === "ArrowRight") nextIdx = (index + 1) % tabs.length;
      if (event.key === "ArrowLeft") nextIdx = (index - 1 + tabs.length) % tabs.length;
      if (event.key === "Home") nextIdx = 0;
      if (event.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx !== -1) {
        event.preventDefault();
        tabs[nextIdx].focus();
        tabs[nextIdx].click();
      }
    });
  });

  els.copyBodyBtn.addEventListener("click", () => {
    copyText(els.wireBodyCode.textContent || "", els.copyBodyBtn);
  });

  els.copyHeadersBtn.addEventListener("click", () => {
    copyText(els.wireHeadersCode.textContent || "", els.copyHeadersBtn);
  });

  els.runCacheProbeBtn.addEventListener("click", () => {
    runCacheProbe();
  });

  els.tryCompareBuiltin.addEventListener("click", () => {
    state.activeMetric = "bytes";
    state.acceptPromptHeader = "";
    state.strict406 = false;
    els.acceptPromptInput.value = "";
    els.strict406Toggle.checked = false;
    updateMetricButtons();
    loadComparison("hyper-content-negotiation", "builtin", "text/markdown");
  });

  els.tryLiveAifocus.addEventListener("click", () => {
    const targetUrl = "https://aifoc.us/hyper-content-negotiation/";
    els.remoteUrlInput.value = targetUrl;
    loadComparison(targetUrl, "remote", "text/markdown");
  });

  const cycleOrder = ["text/markdown", "application/ld+json", "application/json", "text/html"];
  let cycleIndex = 0;
  els.tryCycleAccept.addEventListener("click", () => {
    cycleIndex = (cycleIndex + 1) % cycleOrder.length;
    const nextAccept = cycleOrder[cycleIndex];
    els.acceptInput.value = nextAccept;
    state.acceptHeader = nextAccept;
    fetchLiveWireRepresentation(nextAccept, state.acceptPromptHeader);
    const headersDetails = document.querySelectorAll(".wire-details")[1];
    if (headersDetails instanceof HTMLDetailsElement) {
      headersDetails.open = true;
    }
  });

  els.tryAcceptPrompt.addEventListener("click", async () => {
    els.acceptPromptInput.value = SAMPLE_ACCEPT_PROMPT;
    state.acceptPromptHeader = SAMPLE_ACCEPT_PROMPT;
    const nextAccept = "text/markdown, text/html;q=0.8";
    els.acceptInput.value = nextAccept;
    state.acceptHeader = nextAccept;
    await fetchLiveWireRepresentation(nextAccept, SAMPLE_ACCEPT_PROMPT);
    await runCacheProbe();
    const headersDetails = document.querySelectorAll(".wire-details")[1];
    if (headersDetails instanceof HTMLDetailsElement) {
      headersDetails.open = true;
    }
  });
}

highlightStaticCodeBlocks();
wireEvents();
loadComparison("hyper-content-negotiation", "builtin", "text/markdown, text/html;q=0.8");
