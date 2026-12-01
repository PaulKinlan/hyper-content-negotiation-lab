const JS_KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "export",
  "extends",
  "false",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "let",
  "new",
  "null",
  "of",
  "return",
  "switch",
  "throw",
  "true",
  "try",
  "typeof",
  "undefined",
  "var",
  "while",
]);

/**
 * Push a token while ignoring empty values and merging adjacent same-type tokens
 * so the generated DOM stays compact.
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {string} type
 * @param {string} value
 */
function pushToken(tokens, type, value) {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) {
    last.value += value;
  } else {
    tokens.push({ type, value });
  }
}

/**
 * @param {string} src
 * @param {number} start
 * @param {string} quoteChar
 * @returns {number}
 */
function readQuoted(src, start, quoteChar) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += Math.min(2, src.length - i);
      continue;
    }
    if (ch === quoteChar) {
      return i + 1;
    }
    if (quoteChar !== "`" && ch === "\n") {
      return i;
    }
    i += 1;
  }
  return src.length;
}

/**
 * Strictly parse an HTML tag (<tag attr="val">, </tag>, or <!DOCTYPE html>)
 * so JS relational comparisons like `a < b` are never misread as markup.
 * @param {string} src
 * @param {number} start
 */
function tryTokenizeHtmlTag(src, start) {
  if (src[start] !== "<") return null;

  if (src.slice(start, start + 9).toLowerCase() === "<!doctype") {
    const close = src.indexOf(">", start + 9);
    if (close !== -1 && !src.slice(start, close).includes("\n")) {
      return {
        end: close + 1,
        tokens: [{ type: "tag", value: src.slice(start, close + 1) }],
      };
    }
    return null;
  }

  let i = start + 1;
  const isClosing = src[i] === "/";
  if (isClosing) i += 1;

  if (i >= src.length || !/[A-Za-z]/.test(src[i])) return null;
  while (i < src.length && /[A-Za-z0-9-]/.test(src[i])) i += 1;

  if (start > 0 && /[A-Za-z0-9_$]/.test(src[start - 1])) return null;

  /** @type {Array<{ type: string, value: string }>} */
  const out = [{ type: "tag", value: src.slice(start, i) }];

  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === " " || ch === "\t") {
      const wsStart = i;
      while (i < src.length && (src[i] === " " || src[i] === "\t")) i += 1;
      out.push({ type: "plain", value: src.slice(wsStart, i) });
      continue;
    }
    if (ch === ">") {
      out.push({ type: "tag", value: ">" });
      return { end: i + 1, tokens: out };
    }
    if (ch === "/" && src[i + 1] === ">") {
      out.push({ type: "tag", value: "/>" });
      return { end: i + 2, tokens: out };
    }
    if (!isClosing && /[A-Za-z_:]/.test(ch)) {
      const attrStart = i;
      while (i < src.length && /[A-Za-z0-9_.:-]/.test(src[i])) i += 1;
      out.push({ type: "attr", value: src.slice(attrStart, i) });
      while (i < src.length && (src[i] === " " || src[i] === "\t")) {
        out.push({ type: "plain", value: src[i] });
        i += 1;
      }
      if (src[i] === "=") {
        out.push({ type: "plain", value: "=" });
        i += 1;
        while (i < src.length && (src[i] === " " || src[i] === "\t")) {
          out.push({ type: "plain", value: src[i] });
          i += 1;
        }
        const valCh = src[i];
        if (valCh === '"' || valCh === "'") {
          const endStr = readQuoted(src, i, valCh);
          out.push({ type: "str", value: src.slice(i, endStr) });
          i = endStr;
        } else {
          const valStart = i;
          while (i < src.length && /[A-Za-z0-9_.:/-]/.test(src[i])) i += 1;
          if (i === valStart) return null;
          out.push({ type: "str", value: src.slice(valStart, i) });
        }
      }
      continue;
    }
    return null;
  }
  return null;
}

