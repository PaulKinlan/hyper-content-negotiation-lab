import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import {
  BUILTIN_DOCS,
  applyMinimalPreference,
  getBuiltinDoc,
  parseClientPreferences,
  parseUniversalAccept,
} from "../src/negotiate.ts";
import {
  FONT_GLYPH_COUNT,
  POSTER_HEIGHT,
  POSTER_WIDTH,
  WAV_SAMPLE_RATE,
  adler32,
  buildStoryboard,
  crc32,
  encodePng,
  formatChapterHeader,
  renderPng,
  renderSvg,
  renderVtt,
  renderWav,
  toPrintableAscii,
  wrapText,
  zlibStored,
} from "../src/media.ts";
import worker from "../src/worker.ts";

const ORIGIN = "https://example.workers.dev";
const DOC_PATH = "/docs/hyper-content-negotiation";
const mockCtx = { waitUntil() {}, passThroughOnException() {} };
const mockEnv = {
  ASSETS: {
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === "/app/index.html") {
        return new Response("<!DOCTYPE html><html><title>AnyFormat Reader</title></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (u.pathname === "/app/reader.js") {
        return new Response("export {};", { status: 200, headers: { "Content-Type": "application/javascript" } });
      }
      if (u.pathname === "/index.html") {
        return new Response("<!DOCTYPE html><html><title>Workbench</title></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  },
};

function call(path, init) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), mockEnv, mockCtx);
}

function readU32BE(bytes, off) {
  return ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
}

function parsePngChunks(bytes) {
  const chunks = [];
  let off = 8;
  while (off < bytes.length) {
    const len = readU32BE(bytes, off);
    const type = String.fromCharCode(...bytes.subarray(off + 4, off + 8));
    const data = bytes.subarray(off + 8, off + 8 + len);
    const crc = readU32BE(bytes, off + 8 + len);
    chunks.push({ type, data, crc, crcOk: crc32(bytes.subarray(off + 4, off + 8 + len)) === crc });
    off += 12 + len;
  }
  return chunks;
}

function assertValidPng(bytes, width, height) {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG signature");
  const chunks = parsePngChunks(bytes);
  assert.equal(chunks[0].type, "IHDR");
  assert.equal(chunks[chunks.length - 1].type, "IEND");
  assert.equal(chunks[chunks.length - 1].data.length, 0);
  for (const c of chunks) assert.ok(c.crcOk, `CRC32 mismatch in ${c.type}`);
  const ihdr = chunks[0].data;
  assert.equal(readU32BE(ihdr, 0), width);
  assert.equal(readU32BE(ihdr, 4), height);
  assert.equal(ihdr[8], 8, "bit depth 8");
  assert.equal(ihdr[9], 2, "color type 2 (RGB)");
  const idat = Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => Buffer.from(c.data)));
  assert.ok(idat.length > 0, "IDAT present");
  const raw = inflateSync(idat);
  assert.equal(raw.length, height * (1 + width * 3), "inflated scanlines match IHDR dimensions");
  for (let y = 0; y < height; y += 1) assert.equal(raw[y * (1 + width * 3)], 0, "filter type 0");
  return { chunks, raw };
}

test("crc32 / adler32 / stored zlib match reference values", () => {
  const enc = new TextEncoder();
  assert.equal(crc32(enc.encode("123456789")), 0xcbf43926);
  assert.equal(crc32(enc.encode("IEND")), 0xae426082);
  assert.equal(adler32(enc.encode("Wikipedia")), 0x11e60398);
  const big = new Uint8Array(150_000).map((_, i) => (i * 31) & 0xff);
  const stored = zlibStored(big);
  assert.equal(stored[0], 0x78);
  assert.deepEqual(new Uint8Array(inflateSync(Buffer.from(stored))), big);
});

test("5x7 bitmap font covers printable ASCII and text helpers fold/wrap safely", () => {
  assert.equal(FONT_GLYPH_COUNT, 95);
  assert.equal(toPrintableAscii("\u201cSmart\u201d \u2014 quotes\u2026 caf\u00e9"), '"Smart" - quotes... cafe');
  const lines = wrapText("one two three four five six seven eight nine ten", 10, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => l.length <= 10));
  assert.ok(lines[1].endsWith("..."));
});

