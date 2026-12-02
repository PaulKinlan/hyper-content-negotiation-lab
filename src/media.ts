/**
 * Zero-dependency multi-modal renderers for the Hyper Content Negotiation Lab.
 *
 * Every function compiles a `StructuredDoc` (built-in `/docs/:slug` or a remote page extracted
 * by `/negotiate?url=...`) into a representation selected through RFC 9110 `Accept`:
 *
 * - `image/png`      binary PNG poster card (IHDR + zlib IDAT + CRC32 + IEND, 5x7 bitmap font)
 * - `image/svg+xml`  vector poster card
 * - `audio/wav`      RIFF/WAVE 16-bit mono 16 kHz PCM sonic briefing
 * - `text/vtt`       WebVTT caption track for the storyboard
 * - `application/vnd.aifocus.storyboard+json`  timed multi-scene storyboard
 *
 * No generative model is involved: output is deterministic for a given document and options.
 */
import {
  STORYBOARD_MEDIA_TYPE,
  UNIVERSAL_CONTENT_TYPES,
  estimateTokens,
  utf8ByteLength,
  type DocSection,
  type MediaFormat,
  type StructuredDoc,
} from "./negotiate.ts";

export type ColorScheme = "light" | "dark";

export interface MediaRenderOptions {
  canonicalUrl: string;
  colorScheme?: ColorScheme;
  saveData?: boolean;
}

export interface RenderedMedia {
  format: MediaFormat;
  contentType: string;
  body: Uint8Array<ArrayBuffer> | string;
  byteLength: number;
  estTokens: number | null;
  headers: Record<string, string>;
}

/* ------------------------------------------------------------------------------------------
 * Shared text helpers
 * ---------------------------------------------------------------------------------------- */

const ASCII_REPLACEMENTS: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201a": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u201e": '"',
  "\u2013": "-",
  "\u2014": "-",
  "\u2015": "-",
  "\u2026": "...",
  "\u00a0": " ",
  "\u00b7": "/",
  "\u2022": "*",
  "\u2192": "->",
  "\u2190": "<-",
  "\u00a7": "S",
  "\u00e9": "e",
  "\u00e8": "e",
  "\u00ea": "e",
  "\u00e1": "a",
  "\u00e0": "a",
  "\u00e4": "a",
  "\u00f6": "o",
  "\u00fc": "u",
  "\u00f1": "n",
  "\u00e7": "c",
};

