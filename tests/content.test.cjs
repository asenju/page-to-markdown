const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { el } = require("./dom.cjs");
const core = require("../extractor-core.js");
const code = fs.readFileSync(require.resolve("../content.js"), "utf8");
const capture = "PAGE_TO_MARKDOWN_CAPTURE";

function page(main, url = "https://example.org/first", dialog) {
  const listeners = new Set();
  const progress = [];
  const ogTitle = { content: "First note" };
  const body = el("BODY", [main, ...(dialog ? [dialog] : [])]);
  const document = {
    body, title: "First note", baseURI: url,
    querySelector(selector) {
      if (selector.startsWith("main,")) return main;
      if (selector.includes("dialog")) return dialog;
      if (selector.includes("canonical")) return { href: "https://example.org/first" };
      if (selector.includes("og:title")) return ogTitle;
      return body.querySelector(selector);
    },
    querySelectorAll: selector => body.querySelectorAll(selector)
  };
  const runtime = {
    id: "local", sendMessage: async msg => { progress.push(msg); },
    onMessage: {
      addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), hasListener: fn => listeners.has(fn)
    }
  };
  const context = vm.createContext({
    document, location: new URL(url), chrome: { runtime }, ProfileExportCore: core,
    scheduler: { yield: () => new Promise(resolve => setImmediate(resolve)) },
    URL, TextEncoder, performance, clearTimeout, setTimeout, console, getSelection: () => null
  });
  const inject = () => vm.runInContext(code, context);
  inject();
  const send = (message = { type: capture }) => new Promise(resolve => {
    const listener = [...listeners][0];
    const async = listener(message, { id: runtime.id }, resolve);
    if (async !== true) resolve({ ok: false, error: "No reply" });
  });
  return { listeners, context, progress, ogTitle, inject, send, async read(settings) {
    const result = await send({ type: capture, settings });
    assert.equal(result.ok, true, result.error);
    return result.data;
  } };
}

test("the live Open Graph title sets the article display title and default filename", async () => {
  const fixture = page(el("MAIN", [el("H1", ["Article heading"])]));
  const title = "Building Resilient Data Pipelines: A Field Guide";
  fixture.context.document.title = title + " | Example Engineering Blog";
  fixture.ogTitle.content = title;
  const article = await fixture.read();
  assert.equal(article.displayTitle, title);
  assert.equal(article.suggestedFilename, "Building Resilient Data Pipelines A Field Guide.md");
  fixture.ogTitle.content = "Updated title";
  assert.equal((await fixture.read()).displayTitle, "Updated title");
});

test("without an Open Graph title, use the first live h1 before the tab title", async () => {
  const heading = el("H1", ["Rich Page"]);
  const fixture = page(el("MAIN", [heading, el("H1", ["Later heading"])]));
  fixture.ogTitle.content = " ";
  fixture.context.document.title = "Rich Page | Acme Docs";
  const first = await fixture.read();
  assert.equal(first.displayTitle, "Rich Page");
  assert.equal(first.suggestedFilename, "Rich Page.md");
  heading.childNodes[0].nodeValue = "New heading";
  assert.equal((await fixture.read()).displayTitle, "New heading");
});

test("SPA capture reads live title, URL and filename on every call", async () => {
  const fixture = page(el("MAIN", ["note"]));
  await fixture.read();
  fixture.context.document.title = "Second note | Notes";
  fixture.context.location = new URL("https://example.org/second?utm_campaign=s&n=2#part");
  const result = await fixture.read();
  assert.equal(result.displayTitle, "Second note | Notes");
  assert.equal(result.suggestedFilename, "Second note Notes.md");
  assert.ok(result.markdown.includes('source: "https://example.org/second?n=2#part"'));
  assert.doesNotMatch(result.markdown, /First note|utm_campaign/);
  assert.match((await fixture.read({ stripTracking: false })).markdown, /utm_campaign/);
});