test("renderPng emits a decodable 800x520 RGB PNG poster with tEXt metadata", async () => {
  const doc = getBuiltinDoc("hyper-content-negotiation");
  const png = await renderPng(doc, { canonicalUrl: `${ORIGIN}${DOC_PATH}` });
  const { chunks, raw } = assertValidPng(png, POSTER_WIDTH, POSTER_HEIGHT);
  const titleChunk = chunks.find((c) => c.type === "tEXt" && Buffer.from(c.data).toString("latin1").startsWith("Title\0"));
  assert.ok(titleChunk, "tEXt Title chunk");
  // Header band pixel (dark navy) differs from body background (paper) in light theme.
  const px = (x, y) => [...raw.subarray(y * (1 + POSTER_WIDTH * 3) + 1 + x * 3, y * (1 + POSTER_WIDTH * 3) + 4 + x * 3)];
  assert.deepEqual(px(790, 4), [0x1f, 0x2a, 0x44]);
  assert.deepEqual(px(790, 250), [0xf6, 0xf3, 0xec]);

  const dark = await renderPng(doc, { canonicalUrl: `${ORIGIN}${DOC_PATH}`, colorScheme: "dark" });
  const darkRaw = assertValidPng(dark, POSTER_WIDTH, POSTER_HEIGHT).raw;
  assert.deepEqual([...darkRaw.subarray(250 * (1 + POSTER_WIDTH * 3) + 1 + 790 * 3, 250 * (1 + POSTER_WIDTH * 3) + 4 + 790 * 3)], [0x1c, 0x1a, 0x17]);

  const storedPng = await encodePng(2, 2, new Uint8Array(12).fill(200), {}, { compress: false });
  assertValidPng(storedPng, 2, 2);
});

test("renderSvg emits an escaped vector poster card with takeaways and reference badges", () => {
  const doc = {
    ...getBuiltinDoc("hyper-content-negotiation"),
    title: 'Title with <tags> & "quotes"',
  };
  const svg = renderSvg(doc, { canonicalUrl: `${ORIGIN}${DOC_PATH}` });
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.trimEnd().endsWith("</svg>"));
  assert.ok(svg.includes(`viewBox="0 0 ${POSTER_WIDTH} ${POSTER_HEIGHT}"`));
  assert.ok(svg.includes("&lt;tags&gt; &amp; &quot;quotes&quot;"));
  assert.ok(!svg.includes("<tags>"));
  assert.ok(!/<script/i.test(svg));
  assert.ok(svg.includes("REFERENCES"));
  assert.ok(svg.includes("rfc-editor.org"));
  assert.equal((svg.match(/<circle /g) ?? []).length, 4, "four numbered takeaway cards");
});

test("renderWav emits RIFF/WAVE PCM 16-bit mono 16 kHz with matching data length and chapters", () => {
  const doc = getBuiltinDoc("hyper-content-negotiation");
  const wav = renderWav(doc, { canonicalUrl: `${ORIGIN}${DOC_PATH}` });
  const b = wav.bytes;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const str = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  assert.equal(str(0, 4), "RIFF");
  assert.equal(str(8, 4), "WAVE");
  assert.equal(str(12, 4), "fmt ");
  assert.equal(dv.getUint32(16, true), 16);
  assert.equal(dv.getUint16(20, true), 1, "PCM");
  assert.equal(dv.getUint16(22, true), 1, "mono");
  assert.equal(dv.getUint32(24, true), WAV_SAMPLE_RATE);
  assert.equal(dv.getUint32(28, true), WAV_SAMPLE_RATE * 2);
  assert.equal(dv.getUint16(32, true), 2);
  assert.equal(dv.getUint16(34, true), 16);
  assert.equal(str(36, 4), "data");
  const dataLen = dv.getUint32(40, true);
  assert.equal(dataLen, b.byteLength - 44);
  assert.equal(dv.getUint32(4, true), 36 + dataLen);
  assert.equal(dataLen % 2, 0);
  assert.ok(Math.abs(dataLen / 2 / WAV_SAMPLE_RATE - wav.durationSec) < 0.001);
  let nonZero = 0;
  for (let i = 44; i < b.byteLength; i += 2) if (dv.getInt16(i, true) !== 0) nonZero += 1;
  assert.ok(nonZero > dataLen / 8, "audio is not silent");
  assert.equal(wav.chapters.length, 2 + doc.sections.length + 1);
  const header = formatChapterHeader(wav.chapters);
  assert.ok(/^[\x20-\x7e]+$/.test(header));
  assert.ok(header.startsWith("0.0=Opening; "));

  const short = renderWav(doc, { canonicalUrl: `${ORIGIN}${DOC_PATH}`, saveData: true });
  assert.ok(short.durationSec < wav.durationSec, "Save-Data shortens the briefing");
});

