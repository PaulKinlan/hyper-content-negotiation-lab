# Hyper Content Negotiation Lab

Interactive HTTP `Accept` content negotiation workbench on Cloudflare Workers, comparing `text/html`, `text/markdown`, `application/ld+json`, and `application/json` payloads served from a single canonical URI.

Motivating essays:
- [Hyper Content Negotiation](https://aifoc.us/hyper-content-negotiation/)
- [Hypermedia](https://aifoc.us/hypermedia/)
- [A link is all you need](https://aifoc.us/a-link-is-all-you-need/)

Primary specifications:
- [RFC 9110 Section 12.5.1 (HTTP Accept)](https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1)
- [Schema.org Article](https://schema.org/Article)

## Architecture

- `src/negotiate.ts`: Pure RFC 9110 `Accept` quality-weight parser, deterministic representation renderers (`html`, `markdown`, `jsonld`, `json`), single-pass HTML entity decoder, structured remote HTML extractor, and SSRF URL validator.
- `src/worker.ts`: Cloudflare Worker serving:
  - `GET /` — interactive HTML workbench with explicit CSP (`frame-ancestors` allowlisting `aifoc.us`)
  - `GET /docs/:slug` — canonical content-negotiated document route (`Vary: Accept`, `Link` alternates, `?format=` override)
  - `GET /negotiate?url=https://...` — SSRF-guarded remote HTML negotiator (512 KiB bounded stream, 5s `AbortController`, max 2 validated redirects)
  - `GET /api/compare?target=...` — payload, gzip, and token (`~chars/4`) telemetry across all 4 formats
- `public/`: Static frontend (`index.html`, `styles.css`, `app.js`) constructed exclusively via DOM APIs (`createElement` and `textContent`, zero `innerHTML`).
- `tests/negotiate.test.mjs`: Node unit tests covering `parseAcceptHeader`, representation size reductions, entity decoding, HTML extraction, and SSRF guard rejections.

## Verification

```sh
npm install
npm run check
```

## Example `curl` Requests

```sh
curl -i -H "Accept: text/markdown" https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/hyper-content-negotiation
curl -i -H "Accept: application/ld+json" https://hyper-content-negotiation-lab.kinlan-test.workers.dev/docs/hyper-content-negotiation
curl -i -H "Accept: text/markdown" "https://hyper-content-negotiation-lab.kinlan-test.workers.dev/negotiate?url=https%3A%2F%2Faifoc.us%2Fhyper-content-negotiation%2F"
```
