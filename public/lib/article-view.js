/**
 * CSP-safe article rendering.
 *
 * Parses an HTML string with DOMParser (an inert document: scripts do not run,
 * resources do not load) and rebuilds an allow-listed subset with
 * createElement/textContent. No attributes are copied except validated
 * http(s)/mailto href and numeric colspan/rowspan/start.
 */

const ALLOWED_TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "blockquote", "pre", "code",
  "strong", "em", "b", "i", "a", "table", "thead", "tbody", "tfoot", "tr", "th", "td",
  "caption", "figure", "figcaption", "hr", "br", "dl", "dt", "dd", "sup", "sub", "small",
  "mark", "abbr", "kbd", "samp", "del", "ins", "s", "q", "cite", "time",
]);

const DROP_TAGS = new Set([
  "script", "style", "noscript", "template", "iframe", "object", "embed", "svg", "math",
  "form", "button", "input", "select", "textarea", "nav", "link", "meta", "head", "title",
  "canvas", "video", "audio", "picture", "source", "track", "dialog", "footer", "aside", "base",
]);

const MAX_NODES = 6000;

/**
 * @typedef {{
 *   baseUrl?: string;
 *   shiftHeadings?: boolean;
 *   maxNodes?: number;
 * }} SafeArticleOptions
 * @typedef {{ title: string; nodes: number; truncated: boolean }} SafeArticleResult
 */

/**
 * @param {string | null} raw
 * @param {string} baseUrl
 * @returns {string | null}
 */
export function safeHref(raw, baseUrl) {
  if (!raw) return null;
  try {
    const u = new URL(raw, baseUrl);
    if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:") return u.href;
  } catch {
    // Ignore malformed URLs.
  }
  return null;
}

/**
 * @param {Node} src
 * @param {Node} dest
 * @param {{ baseUrl: string; shift: boolean; max: number; count: number }} ctx
 */
function rebuild(src, dest, ctx) {
  for (const node of Array.from(src.childNodes)) {
    ctx.count += 1;
    if (ctx.count > ctx.max) return;
    if (node.nodeType === Node.TEXT_NODE) {
      dest.appendChild(document.createTextNode(node.textContent || ""));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = /** @type {HTMLElement} */ (node);
    const tag = el.localName;
    if (DROP_TAGS.has(tag)) continue;
    if (tag === "img") {
      const alt = (el.getAttribute("alt") || "").trim();
      const placeholder = document.createElement("span");
      placeholder.className = "img-placeholder";
      placeholder.textContent = alt ? `[Image: ${alt}]` : "[Image]";
      dest.appendChild(placeholder);
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      rebuild(el, dest, ctx);
      continue;
    }
    const outTag = ctx.shift && /^h[1-5]$/.test(tag) ? `h${Number(tag[1]) + 1}` : tag;
    const out = document.createElement(outTag);
    if (tag === "a" && out instanceof HTMLAnchorElement) {
      const href = safeHref(el.getAttribute("href"), ctx.baseUrl);
      if (href) {
        out.href = href;
        out.target = "_blank";
        out.rel = "noopener noreferrer";
      }
    }
    for (const attr of ["colspan", "rowspan", "start"]) {
      const v = el.getAttribute(attr);
      if (v && /^\d{1,3}$/.test(v)) out.setAttribute(attr, v);
    }
    rebuild(el, out, ctx);
    dest.appendChild(out);
  }
}

/**
 * Build a safe DocumentFragment from an HTML string. Picks <article>, then
 * <main>, then <body> as the content root.
 * @param {string} htmlText
 * @param {SafeArticleOptions} [opts]
 * @returns {SafeArticleResult & { fragment: DocumentFragment }}
 */
export function htmlToSafeFragment(htmlText, opts = {}) {
  const parsed = new DOMParser().parseFromString(htmlText, "text/html");
  const root = parsed.querySelector("article") || parsed.querySelector("main") || parsed.body;
  const fragment = document.createDocumentFragment();
  const ctx = {
    baseUrl: opts.baseUrl || window.location.href,
    shift: opts.shiftHeadings !== false,
    max: opts.maxNodes ?? MAX_NODES,
    count: 0,
  };
  if (root) rebuild(root, fragment, ctx);
  return {
    title: (parsed.title || "").trim(),
    fragment,
    nodes: Math.min(ctx.count, ctx.max),
    truncated: ctx.count > ctx.max,
  };
}

/**
 * Replace `container`'s children with a safe rebuild of `htmlText`.
 * Headings are shifted down one level by default (h1 -> h2) so the host page
 * keeps a single h1; pass `{ shiftHeadings: false }` to keep levels.
 * @param {string} htmlText
 * @param {HTMLElement} container
 * @param {SafeArticleOptions} [opts]
 * @returns {SafeArticleResult}
 */
export function renderSafeArticle(htmlText, container, opts = {}) {
  const { title, fragment, nodes, truncated } = htmlToSafeFragment(htmlText, opts);
  container.replaceChildren(fragment);
  return { title, nodes, truncated };
}