test("buildStoryboard + renderVtt produce timed, contiguous scenes and valid WebVTT", () => {
  const doc = getBuiltinDoc("hyper-content-negotiation");
  const sb = buildStoryboard(doc, { canonicalUrl: `${ORIGIN}${DOC_PATH}` });
  assert.equal(sb.version, 1);
  assert.equal(sb.mediaType, "application/vnd.aifocus.storyboard+json");
  assert.equal(sb.scenes[0].theme, "title");
  assert.equal(sb.scenes.at(-1).theme, "outro");
  assert.ok(sb.scenes.some((s) => s.theme === "section"));
  assert.ok(sb.scenes.some((s) => s.theme === "links"));
  let cursor = 0;
  for (const scene of sb.scenes) {
    for (const key of ["duration", "headline", "beat", "narration", "theme"]) assert.ok(key in scene, `scene.${key}`);
    assert.ok(Math.abs(scene.start - cursor) < 0.11, "scenes are contiguous");
    assert.ok(scene.duration >= 3 && scene.duration <= 9);
    cursor = scene.end;
  }
  assert.ok(Math.abs(sb.totalDuration - cursor) < 0.11);

  const vtt = renderVtt(sb);
  assert.ok(vtt.startsWith("WEBVTT"));
  const cues = [...vtt.matchAll(/(\d{2}):(\d{2}):(\d{2})\.(\d{3}) --> (\d{2}):(\d{2}):(\d{2})\.(\d{3})/g)];
  assert.equal(cues.length, sb.scenes.length);
  const toSec = (m, o) => Number(m[o]) * 3600 + Number(m[o + 1]) * 60 + Number(m[o + 2]) + Number(m[o + 3]) / 1000;
  for (const m of cues) assert.ok(toSec(m, 5) > toSec(m, 1));
  assert.equal((vtt.match(/-->/g) ?? []).length, sb.scenes.length, "no stray --> in cue text");
});

test("parseUniversalAccept negotiates media types without disturbing browser defaults", () => {
  assert.equal(parseUniversalAccept("image/png").format, "png");
  assert.equal(parseUniversalAccept("image/*").format, "png");
  assert.equal(parseUniversalAccept("image/svg+xml").format, "svg");
  assert.equal(parseUniversalAccept("audio/*").format, "wav");
  assert.equal(parseUniversalAccept("audio/x-wav").format, "wav");
  assert.equal(parseUniversalAccept("text/vtt").format, "vtt");
  assert.equal(parseUniversalAccept("application/vnd.aifocus.storyboard+json").format, "storyboard");
  assert.equal(
    parseUniversalAccept("text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8").format,
    "html"
  );
  assert.equal(parseUniversalAccept("image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8").format, "svg");
  assert.equal(parseUniversalAccept("text/html", "png").format, "png");
  assert.equal(parseUniversalAccept("text/html", "reel").format, "storyboard");
  assert.equal(parseUniversalAccept("*/*").format, "html");
  const mp4 = parseUniversalAccept("video/mp4");
  assert.equal(mp4.acceptable, false);
});

