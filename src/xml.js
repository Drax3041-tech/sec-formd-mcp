/**
 * Lightweight, zero-dependency, workerd-compatible XML parser for SEC EDGAR filings.
 * Uses a stack-based tokenizer (no DOMParser / Node-only modules / regex hacks).
 */

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Decode standard XML named and numeric character references in a single pass
 * so double-encoded entities like `&amp;lt;` become `&lt;` (not `<`).
 * @param {string} input
 * @returns {string}
 */
export function decodeXmlEntities(input) {
  if (!input || !input.includes("&")) return input || "";
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === "#") {
      const codePoint =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
        return match;
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    const resolved = NAMED_ENTITIES[body];
    return resolved !== undefined ? resolved : match;
  });
}

/**
 * Strip namespace prefix (e.g. `ns:tagName` -> `tagName`).
 * @param {string} name
 * @returns {string}
 */
function localName(name) {
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

/**
 * Parse opening-tag attributes (handles double-quoted and single-quoted values).
 * @param {string} attrText
 * @returns {Record<string, string>}
 */
function parseAttributes(attrText) {
  const attrs = {};
  if (!attrText || !attrText.trim()) return attrs;
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[localName(m[1])] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

/**
 * Parse an XML document string into a simple tree node:
 * `{ tag, attrs, text, children }`.
 * Throws an Error on empty, malformed, or unclosed XML.
 * @param {string} xmlInput
 * @returns {{ tag: string, attrs: Record<string, string>, text: string, children: Array<any> }}
 */
export function parseXml(xmlInput) {
  if (typeof xmlInput !== "string" || !xmlInput.trim()) {
    throw new Error("XML input is empty");
  }

  let xml = xmlInput;
  if (xml.charCodeAt(0) === 0xfeff) {
    xml = xml.slice(1);
  }

  const len = xml.length;
  let pos = 0;
  /** @type {Array<{ tag: string, rawTag: string, attrs: Record<string, string>, textParts: string[], children: any[] }>} */
  const stack = [];
  let root = null;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) {
      const trailing = xml.slice(pos);
      if (stack.length > 0 && trailing) {
        stack[stack.length - 1].textParts.push(decodeXmlEntities(trailing));
      }
      break;
    }

    if (lt > pos) {
      const chunk = xml.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1].textParts.push(decodeXmlEntities(chunk));
      }
    }

    // Comment: <!-- ... -->
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) throw new Error("Unterminated XML comment");
      pos = end + 3;
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) throw new Error("Unterminated CDATA section");
      if (stack.length > 0) {
        stack[stack.length - 1].textParts.push(xml.slice(lt + 9, end));
      }
      pos = end + 3;
      continue;
    }

    // Processing instruction / XML declaration: <? ... ?>
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end === -1) throw new Error("Unterminated XML processing instruction");
      pos = end + 2;
      continue;
    }

    // DOCTYPE / declaration: <! ... >
    if (xml.startsWith("<!", lt)) {
      // Handle optional internal subset [...]
      let cursor = lt + 2;
      let bracketDepth = 0;
      let quote = null;
      let closed = false;
      while (cursor < len) {
        const ch = xml[cursor];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "[") {
          bracketDepth++;
        } else if (ch === "]") {
          if (bracketDepth > 0) bracketDepth--;
        } else if (ch === ">" && bracketDepth === 0) {
          pos = cursor + 1;
          closed = true;
          break;
        }
        cursor++;
      }
      if (!closed) throw new Error("Unterminated XML declaration");
      continue;
    }

    // Find closing `>` respecting quoted attribute values
    let gt = -1;
    let quote = null;
    for (let i = lt + 1; i < len; i++) {
      const ch = xml[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = i;
        break;
      }
    }
    if (gt === -1) {
      throw new Error(`Unterminated XML tag at offset ${lt}`);
    }

    const inside = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (!inside) {
      throw new Error(`Empty XML tag at offset ${lt}`);
    }

    // Closing tag: </tag>
    if (inside[0] === "/") {
      const closeRaw = inside.slice(1).trim();
      const closeTag = localName(closeRaw);
      if (stack.length === 0) {
        throw new Error(`Unexpected closing tag </${closeRaw}>`);
      }
      const frame = stack.pop();
      if (frame.tag !== closeTag) {
        throw new Error(`Mismatched closing tag </${closeRaw}>, expected </${frame.rawTag}>`);
      }
      const finalized = {
        tag: frame.tag,
        attrs: frame.attrs,
        text: frame.textParts.join("").trim(),
        children: frame.children,
      };
      if (stack.length > 0) {
        stack[stack.length - 1].children.push(finalized);
      } else {
        root = finalized;
      }
      continue;
    }

    // Opening or self-closing tag
    const selfClosing = inside.endsWith("/");
    const body = selfClosing ? inside.slice(0, -1).trim() : inside;
    const spaceMatch = /^([A-Za-z_][\w:.-]*)([\s\S]*)$/.exec(body);
    if (!spaceMatch) {
      throw new Error(`Invalid XML tag name in <${inside}>`);
    }
    const rawTag = spaceMatch[1];
    const tag = localName(rawTag);
    const attrs = parseAttributes(spaceMatch[2]);

    if (selfClosing) {
      const node = { tag, attrs, text: "", children: [] };
      if (stack.length > 0) {
        stack[stack.length - 1].children.push(node);
      } else {
        root = node;
      }
    } else {
      stack.push({ tag, rawTag, attrs, textParts: [], children: [] });
    }
  }

  if (stack.length > 0) {
    throw new Error(`Unclosed XML tag <${stack[stack.length - 1].rawTag}>`);
  }
  if (!root) {
    throw new Error("No root XML element found");
  }
  return root;
}

