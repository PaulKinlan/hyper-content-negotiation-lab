import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectLanguage,
  tokenizeCode,
} from "../public/lib/syntax-highlight.js";
import {
  chunkCues,
  cuesFromStoryboard,
  normalizeStoryboard,
  parseVtt,
  supportsWebmRecording,
} from "../public/lib/reel-player.js";
import worker from "../src/worker.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

describe("CSP-safe syntax highlighter", () => {
  it("tokenizes JS + HTML setup snippets losslessly without misreading comparisons as tags", () => {
    const sample = [
      "<!-- 1. Page HTML Setup (public/index.html) -->",
      '<form id="accept-form">',
      '  <input id="accept-input" name="accept" value="text/markdown, text/html;q=0.8">',
      "</form>",
      "// Comparison must stay plain",
      "const smaller = mdBytes < htmlBytes && ratio >= 0.5;",
      'const res = await fetch("/docs/hyper-content-negotiation", { headers: { Accept: "text/markdown" } });',
    ].join("\n");

    assert.equal(detectLanguage(sample), "js");
    const tokens = tokenizeCode(sample, "js");
    assert.equal(tokens.map((t) => t.value).join(""), sample);

    const types = new Set(tokens.map((t) => t.type));
    assert.ok(types.has("cm"));
    assert.ok(types.has("tag"));
    assert.ok(types.has("attr"));
    assert.ok(types.has("str"));
    assert.ok(types.has("kw"));
    assert.ok(types.has("num"));
    assert.ok(types.has("fn"));

    const htmlBytesToken = tokens.find((t) => t.value.includes("htmlBytes"));
    assert.equal(htmlBytesToken?.type, "plain");
  });

  it("tokenizes JSON-LD documents losslessly with @-keyword, key, str, num, and kw tokens", () => {
    const sample = JSON.stringify(
      {
        "@context": "https://schema.org",
        "@type": "Article",
        position: 1,
        acceptable: true,
      },
      null,
      2
    );

    assert.equal(detectLanguage(sample), "json");
    const tokens = tokenizeCode(sample, "json");
    assert.equal(tokens.map((t) => t.value).join(""), sample);

    assert.ok(tokens.some((t) => t.type === "kw" && t.value === '"@context"'));
    assert.ok(tokens.some((t) => t.type === "key" && t.value === '"position"'));
    assert.ok(tokens.some((t) => t.type === "str" && t.value === '"Article"'));
    assert.ok(tokens.some((t) => t.type === "num" && t.value === "1"));
    assert.ok(tokens.some((t) => t.type === "kw" && t.value === "true"));
  });

  it("tokenizes Markdown with YAML frontmatter, headings, blockquotes, and links losslessly", () => {
    const sample = [
      "---",
      'title: "Hyper Content Negotiation"',
      'author: "Paul Kinlan"',
      "---",
      "",
      "# Hyper Content Negotiation",
      "",
      "> Compact representation without HTML chrome.",
      "",
      "See [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110) and `Vary: Accept`.",
    ].join("\n");

    assert.equal(detectLanguage(sample), "markdown");
    const tokens = tokenizeCode(sample, "markdown");
    assert.equal(tokens.map((t) => t.value).join(""), sample);

    assert.ok(tokens.some((t) => t.type === "key" && t.value === "title"));
    assert.ok(tokens.some((t) => t.type === "hdr" && t.value.startsWith("# Hyper")));
    assert.ok(tokens.some((t) => t.type === "cm" && t.value.startsWith("> Compact")));
    assert.ok(tokens.some((t) => t.type === "fn" && t.value === "`Vary: Accept`"));
  });

  it("tokenizes HTML documents, HTTP wire responses, and curl commands losslessly", () => {
    const htmlSample = '<!DOCTYPE html>\n<html lang="en">\n<head><title>Doc</title></head>\n</html>';
    assert.equal(detectLanguage(htmlSample), "html");
    assert.equal(tokenizeCode(htmlSample, "html").map((t) => t.value).join(""), htmlSample);

    const wireSample = [
      "HTTP/1.1 200 OK",
      "Content-Type: text/markdown; charset=utf-8",
      "Vary: Accept",
      "X-Accept-Prompt-Status: ignored-to-prevent-vary-collapse",
      "[12:00:01] GET /docs/hyper-content-negotiation | Accept: text/markdown -> HTTP 200 | 3557 B",
    ].join("\n");
    assert.equal(detectLanguage(wireSample), "wire");
    const wireTokens = tokenizeCode(wireSample, "wire");
    assert.equal(wireTokens.map((t) => t.value).join(""), wireSample);
    assert.ok(wireTokens.some((t) => t.type === "ok" && t.value === "HTTP/1.1 200 OK"));
    assert.ok(wireTokens.some((t) => t.type === "hdr" && t.value === "Vary"));
    assert.ok(wireTokens.some((t) => t.type === "deny" && t.value === "ignored-to-prevent-vary-collapse"));

    const curlSample = 'curl -i -H "Accept: text/markdown" "https://example.workers.dev/docs/hyper-content-negotiation"';
    assert.equal(detectLanguage(curlSample), "shell");
    const curlTokens = tokenizeCode(curlSample, "shell");
    assert.equal(curlTokens.map((t) => t.value).join(""), curlSample);
    assert.ok(curlTokens.some((t) => t.type === "fn" && t.value === "curl"));
    assert.ok(curlTokens.some((t) => t.type === "attr" && t.value === "-H"));
  });

  it("keeps client JS and HTML free of unsafe HTML/script sinks and inline handlers", () => {
    const hlSrc = fs.readFileSync(path.join(root, "public/lib/syntax-highlight.js"), "utf8");
  const articleSrc = fs.readFileSync(path.join(root, "public/lib/article-view.js"), "utf8");
  const reelSrc = fs.readFileSync(path.join(root, "public/lib/reel-player.js"), "utf8");
    const appSrc = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
    const htmlSrc = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    const libSrcs = ["article-view.js", "reel-player.js"].map((f) => [
      f,
      fs.readFileSync(path.join(root, "public/lib", f), "utf8"),
    ]);

    const jsSinkRe =
      /\b(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment|document\.write|eval)\b|\bnew\s+Function\b|\bsrcdoc\b/;
    assert.equal(jsSinkRe.test(hlSrc), false, "syntax-highlight.js must not contain unsafe sinks");
    assert.equal(jsSinkRe.test(appSrc), false, "app.js must not contain unsafe sinks");
    for (const [name, src] of libSrcs) {
      assert.equal(jsSinkRe.test(src), false, `lib/${name} must not contain unsafe sinks`);
    }

    assert.equal(/\son[a-z]+\s*=/i.test(htmlSrc), false, "index.html must not contain inline on* handlers");
    const scriptTags = [...htmlSrc.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const match of scriptTags) {
      assert.ok(/\bsrc\s*=/.test(match[1]), "index.html script tags must use external src");
      assert.equal(match[2].trim(), "", "index.html must not contain inline script bodies");
    }

    // Responsive @container diagram: zero <text> elements inside <svg>
    const svgs = [...htmlSrc.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)];
    for (const svgMatch of svgs) {
      assert.equal(/<text\b/i.test(svgMatch[0]), false, "index.html SVGs must not contain <text> elements");
    }

    // All target="_blank" links must include rel="noopener noreferrer"
    const blankLinks = [...htmlSrc.matchAll(/<a\b[^>]*target="_blank"[^>]*>/gi)];
    for (const linkMatch of blankLinks) {
      assert.ok(
        /rel="[^"]*\bnoopener\b[^"]*\bnoreferrer\b[^"]*"/i.test(linkMatch[0]),
        `target="_blank" link missing rel="noopener noreferrer": ${linkMatch[0]}`
      );
    }

    // No duplicated client-side Shannon entropy calculation in app.js
    assert.equal(appSrc.includes("computeClientCacheImpact"), false, "app.js must not duplicate client cache entropy math");

    // Cross-cutting embed mode, dark mode, and @container arch-diagram in styles.css
    const cssSrc = fs.readFileSync(path.join(root, "public/styles.css"), "utf8");
    assert.ok(cssSrc.includes("color-scheme: light dark"), "styles.css must declare color-scheme: light dark");
    assert.ok(cssSrc.includes("#1c1a17"), "styles.css must align dark mode background to #1c1a17");
    assert.ok(cssSrc.includes("@container arch-diagram"), "styles.css must define @container arch-diagram rules");
    assert.ok(cssSrc.includes(':root[data-embed="1"]'), "styles.css must support :root[data-embed=\"1\"]");
    assert.ok(appSrc.includes("aifocus:lab-height"), "app.js must emit aifocus:lab-height postMessage in embed mode");
  });
});

