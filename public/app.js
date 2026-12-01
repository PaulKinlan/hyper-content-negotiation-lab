import { highlightElement } from "./lib/syntax-highlight.js";

const FORMAT_ACCEPT_HEADERS = {
  markdown: "text/markdown",
  jsonld: "application/ld+json",
  json: "application/json",
  html: "text/html",
};

const FORMAT_LABELS = {
  html: "HTML",
  markdown: "Markdown",
  jsonld: "JSON-LD",
  json: "JSON",
};

const FORMAT_HIGHLIGHT_LANG = {
  html: "html",
  markdown: "markdown",
  jsonld: "json",
  json: "json",
};

const FORMAT_ORDER = ["html", "markdown", "jsonld", "json"];
const SAMPLE_ACCEPT_PROMPT =
  "I prefer metric units, dark mode, and a concise kitten-themed summary.";

const state = {
  target: "hyper-content-negotiation",
  mode: "builtin",
  activeFormat: "markdown",
  activeMetric: "bytes",
  acceptHeader: "text/markdown, text/html;q=0.8",
  acceptPromptHeader: "",
  compareData: null,
  liveWireResponse: null,
  wireLog: [],
};

const els = {
  liveStatus: document.getElementById("live-status"),
  remoteUrlForm: document.getElementById("remote-url-form"),
  remoteUrlInput: document.getElementById("remote-url-input"),
  acceptForm: document.getElementById("accept-form"),
  acceptInput: document.getElementById("accept-input"),
  acceptPromptInput: document.getElementById("accept-prompt-input"),
  metaModeBadge: document.getElementById("meta-mode-badge"),
  metaTitle: document.getElementById("meta-title"),
  metaSummary: document.getElementById("meta-summary"),
  openCanonicalLink: document.getElementById("open-canonical-link"),
  openMarkdownLink: document.getElementById("open-markdown-link"),
  errorBanner: document.getElementById("error-banner"),
  errorCode: document.getElementById("error-code"),
  errorMessage: document.getElementById("error-message"),
  baselineCaption: document.getElementById("baseline-caption"),
  hypothesisVerdict: document.getElementById("hypothesis-verdict"),
  comparisonBars: document.getElementById("comparison-bars"),
  cachePolicyBadge: document.getElementById("cache-policy-badge"),
  cacheAnalysisText: document.getElementById("cache-analysis-text"),
  panelWire: document.getElementById("panel-wire"),
  wireFormatBadge: document.getElementById("wire-format-badge"),
  wireSizeSummary: document.getElementById("wire-size-summary"),
  wireRequestLine: document.getElementById("wire-request-line"),
  wireBodyCode: document.getElementById("wire-body-code"),
  wireStatusBadge: document.getElementById("wire-status-badge"),
  wireVarySummary: document.getElementById("wire-vary-summary"),
  wireMatchSummary: document.getElementById("wire-match-summary"),
  wireHeadersCode: document.getElementById("wire-headers-code"),
  curlCommandsPanel: document.getElementById("curl-commands-panel"),
  wireLogCount: document.getElementById("wire-log-count"),
  wireLogCode: document.getElementById("wire-log-code"),
  copyBodyBtn: document.getElementById("copy-body-btn"),
  copyHeadersBtn: document.getElementById("copy-headers-btn"),
  tryCompareBuiltin: document.getElementById("try-compare-builtin"),
  tryLiveAifocus: document.getElementById("try-live-aifocus"),
  tryCycleAccept: document.getElementById("try-cycle-accept"),
  tryAcceptPrompt: document.getElementById("try-accept-prompt"),
};

function setStatus(text, tone = "neutral") {
  els.liveStatus.textContent = text;
  els.liveStatus.dataset.tone = tone;
}

function showError(code, message) {
  els.errorCode.textContent = code;
  els.errorMessage.textContent = message;
  els.errorBanner.hidden = false;
}