test("parentheses in source, link and image URLs stay inside Markdown destinations", async () => {
  const source = "https://example.org/wiki/Mercury_(planet)";
  const main = el("MAIN", [
    el("H2", [el("A", ["Orbit"], { href: "/orbit(1)#data" })]),
    el("IMG", [], { alt: "Map", src: "/map(2).png" })
  ]);
  const { markdown } = await page(main, source).read({ tableOfContents: true });
  assert.ok(markdown.includes(`[${source}](<${source}>)`));
  assert.ok(markdown.includes("## [Orbit](<https://example.org/orbit(1)#data>)"));
  assert.ok(markdown.includes("![Map](<https://example.org/map(2).png>)"));
  assert.ok(markdown.includes("- [Orbit](#orbit)"));
});

test("all 400 articles are captured once in DOM order without ranking by innerText", async () => {
  const cards = Array.from({ length: 400 }, (_, i) => el("ARTICLE", ["FEED-CARD-" + i + " " + "body ".repeat(100)]));
  let reads = 0;
  for (const card of cards) Object.defineProperty(card, "innerText", { get() { reads++; return card.textContent; } });
  const { markdown } = await page(el("MAIN", [el("P", ["lead"]), ...cards])).read();
  assert.deepEqual(markdown.match(/FEED-CARD-\d+/g), cards.map((_, i) => "FEED-CARD-" + i));
  assert.ok(reads <= cards.length);
});

