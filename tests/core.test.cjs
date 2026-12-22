const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../extractor-core.js");

test("normalizeInline cleans browser whitespace", () => {
  assert.equal(core.normalizeInline("  Product\u00a0lead  \n  AI  "), "Product lead\nAI");
});

test("sanitizeFilename removes path and reserved filename characters", () => {
  assert.equal(core.sanitizeFilename('Ada / Lovelace: "Profile"'), "Ada Lovelace Profile.md");
  assert.equal(core.sanitizeFilename("Existing.md"), "Existing.md");
});

test("sanitizeFilename strips leading dots and spaces and keeps a fallback name", () => {
  assert.equal(core.sanitizeFilename(".NET 9: What's new?"), "NET 9 What's new.md");
  assert.equal(core.sanitizeFilename(" . .hidden. "), "hidden.md");
  for (const empty of ["...", ". .", ".md", "?"]) assert.equal(core.sanitizeFilename(empty), "page.md");
});

test("yamlQuote escapes values without creating new frontmatter lines", () => {
  assert.equal(core.yamlQuote('A "quoted"\nvalue'), '"A \\"quoted\\"\\nvalue"');
});

test("absoluteUrl resolves relative links and excludes executable URLs", () => {
  assert.equal(core.absoluteUrl("/about", "https://example.com/posts/1"), "https://example.com/about");
  assert.equal(core.absoluteUrl("javascript:alert(1)", "https://example.com"), "");
});

test("cleanMarkdown collapses excessive blank lines", () => {
  assert.equal(core.cleanMarkdown("# Title\n\n\n\nBody   \n"), "# Title\n\nBody\n");
});

function text(value) {
  return { nodeType: 3, nodeValue: value };
}

function el(tagName, children = [], attributes = {}) {
  const node = {
    nodeType: 1,
    tagName,
    childNodes: children,
    hidden: false,
    parentElement: null,
    children,
    getAttribute: (name) => attributes[name] ?? null,
    get textContent() {
      return children.map((child) => (child.nodeType === 3 ? child.nodeValue : child.textContent)).join("");
    }
  };
  children.forEach((child) => {
    if (child.nodeType === 1) child.parentElement = node;
  });
  return node;
}

test("escapeText neutralizes markdown syntax in literal page text", () => {
  assert.equal(core.escapeText("2 * 3 = `six` [a]"), "2 \\* 3 = \\`six\\` \\[a\\]");
  assert.equal(core.escapeText("# not a heading"), "\\# not a heading");
  assert.equal(core.escapeText("- not a list"), "\\- not a list");
  assert.equal(core.escapeText("1. not a list"), "1\\. not a list");
  assert.equal(core.escapeText("> not a quote"), "\\> not a quote");
  assert.equal(core.escapeText("Plain words, C# and #hashtags"), "Plain words, C# and #hashtags");
});

test("elementToMarkdown escapes plain text but keeps markdown from real elements and code", () => {
  const root = el("DIV", [
    el("P", [text("# Literal "), el("STRONG", [text("bold *star*")]), text(" and [link] text")]),
    el("P", [el("A", [text("see [1]")], { href: "https://example.com/a" })]),
    el("H2", [text("Q&A * notes")]),
    el("PRE", [text("# code *stays* [raw]")]),
    el("P", [el("CODE", [text("a*b")])]),
    el("UL", [el("LI", [text("- nested marker")])])
  ]);

  assert.equal(
    core.elementToMarkdown(root, "https://example.com"),
    [
      "\\# Literal **bold \\*star\\*** and \\[link\\] text",
      "",
      "[see \\[1\\]](https://example.com/a)",
      "",
      "## Q&A \\* notes",
      "",
      "```",
      "# code *stays* [raw]",
      "```",
      "",
      "`a*b`",
      "",
      "- \\- nested marker",
      ""
    ].join("\n")
  );
});
