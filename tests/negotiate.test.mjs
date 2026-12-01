import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILTIN_DOCS,
  analyzeCacheKeyImpact,
  decodeHtmlEntities,
  extractStructuredFromRemoteHtml,
  getBuiltinDoc,
  measureGzipBytes,
  parseAcceptHeader,
  renderDocAsHtml,
  renderDocAsJson,
  renderDocAsJsonLd,
  renderDocAsMarkdown,
  validateRemoteHttpsUrl,
} from "../src/negotiate.ts";
import worker from "../src/worker.ts";

test("parseAcceptHeader handles RFC 9110 q-values, specificity, wildcards, and query overrides", () => {
  const mdOverHtml = parseAcceptHeader("text/markdown, text/html;q=0.8");
  assert.equal(mdOverHtml.format, "markdown");
  assert.equal(mdOverHtml.contentType, "text/markdown; charset=utf-8");
  assert.equal(mdOverHtml.q, 1);

  const wildcard = parseAcceptHeader("*/*");
  assert.equal(wildcard.format, "html");
  assert.equal(wildcard.contentType, "text/html; charset=utf-8");

  const empty = parseAcceptHeader("");
  assert.equal(empty.format, "html");
  assert.equal(empty.source, "default");

  const jsonld = parseAcceptHeader("application/ld+json");
  assert.equal(jsonld.format, "jsonld");
  assert.equal(jsonld.contentType, "application/ld+json; charset=utf-8");

  const json = parseAcceptHeader("application/json");
  assert.equal(json.format, "json");
  assert.equal(json.contentType, "application/json; charset=utf-8");

  const plainText = parseAcceptHeader("text/plain");
  assert.equal(plainText.format, "markdown");

  const browser = parseAcceptHeader("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
  assert.equal(browser.format, "html");

  const higherQ = parseAcceptHeader("text/markdown;q=0.7, application/ld+json;q=0.95");
  assert.equal(higherQ.format, "jsonld");

  const zeroQExclusion = parseAcceptHeader("text/html;q=0, */*;q=0.8");
  assert.equal(zeroQExclusion.format, "markdown");

  const specificityTieBreak = parseAcceptHeader("text/markdown, */*");
  assert.equal(specificityTieBreak.format, "markdown");

  const queryOverride = parseAcceptHeader("text/html, */*;q=0.8", "markdown");
  assert.equal(queryOverride.format, "markdown");
  assert.equal(queryOverride.source, "query");

  const queryJsonLd = parseAcceptHeader("text/html", "jsonld");
  assert.equal(queryJsonLd.format, "jsonld");
  assert.equal(queryJsonLd.source, "query");
});

test("BUILTIN_DOCS contains 3 canonical essays and Markdown/JSON-LD reduce payload size vs HTML", async () => {
  assert.equal(BUILTIN_DOCS.length, 3);
  const doc = getBuiltinDoc("hyper-content-negotiation");
  assert.ok(doc, "Expected built-in doc hyper-content-negotiation");
  assert.ok(doc.headings.length >= 4);
  assert.ok(doc.sections.length >= 4);
  assert.ok(doc.links.length >= 4);
  assert.ok(doc.tags.length >= 3);

  const canonicalUrl = `https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/${doc.slug}`;
  const html = renderDocAsHtml(doc, canonicalUrl);
  const md = renderDocAsMarkdown(doc);
  const jsonld = renderDocAsJsonLd(doc, canonicalUrl);
  const json = renderDocAsJson(doc);

  assert.equal(html.contentType, "text/html; charset=utf-8");
  assert.equal(md.contentType, "text/markdown; charset=utf-8");
  assert.equal(jsonld.contentType, "application/ld+json; charset=utf-8");
  assert.equal(json.contentType, "application/json; charset=utf-8");

  assert.ok(md.byteLength < html.byteLength * 0.45, `Expected markdown (${md.byteLength} B) < 45% of HTML (${html.byteLength} B)`);
  assert.ok(md.estTokens < html.estTokens * 0.45, `Expected markdown tokens (${md.estTokens}) < 45% of HTML tokens (${html.estTokens})`);
  assert.ok(jsonld.byteLength < html.byteLength * 0.5, `Expected JSON-LD (${jsonld.byteLength} B) <= 50% of HTML (${html.byteLength} B)`);
  assert.ok(json.byteLength < html.byteLength, `Expected JSON (${json.byteLength} B) smaller than HTML (${html.byteLength} B)`);

  const parsedJsonLd = JSON.parse(jsonld.body);
  assert.equal(parsedJsonLd["@context"], "https://schema.org");
  assert.equal(parsedJsonLd["@type"], "Article");
  assert.equal(parsedJsonLd.headline, doc.title);

  assert.ok(html.body.includes('rel="alternate" type="text/markdown"'));
  assert.ok(html.body.includes('rel="alternate" type="application/ld+json"'));

  const gzHtml = await measureGzipBytes(html.body);
  const gzMd = await measureGzipBytes(md.body);
  assert.ok(gzMd < gzHtml, `Expected gzipped markdown (${gzMd}) < gzipped html (${gzHtml})`);
});

test("decodeHtmlEntities and extractStructuredFromRemoteHtml cleanly transform HTML", () => {
  assert.equal(
    decodeHtmlEntities("AT&amp;T &mdash; &#39;quoted&#39; &ldquo;hello&rdquo; &rsquo;s &nbsp; &hellip; &#x2192;"),
    "AT&T \u2014 'quoted' \u201chello\u201d \u2019s   \u2026 \u2192"
  );
  assert.equal(decodeHtmlEntities("&amp;lt;script&amp;gt;"), "&lt;script&gt;");

  const sampleHtml = `<!DOCTYPE html>
  <html>
    <head>
      <title>Sample &amp; Test Article &mdash; Notes</title>
      <meta name="description" content="Summary with &#39;entities&#39; &amp; facts.">
      <meta name="author" content="Ada Lovelace">
      <style>.nav { color: red; }</style>
      <script>const hidden = "should not appear in body";</script>
    </head>
    <body>
      <main>
        <h1>Ignored Duplicate H1 Title</h1>
        <p>Intro paragraph before first subheading &ndash; concise text.</p>
        <h2>Mechanism Details</h2>
        <p>Second paragraph referencing <a href="/docs/spec">Relative Spec</a> and <a href="https://example.org/ext">External Ref</a>.</p>
        <h3>Edge Constraints</h3>
        <blockquote>Quoted edge constraint note.</blockquote>
      </main>
    </body>
  </html>`;

  const extracted = extractStructuredFromRemoteHtml(sampleHtml, "https://example.com/posts/demo");
  assert.equal(extracted.title, "Sample & Test Article \u2014 Notes");
  assert.equal(extracted.summary, "Summary with 'entities' & facts.");
  assert.equal(extracted.author, "Ada Lovelace");
  assert.deepEqual(extracted.headings, ["Overview", "Mechanism Details", "Edge Constraints"]);
  assert.ok(!extracted.sections.some((s) => s.paragraphs.join(" ").includes("should not appear")));
  assert.equal(extracted.links[0].href, "https://example.com/docs/spec");
  assert.equal(extracted.links[1].href, "https://example.org/ext");
});

test("validateRemoteHttpsUrl allows public HTTPS and blocks SSRF targets", () => {
  assert.equal(validateRemoteHttpsUrl("https://aifoc.us/hyper-content-negotiation/").ok, true);
  assert.equal(validateRemoteHttpsUrl("https://schema.org/Article").ok, true);

  const blockedTargets = [
    "http://localhost",
    "http://example.com/test",
    "https://localhost/admin",
    "https://service.local/health",
    "https://metadata.internal/computeMetadata/v1/",
    "https://169.254.169.254/latest/meta-data",
    "https://127.0.0.1/secret",
    "https://10.0.0.1/internal",
    "https://192.168.1.10/router",
    "https://172.16.4.2/db",
    "https://100.64.0.1/cgnat",
    "https://[::1]/loopback",
    "https://[fe80::1]/link-local",
    "https://[fd12:3456:789a::1]/ula",
    "https://[::ffff:127.0.0.1]/mapped",
    "https://user:pass@example.com/auth",
    "https://example.com:8443/alt-port",
    "file:///etc/passwd",
    "https://redis/keys",
  ];

  for (const target of blockedTargets) {
    const result = validateRemoteHttpsUrl(target);
    assert.equal(result.ok, false, `Expected SSRF guard to block ${target}`);
  }
});

test("Worker fetch handler negotiates /docs/:slug, sets Vary/Link/CSP, and blocks SSRF on /negotiate", async () => {
  const mockEnv = {
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/index.html") {
          return new Response("<!DOCTYPE html><html><title>Workbench</title></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        if (u.pathname === "/styles.css") {
          return new Response("body{}", {
            status: 200,
            headers: { "Content-Type": "text/css; charset=utf-8" },
          });
        }
        if (u.pathname === "/app.js" || u.pathname === "/lib/syntax-highlight.js") {
          return new Response("export {};", {
            status: 200,
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    },
  };
  const mockCtx = {
    waitUntil() {},
    passThroughOnException() {},
  };

  // 1. Workbench / includes frame-ancestors CSP, Cache-Control: no-cache, and no X-Frame-Options
  const rootRes = await worker.fetch(new Request("https://example.workers.dev/"), mockEnv, mockCtx);
  assert.equal(rootRes.status, 200);
  const csp = rootRes.headers.get("Content-Security-Policy") ?? "";
  assert.ok(
    csp.includes(
      "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*"
    )
  );
  assert.equal(rootRes.headers.get("Cache-Control"), "no-cache");
  assert.equal(rootRes.headers.get("X-Frame-Options"), null);

  for (const assetPath of ["/index.html", "/styles.css", "/app.js", "/lib/syntax-highlight.js"]) {
    const assetRes = await worker.fetch(
      new Request(`https://example.workers.dev${assetPath}`),
      mockEnv,
      mockCtx
    );
    assert.equal(assetRes.status, 200, `Expected 200 for ${assetPath}`);
    assert.equal(assetRes.headers.get("Cache-Control"), "no-cache", `Expected no-cache on ${assetPath}`);
    assert.equal(assetRes.headers.get("X-Frame-Options"), null, `Expected no X-Frame-Options on ${assetPath}`);
  }

  // 2. /docs/hyper-content-negotiation with Accept: text/markdown
  const mdRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      headers: { Accept: "text/markdown, text/html;q=0.8" },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(mdRes.headers.get("Vary"), "Accept");
  assert.equal(mdRes.headers.get("X-Negotiated-Format"), "markdown");
  assert.ok((mdRes.headers.get("Link") ?? "").includes('rel="alternate"'));
  const mdBody = await mdRes.text();
  assert.ok(mdBody.startsWith("---\ntitle:"));

  // 3. /docs/hyper-content-negotiation with Accept: application/ld+json
  const ldRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      headers: { Accept: "application/ld+json" },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(ldRes.status, 200);
  assert.equal(ldRes.headers.get("Content-Type"), "application/ld+json; charset=utf-8");
  assert.equal(ldRes.headers.get("Vary"), "Accept");
  const ldJson = JSON.parse(await ldRes.text());
  assert.equal(ldJson["@type"], "Article");

  // 4. /api/compare?target=hyper-content-negotiation
  const compareRes = await worker.fetch(
    new Request("https://example.workers.dev/api/compare?target=hyper-content-negotiation"),
    mockEnv,
    mockCtx
  );
  assert.equal(compareRes.status, 200);
  const compareJson = await compareRes.json();
  assert.equal(compareJson.mode, "builtin");
  assert.ok(compareJson.formats.markdown.savedPct > 50);

  // 5. /negotiate blocks SSRF
  const ssrfRes = await worker.fetch(
    new Request("https://example.workers.dev/negotiate?url=https%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data"),
    mockEnv,
    mockCtx
  );
  assert.equal(ssrfRes.status, 400);
  const ssrfBody = await ssrfRes.json();
  assert.equal(ssrfBody.code, "SSRF_BLOCKED");

  // 6. Accept-Prompt is ignored to prevent Vary cache collapse, keeping Vary: Accept
  const promptRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      headers: {
        Accept: "text/markdown",
        "Accept-Prompt": "metric units, dark mode, kitten influence",
      },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(promptRes.status, 200);
  assert.equal(promptRes.headers.get("Vary"), "Accept");
  assert.equal(promptRes.headers.get("X-Accept-Prompt-Status"), "ignored-to-prevent-vary-collapse");
  assert.ok(Number(promptRes.headers.get("X-Accept-Prompt-Bytes")) > 0);

  // 7. Unmatched media type falls back to HTML with X-Negotiation-Acceptable: false
  const fallbackRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      headers: { Accept: "video/mp4" },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(fallbackRes.status, 200);
  assert.equal(fallbackRes.headers.get("X-Negotiated-Format"), "html");
  assert.equal(fallbackRes.headers.get("X-Negotiation-Acceptable"), "false");
});

test("analyzeCacheKeyImpact contrasts coarse Vary: Accept against free-form Accept-Prompt", () => {
  const clean = analyzeCacheKeyImpact("");
  assert.equal(clean.promptProvided, false);
  assert.equal(clean.coarseVaryHeader, "Accept");
  assert.equal(clean.coarseVariantCount, 4);
  assert.equal(clean.promptPolicy, "not-sent");

  const withPrompt = analyzeCacheKeyImpact("metric units, dark mode, kitten influence");
  assert.equal(withPrompt.promptProvided, true);
  assert.equal(withPrompt.coarseVaryHeader, "Accept");
  assert.equal(withPrompt.hypotheticalVaryHeader, "Accept, Accept-Prompt");
  assert.equal(withPrompt.promptPolicy, "ignored-to-prevent-vary-collapse");
  assert.ok(withPrompt.promptBytes > 20);
  assert.ok(withPrompt.estimatedEntropyBits > 50);
});
