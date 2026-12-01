import {
  BUILTIN_DOCS,
  FORMAT_CONTENT_TYPES,
  analyzeCacheKeyImpact,
  estimateTokens,
  extractStructuredFromRemoteHtml,
  getBuiltinDoc,
  measureGzipBytes,
  parseAcceptHeader,
  renderDocAsHtml,
  renderDocAsJson,
  renderDocAsJsonLd,
  renderDocAsMarkdown,
  renderRepresentation,
  validateRemoteHttpsUrl,
  type NegotiatedFormat,
  type RenderedRepresentation,
  type StructuredDoc,
} from "./negotiate.ts";

const MAX_REMOTE_HTML_BYTES = 512 * 1024; // 512 KiB
const REMOTE_FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECT_HOPS = 2;
const USER_AGENT = "hyper-content-negotiation-lab/0.1 (+https://hyper-content-negotiation-lab.kinlan-test.workers.dev)";

const WORKBENCH_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*",
].join("; ");

const DOC_HTML_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*",
].join("; ");

function applySecurityHeaders(headers: Headers, isHtmlDoc = false): void {
  headers.set("Content-Security-Policy", isHtmlDoc ? DOC_HTML_CSP : WORKBENCH_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

function applyCorsHeaders(headers: Headers): void {
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Accept, Accept-Prompt, Content-Type");
  headers.set(
    "Access-Control-Expose-Headers",
    [
      "Vary",
      "Link",
      "X-Negotiated-Format",
      "X-Negotiation-Source",
      "X-Negotiation-Acceptable",
      "X-Matched-Accept-Range",
      "X-Cache-Key-Strategy",
      "X-Accept-Prompt-Status",
      "X-Accept-Prompt-Bytes",
      "X-Content-Bytes",
      "X-Est-Tokens",
      "X-Source-Url",
      "X-Source-Html-Bytes",
      "X-Source-Truncated",
      "X-Negotiated-Bytes",
      "X-Byte-Reduction-Pct",
    ].join(", ")
  );
}

function jsonResponse(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  applySecurityHeaders(headers);
  applyCorsHeaders(headers);
  return new Response(JSON.stringify(payload, null, 2) + "\n", { status, headers });
}

function buildAlternateLinkHeader(baseUrlWithQuery: string): string {
  const sep = baseUrlWithQuery.includes("?") ? "&" : "?";
  return [
    `<${baseUrlWithQuery}${sep}format=markdown>; rel="alternate"; type="text/markdown"`,
    `<${baseUrlWithQuery}${sep}format=jsonld>; rel="alternate"; type="application/ld+json"`,
    `<${baseUrlWithQuery}${sep}format=json>; rel="alternate"; type="application/json"`,
    `<${baseUrlWithQuery}>; rel="canonical"`,
  ].join(", ");
}

interface RemoteFetchSuccess {
  ok: true;
  finalUrl: string;
  html: string;
  bytesRead: number;
  truncated: boolean;
  upstreamStatus: number;
  upstreamContentType: string;
  redirectsFollowed: number;
}

interface RemoteFetchFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
  url: string;
}

async function readStreamBounded(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<{ text: string; bytesRead: number; truncated: boolean }> {
  if (!body) {
    return { text: "", bytesRead: 0, truncated: false };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(combined),
    bytesRead: total,
    truncated,
  };
}

async function fetchRemoteHtmlSafely(rawUrl: string): Promise<RemoteFetchSuccess | RemoteFetchFailure> {
  const initialValidation = validateRemoteHttpsUrl(rawUrl);
  if (!initialValidation.ok) {
    return {
      ok: false,
      status: 400,
      code: initialValidation.code,
      error: initialValidation.error,
      url: rawUrl,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);

  let currentUrl = initialValidation.normalizedUrl;
  let redirectsFollowed = 0;

  try {
    while (true) {
      const upstream = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5,*/*;q=0.1",
        },
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get("Location");
        if (upstream.body) {
          await upstream.body.cancel();
        }
        if (!location) {
          return {
            ok: false,
            status: 502,
            code: "INVALID_REDIRECT",
            error: `Upstream returned HTTP ${upstream.status} without a Location header.`,
            url: currentUrl,
          };
        }
        if (redirectsFollowed >= MAX_REDIRECT_HOPS) {
          return {
            ok: false,
            status: 502,
            code: "TOO_MANY_REDIRECTS",
            error: `Upstream exceeded maximum of ${MAX_REDIRECT_HOPS} redirect hops.`,
            url: currentUrl,
          };
        }

        let nextResolved: string;
        try {
          nextResolved = new URL(location, currentUrl).href;
        } catch {
          return {
            ok: false,
            status: 502,
            code: "INVALID_REDIRECT",
            error: `Upstream returned malformed redirect Location "${location}".`,
            url: currentUrl,
          };
        }

        const hopValidation = validateRemoteHttpsUrl(nextResolved);
        if (!hopValidation.ok) {
          return {
            ok: false,
            status: 400,
            code: hopValidation.code,
            error: `Redirect target blocked by SSRF guard: ${hopValidation.error}`,
            url: nextResolved,
          };
        }

        currentUrl = hopValidation.normalizedUrl;
        redirectsFollowed += 1;
        continue;
      }

      if (!upstream.ok) {
        if (upstream.body) {
          await upstream.body.cancel();
        }
        return {
          ok: false,
          status: 502,
          code: "UPSTREAM_HTTP_ERROR",
          error: `Upstream origin responded with HTTP ${upstream.status} ${upstream.statusText}.`,
          url: currentUrl,
        };
      }

      const contentType = (upstream.headers.get("Content-Type") ?? "text/html").toLowerCase();
      if (
        !contentType.includes("text/html") &&
        !contentType.includes("application/xhtml+xml") &&
        !contentType.includes("text/plain")
      ) {
        if (upstream.body) {
          await upstream.body.cancel();
        }
        return {
          ok: false,
          status: 415,
          code: "UNSUPPORTED_MEDIA_TYPE",
          error: `Expected HTML/XHTML upstream response, got "${contentType}".`,
          url: currentUrl,
        };
      }

      const { text, bytesRead, truncated } = await readStreamBounded(upstream.body, MAX_REMOTE_HTML_BYTES);
      return {
        ok: true,
        finalUrl: currentUrl,
        html: text,
        bytesRead,
        truncated,
        upstreamStatus: upstream.status,
        upstreamContentType: contentType,
        redirectsFollowed,
      };
    }
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      code: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_FETCH_ERROR",
      error: isTimeout
        ? `Remote fetch timed out after ${REMOTE_FETCH_TIMEOUT_MS}ms.`
        : `Remote fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      url: currentUrl,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleDocsRoute(request: Request, url: URL): Promise<Response> {
  const pathRest = url.pathname.replace(/^\/docs\/?/, "").replace(/\/+$/, "");
  if (!pathRest) {
    return jsonResponse(
      {
        resources: BUILTIN_DOCS.map((doc) => ({
          slug: doc.slug,
          title: doc.title,
          canonicalPath: `/docs/${doc.slug}`,
          alternates: {
            html: `/docs/${doc.slug}?format=html`,
            markdown: `/docs/${doc.slug}?format=markdown`,
            jsonld: `/docs/${doc.slug}?format=jsonld`,
            json: `/docs/${doc.slug}?format=json`,
          },
        })),
      },
      200,
      { Vary: "Accept" }
    );
  }

  const doc = getBuiltinDoc(pathRest);
  if (!doc) {
    return jsonResponse(
      {
        error: `Unknown document slug "${pathRest}".`,
        availableSlugs: BUILTIN_DOCS.map((d) => d.slug),
      },
      404,
      { Vary: "Accept" }
    );
  }

  const canonicalUrl = `${url.origin}/docs/${doc.slug}`;
  const negotiation = parseAcceptHeader(request.headers.get("Accept"), url.searchParams.get("format"));
  const rendered = renderRepresentation(doc, negotiation.format, canonicalUrl);
  const cacheAnalysis = analyzeCacheKeyImpact(request.headers.get("Accept-Prompt"));

  const headers = new Headers({
    "Content-Type": rendered.contentType,
    Vary: "Accept",
    "Cache-Control": "public, max-age=60",
    "X-Negotiated-Format": rendered.format,
    "X-Negotiation-Source": negotiation.source,
    "X-Negotiation-Acceptable": String(negotiation.acceptable),
    "X-Matched-Accept-Range": negotiation.matchedRange,
    "X-Cache-Key-Strategy": "coarse-accept (4 variants)",
    "X-Content-Bytes": String(rendered.byteLength),
    "X-Est-Tokens": String(rendered.estTokens),
    Link: buildAlternateLinkHeader(canonicalUrl),
  });
  if (cacheAnalysis.promptProvided) {
    headers.set("X-Accept-Prompt-Status", cacheAnalysis.promptPolicy);
    headers.set("X-Accept-Prompt-Bytes", String(cacheAnalysis.promptBytes));
  }
  applySecurityHeaders(headers, rendered.format === "html");
  applyCorsHeaders(headers);

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(rendered.body, { status: 200, headers });
}

async function handleNegotiateRoute(request: Request, url: URL): Promise<Response> {
  const targetParam = url.searchParams.get("url") ?? "";
  const fetchResult = await fetchRemoteHtmlSafely(targetParam);

  if (!fetchResult.ok) {
    return jsonResponse(
      {
        error: fetchResult.error,
        code: fetchResult.code,
        url: fetchResult.url,
      },
      fetchResult.status,
      { Vary: "Accept" }
    );
  }

  const doc = extractStructuredFromRemoteHtml(fetchResult.html, fetchResult.finalUrl);
  const negotiation = parseAcceptHeader(request.headers.get("Accept"), url.searchParams.get("format"));
  const canonicalProxyUrl = `${url.origin}/negotiate?url=${encodeURIComponent(fetchResult.finalUrl)}`;
  const rendered = renderRepresentation(doc, negotiation.format, fetchResult.finalUrl);
  const cacheAnalysis = analyzeCacheKeyImpact(request.headers.get("Accept-Prompt"));

  const reductionPct =
    fetchResult.bytesRead > 0
      ? Math.round(((fetchResult.bytesRead - rendered.byteLength) / fetchResult.bytesRead) * 1000) / 10
      : 0;

  const headers = new Headers({
    "Content-Type": rendered.contentType,
    Vary: "Accept",
    "Cache-Control": "no-store",
    "X-Negotiated-Format": rendered.format,
    "X-Negotiation-Source": negotiation.source,
    "X-Negotiation-Acceptable": String(negotiation.acceptable),
    "X-Matched-Accept-Range": negotiation.matchedRange,
    "X-Cache-Key-Strategy": "coarse-accept (4 variants)",
    "X-Source-Url": fetchResult.finalUrl,
    "X-Source-Html-Bytes": String(fetchResult.bytesRead),
    "X-Source-Truncated": String(fetchResult.truncated),
    "X-Negotiated-Bytes": String(rendered.byteLength),
    "X-Content-Bytes": String(rendered.byteLength),
    "X-Est-Tokens": String(rendered.estTokens),
    "X-Byte-Reduction-Pct": String(reductionPct),
    Link: buildAlternateLinkHeader(canonicalProxyUrl),
  });
  if (cacheAnalysis.promptProvided) {
    headers.set("X-Accept-Prompt-Status", cacheAnalysis.promptPolicy);
    headers.set("X-Accept-Prompt-Bytes", String(cacheAnalysis.promptBytes));
  }
  applySecurityHeaders(headers, rendered.format === "html");
  applyCorsHeaders(headers);

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(rendered.body, { status: 200, headers });
}

function buildComparisonHeaders(
  format: NegotiatedFormat,
  rendered: RenderedRepresentation,
  canonicalUrl: string,
  sourceHtmlBytes?: number
): Record<string, string> {
  const result: Record<string, string> = {
    "Content-Type": rendered.contentType,
    Vary: "Accept",
    "X-Negotiated-Format": rendered.format,
    "X-Content-Bytes": String(rendered.byteLength),
    "X-Est-Tokens": String(rendered.estTokens),
    Link: buildAlternateLinkHeader(canonicalUrl),
  };
  if (typeof sourceHtmlBytes === "number" && sourceHtmlBytes > 0) {
    const pct = Math.round(((sourceHtmlBytes - rendered.byteLength) / sourceHtmlBytes) * 1000) / 10;
    result["X-Source-Html-Bytes"] = String(sourceHtmlBytes);
    result["X-Negotiated-Bytes"] = String(rendered.byteLength);
    result["X-Byte-Reduction-Pct"] = String(pct);
  }
  if (format === "html") {
    result["Cache-Control"] = "public, max-age=60";
  }
  return result;
}

async function handleCompareRoute(request: Request, url: URL): Promise<Response> {
  const rawTarget = (url.searchParams.get("target") ?? "hyper-content-negotiation").trim();
  const acceptInput = url.searchParams.get("accept") ?? request.headers.get("Accept") ?? "text/markdown";

  let doc: StructuredDoc;
  let mode: "builtin" | "remote" = "builtin";
  let canonicalUrl: string;
  let endpointUrl: string;
  let rawSourceHtmlBytes: number | undefined;
  let rawSourceTokens: number | undefined;
  let rawSourceTruncated = false;

  if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
    mode = "remote";
    const remote = await fetchRemoteHtmlSafely(rawTarget);
    if (!remote.ok) {
      return jsonResponse(
        {
          error: remote.error,
          code: remote.code,
          url: remote.url,
        },
        remote.status
      );
    }
    doc = extractStructuredFromRemoteHtml(remote.html, remote.finalUrl);
    canonicalUrl = remote.finalUrl;
    endpointUrl = `${url.origin}/negotiate?url=${encodeURIComponent(remote.finalUrl)}`;
    rawSourceHtmlBytes = remote.bytesRead;
    rawSourceTokens = estimateTokens(remote.html);
    rawSourceTruncated = remote.truncated;
  } else {
    const slug = rawTarget.replace(/^\/?docs\//, "").replace(/^\/+|\/+$/g, "");
    const builtin = getBuiltinDoc(slug);
    if (!builtin) {
      return jsonResponse(
        {
          error: `Unknown target "${rawTarget}". Provide a built-in slug or an https:// URL.`,
          availableSlugs: BUILTIN_DOCS.map((d) => d.slug),
        },
        404
      );
    }
    doc = builtin;
    canonicalUrl = `${url.origin}/docs/${doc.slug}`;
    endpointUrl = canonicalUrl;
  }

  const representations: Record<NegotiatedFormat, RenderedRepresentation> = {
    html: renderDocAsHtml(doc, canonicalUrl),
    markdown: renderDocAsMarkdown(doc),
    jsonld: renderDocAsJsonLd(doc, canonicalUrl),
    json: renderDocAsJson(doc),
  };

  const [gzipHtml, gzipMarkdown, gzipJsonLd, gzipJson] = await Promise.all([
    measureGzipBytes(representations.html.body),
    measureGzipBytes(representations.markdown.body),
    measureGzipBytes(representations.jsonld.body),
    measureGzipBytes(representations.json.body),
  ]);

  const gzipSizes: Record<NegotiatedFormat, number> = {
    html: gzipHtml,
    markdown: gzipMarkdown,
    jsonld: gzipJsonLd,
    json: gzipJson,
  };

  const baselineBytes = rawSourceHtmlBytes ?? representations.html.byteLength;
  const baselineTokens = rawSourceTokens ?? representations.html.estTokens;
  const baselineGzipBytes = gzipHtml;

  const formatMetrics = (["html", "markdown", "jsonld", "json"] as const).reduce(
    (acc, fmt) => {
      const rep = representations[fmt];
      const savedBytes = baselineBytes - rep.byteLength;
      const savedPct = baselineBytes > 0 ? Math.round((savedBytes / baselineBytes) * 1000) / 10 : 0;
      const tokenSavedPct =
        baselineTokens > 0 ? Math.round(((baselineTokens - rep.estTokens) / baselineTokens) * 1000) / 10 : 0;

      acc[fmt] = {
        format: fmt,
        contentType: rep.contentType,
        byteLength: rep.byteLength,
        gzipBytes: gzipSizes[fmt],
        estTokens: rep.estTokens,
        savedBytes,
        savedPct,
        tokenSavedPct,
        headers: buildComparisonHeaders(fmt, rep, endpointUrl, rawSourceHtmlBytes),
        body: rep.body,
      };
      return acc;
    },
    {} as Record<
      NegotiatedFormat,
      {
        format: NegotiatedFormat;
        contentType: string;
        byteLength: number;
        gzipBytes: number;
        estTokens: number;
        savedBytes: number;
        savedPct: number;
        tokenSavedPct: number;
        headers: Record<string, string>;
        body: string;
      }
    >
  );

  const negotiation = parseAcceptHeader(acceptInput, null);
  const cacheKeyAnalysis = analyzeCacheKeyImpact(
    url.searchParams.get("acceptPrompt") ?? request.headers.get("Accept-Prompt")
  );

  return jsonResponse({
    target: mode === "remote" ? canonicalUrl : doc.slug,
    mode,
    canonicalUrl,
    endpointUrl,
    requestedAccept: acceptInput,
    negotiation: {
      format: negotiation.format,
      contentType: negotiation.contentType,
      matchedRange: negotiation.matchedRange,
      q: negotiation.q,
      source: negotiation.source,
      acceptable: negotiation.acceptable,
      candidates: negotiation.candidates,
    },
    cacheKeyAnalysis,
    doc: {
      slug: doc.slug,
      title: doc.title,
      author: doc.author,
      published: doc.published,
      url: doc.url,
      summary: doc.summary,
      tags: doc.tags,
      headingCount: doc.headings.length,
      sectionCount: doc.sections.length,
      linkCount: doc.links.length,
    },
    baseline: {
      label: mode === "remote" ? "Fetched Origin HTML" : "Canonical HTML Representation",
      byteLength: baselineBytes,
      gzipBytes: mode === "remote" ? undefined : baselineGzipBytes,
      estTokens: baselineTokens,
      truncated: rawSourceTruncated,
    },
    formats: formatMetrics,
    curlExamples: {
      markdown: `curl -i -H "Accept: text/markdown" "${endpointUrl}"`,
      jsonld: `curl -i -H "Accept: application/ld+json" "${endpointUrl}"`,
      json: `curl -i -H "Accept: application/json" "${endpointUrl}"`,
      html: `curl -i -H "Accept: text/html" "${endpointUrl}"`,
    },
  });
}

async function serveWorkbenchHtml(request: Request, env: Env): Promise<Response> {
  const assetUrl = new URL("/index.html", request.url);
  const assetResponse = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
  const headers = new Headers(assetResponse.headers);
  headers.set("Content-Type", FORMAT_CONTENT_TYPES.html);
  headers.set("Cache-Control", "no-cache");
  headers.set(
    "Link",
    `</docs/hyper-content-negotiation>; rel="alternate"; type="text/markdown", </docs/hyper-content-negotiation?format=jsonld>; rel="alternate"; type="application/ld+json"`
  );
  headers.delete("X-Frame-Options");
  applySecurityHeaders(headers, false);
  return new Response(request.method === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    headers,
  });
}

async function serveStaticAsset(request: Request, env: Env, pathname: string): Promise<Response> {
  const assetResponse = await env.ASSETS.fetch(request);
  const headers = new Headers(assetResponse.headers);
  if (
    pathname === "/styles.css" ||
    pathname === "/app.js" ||
    pathname.startsWith("/lib/")
  ) {
    headers.set("Cache-Control", "no-cache");
  }
  headers.delete("X-Frame-Options");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return new Response(request.method === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const start = Date.now();

    try {
      if (request.method === "OPTIONS") {
        const headers = new Headers();
        applyCorsHeaders(headers);
        return new Response(null, { status: 204, headers });
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: `Method ${request.method} not allowed.` }, 405, { Allow: "GET, HEAD, OPTIONS" });
      }

      let response: Response;

      if (url.pathname === "/" || url.pathname === "/index.html") {
        response = await serveWorkbenchHtml(request, env);
      } else if (url.pathname === "/docs" || url.pathname.startsWith("/docs/")) {
        response = await handleDocsRoute(request, url);
      } else if (url.pathname === "/negotiate") {
        response = await handleNegotiateRoute(request, url);
      } else if (url.pathname === "/api/compare") {
        response = await handleCompareRoute(request, url);
      } else if (url.pathname === "/api/docs") {
        response = jsonResponse({ docs: BUILTIN_DOCS });
      } else {
        response = await serveStaticAsset(request, env, url.pathname);
      }

      console.log(
        JSON.stringify({
          message: "request handled",
          method: request.method,
          path: url.pathname,
          status: response.status,
          accept: request.headers.get("Accept") ?? "",
          durationMs: Date.now() - start,
        })
      );

      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: "unhandled worker error",
          path: url.pathname,
          error: message,
        })
      );
      return jsonResponse({ error: "Internal worker error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