describe("Universal Reader UI contract", () => {
  const htmlSrc = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  const appSrc = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
  const cssSrc = fs.readFileSync(path.join(root, "public/styles.css"), "utf8");
  const hlSrc = fs.readFileSync(path.join(root, "public/lib/syntax-highlight.js"), "utf8");
  const articleSrc = fs.readFileSync(path.join(root, "public/lib/article-view.js"), "utf8");
  const reelSrc = fs.readFileSync(path.join(root, "public/lib/reel-player.js"), "utf8");

  it("puts the Universal Reader heading, source picker, and all 8 format tabs above the mechanisms", () => {
    assert.match(htmlSrc, /<h1[^>]*>Universal Reader — View Any Page in Any Format<\/h1>/);
    assert.ok(htmlSrc.includes('id="url-form"'), "URL form present");
    assert.ok(htmlSrc.includes('data-remote-url="https://aifoc.us/hyper-content-negotiation/"'), "aifoc.us one-click button present");
    const tabs = [...htmlSrc.matchAll(/data-format-tab="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(tabs, ["article", "poster", "vector", "audio", "reel", "markdown", "jsonld", "json"]);
    const mechs = [...htmlSrc.matchAll(/data-mech-tab="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(mechs, ["proactive", "reactive", "hints", "deferred", "client"]);
    assert.ok(htmlSrc.indexOf('id="reader"') < htmlSrc.indexOf('id="mechanisms"'), "reader comes before mechanisms");
    assert.ok(htmlSrc.includes("5 Content Negotiation Mechanisms Compared"));
    assert.match(htmlSrc, /<a[^>]*href="\/app"[^>]*>Open Real-World App: AnyFormat Reader \(\/app\)/, "CTA to /app present");
  });

  it("requests every representation with the contract media types", () => {
    for (const type of [
      "text/html",
      "image/png",
      "image/svg+xml",
      "audio/wav",
      "application/vnd.aifocus.storyboard+json",
      "text/vtt",
      "text/markdown",
      "application/ld+json",
      "application/json",
    ]) {
      assert.ok(appSrc.includes(`"${type}"`), `app.js requests ${type}`);
    }
    assert.ok(appSrc.includes('mode: "reactive"'), "reactive mechanism uses ?mode=reactive");
    assert.ok(appSrc.includes("/api/async-transcode"), "deferred mechanism uses /api/async-transcode");
    assert.ok(appSrc.includes('Prefer = "return=minimal"') && appSrc.includes('"Save-Data"'), "hints mechanism sends Prefer + Save-Data");
    assert.ok(appSrc.includes('theme: "dark"'), "hints mechanism offers ?theme=dark");
    assert.ok(appSrc.includes('strict: "1"'), "strict 406 demo uses ?strict=1");
  });

  it("renders HTML via an inert DOMParser document and an allow-list rebuild", () => {
    assert.ok(appSrc.includes("renderSafeArticle("), "app.js uses the shared article renderer");
    assert.ok(articleSrc.includes("new DOMParser().parseFromString"), "uses DOMParser");
    assert.ok(articleSrc.includes("ALLOWED_TAGS") && articleSrc.includes("DROP_TAGS"), "uses tag allow/drop lists");
    assert.ok(/export function renderSafeArticle\(htmlText, container/.test(articleSrc), "exports renderSafeArticle");
    for (const src of [appSrc, articleSrc, reelSrc]) {
      assert.equal(/setAttribute\(\s*["']style["']/.test(src), false, "no style attribute writes");
      assert.equal(/setAttribute\(\s*["']on/i.test(src), false, "no on* attribute writes");
      assert.equal(/\.style\s*=/.test(src), false, "no style string assignment");
    }
  });

  it("feature-detects MediaRecorder WebM recording and speechSynthesis", () => {
    assert.ok(reelSrc.includes("captureStream"), "uses canvas.captureStream");
    assert.ok(reelSrc.includes("MediaRecorder.isTypeSupported"), "checks WebM support");
    for (const name of ["supportsWebmRecording", "createReelPlayer", "normalizeStoryboard", "parseVtt"]) {
      assert.ok(new RegExp(`export function ${name}\\(`).test(reelSrc), `reel-player exports ${name}`);
    }
    assert.ok(appSrc.includes("createReelPlayer(") && appSrc.includes("supportsWebmRecording()"), "app.js uses the shared player");
    assert.ok(appSrc.includes("els.reelRecord.disabled = true"), "disables record button when unsupported");
    assert.ok(appSrc.includes("speechSupported"), "guards speechSynthesis");
  });

  it("keeps the page CSP-clean and the glossary well linked", () => {
    assert.equal(/\sstyle\s*=/i.test(htmlSrc), false, "index.html must not contain style= attributes");
    assert.equal(/<style\b/i.test(htmlSrc), false, "index.html must not contain <style> blocks");
    assert.equal(/overflow-wrap:\s*anywhere|word-break:\s*break-all/.test(cssSrc), false, "no aggressive word breaking");
    assert.match(cssSrc, /th\s*\{\s*white-space:\s*nowrap;/, "table headers do not wrap");
    assert.ok(htmlSrc.includes('class="table-wrap"'), "tables are wrapped for horizontal scroll");

    const glossary = htmlSrc.match(/<details class="glossary-panel">([\s\S]*?)<\/details>/);
    assert.ok(glossary, "glossary-panel present");
    const links = [...glossary[1].matchAll(/<a\b[^>]*href="https:\/\/[^"]+"[^>]*>/g)].map((m) => m[0]);
    assert.ok(links.length >= 6, `glossary has ${links.length} external links`);
    for (const link of links) {
      assert.ok(link.includes('target="_blank"') && link.includes('rel="noopener noreferrer"'), link);
    }
  });

  it("avoids anthropomorphic wording in UI files", () => {
    const banned = /\b(thinks|believes|knows|understands|wants|learns|remembers)\b/i;
    for (const [name, src] of [
      ["index.html", htmlSrc],
      ["app.js", appSrc],
      ["styles.css", cssSrc],
      ["lib/syntax-highlight.js", hlSrc],
      ["lib/article-view.js", articleSrc],
      ["lib/reel-player.js", reelSrc],
    ]) {
      assert.equal(banned.test(src), false, `${name} contains a banned word: ${src.match(banned)?.[0]}`);
    }
  });
});

describe("reel-player storyboard and caption parsing", () => {
  it("normalizes storyboard JSON, rejects unsafe colours, and is idempotent", () => {
    const sb = normalizeStoryboard({
      title: "T",
      totalDuration: 1,
      theme: { background: "url(javascript:x)", accent: "#ff0000", scheme: "light" },
      scenes: [
        { headline: "A", duration: 4, theme: "title", bullets: ["x", 3, "y"] },
        { headline: "B", start: 4, end: 9, theme: "bogus", accent: "red; foo" },
      ],
    });
    assert.ok(sb);
    assert.equal(sb.theme.background, "#1c1a17");
    assert.equal(sb.theme.accent, "#ff0000");
    assert.equal(sb.theme.scheme, "light");
    assert.equal(sb.totalDuration, 9, "totalDuration is never shorter than the last scene end");
    assert.deepEqual(sb.scenes[0].bullets, ["x", "y"]);
    assert.equal(sb.scenes[1].theme, "section");
    assert.equal(sb.scenes[1].accent, "#ff0000");
    assert.deepEqual(normalizeStoryboard(sb), sb);
    assert.equal(normalizeStoryboard({ scenes: [] }), null);
    assert.equal(normalizeStoryboard("nope"), null);
  });

  it("parses WebVTT, drops the bold headline line, and chunks long cues in order", () => {
    const vtt = [
      "WEBVTT - Title",
      "",
      "NOTE something",
      "",
      "scene-0",
      "00:00:00.000 --> 00:00:10.000",
      "<b>Headline</b>",
      "First sentence is here. Second sentence is a little longer than the first one and keeps going for a while.",
      "",
    ].join("\n");
    const cues = parseVtt(vtt);
    assert.equal(cues.length, 1);
    assert.equal(cues[0].text.startsWith("First sentence"), true);
    const chunks = chunkCues(cues);
    assert.ok(chunks.length >= 2);
    assert.equal(chunks[0].start, 0);
    assert.ok(Math.abs(chunks.at(-1).end - 10) < 1e-9);
    for (const c of chunks) assert.ok(c.text.length <= 90, c.text);
  });

  it("reports WebM recording as unsupported outside a browser", () => {
    const support = supportsWebmRecording();
    assert.equal(support.ok, false);
    assert.match(support.reason, /MediaRecorder/);
  });

  it("parses the Worker's live storyboard and VTT representations", async () => {
    const env = { ASSETS: { async fetch() { return new Response("nf", { status: 404 }); } } };
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const call = (accept) =>
      worker.fetch(
        new Request("https://example.workers.dev/docs/hyper-content-negotiation", { headers: { Accept: accept } }),
        env,
        ctx
      );
    const sbRes = await call("application/vnd.aifocus.storyboard+json");
    assert.equal(sbRes.status, 200);
    const sb = normalizeStoryboard(await sbRes.json());
    assert.ok(sb && sb.scenes.length >= 3, "storyboard has scenes");
    assert.equal(sb.scenes[0].theme, "title");
    const vttRes = await call("text/vtt");
    assert.equal(vttRes.status, 200);
    const cues = parseVtt(await vttRes.text());
    assert.equal(cues.length, sb.scenes.length, "one VTT cue per scene");
    assert.equal(cues[0].text.includes("<"), false, "tags stripped");
    assert.ok(cuesFromStoryboard(sb).length === sb.scenes.length);
  });
});