/**
 * @param {string} src
 */
function tokenizeJsAndMarkup(src) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      const end = close === -1 ? src.length : close + 3;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      const end = nl === -1 ? src.length : nl;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? src.length : close + 2;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === '"' || src[i] === "'" || src[i] === "`") {
      const end = readQuoted(src, i, src[i]);
      pushToken(tokens, "str", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === "<") {
      const parsedTag = tryTokenizeHtmlTag(src, i);
      if (parsedTag) {
        for (const t of parsedTag.tokens) {
          pushToken(tokens, t.type, t.value);
        }
        i = parsedTag.end;
        continue;
      }
      pushToken(tokens, "plain", "<");
      i += 1;
      continue;
    }

    if (/[0-9]/.test(src[i]) && (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))) {
      const numMatch = src.slice(i).match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/);
      if (numMatch) {
        pushToken(tokens, "num", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    if (/[A-Za-z_$]/.test(src[i])) {
      const idMatch = src.slice(i).match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
      if (idMatch) {
        const word = idMatch[0];
        const nextChar = src[i + word.length];
        if (JS_KEYWORDS.has(word)) {
          pushToken(tokens, "kw", word);
        } else if (nextChar === "(") {
          pushToken(tokens, "fn", word);
        } else {
          pushToken(tokens, "plain", word);
        }
        i += word.length;
        continue;
      }
    }

    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

/**
 * @param {string} src
 */
function tokenizeHtml(src) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      const end = close === -1 ? src.length : close + 3;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === "<") {
      const parsedTag = tryTokenizeHtmlTag(src, i);
      if (parsedTag) {
        for (const t of parsedTag.tokens) {
          pushToken(tokens, t.type, t.value);
        }
        i = parsedTag.end;
        continue;
      }
    }

    const nextLt = src.indexOf("<", i + 1);
    const end = nextLt === -1 ? src.length : nextLt;
    pushToken(tokens, "plain", src.slice(i, end));
    i = end;
  }

  return tokens;
}

/**
 * @param {string} src
 */
function tokenizeJson(src) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src[i] === '"') {
      const end = readQuoted(src, i, '"');
      const raw = src.slice(i, end);
      let j = end;
      while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1;
      if (src[j] === ":") {
        const inner = raw.slice(1, -1);
        pushToken(tokens, inner.startsWith("@") ? "kw" : "key", raw);
      } else {
        pushToken(tokens, "str", raw);
      }
      i = end;
      continue;
    }

    if ((src[i] === "-" && /[0-9]/.test(src[i + 1] || "")) || /[0-9]/.test(src[i])) {
      const numMatch = src.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        pushToken(tokens, "num", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    if (/[a-z]/.test(src[i]) && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      const kwMatch = src.slice(i).match(/^(?:true|false|null)\b/);
      if (kwMatch) {
        pushToken(tokens, "kw", kwMatch[0]);
        i += kwMatch[0].length;
        continue;
      }
    }

    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

/**
 * @param {string} src
 */
function tokenizeMarkdown(src) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  const lines = src.split("\n");
  let inFrontmatter = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    if (idx > 0) pushToken(tokens, "plain", "\n");
    const line = lines[idx];

    if (idx === 0 && line.trim() === "---") {
      inFrontmatter = true;
      pushToken(tokens, "cm", line);
      continue;
    }

    if (inFrontmatter) {
      if (line.trim() === "---") {
        inFrontmatter = false;
        pushToken(tokens, "cm", line);
        continue;
      }
      const fmMatch = line.match(/^([a-zA-Z0-9_-]+)(:\s*)(.*)$/);
      if (fmMatch) {
        pushToken(tokens, "key", fmMatch[1]);
        pushToken(tokens, "plain", fmMatch[2]);
        pushToken(tokens, "str", fmMatch[3]);
      } else {
        pushToken(tokens, "plain", line);
      }
      continue;
    }

    if (/^#{1,6}\s/.test(line)) {
      pushToken(tokens, "hdr", line);
      continue;
    }

    if (/^>\s?/.test(line)) {
      pushToken(tokens, "cm", line);
      continue;
    }

    const linkRe = /(\[[^\]]+\]\([^)]+\)|`[^`]+`)/g;
    let last = 0;
    let match;
    while ((match = linkRe.exec(line)) !== null) {
      if (match.index > last) {
        pushToken(tokens, "plain", line.slice(last, match.index));
      }
      const tokenText = match[0];
      if (tokenText.startsWith("`")) {
        pushToken(tokens, "fn", tokenText);
      } else {
        const splitIdx = tokenText.indexOf("](");
        pushToken(tokens, "key", tokenText.slice(0, splitIdx + 1));
        pushToken(tokens, "str", tokenText.slice(splitIdx + 1));
      }
      last = match.index + tokenText.length;
    }
    if (last < line.length) {
      pushToken(tokens, "plain", line.slice(last));
    }
  }

  return tokens;
}

