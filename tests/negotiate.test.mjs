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
  renderSemanticArticleHtml,
  validateRemoteHttpsUrl,
} from "../src/negotiate.ts";
import worker from "../src/worker.ts";

function createMockEnv() {
  return {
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
}

const mockCtx = {
  waitUntil() {},
  passThroughOnException() {},
};

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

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

  const unmatched = parseAcceptHeader("video/mp4");
  assert.equal(unmatched.acceptable, false);
  assert.equal(unmatched.q, 0);
});

test("JSON-LD and HTML representations avoid triple prose duplication and report honest payload sizes", async () => {
  assert.equal(BUILTIN_DOCS.length, 3);
  const doc = getBuiltinDoc("hyper-content-negotiation");
  assert.ok(doc, "Expected built-in doc hyper-content-negotiation");

  const canonicalUrl = `https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/${doc.slug}`;
  const html = renderDocAsHtml(doc, canonicalUrl);
  const md = renderDocAsMarkdown(doc);
  const jsonld = renderDocAsJsonLd(doc, canonicalUrl);
  const json = renderDocAsJson(doc);
  const semanticHtml = renderSemanticArticleHtml(doc);

  assert.equal(html.contentType, "text/html; charset=utf-8");
  assert.equal(md.contentType, "text/markdown; charset=utf-8");
  assert.equal(jsonld.contentType, "application/ld+json; charset=utf-8");
  assert.equal(json.contentType, "application/json; charset=utf-8");

  // 1. JSON-LD must NOT duplicate full prose into both hasPart[].text and articleBody
  const parsedJsonLd = JSON.parse(jsonld.body);
  assert.equal(parsedJsonLd["@context"], "https://schema.org");
  assert.equal(parsedJsonLd["@type"], "Article");
  assert.equal(parsedJsonLd.headline, doc.title);
  assert.equal(parsedJsonLd.articleBody, undefined, "JSON-LD must not duplicate prose in articleBody");
  assert.equal(parsedJsonLd.hasPart.length, doc.sections.length);

  // 2. HTML <head> JSON-LD must be metadata-only (no hasPart/articleBody) so body prose appears exactly once
  const ldScriptMatch = html.body.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldScriptMatch, "Expected compact metadata JSON-LD script in HTML head");
  const headJsonLd = JSON.parse(ldScriptMatch[1]);
  assert.equal(headJsonLd.articleBody, undefined, "HTML head JSON-LD must not embed articleBody");
  assert.equal(headJsonLd.hasPart, undefined, "HTML head JSON-LD must not embed hasPart full text");

  // Every paragraph appears exactly once in HTML, JSON-LD, and Markdown
  for (const section of doc.sections) {
    for (const para of section.paragraphs) {
      const probe = para.slice(0, 48);
      assert.equal(countOccurrences(jsonld.body, probe), 1, `Paragraph duplicated in JSON-LD: ${probe}`);
      assert.equal(countOccurrences(html.body, probe), 1, `Paragraph duplicated in HTML: ${probe}`);
      assert.equal(countOccurrences(md.body, probe), 1, `Paragraph duplicated in Markdown: ${probe}`);
    }
  }

  // Honest size relationships (no artificial 17.8 KiB inflation)
  assert.ok(md.byteLength < html.byteLength * 0.5, `Expected markdown (${md.byteLength} B) < 50% of HTML (${html.byteLength} B)`);
  assert.ok(jsonld.byteLength < html.byteLength * 0.65, `Expected JSON-LD (${jsonld.byteLength} B) < 65% of HTML (${html.byteLength} B)`);
  assert.ok(jsonld.byteLength < json.byteLength * 1.3, `Expected JSON-LD (${jsonld.byteLength} B) close to JSON (${json.byteLength} B)`);
  assert.ok(semanticHtml.length < html.byteLength, "Stripped semantic HTML should be smaller than full HTML");

  assert.ok(html.body.includes('rel="alternate" type="text/markdown"'));
  assert.ok(html.body.includes('rel="alternate" type="application/ld+json"'));

  const gzHtml = await measureGzipBytes(html.body);
  const gzMd = await measureGzipBytes(md.body);
  assert.ok(gzMd < gzHtml, `Expected gzipped markdown (${gzMd}) < gzipped html (${gzHtml})`);
});