/** Folds text into printable ASCII (0x20-0x7E) for the bitmap font and HTTP header values. */
export function toPrintableAscii(input: string): string {
  let out = "";
  for (const ch of input.normalize("NFC")) {
    const code = ch.codePointAt(0) ?? 63;
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (ch === "\n" || ch === "\t" || ch === "\r") {
      out += " ";
    } else if (ASCII_REPLACEMENTS[ch] !== undefined) {
      out += ASCII_REPLACEMENTS[ch];
    } else {
      const stripped = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const sc = stripped.codePointAt(0) ?? 63;
      out += sc >= 0x20 && sc <= 0x7e ? stripped : "?";
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Greedy word wrap by character count; truncates with "..." beyond maxLines. */
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let truncated = false;

  for (let i = 0; i < words.length; i += 1) {
    let word = words[i];
    if (word.length > maxChars) {
      word = `${word.slice(0, Math.max(1, maxChars - 3))}...`;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = word;
    if (lines.length === maxLines) {
      truncated = true;
      break;
    }
  }
  if (!truncated && current) {
    if (lines.length < maxLines) {
      lines.push(current);
    } else {
      truncated = true;
    }
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    truncated = true;
  }
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1];
    const room = maxChars - 3;
    lines[lines.length - 1] = `${last.length > room ? last.slice(0, room).trimEnd() : last}...`;
  }
  return lines;
}

function sectionPlainText(section: DocSection): string {
  if (section.blocks && section.blocks.length > 0) {
    const parts: string[] = [];
    for (const block of section.blocks) {
      if (block.type === "paragraph" || block.type === "blockquote") parts.push(block.text);
      else if (block.type === "list") parts.push(block.items.join(". "));
    }
    if (parts.length > 0) return parts.join(" ");
  }
  return section.paragraphs.join(" ");
}

function sentences(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  // Split only where terminal punctuation is followed by whitespace and an uppercase/quote/digit
  // start, so "http.dev", "e.g. foo", and "v1.2" stay inside one sentence.
  return clean
    .split(/(?<=[.!?]["'\u201d\u2019)]?)\s+(?=["'\u201c\u2018(\[]?[A-Z0-9])/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

/** Drops a trailing site-name suffix such as "Title | Site Name" for display. */
export function displayTitle(title: string): string {
  const stripped = title.replace(/\s+[|\u2013\u2014\u00b7-]\s+[^|\u2013\u2014\u00b7]{2,40}$/, "").trim();
  return stripped.length >= 8 ? stripped : title;
}

const METADATA_PARAGRAPH = /^(published|posted|updated|written|by\s|reading time|share|tags?:|filed under)/i;

function clip(text: string, maxChars: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > maxChars ? `${t.slice(0, maxChars - 1).trimEnd()}\u2026` : t;
}

function hostOf(href: string): string {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href.slice(0, 32);
  }
}

function displayUrl(href: string): string {
  try {
    const u = new URL(href);
    return `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return href;
  }
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function shortDate(published: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(published) ? published.slice(0, 10) : published;
}

export interface Takeaway {
  headline: string;
  detail: string;
  bullets: string[];
}

function sectionParagraphTexts(section: DocSection): string[] {
  if (section.blocks && section.blocks.length > 0) {
    return section.blocks
      .filter((b): b is { type: "paragraph"; text: string } | { type: "blockquote"; text: string } => b.type === "paragraph" || b.type === "blockquote")
      .map((b) => b.text);
  }
  return section.paragraphs;
}

/**
 * Numbered takeaways for posters, storyboards, and audio chapters. Uses section headings when
 * the page has at least three; otherwise derives takeaways from the first sentence of each
 * substantial paragraph (pages without subheadings, such as short essays).
 */
export function deriveTakeaways(doc: StructuredDoc, max: number): Takeaway[] {
  if (doc.sections.length >= 3) {
    return doc.sections.slice(0, max).map((section) => {
      const ss = sentences(sectionPlainText(section));
      const listBlock = section.blocks?.find((b) => b.type === "list");
      const bullets =
        listBlock && listBlock.type === "list"
          ? listBlock.items.slice(0, 3).map((item) => clip(item, 80))
          : ss.slice(1, 4).map((x) => clip(x, 80));
      return { headline: clip(section.heading, 100), detail: ss.slice(0, 2).join(" ") || section.heading, bullets };
    });
  }
  const out: Takeaway[] = [];
  const summaryStart = doc.summary.slice(0, 60);
  for (const section of doc.sections) {
    const generic = /^(overview|introduction|main|content|article)$/i.test(section.heading.trim());
    if (!generic && out.length < max) {
      const ss = sentences(sectionPlainText(section));
      out.push({ headline: clip(section.heading, 100), detail: ss.slice(0, 2).join(" ") || section.heading, bullets: ss.slice(1, 3).map((x) => clip(x, 80)) });
    }
    for (const para of sectionParagraphTexts(section)) {
      if (out.length >= max) break;
      if (METADATA_PARAGRAPH.test(para.trim()) || /reading time/i.test(para)) continue;
      const ss = sentences(para);
      const first = ss[0] ?? "";
      if (first.split(/\s+/).length < 6 || /:$/.test(first)) continue;
      if (summaryStart && para.startsWith(summaryStart)) continue;
      out.push({ headline: clip(first, 110), detail: ss.slice(0, 2).join(" "), bullets: ss.slice(1, 3).map((x) => clip(x, 80)) });
    }
  }
  return out.slice(0, max);
}

/* ------------------------------------------------------------------------------------------
 * Themes
 * ---------------------------------------------------------------------------------------- */

export interface MediaTheme {
  scheme: ColorScheme;
  background: string;
  surface: string;
  ink: string;
  accent: string;
  muted: string;
  hairline: string;
  band: string;
  bandInk: string;
}

const LIGHT_THEME: MediaTheme = {
  scheme: "light",
  background: "#f6f3ec",
  surface: "#ffffff",
  ink: "#161614",
  accent: "#1d4ed8",
  muted: "#57534e",
  hairline: "#e4dfd3",
  band: "#1f2a44",
  bandInk: "#f6f3ec",
};

const DARK_THEME: MediaTheme = {
  scheme: "dark",
  background: "#1c1a17",
  surface: "#25221e",
  ink: "#e8e4dc",
  accent: "#60a5fa",
  muted: "#b3aca0",
  hairline: "#3d3832",
  band: "#0f1729",
  bandInk: "#e8e4dc",
};

export const SCENE_ACCENTS: readonly string[] = ["#c2410c", "#1d4ed8", "#047857", "#7c3aed", "#b45309", "#0e7490"];

export function themeFor(scheme: ColorScheme | undefined): MediaTheme {
  return scheme === "dark" ? DARK_THEME : LIGHT_THEME;
}

/* ------------------------------------------------------------------------------------------
 * Storyboard + WebVTT
 * ---------------------------------------------------------------------------------------- */

export type SceneTheme = "title" | "summary" | "section" | "links" | "outro";

export interface StoryboardScene {
  index: number;
  start: number;
  end: number;
  duration: number;
  headline: string;
  beat: string;
  narration: string;
  theme: SceneTheme;
  accent: string;
  bullets: string[];
}

export interface Storyboard {
  version: 1;
  mediaType: string;
  title: string;
  author: string;
  published: string;
  source: string;
  url: string;
  totalDuration: number;
  theme: Pick<MediaTheme, "scheme" | "background" | "surface" | "ink" | "accent" | "muted">;
  scenes: StoryboardScene[];
  generatedBy: string;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sceneDuration(narration: string, min = 3, max = 9): number {
  const words = narration.split(/\s+/).filter(Boolean).length;
  return round1(Math.min(max, Math.max(min, words / 2.6 + 1.2)));
}

export function buildStoryboard(doc: StructuredDoc, opts: MediaRenderOptions): Storyboard {
  const theme = themeFor(opts.colorScheme);
  const maxSections = opts.saveData ? 3 : 6;
  const drafts: Array<Omit<StoryboardScene, "index" | "start" | "end" | "duration" | "accent">> = [];

  const byline = [doc.author, shortDate(doc.published)].filter(Boolean).join(" \u00b7 ");
  drafts.push({
    theme: "title",
    headline: clip(displayTitle(doc.title), 120),
    beat: byline || hostOf(doc.url),
    narration: clip(`${displayTitle(doc.title)}.${doc.author ? ` By ${doc.author}.` : ""}`, 220),
    bullets: [displayUrl(doc.url)],
  });

  if (doc.summary) {
    const summarySentences = sentences(doc.summary);
    drafts.push({
      theme: "summary",
      headline: "The short version",
      beat: clip(summarySentences[0] ?? doc.summary, 160),
      narration: clip(summarySentences.slice(0, 2).join(" ") || doc.summary, 320),
      bullets: summarySentences.slice(1, 3).map((s) => clip(s, 90)),
    });
  }

  for (const item of deriveTakeaways(doc, maxSections)) {
    const ss = sentences(item.detail);
    drafts.push({
      theme: "section",
      headline: item.headline,
      beat: clip(ss[0] ?? item.headline, 160),
      narration: clip(item.detail || item.headline, 320),
      bullets: item.bullets,
    });
  }

  if (doc.links.length > 0) {
    const top = doc.links.slice(0, 3);
    drafts.push({
      theme: "links",
      headline: "Further reading",
      beat: `${doc.links.length} linked reference${doc.links.length === 1 ? "" : "s"}`,
      narration: clip(`Further reading: ${top.map((l) => l.label).join("; ")}.`, 260),
      bullets: top.map((l) => clip(`${l.label} (${hostOf(l.href)})`, 80)),
    });
  }

  drafts.push({
    theme: "outro",
    headline: "One URL, many representations",
    beat: `Negotiated with Accept: ${STORYBOARD_MEDIA_TYPE}`,
    narration: "This reel was compiled at the edge from the same canonical URL that serves the article, poster, audio, and Markdown.",
    bullets: [displayUrl(opts.canonicalUrl)],
  });

  let cursor = 0;
  const scenes: StoryboardScene[] = drafts.map((draft, i) => {
    const duration = sceneDuration(draft.narration, 3, opts.saveData ? 6 : 9);
    const start = round1(cursor);
    cursor += duration;
    return {
      index: i + 1,
      start,
      end: round1(cursor),
      duration,
      headline: draft.headline,
      beat: draft.beat,
      narration: draft.narration,
      theme: draft.theme,
      accent: SCENE_ACCENTS[i % SCENE_ACCENTS.length],
      bullets: draft.bullets,
    };
  });

  return {
    version: 1,
    mediaType: STORYBOARD_MEDIA_TYPE,
    title: doc.title,
    author: doc.author,
    published: doc.published,
    source: doc.sourceFormat === "remote" ? "remote" : "builtin",
    url: doc.url,
    totalDuration: round1(cursor),
    theme: {
      scheme: theme.scheme,
      background: theme.background,
      surface: theme.surface,
      ink: theme.ink,
      accent: theme.accent,
      muted: theme.muted,
    },
    scenes,
    generatedBy: "hyper-content-negotiation-lab deterministic storyboard compiler (no generative model)",
  };
}

function formatVttTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

function escapeVttText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("-->", "\u2192")
    .replace(/[\r\n]+/g, " ");
}

export function renderVtt(storyboard: Storyboard): string {
  const headerTitle = escapeVttText(storyboard.title).slice(0, 120);
  const lines: string[] = [`WEBVTT - ${headerTitle}`, ""];
  lines.push(`NOTE Storyboard captions compiled from ${escapeVttText(storyboard.url)} (${storyboard.scenes.length} scenes, ${storyboard.totalDuration}s).`, "");
  for (const scene of storyboard.scenes) {
    lines.push(`scene-${scene.index}`);
    lines.push(`${formatVttTimestamp(scene.start)} --> ${formatVttTimestamp(scene.end)}`);
    lines.push(`<b>${escapeVttText(scene.headline)}</b>`);
    for (const line of wrapText(escapeVttText(scene.narration), 64, 5)) {
      lines.push(line);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------------------------------
 * Binary helpers: CRC32 (PNG), Adler-32 (zlib)
 * ---------------------------------------------------------------------------------------- */

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, initial = 0): number {
  let c = (initial ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(i + 3800, bytes.length);
    for (; i < end; i += 1) {
      a += bytes[i];
      b += a;
    }
    a %= MOD;
    b %= MOD;
  }
  return ((b << 16) | a) >>> 0;
}

/** RFC 1950 zlib stream using RFC 1951 stored (uncompressed) blocks. */
export function zlibStored(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const blockCount = Math.max(1, Math.ceil(raw.length / 65535));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let o = 2;
  for (let b = 0; b < blockCount; b += 1) {
    const start = b * 65535;
    const len = Math.min(65535, raw.length - start);
    out[o++] = b === blockCount - 1 ? 1 : 0;
    out[o++] = len & 0xff;
    out[o++] = (len >>> 8) & 0xff;
    out[o++] = ~len & 0xff;
    out[o++] = (~len >>> 8) & 0xff;
    out.set(raw.subarray(start, start + len), o);
    o += len;
  }
  const ad = adler32(raw);
  out[o++] = (ad >>> 24) & 0xff;
  out[o++] = (ad >>> 16) & 0xff;
  out[o++] = (ad >>> 8) & 0xff;
  out[o++] = ad & 0xff;
  return out;
}

/** zlib (RFC 1950) compression via CompressionStream("deflate"), falling back to stored blocks. */
export async function zlibCompress(raw: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof CompressionStream === "function") {
    try {
      const copy = new Uint8Array(raw.length);
      copy.set(raw);
      const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("deflate"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // fall through to stored blocks
    }
  }
  return zlibStored(raw);
}

/* ------------------------------------------------------------------------------------------
 * PNG encoder + raster canvas with 5x7 bitmap font
 * ---------------------------------------------------------------------------------------- */

/**
 * Classic 5x7 column-major bitmap font for ASCII 0x20-0x7E (5 bytes per glyph, bit 0 = top row).
 */
const FONT_5X7: readonly number[] = [
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x5f, 0x00, 0x00, 0x00, 0x07, 0x00, 0x07, 0x00, 0x14, 0x7f, 0x14, 0x7f, 0x14,
  0x24, 0x2a, 0x7f, 0x2a, 0x12, 0x23, 0x13, 0x08, 0x64, 0x62, 0x36, 0x49, 0x55, 0x22, 0x50, 0x00, 0x05, 0x03, 0x00, 0x00,
  0x00, 0x1c, 0x22, 0x41, 0x00, 0x00, 0x41, 0x22, 0x1c, 0x00, 0x08, 0x2a, 0x1c, 0x2a, 0x08, 0x08, 0x08, 0x3e, 0x08, 0x08,
  0x00, 0x50, 0x30, 0x00, 0x00, 0x08, 0x08, 0x08, 0x08, 0x08, 0x00, 0x60, 0x60, 0x00, 0x00, 0x20, 0x10, 0x08, 0x04, 0x02,
  0x3e, 0x51, 0x49, 0x45, 0x3e, 0x00, 0x42, 0x7f, 0x40, 0x00, 0x42, 0x61, 0x51, 0x49, 0x46, 0x21, 0x41, 0x45, 0x4b, 0x31,
  0x18, 0x14, 0x12, 0x7f, 0x10, 0x27, 0x45, 0x45, 0x45, 0x39, 0x3c, 0x4a, 0x49, 0x49, 0x30, 0x01, 0x71, 0x09, 0x05, 0x03,
  0x36, 0x49, 0x49, 0x49, 0x36, 0x06, 0x49, 0x49, 0x29, 0x1e, 0x00, 0x36, 0x36, 0x00, 0x00, 0x00, 0x56, 0x36, 0x00, 0x00,
  0x08, 0x14, 0x22, 0x41, 0x00, 0x14, 0x14, 0x14, 0x14, 0x14, 0x00, 0x41, 0x22, 0x14, 0x08, 0x02, 0x01, 0x51, 0x09, 0x06,
  0x32, 0x49, 0x79, 0x41, 0x3e, 0x7e, 0x11, 0x11, 0x11, 0x7e, 0x7f, 0x49, 0x49, 0x49, 0x36, 0x3e, 0x41, 0x41, 0x41, 0x22,
  0x7f, 0x41, 0x41, 0x22, 0x1c, 0x7f, 0x49, 0x49, 0x49, 0x41, 0x7f, 0x09, 0x09, 0x01, 0x01, 0x3e, 0x41, 0x41, 0x51, 0x32,
  0x7f, 0x08, 0x08, 0x08, 0x7f, 0x00, 0x41, 0x7f, 0x41, 0x00, 0x20, 0x40, 0x41, 0x3f, 0x01, 0x7f, 0x08, 0x14, 0x22, 0x41,
  0x7f, 0x40, 0x40, 0x40, 0x40, 0x7f, 0x02, 0x04, 0x02, 0x7f, 0x7f, 0x04, 0x08, 0x10, 0x7f, 0x3e, 0x41, 0x41, 0x41, 0x3e,
  0x7f, 0x09, 0x09, 0x09, 0x06, 0x3e, 0x41, 0x51, 0x21, 0x5e, 0x7f, 0x09, 0x19, 0x29, 0x46, 0x46, 0x49, 0x49, 0x49, 0x31,
  0x01, 0x01, 0x7f, 0x01, 0x01, 0x3f, 0x40, 0x40, 0x40, 0x3f, 0x1f, 0x20, 0x40, 0x20, 0x1f, 0x7f, 0x20, 0x18, 0x20, 0x7f,
  0x63, 0x14, 0x08, 0x14, 0x63, 0x03, 0x04, 0x78, 0x04, 0x03, 0x61, 0x51, 0x49, 0x45, 0x43, 0x00, 0x00, 0x7f, 0x41, 0x41,
  0x02, 0x04, 0x08, 0x10, 0x20, 0x41, 0x41, 0x7f, 0x00, 0x00, 0x04, 0x02, 0x01, 0x02, 0x04, 0x40, 0x40, 0x40, 0x40, 0x40,
  0x00, 0x01, 0x02, 0x04, 0x00, 0x20, 0x54, 0x54, 0x54, 0x78, 0x7f, 0x48, 0x44, 0x44, 0x38, 0x38, 0x44, 0x44, 0x44, 0x20,
  0x38, 0x44, 0x44, 0x48, 0x7f, 0x38, 0x54, 0x54, 0x54, 0x18, 0x08, 0x7e, 0x09, 0x01, 0x02, 0x08, 0x14, 0x54, 0x54, 0x3c,
  0x7f, 0x08, 0x04, 0x04, 0x78, 0x00, 0x44, 0x7d, 0x40, 0x00, 0x20, 0x40, 0x44, 0x3d, 0x00, 0x00, 0x7f, 0x10, 0x28, 0x44,
  0x00, 0x41, 0x7f, 0x40, 0x00, 0x7c, 0x04, 0x18, 0x04, 0x78, 0x7c, 0x08, 0x04, 0x04, 0x78, 0x38, 0x44, 0x44, 0x44, 0x38,
  0x7c, 0x14, 0x14, 0x14, 0x08, 0x08, 0x14, 0x14, 0x18, 0x7c, 0x7c, 0x08, 0x04, 0x04, 0x08, 0x48, 0x54, 0x54, 0x54, 0x20,
  0x04, 0x3f, 0x44, 0x40, 0x20, 0x3c, 0x40, 0x40, 0x20, 0x7c, 0x1c, 0x20, 0x40, 0x20, 0x1c, 0x3c, 0x40, 0x30, 0x40, 0x3c,
  0x44, 0x28, 0x10, 0x28, 0x44, 0x0c, 0x50, 0x50, 0x50, 0x3c, 0x44, 0x64, 0x54, 0x4c, 0x44, 0x00, 0x08, 0x36, 0x41, 0x00,
  0x00, 0x00, 0x7f, 0x00, 0x00, 0x00, 0x41, 0x36, 0x08, 0x00, 0x02, 0x01, 0x02, 0x04, 0x02,
];

export const FONT_GLYPH_COUNT = FONT_5X7.length / 5;

type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

export class RasterCanvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width: number, height: number, background: Rgb) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height * 3);
    this.fillRect(0, 0, width, height, background);
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgb): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let yy = y0; yy < y1; yy += 1) {
      let idx = (yy * this.width + x0) * 3;
      for (let xx = x0; xx < x1; xx += 1) {
        this.pixels[idx] = color[0];
        this.pixels[idx + 1] = color[1];
        this.pixels[idx + 2] = color[2];
        idx += 3;
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, t: number, color: Rgb): void {
    this.fillRect(x, y, w, t, color);
    this.fillRect(x, y + h - t, w, t, color);
    this.fillRect(x, y, t, h, color);
    this.fillRect(x + w - t, y, t, h, color);
  }

  fillCircle(cx: number, cy: number, r: number, color: Rgb): void {
    const r2 = r * r;
    for (let yy = Math.floor(cy - r); yy <= Math.ceil(cy + r); yy += 1) {
      for (let xx = Math.floor(cx - r); xx <= Math.ceil(cx + r); xx += 1) {
        const dx = xx + 0.5 - cx;
        const dy = yy + 0.5 - cy;
        if (dx * dx + dy * dy <= r2) this.fillRect(xx, yy, 1, 1, color);
      }
    }
  }

  /** Draws printable ASCII text with the 5x7 font; returns the advance width in pixels. */
  drawText(text: string, x: number, y: number, scale: number, color: Rgb): number {
    const ascii = toPrintableAscii(text);
    const advance = 6 * scale;
    let penX = x;
    for (const ch of ascii) {
      const code = ch.charCodeAt(0);
      const glyph = code >= 0x20 && code <= 0x7e ? code - 0x20 : 0x3f - 0x20;
      for (let col = 0; col < 5; col += 1) {
        const bits = FONT_5X7[glyph * 5 + col];
        for (let row = 0; row < 7; row += 1) {
          if ((bits >> row) & 1) {
            this.fillRect(penX + col * scale, y + row * scale, scale, scale, color);
          }
        }
      }
      penX += advance;
    }
    return penX - x;
  }

  textWidth(text: string, scale: number): number {
    return toPrintableAscii(text).length * 6 * scale;
  }
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

function latin1Bytes(text: string): Uint8Array {
  const ascii = toPrintableAscii(text);
  const out = new Uint8Array(ascii.length);
  for (let i = 0; i < ascii.length; i += 1) out[i] = ascii.charCodeAt(i);
  return out;
}

function textChunk(keyword: string, value: string): Uint8Array {
  const k = latin1Bytes(keyword);
  const v = latin1Bytes(value.slice(0, 400));
  const data = new Uint8Array(k.length + 1 + v.length);
  data.set(k, 0);
  data[k.length] = 0;
  data.set(v, k.length + 1);
  return pngChunk("tEXt", data);
}

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Encodes 8-bit RGB pixels as a PNG (color type 2, filter 0 per scanline, zlib IDAT). */
export async function encodePng(
  width: number,
  height: number,
  rgb: Uint8Array,
  text: Record<string, string> = {},
  options: { compress?: boolean } = {}
): Promise<Uint8Array<ArrayBuffer>> {
  const stride = width * 3;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idatData = options.compress === false ? zlibStored(raw) : await zlibCompress(raw);

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width);
  iv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace: none

  const parts: Uint8Array[] = [PNG_SIGNATURE, pngChunk("IHDR", ihdr)];
  for (const [k, v] of Object.entries(text)) parts.push(textChunk(k, v));
  parts.push(pngChunk("IDAT", idatData), pngChunk("IEND", new Uint8Array(0)));

  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const POSTER_WIDTH = 800;
export const POSTER_HEIGHT = 520;

/** Renders the editorial poster card as raw RGB pixels (exported for tests). */
export function rasterizePoster(doc: StructuredDoc, opts: MediaRenderOptions): RasterCanvas {
  const theme = themeFor(opts.colorScheme);
  const bg = hexToRgb(theme.background);
  const surface = hexToRgb(theme.surface);
  const ink = hexToRgb(theme.ink);
  const muted = hexToRgb(theme.muted);
  const hairline = hexToRgb(theme.hairline);
  const band = hexToRgb(theme.band);
  const bandInk = hexToRgb(theme.bandInk);
  const accent = hexToRgb(theme.accent);
  const white: Rgb = [255, 255, 255];

  const W = POSTER_WIDTH;
  const H = POSTER_HEIGHT;
  const M = 32;
  const c = new RasterCanvas(W, H, bg);

  // Header band: eyebrow + source URL.
  c.fillRect(0, 0, W, 64, band);
  c.fillRect(0, 64, W, 4, accent);
  c.drawText("UNIVERSAL READER / ACCEPT: IMAGE/PNG", M, 14, 2, bandInk);
  const urlLine = wrapText(toPrintableAscii(displayUrl(doc.url)), Math.floor((W - 2 * M) / 12), 1)[0] ?? "";
  c.drawText(urlLine, M, 38, 2, mix(bandInk, band, 0.35));

  // Title (scale 4 => 24 px advance, 30 chars across 736 px).
  let y = 88;
  const titleLines = wrapText(toPrintableAscii(displayTitle(doc.title)), Math.floor((W - 2 * M) / 24), 3);
  for (const line of titleLines) {
    c.drawText(line, M, y, 4, ink);
    y += 36;
  }

  // Byline.
  y += 4;
  const bylineParts = [
    doc.author ? `By ${doc.author}` : "",
    shortDate(doc.published),
    plural(doc.sections.length, "section"),
    plural(doc.links.length, "link"),
  ].filter(Boolean);
  c.drawText(bylineParts.join(" / "), M, y, 2, muted);
  y += 24;
  c.fillRect(M, y, W - 2 * M, 2, hairline);
  y += 12;

  // Summary (up to 2 lines at scale 2).
  const cardsTop = 300;
  const summaryLines = Math.max(1, Math.min(4, Math.floor((cardsTop - 12 - y) / 20)));
  for (const line of wrapText(toPrintableAscii(doc.summary || doc.title), Math.floor((W - 2 * M) / 12), summaryLines)) {
    c.drawText(line, M, y, 2, ink);
    y += 20;
  }

  // Numbered section takeaway cards (2 x 2 grid).
  const cardW = (W - 2 * M - 16) / 2;
  const cardH = 84;
  const takeaways = deriveTakeaways(doc, 4);
  takeaways.forEach((item, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = M + col * (cardW + 16);
    const cy = cardsTop + row * (cardH + 12);
    const sceneAccent = hexToRgb(SCENE_ACCENTS[(i + 2) % SCENE_ACCENTS.length]);
    c.fillRect(x, cy, cardW, cardH, surface);
    c.strokeRect(x, cy, cardW, cardH, 2, hairline);
    c.fillRect(x, cy, 6, cardH, sceneAccent);
    c.fillCircle(x + 32, cy + 28, 15, sceneAccent);
    const num = String(i + 1);
    c.drawText(num, x + 32 - c.textWidth(num, 2) / 2 + 1, cy + 21, 2, white);
    const textX = x + 58;
    const maxChars = Math.floor((cardW - 58 - 12) / 12);
    let ty = cy + 14;
    for (const line of wrapText(toPrintableAscii(item.headline), maxChars, 3)) {
      c.drawText(line, textX, ty, 2, ink);
      ty += 20;
    }
  });
  if (takeaways.length === 0) {
    c.drawText("No sections or paragraphs were extracted from this page.", M, cardsTop + 20, 2, muted);
  }

  // Footer metadata.
  c.fillRect(0, H - 32, W, 32, mix(bg, band, 0.12));
  c.fillRect(0, H - 32, W, 1, hairline);
  const extra = doc.sections.length > 4 ? ` / +${doc.sections.length - 4} more sections` : "";
  c.drawText(`Content-Type: image/png / Vary: Accept${extra}`, M, H - 22, 2, muted);
  return c;
}

export async function renderPng(doc: StructuredDoc, opts: MediaRenderOptions): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = rasterizePoster(doc, opts);
  return encodePng(POSTER_WIDTH, POSTER_HEIGHT, canvas.pixels, {
    Title: doc.title,
    Author: doc.author,
    Source: doc.url,
    Software: "hyper-content-negotiation-lab media.ts",
  });
}

/* ------------------------------------------------------------------------------------------
 * SVG poster card
 * ---------------------------------------------------------------------------------------- */

function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderSvg(doc: StructuredDoc, opts: MediaRenderOptions): string {
  const t = themeFor(opts.colorScheme);
  const W = POSTER_WIDTH;
  const H = POSTER_HEIGHT;
  const M = 32;
  const parts: string[] = [];
  const serif = "ui-serif, Georgia, 'Times New Roman', serif";
  const sans = "system-ui, -apple-system, 'Segoe UI', sans-serif";
  const mono = "ui-monospace, SFMono-Regular, Menlo, monospace";

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="card-title card-desc">`,
    `<title id="card-title">${escapeXml(doc.title)}</title>`,
    `<desc id="card-desc">${escapeXml(clip(doc.summary || doc.title, 300))}</desc>`,
    `<rect width="${W}" height="${H}" fill="${t.background}"/>`,
    `<rect width="${W}" height="64" fill="${t.band}"/>`,
    `<rect y="64" width="${W}" height="4" fill="${t.accent}"/>`,
    `<text x="${M}" y="28" font-family="${mono}" font-size="13" letter-spacing="1.5" fill="${t.bandInk}">UNIVERSAL READER · ACCEPT: IMAGE/SVG+XML</text>`,
    `<text x="${M}" y="50" font-family="${mono}" font-size="13" fill="${t.bandInk}" fill-opacity="0.7">${escapeXml(clip(displayUrl(doc.url), 90))}</text>`
  );

  let y = 108;
  const titleLines = wrapText(displayTitle(doc.title), 38, 3);
  parts.push(`<text font-family="${serif}" font-size="34" font-weight="700" fill="${t.ink}">`);
  for (const line of titleLines) {
    parts.push(`<tspan x="${M}" y="${y}">${escapeXml(line)}</tspan>`);
    y += 40;
  }
  parts.push(`</text>`);

  const byline = [doc.author ? `By ${doc.author}` : "", shortDate(doc.published), plural(doc.sections.length, "section"), plural(doc.links.length, "link")]
    .filter(Boolean)
    .join(" · ");
  parts.push(`<text x="${M}" y="${y - 6}" font-family="${sans}" font-size="14" fill="${t.muted}">${escapeXml(byline)}</text>`);
  y += 6;
  parts.push(`<rect x="${M}" y="${y}" width="${W - 2 * M}" height="1" fill="${t.hairline}"/>`);
  y += 24;

  const cardsTop = 286;
  const summaryMax = Math.max(1, Math.min(3, Math.floor((cardsTop - 10 - y) / 21) + 1));
  parts.push(`<text font-family="${sans}" font-size="15" fill="${t.ink}">`);
  for (const line of wrapText(doc.summary || doc.title, 92, summaryMax)) {
    parts.push(`<tspan x="${M}" y="${y}">${escapeXml(line)}</tspan>`);
    y += 21;
  }
  parts.push(`</text>`);

  const cardW = (W - 2 * M - 16) / 2;
  const cardH = 80;
  deriveTakeaways(doc, 4).forEach((item, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = M + col * (cardW + 16);
    const cy = cardsTop + row * (cardH + 10);
    const accent = SCENE_ACCENTS[(i + 2) % SCENE_ACCENTS.length];
    parts.push(
      `<g>`,
      `<rect x="${x}" y="${cy}" width="${cardW}" height="${cardH}" rx="8" fill="${t.surface}" stroke="${t.hairline}"/>`,
      `<rect x="${x}" y="${cy}" width="5" height="${cardH}" rx="2" fill="${accent}"/>`,
      `<circle cx="${x + 32}" cy="${cy + 28}" r="15" fill="${accent}"/>`,
      `<text x="${x + 32}" y="${cy + 33}" text-anchor="middle" font-family="${sans}" font-size="14" font-weight="700" fill="#ffffff">${i + 1}</text>`,
      `<text font-family="${sans}" font-size="15" font-weight="600" fill="${t.ink}">`
    );
    let ty = cy + 26;
    for (const line of wrapText(item.headline, 34, 3)) {
      parts.push(`<tspan x="${x + 58}" y="${ty}">${escapeXml(line)}</tspan>`);
      ty += 19;
    }
    parts.push(`</text>`, `</g>`);
  });

  // Footer: reference badges.
  const footerY = H - 46;
  parts.push(
    `<rect y="${footerY}" width="${W}" height="46" fill="${t.surface}"/>`,
    `<rect y="${footerY}" width="${W}" height="1" fill="${t.hairline}"/>`,
    `<text x="${M}" y="${footerY + 28}" font-family="${mono}" font-size="12" fill="${t.muted}">REFERENCES</text>`
  );
  let bx = M + 96;
  const seenHosts = new Set<string>();
  for (const link of doc.links) {
    const host = hostOf(link.href);
    if (seenHosts.has(host)) continue;
    seenHosts.add(host);
    const label = clip(host, 26);
    const bw = Math.round(label.length * 7.4 + 22);
    if (bx + bw > W - M) break;
    parts.push(
      `<rect x="${bx}" y="${footerY + 12}" width="${bw}" height="22" rx="11" fill="none" stroke="${t.accent}"/>`,
      `<text x="${bx + bw / 2}" y="${footerY + 27}" text-anchor="middle" font-family="${mono}" font-size="12" fill="${t.accent}">${escapeXml(label)}</text>`
    );
    bx += bw + 8;
  }
  if (seenHosts.size === 0) {
    parts.push(`<text x="${bx}" y="${footerY + 28}" font-family="${mono}" font-size="12" fill="${t.muted}">none extracted</text>`);
  }
  parts.push(`</svg>`);
  return parts.join("\n") + "\n";
}

/* ------------------------------------------------------------------------------------------
 * WAV sonic briefing (RIFF/WAVE, PCM 16-bit mono 16 kHz)
 * ---------------------------------------------------------------------------------------- */

export const WAV_SAMPLE_RATE = 16000;

export interface AudioChapter {
  start: number;
  label: string;
}

export interface RenderedWav {
  bytes: Uint8Array<ArrayBuffer>;
  durationSec: number;
  sampleRate: number;
  chapters: AudioChapter[];
}

interface ToneEvent {
  at: number;
  freq: number;
  dur: number;
  amp: number;
  kind: "pad" | "bell" | "voice";
}

/** Raised-cosine envelope for syllable-like pulses. */
function hann(x: number): number {
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * Math.min(1, Math.max(0, x)));
}

function cadenceEvents(text: string, at: number, maxDur: number, basePitch: number): { events: ToneEvent[]; dur: number } {
  const words = text.split(/\s+/).filter(Boolean);
  const events: ToneEvent[] = [];
  let t = at;
  const end = at + maxDur;
  for (let i = 0; i < words.length && t < end - 0.12; i += 1) {
    const word = words[i];
    const syllables = Math.max(1, Math.min(3, Math.round(word.replace(/[^a-z]/gi, "").length / 3.2)));
    for (let s = 0; s < syllables && t < end - 0.12; s += 1) {
      const progress = (t - at) / maxDur;
      // Falling phrase contour with a slight lift on stressed (first) syllables.
      const pitch = basePitch * (1.12 - 0.22 * progress) * (s === 0 ? 1.04 : 1);
      const d = 0.13 + (s === 0 ? 0.04 : 0);
      events.push({ at: t, freq: pitch, dur: d, amp: s === 0 ? 0.2 : 0.14, kind: "voice" });
      t += d + 0.025;
    }
    t += /[.,;:!?]$/.test(word) ? 0.18 : 0.06;
  }
  return { events, dur: Math.min(maxDur, t - at) };
}

function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const dataLen = samples.length * 2;
  const out = new Uint8Array(44 + dataLen);
  const v = new DataView(out.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) out[off + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + dataLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true); // PCM fmt chunk size
  v.setUint16(20, 1, true); // audio format: PCM
  v.setUint16(22, 1, true); // channels: mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  v.setUint32(40, dataLen, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return out;
}

const BELL_SCALE = [659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];

export function renderWav(doc: StructuredDoc, opts: MediaRenderOptions): RenderedWav {
  const sr = WAV_SAMPLE_RATE;
  const events: ToneEvent[] = [];
  const chapters: AudioChapter[] = [];
  const cadenceCap = opts.saveData ? 0.9 : 1.6;
  const maxSections = opts.saveData ? 3 : 6;

  // Opening chord (C major arpeggio) + title cadence.
  chapters.push({ start: 0, label: "Opening" });
  [261.63, 329.63, 392.0, 523.25].forEach((f, i) => {
    events.push({ at: i * 0.08, freq: f, dur: 1.4 - i * 0.08, amp: 0.16, kind: "pad" });
  });
  let t = 1.25;
  chapters.push({ start: round1(t), label: toPrintableAscii(clip(displayTitle(doc.title), 48)) });
  const title = cadenceEvents(displayTitle(doc.title), t, opts.saveData ? 1.4 : 2.4, 165);
  events.push(...title.events);
  t += title.dur + 0.35;

  // Distinct chime cue + spoken-cadence envelope per section heading.
  deriveTakeaways(doc, maxSections).forEach((item, i) => {
    chapters.push({ start: round1(t), label: toPrintableAscii(clip(item.headline, 48)) });
    const bell = BELL_SCALE[i % BELL_SCALE.length];
    events.push({ at: t, freq: bell, dur: 0.7, amp: 0.22, kind: "bell" });
    events.push({ at: t + 0.09, freq: bell * 1.5, dur: 0.5, amp: 0.1, kind: "bell" });
    t += 0.55;
    const cad = cadenceEvents(item.headline, t, cadenceCap, 150 + (i % 3) * 12);
    events.push(...cad.events);
    t += cad.dur + 0.3;
  });

  // Closing resolution (F major -> C major).
  chapters.push({ start: round1(t), label: "Close" });
  [349.23, 440.0, 523.25].forEach((f) => events.push({ at: t, freq: f, dur: 0.6, amp: 0.12, kind: "pad" }));
  [261.63, 392.0, 523.25].forEach((f) => events.push({ at: t + 0.5, freq: f, dur: 1.0, amp: 0.14, kind: "pad" }));
  t += 1.6;

  const total = Math.ceil(t * sr);
  const buf = new Float32Array(total);
  for (const ev of events) {
    const start = Math.floor(ev.at * sr);
    const n = Math.floor(ev.dur * sr);
    const w = (2 * Math.PI * ev.freq) / sr;
    for (let i = 0; i < n && start + i < total; i += 1) {
      const x = i / n;
      let env: number;
      let sample: number;
      if (ev.kind === "pad") {
        env = Math.min(1, i / (0.03 * sr)) * Math.exp(-2.2 * x) * (1 - x);
        sample = Math.sin(w * i) + 0.3 * Math.sin(2 * w * i);
      } else if (ev.kind === "bell") {
        env = Math.min(1, i / (0.004 * sr)) * Math.exp(-6 * x);
        sample = Math.sin(w * i) + 0.35 * Math.sin(2.76 * w * i) + 0.12 * Math.sin(5.4 * w * i);
      } else {
        env = hann(x);
        // Voice-like buzz: harmonic stack with formant-ish emphasis around 2nd-3rd harmonics.
        sample =
          0.6 * Math.sin(w * i) + 0.5 * Math.sin(2 * w * i) + 0.35 * Math.sin(3 * w * i) + 0.12 * Math.sin(5 * w * i);
      }
      buf[start + i] += ev.amp * env * sample;
    }
  }
  let peak = 0;
  for (let i = 0; i < total; i += 1) peak = Math.max(peak, Math.abs(buf[i]));
  if (peak > 0.89) {
    const g = 0.89 / peak;
    for (let i = 0; i < total; i += 1) buf[i] *= g;
  }

  return {
    bytes: encodeWavPcm16(buf, sr),
    durationSec: Math.round((total / sr) * 1000) / 1000,
    sampleRate: sr,
    chapters,
  };
}

/** Compact ASCII header value: `0.0=Opening; 1.3=Title; ...`. */
export function formatChapterHeader(chapters: AudioChapter[]): string {
  return chapters
    .map((ch) => `${ch.start.toFixed(1)}=${toPrintableAscii(ch.label).replace(/[;=,"\\]/g, " ").replace(/\s+/g, " ").trim()}`)
    .join("; ");
}

/* ------------------------------------------------------------------------------------------
 * Dispatcher
 * ---------------------------------------------------------------------------------------- */

export async function renderMediaRepresentation(
  doc: StructuredDoc,
  format: MediaFormat,
  opts: MediaRenderOptions
): Promise<RenderedMedia> {
  const contentType = UNIVERSAL_CONTENT_TYPES[format];
  switch (format) {
    case "png": {
      const bytes = await renderPng(doc, opts);
      return {
        format,
        contentType,
        body: bytes,
        byteLength: bytes.byteLength,
        estTokens: null,
        headers: { "X-Image-Dimensions": `${POSTER_WIDTH}x${POSTER_HEIGHT}`, "X-Theme": themeFor(opts.colorScheme).scheme },
      };
    }
    case "svg": {
      const body = renderSvg(doc, opts);
      return {
        format,
        contentType,
        body,
        byteLength: utf8ByteLength(body),
        estTokens: estimateTokens(body),
        headers: { "X-Image-Dimensions": `${POSTER_WIDTH}x${POSTER_HEIGHT}`, "X-Theme": themeFor(opts.colorScheme).scheme },
      };
    }
    case "wav": {
      const wav = renderWav(doc, opts);
      return {
        format,
        contentType,
        body: wav.bytes,
        byteLength: wav.bytes.byteLength,
        estTokens: null,
        headers: {
          "X-Audio-Duration-Sec": wav.durationSec.toFixed(3),
          "X-Audio-Chapters": formatChapterHeader(wav.chapters),
          "X-Audio-Format": `PCM s16le mono ${wav.sampleRate} Hz`,
        },
      };
    }
    case "vtt": {
      const storyboard = buildStoryboard(doc, opts);
      const body = renderVtt(storyboard);
      return {
        format,
        contentType,
        body,
        byteLength: utf8ByteLength(body),
        estTokens: estimateTokens(body),
        headers: {
          "X-Storyboard-Scenes": String(storyboard.scenes.length),
          "X-Storyboard-Duration-Sec": String(storyboard.totalDuration),
        },
      };
    }
    case "storyboard": {
      const storyboard = buildStoryboard(doc, opts);
      const body = JSON.stringify(storyboard, null, 2) + "\n";
      return {
        format,
        contentType,
        body,
        byteLength: utf8ByteLength(body),
        estTokens: estimateTokens(body),
        headers: {
          "X-Storyboard-Scenes": String(storyboard.scenes.length),
          "X-Storyboard-Duration-Sec": String(storyboard.totalDuration),
        },
      };
    }
  }
}