function clearError() {
  els.errorBanner.hidden = true;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(2)} KiB (${bytes.toLocaleString()} B)`;
}

function getEndpointUrl(target, mode) {
  if (mode === "remote" || target.startsWith("http://") || target.startsWith("https://")) {
    return `/negotiate?url=${encodeURIComponent(target)}`;
  }
  return `/docs/${encodeURIComponent(target)}`;
}

function computeClientCacheImpact(promptValue) {
  const prompt = (promptValue || "").trim();
  if (!prompt) {
    return {
      promptProvided: false,
      badgeText: "Vary: Accept (4 bounded keys)",
      tone: "ok",
      text: "Coarse RFC 9110 Accept negotiation keeps shared CDN caches bounded to 4 canonical variants (html, markdown, jsonld, json) with zero per-user prompt surface.",
    };
  }
  const promptBytes = new TextEncoder().encode(prompt).byteLength;
  const freq = new Map();
  for (const ch of prompt) {
    freq.set(ch, (freq.get(ch) || 0) + 1);
  }
  let bitsPerChar = 0;
  for (const count of freq.values()) {
    const p = count / prompt.length;
    bitsPerChar -= p * Math.log2(p);
  }
  const entropyBits = Math.round(bitsPerChar * prompt.length * 10) / 10;
  return {
    promptProvided: true,
    badgeText: `Accept-Prompt ignored (${promptBytes} B / ~${entropyBits} bits)`,
    tone: "warn",
    text: `Falsify signal triggered: adding Accept-Prompt to Vary would collapse shared CDN caches to 1 unique entry per distinct prompt (~${entropyBits} bits of fingerprint entropy across ${promptBytes} B) and expose user preferences on the first request. The Worker rejects Accept-Prompt from cache keys and keeps Vary: Accept.`,
  };
}

function renderCacheKeyAnalysis() {
  const impact = computeClientCacheImpact(state.acceptPromptHeader);
  els.cachePolicyBadge.textContent = impact.badgeText;
  els.cachePolicyBadge.dataset.tone = impact.tone;
  els.cacheAnalysisText.textContent = impact.text;
}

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

function renderHypothesisVerdict(data) {
  const mdSaved = data.formats.markdown.savedPct;
  const mdTokSaved = data.formats.markdown.tokenSavedPct;
  const ldSaved = data.formats.jsonld.savedPct;
  const confirmed = mdSaved >= 50 && ldSaved >= 50;
  els.hypothesisVerdict.dataset.tone = confirmed ? "ok" : "warn";
  els.hypothesisVerdict.textContent = confirmed
    ? `Confirm signal met: Markdown cuts ${mdSaved}% bytes (${mdTokSaved}% est. tokens) and JSON-LD cuts ${ldSaved}% bytes vs HTML on one canonical URI with Vary: Accept.`
    : `Observed payload delta: Markdown ${mdSaved >= 0 ? `-${mdSaved}%` : `+${Math.abs(mdSaved)}%`} bytes, JSON-LD ${ldSaved >= 0 ? `-${ldSaved}%` : `+${Math.abs(ldSaved)}%`} bytes vs baseline HTML.`;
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
        ? data.baseline.gzipBytes ?? data.formats.html.gzipBytes
        : data.baseline.byteLength;
  const maxVal = Math.max(baselineVal, ...values, 1);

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
    label.append(strong, sub);

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.setAttribute("data-format", "html");
    const rawPct = Math.round((baselineVal / maxVal) * 100);
    fill.style.width = `${Math.max(4, rawPct)}%`;
    track.append(fill);

    const stats = document.createElement("div");
    stats.className = "bar-stats";
    const valSpan = document.createElement("span");
    valSpan.textContent =
      metric === "tokens"
        ? `${data.baseline.estTokens.toLocaleString()} tok`
        : metric === "gzip"
          ? "n/a"
          : `${data.baseline.byteLength.toLocaleString()} B`;
    const badge = document.createElement("span");
    badge.className = "saved-badge is-baseline";
    badge.textContent = "baseline";
    stats.append(valSpan, badge);

    row.append(label, track, stats);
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
    label.append(strong, code);

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.setAttribute("data-format", fmt);
    fill.style.width = `${pctWidth}%`;
    track.append(fill);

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
            ? data.formats.html.gzipBytes > 0
              ? Math.round(((data.formats.html.gzipBytes - info.gzipBytes) / data.formats.html.gzipBytes) * 1000) / 10
              : 0
            : info.savedPct;
      badge.className = "saved-badge";
      badge.textContent = saved >= 0 ? `-${saved}%` : `+${Math.abs(saved)}%`;
    }

    stats.append(numSpan, badge);
    row.append(label, track, stats);
    rows.push(row);
  }

  els.comparisonBars.replaceChildren(...rows);
}

function renderHeadersHighlighted(statusLine, headerPairs) {
  const lines = [statusLine, ...headerPairs.map(([key, value]) => `${key}: ${value}`)];
  highlightElement(els.wireHeadersCode, lines.join("\n"), "wire");
}

function renderCurlPanel(curlExamples) {
  const rows = [];
  for (const fmt of ["markdown", "jsonld", "json", "html"]) {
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

    head.append(label, copyBtn);

    const pre = document.createElement("pre");
    pre.className = "curl-cmd";
    pre.tabIndex = 0;
    const code = document.createElement("code");
    highlightElement(code, cmdText, "shell");
    pre.append(code);

    row.append(head, pre);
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
  const activeBody = live && live.format === fmt ? live.body : fmtInfo.body;
  const activeBytes = live && live.format === fmt ? live.bytes : fmtInfo.byteLength;
  const activeTokens = live && live.format === fmt ? live.estTokens : fmtInfo.estTokens;

  els.wireFormatBadge.textContent = fmtInfo.contentType.split(";")[0];
  els.wireSizeSummary.textContent = `${formatBytes(activeBytes)} · ~${activeTokens.toLocaleString()} tokens`;
  highlightElement(els.wireBodyCode, activeBody, FORMAT_HIGHLIGHT_LANG[fmt] || "plain");

  if (live) {
    const promptClause = live.sentAcceptPrompt ? `  [Accept-Prompt: ${live.sentAcceptPrompt}]` : "";
    els.wireRequestLine.textContent = `GET ${live.requestPath}  [Accept: ${live.sentAccept}]${promptClause}`;
    els.wireStatusBadge.textContent = `HTTP ${live.status}`;
    els.wireVarySummary.textContent = `Vary: ${live.vary || "Accept"}`;
    const acceptableNote = live.acceptable === "false" ? ", acceptable=false -> default fallback" : "";
    els.wireMatchSummary.textContent = `Negotiated format: ${live.negotiatedFormat} (source=${live.source}, matched=${live.matchedRange}${acceptableNote})`;
    renderHeadersHighlighted(`HTTP/1.1 ${live.status} ${live.statusText || "OK"}`, live.headerEntries);
  } else {
    els.wireRequestLine.textContent = `GET ${getEndpointUrl(state.target, state.mode)}`;
    els.wireStatusBadge.textContent = "HTTP 200";
    els.wireVarySummary.textContent = "Vary: Accept";
    els.wireMatchSummary.textContent = `Representation preview: ${fmtInfo.contentType}`;
    renderHeadersHighlighted("HTTP/1.1 200 OK", Object.entries(fmtInfo.headers));
  }

  renderCurlPanel(data.curlExamples);
  renderComparisonBars();
  renderCacheKeyAnalysis();
}

async function fetchLiveWireRepresentation(acceptHeaderValue, acceptPromptValue = state.acceptPromptHeader) {
  const endpointPath = getEndpointUrl(state.target, state.mode);
  const started = performance.now();
  const trimmedPrompt = (acceptPromptValue || "").trim();

  setStatus(`Fetching ${endpointPath} with Accept: ${acceptHeaderValue}...`);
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

  const headerEntries = [];
  response.headers.forEach((value, key) => {
    headerEntries.push([key, value]);
  });

  const negotiatedFormat = response.headers.get("X-Negotiated-Format") || "html";
  const vary = response.headers.get("Vary") || "";
  const source = response.headers.get("X-Negotiation-Source") || "accept";
  const acceptable = response.headers.get("X-Negotiation-Acceptable") || "true";
  const matchedRange = response.headers.get("X-Matched-Accept-Range") || acceptHeaderValue;
  const promptStatus = response.headers.get("X-Accept-Prompt-Status") || "";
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

  if (!response.ok) {
    let errMsg = `HTTP ${response.status} from ${endpointPath}`;
    let errCode = `HTTP_${response.status}`;
    try {
      const parsed = JSON.parse(body);
      if (parsed.error) errMsg = parsed.error;
      if (parsed.code) errCode = parsed.code;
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
    matchedRange,
    vary,
    promptStatus,
    bytes: contentBytes,
    estTokens,
    headerEntries,
    body,
  };

  if (FORMAT_ORDER.includes(negotiatedFormat)) {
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
    const compareUrl = `/api/compare?target=${encodeURIComponent(target)}&accept=${encodeURIComponent(acceptToUse)}`;
    const res = await fetch(compareUrl);
    const payload = await res.json();

    if (!res.ok) {
      addWireLogEntry({
        timestamp: new Date().toISOString().slice(11, 19),
        path: getEndpointUrl(target, mode),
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

    state.compareData = payload;
    els.metaModeBadge.textContent =
      payload.mode === "remote" ? "Live Remote HTTPS Proxy (/negotiate)" : "Built-in Canonical Resource (/docs)";
    els.metaTitle.textContent = payload.doc.title;
    els.metaSummary.textContent = payload.doc.summary;

    const endpoint = getEndpointUrl(target, mode);
    const sep = endpoint.includes("?") ? "&" : "?";
    els.openCanonicalLink.href = endpoint;
    els.openMarkdownLink.href = `${endpoint}${sep}format=markdown`;
    els.baselineCaption.textContent =
      payload.mode === "remote"
        ? `Comparing extracted formats against raw fetched HTML (${payload.baseline.byteLength.toLocaleString()} B${payload.baseline.truncated ? ", truncated at 512 KiB" : ""}).`
        : `Comparing UTF-8 bytes, gzip bytes, and estimated tokens (~chars/4) against canonical HTML (${payload.baseline.byteLength.toLocaleString()} B).`;

    const negotiatedFmt = payload.negotiation?.format ?? "markdown";
    updateTabSelection(negotiatedFmt);

    await fetchLiveWireRepresentation(acceptToUse, state.acceptPromptHeader);
    return true;
  } catch (err) {
    showError("NETWORK_ERROR", err instanceof Error ? err.message : String(err));
    setStatus("Network error", "error");
    return false;
  }
}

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
    highlightElement(codeEl);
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
    fetchLiveWireRepresentation(headerVal, state.acceptPromptHeader);
  });

  document.querySelectorAll("[data-accept-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.getAttribute("data-accept-preset");
      if (!preset) return;
      els.acceptInput.value = preset;
      state.acceptHeader = preset;
      state.acceptPromptHeader = els.acceptPromptInput.value.trim();
      fetchLiveWireRepresentation(preset, state.acceptPromptHeader);
    });
  });

  document.querySelectorAll("[data-metric]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const metric = btn.getAttribute("data-metric");
      if (!metric) return;
      state.activeMetric = metric;
      updateMetricButtons();
      renderComparisonBars();
    });
  });

  const tabs = Array.from(document.querySelectorAll("[data-format-tab]"));
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => {
      const fmt = tab.getAttribute("data-format-tab");
      if (!fmt) return;
      const acceptVal = FORMAT_ACCEPT_HEADERS[fmt];
      els.acceptInput.value = acceptVal;
      state.acceptHeader = acceptVal;
      updateTabSelection(fmt);
      fetchLiveWireRepresentation(acceptVal, state.acceptPromptHeader);
    });

    tab.addEventListener("keydown", (event) => {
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

  els.tryCompareBuiltin.addEventListener("click", () => {
    state.activeMetric = "bytes";
    state.acceptPromptHeader = "";
    els.acceptPromptInput.value = "";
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

  els.tryAcceptPrompt.addEventListener("click", () => {
    els.acceptPromptInput.value = SAMPLE_ACCEPT_PROMPT;
    state.acceptPromptHeader = SAMPLE_ACCEPT_PROMPT;
    const nextAccept = "text/markdown, text/html;q=0.8";
    els.acceptInput.value = nextAccept;
    state.acceptHeader = nextAccept;
    fetchLiveWireRepresentation(nextAccept, SAMPLE_ACCEPT_PROMPT);
    const headersDetails = document.querySelectorAll(".wire-details")[1];
    if (headersDetails instanceof HTMLDetailsElement) {
      headersDetails.open = true;
    }
  });
}

highlightStaticCodeBlocks();
wireEvents();
loadComparison("hyper-content-negotiation", "builtin", "text/markdown, text/html;q=0.8");