const WIRE_INLINE_PATTERN =
  /(\[[0-9:]+\]|https?:\/\/[^\s"'<>]+|\/(?:docs|negotiate|api)\/[^\s|"'<>]*|\b(?:GET|HEAD|POST|OPTIONS)\b|\bHTTP(?:\/1\.[01]|\/2)?\s+[1-5]\d{2}(?:\s+[A-Za-z ]+)?|\b(?:200|204)\b|\b(?:400|403|404|405|415|500|502|504|SSRF_BLOCKED|INVALID_URL|ignored-to-prevent-vary-collapse)\b)/g;

/**
 * @param {string} text
 */
function classifyWireMatch(text) {
  if (text.startsWith("[")) return "cm";
  if (text.startsWith("http://") || text.startsWith("https://") || text.startsWith("/")) {
    return "str";
  }
  if (text === "GET" || text === "HEAD" || text === "POST" || text === "OPTIONS") {
    return "kw";
  }
  if (text.startsWith("HTTP")) {
    return /\b[45]\d{2}\b/.test(text) ? "deny" : "ok";
  }
  if (text === "200" || text === "204") return "ok";
  return "deny";
}

/**
 * @param {string} src
 */
function tokenizeWire(src) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  const lines = src.split("\n");

  for (let idx = 0; idx < lines.length; idx += 1) {
    if (idx > 0) pushToken(tokens, "plain", "\n");
    const line = lines[idx];

    if (/^HTTP\/\d(?:\.\d)?\s+\d{3}/.test(line)) {
      pushToken(tokens, /^HTTP\/\d(?:\.\d)?\s+[45]\d{2}/.test(line) ? "deny" : "ok", line);
      continue;
    }

    let cursor = 0;
    const headerMatch = line.match(/^([A-Za-z0-9-]+)(:\s*)/);
    if (headerMatch) {
      pushToken(tokens, "hdr", headerMatch[1]);
      pushToken(tokens, "plain", headerMatch[2]);
      cursor = headerMatch[0].length;
    }

    const rest = line.slice(cursor);
    WIRE_INLINE_PATTERN.lastIndex = 0;
    let last = 0;
    let match;
    while ((match = WIRE_INLINE_PATTERN.exec(rest)) !== null) {
      if (match.index > last) {
        pushToken(tokens, "plain", rest.slice(last, match.index));
      }
      pushToken(tokens, classifyWireMatch(match[0]), match[0]);
      last = match.index + match[0].length;
    }
    if (last < rest.length) {
      pushToken(tokens, "plain", rest.slice(last));
    }
  }

  return tokens;
}

/**
 * @param {string} src
 */
function tokenizeShell(src) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src[i] === '"' || src[i] === "'") {
      const end = readQuoted(src, i, src[i]);
      pushToken(tokens, "str", src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === "-" && (i === 0 || /\s/.test(src[i - 1]))) {
      const flagMatch = src.slice(i).match(/^--?[A-Za-z0-9-]+/);
      if (flagMatch) {
        pushToken(tokens, "attr", flagMatch[0]);
        i += flagMatch[0].length;
        continue;
      }
    }
    if (i === 0 || src[i - 1] === "\n") {
      const cmdMatch = src.slice(i).match(/^(?:curl|node|npm|npx)\b/);
      if (cmdMatch) {
        pushToken(tokens, "fn", cmdMatch[0]);
        i += cmdMatch[0].length;
        continue;
      }
    }
    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

/**
 * @param {string} source
 * @returns {"js" | "html" | "json" | "markdown" | "wire" | "shell" | "plain"}
 */
export function detectLanguage(source) {
  const src = String(source ?? "");
  const trimmed = src.trim();
  if (!trimmed) return "plain";

  if (trimmed.startsWith("curl ")) return "shell";

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      if (/^\{\s*(?:"[^"]+"\s*:|\})/.test(trimmed)) return "json";
    }
  }

  if (/^<!doctype html/i.test(trimmed) || /^<html\b/i.test(trimmed)) {
    return "html";
  }

  if (trimmed.startsWith("---\n") || /^#\s+/.test(trimmed)) {
    return "markdown";
  }

  if (
    /^HTTP\/\d(?:\.\d)?\s+\d{3}/m.test(trimmed) ||
    /^\[\d{2}:\d{2}:\d{2}\]\s+GET\s+/m.test(trimmed)
  ) {
    return "wire";
  }

  if (
    /(?:^|\n)\s*(?:export\s|import\s|const\s|let\s|async\s|function\s|await\s|\/\/|<!--|<[A-Za-z][A-Za-z0-9-]*[\s>])/.test(
      src
    )
  ) {
    return "js";
  }

  return "plain";
}

/**
 * Tokenize source text losslessly for CSP-safe span-based highlighting.
 * @param {string} source
 * @param {"auto" | "js" | "html" | "json" | "markdown" | "wire" | "shell" | "plain"} [language]
 * @returns {Array<{ type: string, value: string }>}
 */
export function tokenizeCode(source, language = "auto") {
  const src = String(source ?? "");
  if (!src) return [];
  const lang = language === "auto" ? detectLanguage(src) : language;
  if (lang === "json") return tokenizeJson(src);
  if (lang === "html") return tokenizeHtml(src);
  if (lang === "markdown") return tokenizeMarkdown(src);
  if (lang === "wire") return tokenizeWire(src);
  if (lang === "shell") return tokenizeShell(src);
  if (lang === "js") return tokenizeJsAndMarkup(src);
  return [{ type: "plain", value: src }];
}

/**
 * Highlight a <code> element in place using DocumentFragment and text nodes only.
 * @param {HTMLElement | null} codeEl
 * @param {string | null} [sourceText]
 * @param {"auto" | "js" | "html" | "json" | "markdown" | "wire" | "shell" | "plain"} [language]
 */
export function highlightElement(codeEl, sourceText, language = "auto") {
  if (!codeEl) return;
  const text =
    sourceText === undefined || sourceText === null
      ? codeEl.textContent ?? ""
      : String(sourceText);
  const effectiveLang =
    language === "auto"
      ? /** @type {any} */ (codeEl.dataset?.lang || "auto")
      : language;
  const tokens = tokenizeCode(text, effectiveLang);
  const doc = codeEl.ownerDocument;
  const fragment = doc.createDocumentFragment();

  for (const token of tokens) {
    if (token.type === "plain") {
      fragment.appendChild(doc.createTextNode(token.value));
    } else {
      const span = doc.createElement("span");
      span.className = `hl-${token.type}`;
      span.textContent = token.value;
      fragment.appendChild(span);
    }
  }

  codeEl.replaceChildren(fragment);
  if (codeEl.dataset) {
    codeEl.dataset.highlighted = "true";
  }
}
