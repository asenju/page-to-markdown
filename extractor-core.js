(function initializeProfileExportCore(global) {
  "use strict";

  if (global.ProfileExportCore?.markdownDestination) {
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
    "FIELDSET",
    "FIGCAPTION",
    "FIGURE",
    "FORM",
    "LEGEND",
    "MAIN",
    "SECTION",
    "SUMMARY"
  ]);

  const FENCE = /^(?:[ \t]*> ?)*[ \t]*(?:[-+*] |\d+[.)] )?(`{3,}|~{3,})(.*)$/;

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
      .replace(/^[. ]+(md$)?|[. ]+$/gi, "")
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
      const marker = FENCE.exec(line);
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

  function markdownDestination(url) {
    return /[()]/.test(url) ? "<" + url + ">" : url;
  }

  const LANDMARKS = new Set(["NAV", "HEADER", "FOOTER", "ASIDE"]);

  function styleOf(element) {
    return element.ownerDocument?.defaultView?.getComputedStyle(element) || element.style;
  }

  // A closed <details> and content-visibility:auto do not show up here, so their text is kept.
  // "opened" marks a collapsed accordion panel, which counts as shown.
  function isHiddenElement(element, style, cleanMode, opened) {
    if (!opened && (element.hidden || style?.display === "none" || style?.contentVisibility === "hidden" ||
        element.getAttribute("aria-hidden") === "true")) return true;
    if (/^(banner|contentinfo)$/.test(element.getAttribute("role"))) return true;
    if (!cleanMode) return false;
    // Opacity has no effect on display:contents, which has no box of its own.
    return LANDMARKS.has(element.tagName) || element.getAttribute("role") === "navigation" ||
      (!opened && style?.opacity === "0" && style.display !== "contents");
  }

  // Unlike display:none, visibility can be turned back on by a descendant.
  function isInvisible(style, inherited) {
    return style?.visibility ? style.visibility !== "visible" : inherited;
  }

  // The closed panels behind an accordion button in a heading or summary.
  // Menus, dialogs and tabs are not part of the article.
  function accordionPanels(button) {
    if (button.getAttribute("aria-expanded") !== "false" || button.getAttribute("role") === "tab" ||
        !/^(false)?$/.test(button.getAttribute("aria-haspopup") || "")) return [];
    const root = button.getRootNode?.();
    return (button.getAttribute("aria-controls") || "").split(/\s+/)
      .map(id => id && root?.getElementById?.(id))
      .filter(panel => panel && panel.tagName !== "DIALOG" &&
        !/^(dialog|alertdialog|menu|tabpanel)$/.test(panel.getAttribute("role")));
  }

  // textContent limited to the selection and to what the page shows.
  function shownText(node, invisible, revealed, settings) {
    const { range } = settings;
    if (range && !range.intersectsNode(node)) return "";
    if (node.nodeType === 3) {
      if (invisible) return "";
      const value = node.nodeValue || "";
      return range ? value.slice(node === range.startContainer ? range.startOffset : 0,
        node === range.endContainer ? range.endOffset : undefined) : value;
    }
    if (node.nodeType !== 1) return "";
    const style = styleOf(node);
    if (isHiddenElement(node, style, settings.cleanMode)) return "";
    const hide = !revealed && isInvisible(style, invisible);
    return Array.from(node.childNodes, child => shownText(child, hide, revealed, settings)).join("");
  }

  const PREFIX = /^([ \t]*(?:> ?)*[ \t]*(?:(?:[-+*]|\d+\.) )?(?:#{1,6} )?[ \t]*)(.*)$/;

  // Markdown cannot wrap a link or emphasis around blocks. In that case put the
  // markers inside the lines: every line for emphasis, one line for a link.
  function wrapBlocks(label, open, close, linkUrl) {
    const lines = label.split("\n");
    const targets = [];
    let fence = "";
    let blocks = false;
    lines.forEach((line, index) => {
      const marker = FENCE.exec(line);
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      } else if (marker) {
        fence = marker[1];
        blocks = true;
      } else if (!line.trim() || /^\s*(\|.*\||---)$/.test(line)) {
        blocks = true;
      } else {
        const [, prefix, content] = PREFIX.exec(line);
        if (prefix.trim()) blocks = true;
        if (content.trim()) targets.push({ index, prefix, content: content.trimEnd() });
      }
    });
    if (!blocks) return open + label + close;
    const chosen = !linkUrl ? targets :
      targets.length ? [targets.find(target => /# $/.test(target.prefix)) || targets[0]] : [];
    for (const { index, prefix, content } of chosen) lines[index] = prefix + open + content + close;
    // Nothing but code or a table: keep the address on its own line.
    if (linkUrl && !chosen.length) lines.push("", open + linkUrl + close);
    return lines.join("\n");
  }

  // Spaces and line breaks inside an inline tag belong outside its markers.
  function wrap(text, open, close, linkUrl) {
    const label = text.trim();
    if (!label) return text;
    return text.slice(0, text.length - text.trimStart().length) + wrapBlocks(label, open, close, linkUrl) +
      text.slice(text.trimEnd().length);
  }

  // Keeps those outer spaces from doubling up or starting a line.
  function append(frame, output) {
    if (!output) return;
    if (frame.gap && output[0] === " ") output = output.replace(/^ +/, "");
    if (!output) return;
    frame.text += output;
    frame.gap = output[output.length - 1] === " " || output[output.length - 1] === "\n";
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
    if (tag === "TABLE") {
      return frame.invisible && !table.rows.some(row => row.some(Boolean)) ? "" : renderTable(table);
    }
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
      return src ? "![" + alt + "](" + markdownDestination(src) + ")" : alt;
    }
    if (!text) return "";
    if (BLOCK_TAGS.has(tag)) return /\S/.test(text) ? "\n" + text.replace(/^ +/, "") + "\n" : "";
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
        const href = absoluteUrl(node.getAttribute("href"), baseUrl, settings.stripTracking);
        return href ? wrap(text, "[", "](" + markdownDestination(href) + ")", href) : text;
      }
      case "STRONG": case "B": return wrap(text, "**", "**");
      case "EM": case "I": return wrap(text, "_", "_");
      case "DEL": case "S": return wrap(text, "~~", "~~");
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
    const keepButtons = !!element.closest?.("h1, h2, h3, h4, h5, h6, summary");
    const stack = [{ children: [element], index: 0, text: "", baseUrl, keepButtons }];
    let visits = 0;
    let characters = 0;
    const range = settings.range;
    const panels = new Set();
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
          container.text = container.text.trimEnd() + "\n";
          container.gap = true;
          append(container, output.trimStart());
        } else {
          append(container, output);
        }
        continue;
      }
      const node = parent.children[parent.index++];
      if (!node || (range && !range.intersectsNode(node))) continue;
      if (node.nodeType === 3) {
        if (parent.invisible) continue;
        let value = node.nodeValue || "";
        if (range) value = value.slice(node === range.startContainer ? range.startOffset : 0,
          node === range.endContainer ? range.endOffset : undefined);
        if (value.length <= 65536) {
          append(parent, escapeText(value.replace(/\s+/g, " ")));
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
          append(parent, escapeLineStart(escaped));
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
      let style;
      let revealed = parent.revealed;
      if (node.nodeType === 1) {
        if (SKIPPED_TAGS.has(tag) && !(tag === "BUTTON" && parent.keepButtons)) continue;
        style = styleOf(node);
        const opened = panels.has(node);
        if (isHiddenElement(node, style, settings.cleanMode, opened)) continue;
        // Descendants inherit a panel's visibility:hidden, so it cannot be judged inside one.
        if (opened && isInvisible(style, false)) revealed = true;
        if (tag === "BUTTON" && parent.keepButtons) for (const panel of accordionPanels(node)) panels.add(panel);
      }
      const invisible = !revealed && isInvisible(style, parent.invisible);
      if (invisible && /^(IMG|BR|HR|PRE|CODE)$/.test(tag)) continue;
      const frame = { node, tag, marker, invisible, revealed, baseUrl: parent.baseUrl, table: parent.table, index: 0, text: "" };
      frame.keepButtons = parent.keepButtons || /^(H[1-6]|SUMMARY)$/.test(tag);
      if (tag === "OL") frame.next = integerAttr(node, "start", 1);
      if (tag === "TABLE") frame.table = { rows: [], spans: [], width: 0 };
      if (tag === "TR" && frame.table) frame.table.rows.push([]);
      if (tag === "PRE" || tag === "CODE") {
        frame.text = Array.from(node.childNodes, child => shownText(child, false, revealed, settings)).join("");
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
    markdownDestination,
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