test("parseClientPreferences reads Prefer, Save-Data, and Sec-CH-Prefers-Color-Scheme", () => {
  const prefs = parseClientPreferences(
    new Headers({ Prefer: "respond-async, return=minimal", "Save-Data": "on", "Sec-CH-Prefers-Color-Scheme": '"dark"' })
  );
  assert.equal(prefs.minimal, true);
  assert.equal(prefs.saveData, true);
  assert.equal(prefs.colorScheme, "dark");
  assert.equal(prefs.colorSchemeSource, "client-hint");
  assert.deepEqual(prefs.preferenceApplied, ["return=minimal"]);
  assert.equal(prefs.hintsReceived.length, 3);

  const query = parseClientPreferences(new Headers(), new URLSearchParams("theme=dark&prefer=minimal"));
  assert.equal(query.colorScheme, "dark");
  assert.equal(query.colorSchemeSource, "query");
  assert.equal(query.minimal, true);

  const none = parseClientPreferences(new Headers());
  assert.equal(none.minimal, false);
  assert.equal(none.colorScheme, "light");

  const doc = getBuiltinDoc("hyper-content-negotiation");
  const min = applyMinimalPreference(doc);
  assert.equal(min.sections.length, doc.sections.length);
  assert.ok(min.sections.every((s) => s.paragraphs.length <= 1 && !s.blocks));
});

test("Worker serves image/png, image/svg+xml, audio/wav, text/vtt, and storyboard via Accept", async () => {
  const pngRes = await call(DOC_PATH, { headers: { Accept: "image/png" } });
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get("Content-Type"), "image/png");
  assert.equal(pngRes.headers.get("Content-Location"), `${DOC_PATH}?format=png`);
  assert.equal(pngRes.headers.get("Vary"), "Accept, Prefer, Save-Data, Sec-CH-Prefers-Color-Scheme");
  assert.equal(pngRes.headers.get("X-Negotiated-Format"), "png");
  assert.equal(pngRes.headers.get("X-Image-Dimensions"), "800x520");
  assert.ok((pngRes.headers.get("Content-Disposition") ?? "").includes('filename="hyper-content-negotiation.png"'));
  const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
  assert.equal(Number(pngRes.headers.get("X-Content-Bytes")), pngBytes.byteLength);
  assertValidPng(pngBytes, 800, 520);

  const svgRes = await call(`${DOC_PATH}?format=svg`);
  assert.equal(svgRes.headers.get("Content-Type"), "image/svg+xml; charset=utf-8");
  assert.ok((svgRes.headers.get("Content-Security-Policy") ?? "").includes("default-src 'none'"));
  assert.ok((await svgRes.text()).startsWith("<svg"));

  const wavRes = await call(DOC_PATH, { headers: { Accept: "audio/wav" } });
  assert.equal(wavRes.headers.get("Content-Type"), "audio/wav");
  const duration = Number(wavRes.headers.get("X-Audio-Duration-Sec"));
  assert.ok(duration > 5);
  assert.ok((wavRes.headers.get("X-Audio-Chapters") ?? "").startsWith("0.0=Opening"));
  const wavBytes = new Uint8Array(await wavRes.arrayBuffer());
  assert.equal(String.fromCharCode(...wavBytes.subarray(0, 4)), "RIFF");
  assert.ok(Math.abs((wavBytes.byteLength - 44) / 2 / 16000 - duration) < 0.001);
  assert.ok((wavRes.headers.get("Access-Control-Expose-Headers") ?? "").includes("X-Audio-Duration-Sec"));

  const vttRes = await call(DOC_PATH, { headers: { Accept: "text/vtt" } });
  assert.equal(vttRes.headers.get("Content-Type"), "text/vtt; charset=utf-8");
  assert.ok((await vttRes.text()).startsWith("WEBVTT"));

  const sbRes = await call(DOC_PATH, { headers: { Accept: "application/vnd.aifocus.storyboard+json" } });
  assert.equal(sbRes.headers.get("Content-Type"), "application/vnd.aifocus.storyboard+json; charset=utf-8");
  const sb = await sbRes.json();
  assert.ok(sb.scenes.length >= 4);
  assert.equal(Number(sbRes.headers.get("X-Storyboard-Scenes")), sb.scenes.length);

  const headRes = await call(DOC_PATH, { method: "HEAD", headers: { Accept: "image/png" } });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("Content-Type"), "image/png");
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  const strictPng = await call(`${DOC_PATH}?strict=1`, { headers: { Accept: "image/png" } });
  assert.equal(strictPng.status, 200, "image/png is acceptable in strict mode");
});