test("full, minimal and absent frontmatter, filename tokens and heading links with duplicates, excluding code", async () => {
  const fixture = page(el("MAIN", [el("H2", ["Intro"]), el("H2", ["Intro"]), el("PRE", ["## Fake"])]));
  const full = await fixture.read();
  assert.match(full.markdown, /page_type: "web_page"/);
  const minimal = await fixture.read({ frontmatter: "minimal", tableOfContents: true, useTemplate: true,
    filenameTemplate: "{site} - {date} - {title}" });
  assert.match(minimal.suggestedFilename, /^example\.org - \d{4}-\d\d-\d\d - First note\.md$/);
  assert.match(minimal.markdown, /^---\ntitle: .+\nsource: .+\n---\n/);
  assert.match(minimal.markdown, /\[Intro\]\(#intro\)[\s\S]*\[Intro\]\(#intro-1\)/);
  assert.doesNotMatch(minimal.markdown, /\(#fake\)/);
  assert.match((await fixture.read({ frontmatter: "none" })).markdown, /^# First note/);
});

test("selection includes only the selected substring and suppresses unrelated profile fields", async () => {
  const para = el("P", ["before selected after"]);
  const node = para.childNodes[0];
  const fixture = page(el("MAIN", [para, el("P", ["unrelated"])]), "https://www.linkedin.com/in/test/");
  const range = { commonAncestorContainer: node, startContainer: node, endContainer: node,
    startOffset: 7, endOffset: 15, intersectsNode: () => true, toString: () => "selected" };
  fixture.context.getSelection = () => ({ rangeCount: 1, isCollapsed: false, getRangeAt: () => range, toString: () => "selected" });
  const selected = await fixture.read();
  assert.match(selected.markdown, /selected/);
  assert.doesNotMatch(selected.markdown, /before|after|unrelated|Profile summary/);
  assert.match((await fixture.read({ selectionOnly: false })).markdown, /before selected after/);
});

test("LinkedIn matches a separate Connected date, keeps the detail panel and captures each structured section once per view", async () => {
  const about = el("SECTION", [el("H2", ["AboutAbout"]), el("P", ["my work"])]);
  const main = el("MAIN", [el("H1", ["Test profile"]), about]);
  const dialog = el("DIV", [el("H3", ["Connected"]), el("SPAN", ["CONNECTED-DATE March 4, 2021"])]);
  const fixture = page(main, "https://www.linkedin.com/in/test/", dialog);
  const result = await fixture.read();
  assert.match(result.markdown, /Connection date:\*\* .*March 4, 2021/);
  assert.match(result.markdown, /### Open detail panel/);
  assert.match(result.markdown, /### About/);
  assert.equal(result.markdown.split("my work").length, 3);
  assert.doesNotMatch(result.warnings.join(" "), /No connection date/);
  dialog.children[1].childNodes[0].nodeValue = "14 mutual connections";
  assert.match((await fixture.read()).markdown, /Connection date:\*\* Not visible/);
});

test("reinjection registers once, recovers lost listeners and does not poison the guard after missing helpers", async () => {
  const fixture = page(el("MAIN", ["ok"]));
  fixture.inject();
  assert.equal(fixture.listeners.size, 1);
  fixture.listeners.clear();
  fixture.inject();
  assert.equal(fixture.listeners.size, 1);
  fixture.listeners.clear();
  delete fixture.context.__PAGE_TO_MARKDOWN_READY__;
  delete fixture.context.ProfileExportCore;
  assert.throws(fixture.inject, /helpers/);
  fixture.context.ProfileExportCore = core;
  fixture.inject();
  assert.equal(fixture.listeners.size, 1);
  await fixture.read();
});

test("large captures send progress, yield, reply on cancel and recover on retry", async () => {
  const fixture = page(el("MAIN", Array.from({ length: 900 }, () => el("P", ["text ".repeat(150)]))));
  const pending = fixture.send({ type: capture, requestId: "job" });
  const cancel = await fixture.send({ type: "PAGE_TO_MARKDOWN_CANCEL", requestId: "job" });
  assert.equal(cancel.ok, true);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error, /cancel/i);
  assert.ok(fixture.progress.some(message => message.requestId === "job"));
  assert.ok((await fixture.read()).markdown.length > 500000);
});

test("preview and bounded transfer chunks reassemble the exact result including the last character", async () => {
  const fixture = page(el("MAIN", ["é".repeat(550000), el("P", ["END"])]));
  const requestId = "large";
  const result = await fixture.send({ type: capture, requestId, preview: true });
  assert.equal(result.ok, true);
  const data = result.data;
  assert.ok(data.markdown.length <= 100000);
  let output = data.markdown;
  while (output.length < data.stats.characters) {
    const chunk = await fixture.send({ type: "PAGE_TO_MARKDOWN_CHUNK", requestId, offset: output.length });
    assert.equal(chunk.ok, true);
    assert.ok(chunk.text.length && chunk.text.length <= 256 * 1024);
    output += chunk.text;
  }
  assert.equal(output.length, data.stats.characters);
  assert.match(output, /é{550000}\n\nEND\n$/);
  assert.equal((await fixture.send({ type: "PAGE_TO_MARKDOWN_CHUNK", requestId, offset: 1 })).ok, false);
});

test("async listener returns true and replies once on extraction errors", async () => {
  const fixture = page(el("MAIN", ["x"]));
  fixture.context.document.querySelector = () => { throw new Error("detached"); };
  const replies = [];
  const held = [...fixture.listeners][0]({ type: capture }, {}, reply => replies.push(reply));
  assert.equal(held, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length, 1);
  assert.match(replies[0].error, /detached/);
});

test("DOM progress also covers multibyte text above 500 KB and stays off when disabled", async () => {
  const fixture = page(el("MAIN", ["漢".repeat(180000)]));
  await fixture.send({ type: capture, requestId: "on" });
  assert.ok(fixture.progress.some(msg => msg.requestId === "on"));
  await fixture.send({ type: capture, requestId: "off", settings: { largePageMode: false } });
  assert.ok(!fixture.progress.some(msg => msg.requestId === "off"));
});

test("multiple main containers use one common root and do not duplicate nested articles", async () => {
  const fixture = page(el("MAIN", [el("ARTICLE", ["first", el("ARTICLE", ["nested"])])]));
  const extra = el("MAIN", [el("ARTICLE", ["second"])]);
  fixture.context.document.body.children.push(extra);
  fixture.context.document.body.childNodes.push(extra);
  const { markdown } = await fixture.read();
  assert.match(markdown, /first[\s\S]*nested[\s\S]*second/);
  assert.equal(markdown.match(/nested/g).length, 1);
});