test("decodeHtmlEntities and extractStructuredFromRemoteHtml preserve code, tables, lists, &mldr;, and punctuation", () => {
  assert.equal(
    decodeHtmlEntities("AT&amp;T &mdash; &#39;quoted&#39; &ldquo;hello&rdquo; &rsquo;s &nbsp; &hellip; &mldr; &#x2192;"),
    "AT&T \u2014 'quoted' \u201chello\u201d \u2019s   \u2026 \u2026 \u2192"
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
      <article>
        <h1>Ignored Duplicate H1 Title</h1>
        <p>That got me thinking&mldr; Clients prefer the highest <code>q</code>.</p>
        <h2>Wire Example</h2>
        <pre><code class="language-http">GET /docs/demo HTTP/1.1
Accept: text/markdown, text/html;q=0.8</code></pre>
        <ul>
          <li>First <code>Accept</code> rule.</li>
          <li>Second rule referencing <a href="/docs/spec">Relative Spec</a>.</li>
        </ul>
        <ol>
          <li>Step one</li>
          <li>Step two</li>
        </ol>
        <table>
          <thead><tr><th>Format</th><th>Media Type</th></tr></thead>
          <tbody>
            <tr><td>Markdown</td><td><code>text/markdown</code></td></tr>
            <tr><td>JSON-LD</td><td><code>application/ld+json</code></td></tr>
          </tbody>
        </table>
        <h3>Edge Constraints</h3>
        <blockquote>Quoted edge constraint note with <a href="https://example.org/ext">External Ref</a>.</blockquote>
        <img src="/diagram.png" alt="Diagram">
      </article>
    </body>
  </html>`;

  const extracted = extractStructuredFromRemoteHtml(sampleHtml, "https://example.com/posts/demo");
  assert.equal(extracted.title, "Sample & Test Article \u2014 Notes");
  assert.equal(extracted.summary, "Summary with 'entities' & facts.");
  assert.equal(extracted.author, "Ada Lovelace");
  assert.deepEqual(extracted.headings, ["Overview", "Wire Example", "Edge Constraints"]);
  assert.ok(!extracted.sections.some((s) => s.paragraphs.join(" ").includes("should not appear")));

  // Verify &mldr; decoded and no stray space before period after <code>q</code>
  const introText = extracted.sections[0].paragraphs[0];
  assert.ok(introText.includes("thinking\u2026"), `Expected decoded ellipsis in: ${introText}`);
  assert.ok(introText.includes("highest q."), `Expected no stray space before period in: ${introText}`);
  assert.ok(!introText.includes("q ."), `Unexpected stray space before period in: ${introText}`);

  // Verify structured blocks preserved in Markdown
  const md = renderDocAsMarkdown(extracted).body;
  assert.ok(md.includes("```http\nGET /docs/demo HTTP/1.1\nAccept: text/markdown, text/html;q=0.8\n```"), "Expected fenced code block in Markdown");
  assert.ok(md.includes("- First Accept rule."), "Expected unordered list item in Markdown");
  assert.ok(md.includes("1. Step one\n2. Step two"), "Expected ordered list in Markdown");
  assert.ok(md.includes("| Format | Media Type |\n| --- | --- |\n| Markdown | text/markdown |"), "Expected GFM table in Markdown");
  assert.ok(md.includes("> Quoted edge constraint note"), "Expected blockquote in Markdown");

  // Verify links and fidelity audit counts
  assert.equal(extracted.links[0].href, "https://example.com/docs/spec");
  assert.equal(extracted.links[1].href, "https://example.org/ext");
  assert.ok(extracted.extractionAudit, "Expected extractionAudit on remote doc");
  assert.equal(extracted.extractionAudit.parser, "structured-fallback");
  assert.equal(extracted.extractionAudit.source.codeBlocks, 1);
  assert.equal(extracted.extractionAudit.retained.codeBlocks, 1);
  assert.equal(extracted.extractionAudit.source.lists, 2);
  assert.equal(extracted.extractionAudit.retained.lists, 2);
  assert.equal(extracted.extractionAudit.source.tables, 1);
  assert.equal(extracted.extractionAudit.retained.tables, 1);
  assert.equal(extracted.extractionAudit.source.images, 1);
  assert.equal(extracted.extractionAudit.fidelityPct, 100);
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

test("Worker negotiates /docs/:slug with Content-Location, strict 406, HEAD, 405, and tight CSP", async () => {
  const mockEnv = createMockEnv();

  // 1. Workbench / includes tight style-src 'self' (no unsafe-inline), frame-ancestors, no-cache
  const rootRes = await worker.fetch(new Request("https://example.workers.dev/"), mockEnv, mockCtx);
  assert.equal(rootRes.status, 200);
  const csp = rootRes.headers.get("Content-Security-Policy") ?? "";
  assert.ok(csp.includes("style-src 'self'"), `Expected strict style-src 'self' in CSP: ${csp}`);
  assert.ok(!csp.includes("'unsafe-inline'"), `Expected no 'unsafe-inline' in workbench CSP: ${csp}`);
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

  // 2. /docs/hyper-content-negotiation with Accept: text/markdown includes Content-Location + Vary + Link
  const mdRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      headers: { Accept: "text/markdown, text/html;q=0.8" },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(mdRes.headers.get("Content-Location"), "/docs/hyper-content-negotiation?format=markdown");
  assert.equal(mdRes.headers.get("Vary"), "Accept, Prefer, Save-Data, Sec-CH-Prefers-Color-Scheme");
  assert.equal(mdRes.headers.get("Accept-CH"), "Sec-CH-Prefers-Color-Scheme");
  assert.equal(mdRes.headers.get("X-Negotiated-Format"), "markdown");
  assert.ok((mdRes.headers.get("Link") ?? "").includes('rel="alternate"'));
  const mdBody = await mdRes.text();
  assert.ok(mdBody.startsWith("---\ntitle:"));

  // 3. HEAD request on /docs/:slug returns 200, headers, and empty body
  const headRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      method: "HEAD",
      headers: { Accept: "application/ld+json" },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("Content-Type"), "application/ld+json; charset=utf-8");
  assert.equal(headRes.headers.get("Content-Location"), "/docs/hyper-content-negotiation?format=jsonld");
  assert.equal(await headRes.text(), "");

  // 4. POST returns 405 Method Not Allowed with Allow header
  const postRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      method: "POST",
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get("Allow"), "GET, HEAD, OPTIONS");

  // 5. OPTIONS returns 204 and exposes Content-Location
  const optRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      method: "OPTIONS",
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(optRes.status, 204);
  assert.ok((optRes.headers.get("Access-Control-Expose-Headers") ?? "").includes("Content-Location"));

  // 6. Unmatched media type falls back to HTML by default, and returns 406 Not Acceptable when ?strict=1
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
  assert.equal(fallbackRes.headers.get("X-Negotiation-Strict"), "false");

  const strict406Res = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation?strict=1", {
      headers: { Accept: "video/mp4" },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(strict406Res.status, 406);
  assert.equal(strict406Res.headers.get("Vary"), "Accept");
  assert.equal(strict406Res.headers.get("X-Negotiation-Acceptable"), "false");
  assert.equal(strict406Res.headers.get("X-Negotiation-Strict"), "true");
  assert.ok((strict406Res.headers.get("Link") ?? "").includes('rel="alternate"'));
  const strict406Body = await strict406Res.json();
  assert.equal(strict406Body.code, "NOT_ACCEPTABLE");
  assert.deepEqual(strict406Body.availableMediaTypes, [
    "text/html",
    "text/markdown",
    "application/ld+json",
    "application/json",
    "image/png",
    "image/svg+xml",
    "audio/wav",
    "text/vtt",
    "application/vnd.aifocus.storyboard+json",
  ]);
  assert.equal(Object.keys(strict406Body.alternates).length, 9);
  assert.ok(strict406Body.alternates.png.endsWith("/docs/hyper-content-negotiation?format=png"));
  assert.ok(strict406Body.deferred["video/mp4"].includes("/api/async-transcode?target=hyper-content-negotiation&accept=video%2Fmp4"));
  const strictLink = strict406Res.headers.get("Link") ?? "";
  for (const type of ["text/markdown", "image/png", "image/svg+xml", "audio/wav", "text/vtt", "application/vnd.aifocus.storyboard+json"]) {
    assert.ok(strictLink.includes(`type="${type}"`), `406 Link must advertise ${type}`);
  }

  // 7. /negotiate blocks SSRF
  const ssrfRes = await worker.fetch(
    new Request("https://example.workers.dev/negotiate?url=https%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data"),
    mockEnv,
    mockCtx
  );
  assert.equal(ssrfRes.status, 400);
  const ssrfBody = await ssrfRes.json();
  assert.equal(ssrfBody.code, "SSRF_BLOCKED");

  // 8. Accept-Prompt is ignored to prevent Vary cache collapse; Vary lists only bounded, enumerated headers
  const promptRes = await worker.fetch(
    new Request("https://example.workers.dev/docs/hyper-content-negotiation", {
      headers: {
        Accept: "text/markdown",
        "Accept-Prompt": "metric units, dark mode, concise bullets",
      },
    }),
    mockEnv,
    mockCtx
  );
  assert.equal(promptRes.status, 200);
  assert.ok((promptRes.headers.get("Vary") ?? "").startsWith("Accept,"));
  assert.ok(!(promptRes.headers.get("Vary") ?? "").includes("Accept-Prompt"));
  assert.equal(promptRes.headers.get("X-Accept-Prompt-Status"), "ignored-to-prevent-vary-collapse");
  assert.ok(Number(promptRes.headers.get("X-Accept-Prompt-Bytes")) > 0);
});

test("Remote /api/compare and /negotiate measure real origin gzip bytes, Content-Location, strict 406, and HEAD", async () => {
  const mockEnv = createMockEnv();
  const sampleRemoteHtml = `<!DOCTYPE html>
  <html lang="en">
    <head>
      <title>Remote Essay &mdash; Demo</title>
      <meta name="description" content="Testing real gzip measurement &amp; extraction.">
      <style>body { margin: 0; font-family: sans-serif; background: #fff; color: #111; }</style>
    </head>
    <body>
      <header><nav><a href="/">Home</a><a href="/about">About</a></nav></header>
      <article>
        <h1>Remote Essay</h1>
        <p>Intro text&mldr; prefers <code>text/markdown</code>.</p>
        <h2>Commands</h2>
        <pre><code class="language-sh">curl -H "Accept: text/markdown" https://remote.example/essay</code></pre>
        <ul><li>One</li><li>Two</li></ul>
        <table><thead><tr><th>Header</th><th>Role</th></tr></thead><tbody><tr><td>Vary</td><td>Cache key</td></tr></tbody></table>
      </article>
    </body>
  </html>`;

  const expectedOriginGzip = await measureGzipBytes(sampleRemoteHtml);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (reqUrl === "https://remote.example/essay") {
      return new Response(sampleRemoteHtml, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    throw new Error(`Unexpected fetch: ${reqUrl}`);
  };

  try {
    const compareRes = await worker.fetch(
      new Request("https://example.workers.dev/api/compare?target=https%3A%2F%2Fremote.example%2Fessay"),
      mockEnv,
      mockCtx
    );
    assert.equal(compareRes.status, 200);
    const compareJson = await compareRes.json();
    assert.equal(compareJson.mode, "remote");
    assert.equal(compareJson.baseline.gzipBytes, expectedOriginGzip, "Remote baseline.gzipBytes must be measured from fetched HTML");
    assert.ok(compareJson.baseline.semanticHtmlBytes > 0);
    assert.equal(typeof compareJson.formats.markdown.gzipSavedPct, "number");
    assert.equal(compareJson.extractionAudit.retained.codeBlocks, 1);
    assert.equal(compareJson.extractionAudit.retained.lists, 1);
    assert.equal(compareJson.extractionAudit.retained.tables, 1);

    const negRes = await worker.fetch(
      new Request("https://example.workers.dev/negotiate?url=https%3A%2F%2Fremote.example%2Fessay", {
        headers: { Accept: "text/markdown" },
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(negRes.status, 200);
    assert.equal(
      negRes.headers.get("Content-Location"),
      "/negotiate?url=https%3A%2F%2Fremote.example%2Fessay&format=markdown"
    );
    assert.equal(negRes.headers.get("X-Extraction-Fidelity-Pct"), "100");
    const negBody = await negRes.text();
    assert.ok(negBody.includes('curl -H "Accept: text/markdown"'));
    assert.ok(negBody.includes("| Header | Role |"));

    const negHeadRes = await worker.fetch(
      new Request("https://example.workers.dev/negotiate?url=https%3A%2F%2Fremote.example%2Fessay", {
        method: "HEAD",
        headers: { Accept: "text/markdown" },
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(negHeadRes.status, 200);
    assert.equal(await negHeadRes.text(), "");

    const negStrictRes = await worker.fetch(
      new Request("https://example.workers.dev/negotiate?url=https%3A%2F%2Fremote.example%2Fessay&strict=1", {
        headers: { Accept: "video/mp4" },
      }),
      mockEnv,
      mockCtx
    );
    assert.equal(negStrictRes.status, 406);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/api/cache-probe measures real HIT/MISS collapse under Vary: Accept vs Vary: Accept, Accept-Prompt", async () => {
  const mockEnv = createMockEnv();

  // 1. Default Node fallback (no caches.default)
  const fallbackProbeRes = await worker.fetch(
    new Request("https://example.workers.dev/api/cache-probe?mode=both&prompt=custom+user+prompt"),
    mockEnv,
    mockCtx
  );
  assert.equal(fallbackProbeRes.status, 200);
  const fallbackProbe = await fallbackProbeRes.json();
  assert.equal(fallbackProbe.cacheBackend, "in-memory-fallback");
  assert.equal(fallbackProbe.coarse.requests, 10);
  assert.equal(fallbackProbe.coarse.hits, 6);
  assert.equal(fallbackProbe.coarse.misses, 4);
  assert.equal(fallbackProbe.coarse.hitRatePct, 60);
  assert.equal(fallbackProbe.coarse.uniqueCacheKeys, 4);

  assert.equal(fallbackProbe.prompt.requests, 10);
  assert.equal(fallbackProbe.prompt.hits, 0);
  assert.equal(fallbackProbe.prompt.misses, 10);
  assert.equal(fallbackProbe.prompt.hitRatePct, 0);
  assert.equal(fallbackProbe.prompt.uniqueCacheKeys, 10);

  // 2. Simulated Cloudflare Workers caches.default backend
  const mapStore = new Map();
  let matchCalls = 0;
  let putCalls = 0;
  const mockCaches = {
    default: {
      async match(req) {
        matchCalls += 1;
        const entry = mapStore.get(req.url);
        return entry ? entry.clone() : undefined;
      },
      async put(req, res) {
        putCalls += 1;
        mapStore.set(req.url, res.clone());
      },
    },
  };

  const originalCachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    value: mockCaches,
    configurable: true,
    writable: true,
  });

  try {
    const cfProbeRes = await worker.fetch(
      new Request("https://example.workers.dev/api/cache-probe?mode=both"),
      mockEnv,
      mockCtx
    );
    assert.equal(cfProbeRes.status, 200);
    const cfProbe = await cfProbeRes.json();
    assert.equal(cfProbe.cacheBackend, "caches.default");
    assert.equal(cfProbe.coarse.hits, 6);
    assert.equal(cfProbe.coarse.misses, 4);
    assert.equal(cfProbe.prompt.hits, 0);
    assert.equal(cfProbe.prompt.misses, 10);
    // 1 canary + 10 coarse + 10 prompt = 21 match calls; 1 canary + 4 coarse misses + 10 prompt misses = 15 put calls
    assert.equal(matchCalls, 21);
    assert.equal(putCalls, 15);
  } finally {
    if (originalCachesDescriptor) {
      Object.defineProperty(globalThis, "caches", originalCachesDescriptor);
    } else {
      delete globalThis.caches;
    }
  }

  // 3. Invalid mode returns 400
  const invalidModeRes = await worker.fetch(
    new Request("https://example.workers.dev/api/cache-probe?mode=bogus"),
    mockEnv,
    mockCtx
  );
  assert.equal(invalidModeRes.status, 400);
});

test("analyzeCacheKeyImpact contrasts coarse Vary: Accept against free-form Accept-Prompt without fake entropy", () => {
  const clean = analyzeCacheKeyImpact("");
  assert.equal(clean.promptProvided, false);
  assert.equal(clean.coarseVaryHeader, "Accept");
  assert.equal(clean.coarseVariantCount, 4);
  assert.equal(clean.promptPolicy, "not-sent");

  const withPrompt = analyzeCacheKeyImpact("metric units, dark mode, concise bullets");
  assert.equal(withPrompt.promptProvided, true);
  assert.equal(withPrompt.coarseVaryHeader, "Accept");
  assert.equal(withPrompt.hypotheticalVaryHeader, "Accept, Accept-Prompt");
  assert.equal(withPrompt.promptPolicy, "ignored-to-prevent-vary-collapse");
  assert.ok(withPrompt.promptBytes > 20);
  assert.equal("estimatedEntropyBits" in withPrompt, false);
});