test("Reactive negotiation returns 300 Multiple Choices with Link alternates and real byte costs", async () => {
  const res = await call(`${DOC_PATH}?mode=reactive`);
  assert.equal(res.status, 300);
  const link = res.headers.get("Link") ?? "";
  assert.ok(link.includes('type="image/png"'));
  assert.ok(link.includes('rel="canonical"'));
  const body = await res.json();
  assert.equal(body.code, "MULTIPLE_CHOICES");
  assert.equal(body.representations.length, 10);
  const png = body.representations.find((r) => r.format === "png");
  assert.equal(png.contentType, "image/png");
  assert.ok(png.bytes > 1000);
  assert.ok(png.url.endsWith(`${DOC_PATH}?format=png`));
  assert.equal(png.cacheable, true);
  const md = body.representations.find((r) => r.format === "markdown");
  assert.ok(md.estTokens > 0);
  const mp4 = body.representations.find((r) => r.format === "mp4");
  assert.equal(mp4.status, 202);
  assert.equal(mp4.kind, "deferred");

  const pngFetch = await call(`${DOC_PATH}?format=png`);
  assert.equal(png.bytes, (await pngFetch.arrayBuffer()).byteLength, "advertised bytes match the real representation");
});

test("Prefer: return=minimal, Save-Data, and Sec-CH-Prefers-Color-Scheme shape the response", async () => {
  const full = await call(DOC_PATH, { headers: { Accept: "text/markdown" } });
  const fullBody = await full.text();
  assert.equal(full.headers.get("Preference-Applied"), null);
  assert.equal(full.headers.get("Accept-CH"), "Sec-CH-Prefers-Color-Scheme");

  const minimal = await call(DOC_PATH, { headers: { Accept: "text/markdown", Prefer: "return=minimal" } });
  const minimalBody = await minimal.text();
  assert.equal(minimal.headers.get("Preference-Applied"), "return=minimal");
  assert.ok(minimalBody.length < fullBody.length * 0.8, "minimal representation is smaller");
  assert.ok((minimal.headers.get("X-Client-Hints-Received") ?? "").includes("Prefer: return=minimal"));

  const saveData = await call(DOC_PATH, { headers: { Accept: "text/markdown", "Save-Data": "on" } });
  assert.equal(saveData.headers.get("X-Client-Hints-Applied"), "save-data");
  assert.ok((await saveData.text()).length < fullBody.length);

  const dark = await call(DOC_PATH, { headers: { Accept: "image/svg+xml", "Sec-CH-Prefers-Color-Scheme": "dark" } });
  assert.equal(dark.headers.get("X-Theme"), "dark");
  assert.equal(dark.headers.get("X-Client-Hints-Applied"), "prefers-color-scheme=dark");
  assert.ok((await dark.text()).includes("#1c1a17"));

  const darkQuery = await call(`${DOC_PATH}?format=png&theme=dark`);
  assert.equal(darkQuery.headers.get("X-Theme"), "dark");

  const opt = await call(DOC_PATH, { method: "OPTIONS" });
  const allow = opt.headers.get("Access-Control-Allow-Headers") ?? "";
  assert.ok(allow.includes("Prefer") && allow.includes("Save-Data"));
  assert.ok((opt.headers.get("Access-Control-Expose-Headers") ?? "").includes("Preference-Applied"));
});

test("Async transcode returns 202 Accepted + Location + Retry-After and completes to a reel manifest", async () => {
  const create = await call("/api/async-transcode?target=hyper-content-negotiation&accept=video/mp4");
  assert.equal(create.status, 202);
  const location = create.headers.get("Location");
  assert.ok(location.startsWith("/api/async-transcode/jobs/"));
  assert.ok(Number(create.headers.get("Retry-After")) >= 1);
  const job = await create.json();
  assert.equal(job.status, "queued");

  const pending = await call(location);
  assert.equal(pending.status, 202);
  assert.ok(Number(pending.headers.get("Retry-After")) >= 1);
  const pendingBody = await pending.json();
  assert.ok(["queued", "processing"].includes(pendingBody.status));

  const realNow = Date.now;
  Date.now = () => realNow() + 10_000;
  try {
    const done = await call(location);
    assert.equal(done.status, 200);
    const manifest = await done.json();
    assert.equal(manifest.status, "completed");
    assert.equal(manifest.progressPct, 100);
    assert.ok(manifest.result.storyboard.endsWith(`${DOC_PATH}?format=storyboard`));
    assert.ok(manifest.result.vtt.endsWith(`${DOC_PATH}?format=vtt`));
    assert.equal(manifest.result.mp4, null);
    assert.ok((done.headers.get("Link") ?? "").includes("application/vnd.aifocus.storyboard+json"));
  } finally {
    Date.now = realNow;
  }

  assert.equal((await call("/api/async-transcode/jobs/not-a-real-job!!")).status, 404);
  assert.equal((await call("/api/async-transcode?target=hyper-content-negotiation&accept=image/png")).status, 400);
  assert.equal((await call("/api/async-transcode?target=https%3A%2F%2F127.0.0.1%2F&accept=video/mp4")).status, 400);
  assert.equal((await call("/api/async-transcode?target=nope&accept=video/mp4")).status, 400);
});

