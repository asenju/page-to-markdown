(function initializeProfileExportCore(global) {
  "use strict";

  if (global.ProfileExportCore?.elementToMarkdownAsync) {
    if (typeof module !== "undefined" && module.exports) {
      module.exports = global.ProfileExportCore;
    }
    return;
  }

  const SKIPPED_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "CANVAS",
    "OBJECT",
    "EMBED",
    "FORM",
    "INPUT",
    "SELECT",
    "OPTION",
    "TEXTAREA",
    "BUTTON"
  ]);

  const BLOCK_TAGS = new Set([
    "ADDRESS",
    "ARTICLE",
    "ASIDE",
    "DD",
    "DETAILS",
    "DIV",
    "DL",
    "DT",
    "FIGCAPTION",
    "FIGURE",
    "MAIN",
    "SECTION",
    "SUMMARY"
  ]);

  function normalizeInline(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/[\t\r\f\v ]+/g, " ")
      .replace(/ *\n */g, "\n")
      .trim();
  }

  function normalizeForComparison(value) {
    return normalizeInline(value)
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9+#.'& -]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function escapeMarkdown(value) {
    return normalizeInline(value)
      .replace(/\\/g, "\\\\")
      .replace(/([`*_[\]<>])/g, "\\$1");
  }

  // Escapes literal page text so it cannot change the document structure.
  // Markdown generated from real HTML elements is not passed through this.
  function escapeText(value) {
    return escapeLineStart(escapeLiterals(String(value)));
  }

  function escapeLiterals(text) {
    return text.replace(/[\\`*_[\]<~]/g, "\\$&");
  }

  function escapeLineStart(text) {
    return text
      .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
      .replace(/^(\s*)(>|[+-](?=\s)|[-=]{3,})/, "$1\\$2")
      .replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2");
  }

  function yamlQuote(value) {
    return `"${String(value || "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r?\n/g, "\\n")}"`;
  }

  function sanitizeFilename(value) {
    const cleaned = String(value || "page")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/g, "")
      .slice(0, 120);

    const filename = cleaned || "page";
    return /\.md$/i.test(filename) ? filename : `${filename}.md`;
  }

  // Keep code verbatim, including blank lines and the leading spaces of list continuations.
  function* cleanLines(markdown, characters) {
    const lines = String(markdown || "").split("\n");
    let fence = "";
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      if (i && i % 2048 === 0) yield characters;
      let line = lines[i];
      const marker = /^(?:[ \t]*> ?)*[ \t]*(?:[-+*] |\d+[.)] )?(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      } else {
        line = line.trimEnd().replace(/\u00a0/g, " ");
        if (line.startsWith(" ![")) line = line.slice(1);
        if (!line && (!count || !lines[count - 1])) continue;
        if (marker) fence = marker[1];
      }
      lines[count++] = line;
    }
    if (count && !lines[count - 1]) count--;
    lines.length = count;
    return lines.join("\n") + "\n";
  }

  function finish(iterator) {
    let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }

  function cleanMarkdown(markdown) {
    return finish(cleanLines(markdown));
  }

  function stripTracking(url) {
    const hash = url.indexOf("#");
    const query = url.indexOf("?");
    if (query < 0 || (hash >= 0 && hash < query)) return url;
    const params = url.slice(query + 1, hash < 0 ? undefined : hash).split("&");
    const kept = params.filter(pair => {
      let key = pair.split("=", 1)[0];
      try { key = decodeURIComponent(key); } catch { /* Preserve malformed parameters. */ }
      return !/^(utm_.*|fbclid|gclid|dclid|msclkid|trk|trkinfo|mc_cid|mc_eid)$/i.test(key);
    });
    if (kept.length === params.length) return url;
    return url.slice(0, query) + (kept.length ? "?" + kept.join("&") : "") + (hash < 0 ? "" : url.slice(hash));
  }

  function absoluteUrl(value, baseUrl, clean = true) {
    if (!value) return "";
    try {
      const url = new URL(value, baseUrl);
      if (/^(javascript|data|vbscript):$/i.test(url.protocol)) return "";
      return clean ? stripTracking(url.href) : url.href;
    } catch {
      return "";
    }
  }

  const LANDMARKS = new Set(["NAV", "HEADER", "FOOTER", "ASIDE"]);

  function isHiddenElement(element, cleanMode) {
    if (element.hidden || element.getAttribute("aria-hidden") === "true" ||
        /^(navigation|banner|contentinfo)$/.test(element.getAttribute("role"))) return true;
    if (!cleanMode) return false;
    if (LANDMARKS.has(element.tagName)) return true;
    // display:contents has no box of its own but may have visible descendants.
    if (element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const style = element.ownerDocument?.defaultView?.getComputedStyle(element) || element.style;
    if (style?.display === "contents") return false;
    return !!element.checkVisibility || style?.display === "none" || style?.visibility === "hidden" || style?.opacity === "0";
  }

  function ticksFor(text, minimum) {
    let length = minimum;
    if (text.includes("`".repeat(minimum))) {
      for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
    }
    return "`".repeat(length);
  }

  function codeBlock(node, value, settings) {
    const text = value.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    if (!text) return "";
    const fence = ticksFor(text, 3);
    let language = "";
    if (settings.codeLanguage !== false) {
      const code = node.querySelector?.("code");
      const classes = (code?.getAttribute("class") || "") + " " + (node.getAttribute("class") || "");
      language = classes.match(/(?:^|\s)lang(?:uage)?-([a-z0-9_+#.-]+)(?=\s|$)/i)?.[1] || "";
    }
    return "\n\n" + fence + language + "\n" + text + "\n" + fence + "\n\n";
  }

  function integerAttr(node, name, fallback) {
    const value = node.getAttribute(name);
    return value !== null && /^-?\d+$/.test(value) && Number.isSafeInteger(+value) ? +value : fallback;
  }

  // Each table owns its rows. An inner table becomes escaped content of one outer cell.
  function addCell(table, cell, value) {
    const row = table.rows[table.rows.length - 1];
    if (!row) return;
    while (table.spans[row.length] > table.rows.length) row.push("");
    const width = Math.min(1000, Math.max(1, integerAttr(cell, "colspan", 1)));
    const height = Math.max(1, integerAttr(cell, "rowspan", 1));
    for (let i = 0; i < width; i++) {
      if (height > 1) table.spans[row.length] = table.rows.length + height;
      row.push(i ? "" : value.trim().replace(/\n+/g, "<br>").replace(/\|/g, "\\|"));
    }
    table.width = Math.max(table.width, row.length);
  }

  function renderTable({ rows, width }) {
    if (!width) return "";
    const output = [];
    for (const row of rows) {
      if (!row.length) continue;
      output.push("| " + row.join(" | ") + " |" + "  |".repeat(width - row.length));
      if (output.length === 1) output.push("|" + " --- |".repeat(width));
    }
    return "\n\n" + output.join("\n") + "\n\n";
  }

  function format(frame, settings) {
    const { node, tag, baseUrl, table, marker, text } = frame;
    if (tag === "TABLE") return renderTable(table);
    if (table && (tag === "TH" || tag === "TD")) {
      addCell(table, node, text);
      return "";
    }
    if (tag === "PRE") return codeBlock(node, text, settings);
    if (tag === "CODE") {
      const inline = normalizeInline(text);
      const ticks = ticksFor(inline, 1);
      return inline ? ticks + inline + ticks : "";
    }
    if (tag === "BR") return "\n";
    if (tag === "HR") return "\n\n---\n\n";
    if (tag === "IMG") {
      if (settings.images === "drop") return "";
      const alt = escapeMarkdown(node.getAttribute("alt"));
      if (settings.images === "alt") return alt;
      const src = absoluteUrl(node.currentSrc || node.getAttribute("src"), baseUrl, settings.stripTracking);
      return src ? "![" + alt + "](" + src.replace(/\)/g, "%29") + ")" : alt;
    }
    if (!text) return "";
    if (BLOCK_TAGS.has(tag)) return /\S/.test(text) ? "\n" + text + "\n" : "";
    if (tag === "OL" || tag === "UL") return "\n" + text + "\n";
    if (tag === "LI") {
      const body = text.trim();
      if (!body) return "";
      const indent = " ".repeat(marker.length + 1);
      return "\n" + marker + " " + body.replace(/\n/g, "\n" + indent);
    }
    if (tag === "BLOCKQUOTE") {
      const body = cleanMarkdown(text).trimEnd();
      return body ? "\n\n> " + body.replace(/\n/g, "\n> ") + "\n\n" : "";
    }
    if (/^H[1-6]$/.test(tag)) {
      const heading = text.trim();
      return heading ? "\n\n" + "#".repeat(+tag[1]) + " " + heading + "\n\n" : "";
    }
    switch (tag) {
      case "P": return text.trim() ? "\n\n" + text.trim() + "\n\n" : "";
      case "A": {
        const label = text.trim();
        if (!label) return "";
        const href = absoluteUrl(node.getAttribute("href"), baseUrl, settings.stripTracking);
        return href ? "[" + label + "](" + href.replace(/\)/g, "%29") + ")" : label;
      }
      case "STRONG": case "B": return text.trim() ? "**" + text.trim() + "**" : "";
      case "EM": case "I": return text.trim() ? "_" + text.trim() + "_" : "";
      case "DEL": case "S": return text.trim() ? "~~" + text.trim() + "~~" : "";
      default: return text;
    }
  }

  function childrenOf(frame, settings) {
    const { node, tag } = frame;
    if (tag === "IFRAME") {
      try {
        const doc = node.contentDocument;
        if (doc?.body) {
          frame.baseUrl = doc.baseURI || frame.baseUrl;
          return [doc.body];
        }
      } catch { /* Cross-origin and sandboxed frames can deny access. */ }
      settings.warnings?.add("Some embedded content was inaccessible to this tab.");
      return [];
    }
    if (tag === "SLOT") {
      const assigned = node.assignedNodes?.({ flatten: true });
      if (assigned?.length) return assigned;
    }
    return node.shadowRoot?.childNodes || node.childNodes;
  }

  // A single iterative walk powers synchronous callers and cooperative capture.
  // Each stack entry holds the next child and, for ordered lists, the next marker.
  function* walk(element, baseUrl, settings) {
    const stack = [{ children: [element], index: 0, text: "", baseUrl }];
    let visits = 0;
    let characters = 0;
    const range = settings.range;
    while (stack.length) {
      if (++visits % 512 === 0) yield characters;
      const parent = stack[stack.length - 1];
      if (parent.index >= parent.children.length) {
        stack.pop();
        if (!stack.length) return yield* cleanLines(parent.text, characters);
        const output = format(parent, settings);
        if (settings.sections?.has(parent.node)) settings.sections.set(parent.node, cleanMarkdown(output));
        const container = stack[stack.length - 1];
        if (container.tag === "LI" && (parent.tag === "UL" || parent.tag === "OL") && output) {
          container.text = container.text.trimEnd() + "\n" + output.trimStart();
        } else {
          container.text += output;
        }
        continue;
      }
      const node = parent.children[parent.index++];
      if (!node || (range && !range.intersectsNode(node))) continue;
      if (node.nodeType === 3) {
        let value = node.nodeValue || "";
        if (range) value = value.slice(node === range.startContainer ? range.startOffset : 0,
          node === range.endContainer ? range.endOffset : undefined);
        if (value.length <= 65536) {
          parent.text += escapeText(value.replace(/\s+/g, " "));
        } else {
          // Long unbroken text nodes need checkpoints even when the DOM is shallow.
          let escaped = "";
          let space = false;
          for (let i = 0; i < value.length; i += 65536) {
            let piece = value.slice(i, i + 65536).replace(/\s+/g, " ");
            if (space && piece.startsWith(" ")) piece = piece.slice(1);
            if (piece) space = piece.endsWith(" ");
            escaped += escapeLiterals(piece);
            yield characters + Math.min(value.length, i + 65536);
          }
          parent.text += escapeLineStart(escaped);
        }
        characters += value.length;
        continue;
      }
      const tag = node.tagName;
      if (node.nodeType !== 1 && node.nodeType !== 11) continue;
      let marker = "-";
      if (tag === "LI" && parent.tag === "OL") {
        parent.next = integerAttr(node, "value", parent.next);
        marker = parent.next++ + ".";
      }
      if (node.nodeType === 1 && (SKIPPED_TAGS.has(tag) || isHiddenElement(node, settings.cleanMode))) continue;
      const frame = { node, tag, marker, baseUrl: parent.baseUrl, table: parent.table, index: 0, text: "" };
      if (tag === "OL") frame.next = integerAttr(node, "start", 1);
      if (tag === "TABLE") frame.table = { rows: [], spans: [], width: 0 };
      if (tag === "TR" && frame.table) frame.table.rows.push([]);
      if (tag === "PRE" || tag === "CODE") {
        frame.text = node.textContent || "";
        if (range && (node.contains(range.startContainer) || node.contains(range.endContainer))) {
          const part = range.cloneRange();
          if (!node.contains(range.startContainer)) part.setStart(node, 0);
          if (!node.contains(range.endContainer)) part.setEnd(node, node.childNodes.length);
          frame.text = part.toString();
        }
        characters += frame.text.length;
        frame.children = [];
      } else {
        frame.children = childrenOf(frame, settings);
      }
      stack.push(frame);
    }
  }

  function elementToMarkdown(element, baseUrl, settings = {}) {
    if (!element) return "";
    const text = finish(walk(element, baseUrl, settings));
    return text.trim() ? text : "";
  }

  async function elementToMarkdownAsync(element, baseUrl, settings, checkpoint) {
    if (!element) return "";
    const iterator = walk(element, baseUrl, settings);
    for (;;) {
      const step = iterator.next();
      if (step.done) return step.value.trim() ? step.value : "";
      await checkpoint(step.value);
    }
  }

  function textLines(element) {
    return String(element?.innerText || element?.textContent || "")
      .split(/\n+/)
      .map(normalizeInline)
      .filter(Boolean);
  }

  const api = {
    absoluteUrl,
    cleanMarkdown,
    elementToMarkdown,
    elementToMarkdownAsync,
    stripTracking,
    escapeMarkdown,
    escapeText,
    normalizeForComparison,
    normalizeInline,
    sanitizeFilename,
    textLines,
    yamlQuote
  };

  global.ProfileExportCore = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