/**
 * Find first direct child with matching tag name.
 * @param {any} node
 * @param {string} tagName
 */
export function getChild(node, tagName) {
  if (!node || !Array.isArray(node.children)) return null;
  for (const child of node.children) {
    if (child.tag === tagName) return child;
  }
  return null;
}

/**
 * Find all direct children with matching tag name.
 * @param {any} node
 * @param {string} tagName
 */
export function getChildren(node, tagName) {
  if (!node || !Array.isArray(node.children)) return [];
  return node.children.filter((child) => child.tag === tagName);
}

/**
 * Navigate a path of tag names from `node`, returning the first matched element or null.
 * @param {any} node
 * @param {string[]} path
 */
export function getNode(node, path) {
  let cur = node;
  for (const seg of path) {
    cur = getChild(cur, seg);
    if (!cur) return null;
  }
  return cur;
}

/**
 * Get trimmed text at a nested tag path, or null if missing/empty.
 * @param {any} node
 * @param {string[]} path
 * @returns {string | null}
 */
export function getText(node, path) {
  const target = path.length === 0 ? node : getNode(node, path);
  if (!target) return null;
  const val = typeof target.text === "string" ? target.text.trim() : "";
  return val.length > 0 ? val : null;
}

/**
 * Get all non-empty text values for repeated leaf tags under a parent path.
 * @param {any} node
 * @param {string[]} parentPath
 * @param {string} itemTag
 * @returns {string[]}
 */
export function getTexts(node, parentPath, itemTag) {
  const parent = parentPath.length === 0 ? node : getNode(node, parentPath);
  if (!parent) return [];
  return getChildren(parent, itemTag)
    .map((c) => (typeof c.text === "string" ? c.text.trim() : ""))
    .filter((v) => v.length > 0);
}

/**
 * Parse boolean text ("true"/"false"/"1"/"0") at path.
 * @param {any} node
 * @param {string[]} path
 * @returns {boolean | null}
 */
export function getBool(node, path) {
  const raw = getText(node, path);
  if (raw === null) return null;
  const lower = raw.toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  return null;
}

/**
 * Parse numeric text at path (handles commas/currency symbols; returns null for "Indefinite" or missing).
 * @param {any} node
 * @param {string[]} path
 * @returns {number | null}
 */
export function getNumber(node, path) {
  const raw = getText(node, path);
  if (raw === null) return null;
  if (/^indefinite$/i.test(raw)) return null;
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}
