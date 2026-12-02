import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectLanguage,
  tokenizeCode,
} from "../public/lib/syntax-highlight.js";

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
    const appSrc = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
    const htmlSrc = fs.readFileSync(path.join(root, "public/index.html"), "utf8");

    const jsSinkRe =
      /\b(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment|document\.write|eval)\b|\bnew\s+Function\b|\bsrcdoc\b/;
    assert.equal(jsSinkRe.test(hlSrc), false, "syntax-highlight.js must not contain unsafe sinks");
    assert.equal(jsSinkRe.test(appSrc), false, "app.js must not contain unsafe sinks");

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
