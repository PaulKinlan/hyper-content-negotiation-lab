# Hyper Content Negotiation Lab

One canonical URL, nine representations. A Cloudflare Worker that serves any built-in document or any public `https://` page as an article, a PNG poster, an SVG card, a WAV audio briefing, a WebVTT/storyboard movie reel, Markdown, JSON-LD, or JSON, selected through RFC 9110 `Accept` negotiation. The front end is a "Universal Reader" plus a side-by-side comparison of five content negotiation mechanisms.

Live: <https://hyper-content-negotiation-lab.kinlan-test.workers.dev>

Motivating essays:
- [Hyper Content Negotiation](https://aifoc.us/hyper-content-negotiation/)
- [Intercepting the web with an LLM](https://aifoc.us/interception/)
- [Hypermedia](https://aifoc.us/hypermedia/)

Primary specifications:
- [RFC 9110 §12 Content Negotiation](https://www.rfc-editor.org/rfc/rfc9110#section-12) (`Accept`, `300`, `406`, `Vary`)
- [RFC 7240 Prefer Header](https://www.rfc-editor.org/rfc/rfc7240)
- [RFC 8942 HTTP Client Hints](https://www.rfc-editor.org/rfc/rfc8942)
- [PNG Specification (W3C)](https://www.w3.org/TR/png-3/), [RFC 1950 zlib](https://www.rfc-editor.org/rfc/rfc1950)
- [WebVTT (W3C)](https://www.w3.org/TR/webvtt1/)

## Representations

| `Accept` | `?format=` | Output |
| --- | --- | --- |
| `text/html` | `html` | Styled article page |
| `text/markdown` | `markdown` | Markdown + YAML frontmatter |
| `application/ld+json` | `jsonld` | Schema.org `Article` graph |
| `application/json` | `json` | Document model (sections, blocks, links) |
| `image/png` | `png` | 800x520 poster card (5x7 bitmap font, zlib IDAT, CRC32) |
| `image/svg+xml` | `svg` | Vector poster card with takeaways and reference badges |
| `audio/wav` | `wav` | 16-bit mono 16 kHz PCM briefing (`X-Audio-Duration-Sec`, `X-Audio-Chapters`) |
| `text/vtt` | `vtt` | WebVTT captions for the storyboard |
| `application/vnd.aifocus.storyboard+json` | `storyboard` | Timed scenes: `duration`, `headline`, `beat`, `narration`, `theme` |

All media is produced by deterministic TypeScript with no dependencies and no generative model. The audio is tones paced to the text, not speech.

## Negotiation mechanisms

1. **Proactive** — `Accept` selects; responses carry `Vary`, `Content-Location`, and `Link` alternates for all nine formats.
2. **Reactive** — `?mode=reactive` returns `300 Multiple Choices` with every representation's type, real byte size, and cacheability.
3. **Preferences / Client Hints** — `Prefer: return=minimal` and `Save-Data: on` trim payloads (`Preference-Applied`, `X-Client-Hints-Applied`); `Accept-CH: Sec-CH-Prefers-Color-Scheme` (or `?theme=dark`) switches poster themes.
4. **Deferred** — `GET /api/async-transcode?target=...&accept=video/mp4` returns `202 Accepted` + `Location` + `Retry-After`; polling completes to a manifest pointing at the storyboard, captions, and soundtrack. Stateless simulation: job state comes from the timestamp in the job ID. No MP4 is encoded.
5. **Client-mediated** — the page fetches Markdown once and transforms it in the browser.

`?strict=1` with an unmatched type (for example `Accept: video/mp4`) returns `406 Not Acceptable` with `Link` alternates, `availableMediaTypes`, and the deferred job URL.

## Architecture

- `src/negotiate.ts` — RFC 9110 `Accept` parser (text-only `parseAcceptHeader` and multi-modal `parseUniversalAccept`), `Prefer`/Client Hints parsing, text renderers, `HTMLRewriter` extraction with fidelity audit, entity decoding, SSRF URL validation, cache-key analysis.
- `src/media.ts` — PNG encoder (CRC32, Adler-32, `CompressionStream("deflate")` with stored-block fallback), raster canvas + 5x7 font, SVG card, WAV synthesis, storyboard compiler, WebVTT writer.
- `src/worker.ts` — routes:
  - `GET /` — Universal Reader (strict CSP; `frame-ancestors` allowlists `aifoc.us`)
  - `GET /docs/:slug` — canonical negotiated resource
  - `GET /negotiate?url=https://...` — SSRF-guarded remote negotiator (512 KiB bound, 5 s timeout, 2 validated redirects)
  - `GET /api/compare?target=...` — bytes, gzip bytes, and token estimates for all formats
  - `GET /api/cache-probe` — `Vary: Accept` vs `Vary: Accept, Accept-Prompt` HIT/MISS test
  - `GET /api/async-transcode` and `/api/async-transcode/jobs/:id` — deferred job flow
- `public/` — static front end built with DOM APIs only (no `innerHTML`), canvas reel player with `MediaRecorder` `.webm` export.
- `tests/` — Node test runner suites for negotiation, media binary formats, mechanisms, and UI hygiene.

## Verification

```sh
npm install
npm run check   # tsc --noEmit + node --test + wrangler deploy --dry-run
```

## Example `curl` requests

```sh
BASE=https://hyper-content-negotiation-lab.kinlan-test.workers.dev
curl -i -H "Accept: text/markdown" $BASE/docs/hyper-content-negotiation
curl -H "Accept: image/png" -o poster.png $BASE/docs/hyper-content-negotiation
curl -D - -H "Accept: audio/wav" -o briefing.wav $BASE/docs/hyper-content-negotiation
curl -i -H "Accept: text/vtt" $BASE/docs/hyper-content-negotiation
curl -i "$BASE/docs/hyper-content-negotiation?mode=reactive"
curl -i -H "Accept: text/markdown" -H "Prefer: return=minimal" $BASE/docs/hyper-content-negotiation
curl -i "$BASE/api/async-transcode?target=hyper-content-negotiation&accept=video/mp4"
curl -i -H "Accept: video/mp4" "$BASE/docs/hyper-content-negotiation?strict=1"
curl -H "Accept: image/png" -o remote.png "$BASE/negotiate?url=https%3A%2F%2Faifoc.us%2Fhyper-content-negotiation%2F"
```