test("Remote /negotiate compiles a fetched page into PNG and storyboard; /api/compare reports mediaFormats", async () => {
  const html = `<!DOCTYPE html><html><head><title>Remote Page</title><meta name="description" content="A remote summary."></head>
    <body><article><h1>Remote Page</h1><p>Intro.</p><h2>First Heading</h2><p>Body one.</p><h2>Second Heading</h2><p>Body two.</p>
    <a href="https://example.org/ref">Ref</a></article></body></html>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u === "https://remote.example/page") {
      return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    throw new Error(`Unexpected fetch ${u}`);
  };
  try {
    const target = encodeURIComponent("https://remote.example/page");
    const png = await call(`/negotiate?url=${target}`, { headers: { Accept: "image/png" } });
    assert.equal(png.status, 200);
    assert.equal(png.headers.get("Content-Location"), `/negotiate?url=${target}&format=png`);
    assert.equal(png.headers.get("X-Source-Url"), "https://remote.example/page");
    assertValidPng(new Uint8Array(await png.arrayBuffer()), 800, 520);

    const sb = await (await call(`/negotiate?url=${target}&format=storyboard`)).json();
    assert.equal(sb.source, "remote");
    assert.ok(sb.scenes.some((s) => s.headline === "First Heading"));

    const reactive = await call(`/negotiate?url=${target}&mode=reactive`);
    assert.equal(reactive.status, 300);

    const strict = await call(`/negotiate?url=${target}&strict=1`, { headers: { Accept: "video/mp4" } });
    assert.equal(strict.status, 406);
    const strictBody = await strict.json();
    assert.equal(strictBody.availableMediaTypes.length, 9);

    const compare = await (await call(`/api/compare?target=${target}`)).json();
    for (const f of ["png", "svg", "wav", "vtt", "storyboard"]) {
      assert.ok(compare.mediaFormats[f].byteLength > 0, `mediaFormats.${f}`);
      assert.ok(compare.mediaFormats[f].gzipBytes > 0);
    }
    assert.ok(compare.curlExamples.png.includes("Accept: image/png"));
    assert.ok(compare.curlExamples.strict406.includes("strict=1"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Workbench CSP allows blob: media and images but keeps scripts and styles self-only", async () => {
  const res = await call("/");
  const csp = res.headers.get("Content-Security-Policy") ?? "";
  assert.equal(
    csp,
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*"
  );
  assert.equal(res.headers.get("Accept-CH"), "Sec-CH-Prefers-Color-Scheme");
  const docs = await (await call("/docs")).json();
  assert.equal(docs.resources.length, BUILTIN_DOCS.length);
  assert.ok(docs.resources[0].alternates.wav.endsWith("?format=wav"));
});

test("/app and /app/ serve the AnyFormat Reader with the strict CSP and no-cache", async () => {
  const expectedCsp =
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*";
  for (const path of ["/app", "/app/", "/app?embed=1"]) {
    const res = await call(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.equal(res.headers.get("Content-Security-Policy"), expectedCsp);
    assert.equal(res.headers.get("X-Frame-Options"), null);
    assert.ok((await res.text()).includes("AnyFormat Reader"));
  }
  const js = await call("/app/reader.js");
  assert.equal(js.status, 200);
  assert.equal(js.headers.get("Cache-Control"), "no-cache");
});
