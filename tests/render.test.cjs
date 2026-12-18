const test = require("node:test");
const assert = require("node:assert/strict");
const { el } = require("./dom.cjs");
const core = require("../extractor-core.js");
const url = "https://example.org/posts/";
const render = (root, settings) => core.elementToMarkdown(root, url, settings);

test("list numbering visits each child once, uses start and value, and never scans siblings", () => {
  const list = el("OL", [el("LI", ["a"]), el("LI", ["b"], { value: "17" }), el("LI", ["c"])], { start: "4" });
  let scans = 0;
  Object.defineProperty(list, "children", { get() { scans++; return list.childNodes; } });
  const output = render(list);
  assert.equal(scans, 0);
  assert.equal(output, "4. a\n17. b\n18. c\n");
});

test("indent nested lists and continuation lines by the full marker width", () => {
  const list = el("OL", [el("LI", [el("P", ["title"]), el("P", ["date"]),
    el("UL", [el("LI", ["LIST-L2-A", el("UL", [el("LI", ["LIST-L3-A"])])])])])], { start: "10" });
  assert.equal(render(list), "10. title\n\n    date\n    - LIST-L2-A\n      - LIST-L3-A\n");
});

test("tight nested lists stay tight across ordered and unordered levels", () => {
  const nested = el("OL", ["\n  ", el("LI", ["child", el("UL", [el("LI", ["leaf"])])]),
    "\n  ", el("LI", ["sibling"]), "\n"], { start: "10" });
  const list = el("UL", [el("LI", ["parent\n  ", nested]), el("LI", ["next"])]);
  assert.equal(render(list), "- parent\n  10. child\n      - leaf\n  11. sibling\n- next\n");
});

test("preserve tabs, whitespace, repeated blank lines and nested Python, YAML and TS indentation", () => {
  const src = "    def setup():\n        self.base = base  \n\n\n\tpass\n    YAML-INDENT-MARKER: true\n  region: \"eu-west-1\",\n    limit: 10,";
  const pre = el("PRE", [el("CODE", [src], { class: "hljs language-python" })]);
  assert.equal(render(pre), "```python\n" + src + "\n```\n");
  assert.equal(render(pre, { codeLanguage: false }), "```\n" + src + "\n```\n");
  const step = el("OL", [el("LI", ["worker", el("PRE", ["if enabled:\n        worker.retries = 5"])])]);
  assert.match(render(step), /^   ```\n   if enabled:\n {11}worker.retries = 5\n   ```/m);
  assert.equal(core.cleanMarkdown("x\n\n\n  ~~~js\n  x  \n\n\n  ~~~\n"), "x\n\n  ~~~js\n  x  \n\n\n  ~~~\n");
});

test("table cell links, code, escaped pipes, spans and nested tables survive once", () => {
  const cell = (...args) => el("TD", ...args);
  const table = el("TABLE", [el("THEAD", [
    el("TR", [el("TH", ["Region"], { rowspan: "2" }), el("TH", ["Latency"], { colspan: "2" })]),
    el("TR", [cell(["p50"]), cell(["p99"])])
  ]), el("TBODY", [el("TR", [cell([el("A", ["svc"], { href: "/svc" })]), cell([el("CODE", ["p0"]), " | test"]),
    cell([el("TABLE", [el("TR", [cell(["NESTED-INNER-A"]), cell(["B"])])])])])])]);
  const result = render(table);
  assert.ok(result.startsWith("| Region | Latency |  |\n| --- | --- | --- |\n|  | p50 | p99 |\n"));
  assert.ok(result.includes("[svc](https://example.org/svc) | `p0` \\| test"));
  assert.equal(result.split("NESTED-INNER-A").length, 2);
});

test("clean mode filters CSS-hidden and landmark content while retaining display:contents", () => {
  const hidden = el("DIV", ["modal"]);
  hidden.checkVisibility = () => false;
  const transparent = el("DIV", ["story"]);
  transparent.checkVisibility = () => false;
  transparent.style = { display: "contents" };
  const root = el("MAIN", [hidden, transparent, ...["NAV", "HEADER", "FOOTER", "ASIDE"].map(tag => el(tag, ["chrome"]))]);
  assert.match(render(root), /modal/);
  assert.equal(render(root, { cleanMode: true }), "story\n");
});

test("render open shadow trees, assigned slots and accessible frames in place without duplicate light DOM", () => {
  const child = el("P", ["slotted"]);
  const slot = el("SLOT");
  slot.assignedNodes = () => [child];
  const host = el("X-CARD", [child, "unused"]);
  host.shadowRoot = { childNodes: [el("P", ["shadow"]), slot] };
  const frame = el("IFRAME");
  frame.contentDocument = { baseURI: "https://example.org/frame/", body: el("BODY", [el("A", ["inside"], { href: "link" })]) };
  const blocked = el("IFRAME");
  Object.defineProperty(blocked, "contentDocument", { get() { throw new Error("cross-origin"); } });
  const warnings = new Set();
  const output = render(el("MAIN", [host, frame, blocked]), { warnings });
  assert.equal(output, "shadow\n\nslotted\n\n[inside](https://example.org/frame/link)\n");
  assert.equal(warnings.size, 1);
});

test("tracking removal preserves other query encoding, fragments and nontracking keys", () => {
  const link = el("A", ["lookup"], { href: "?a=a%20b&utm_source=z&trk=T&FBCLID=1&gclid=2&keep=3#a" });
  assert.equal(render(link), "[lookup](https://example.org/posts/?a=a%20b&keep=3#a)\n");
  assert.match(render(link, { stripTracking: false }), /utm_source=z/);
  assert.equal(core.absoluteUrl(" java\nscript:alert(1)", url), "");
});

test("HTML indentation before a standalone image disappears but inline and code spaces survive", () => {
  const image = () => el("IMG", [], { alt: "A diagram", src: "diagram.png" });
  const md = "![A diagram](https://example.org/posts/diagram.png)";
  const main = el("MAIN", [el("P", ["Before"]), "\n  ", image(), "\n",
    el("P", ["See ", image(), " here."]), el("PRE", [" " + md])]);
  assert.equal(render(main), "Before\n\n" + md + "\n\nSee " + md + " here.\n\n```\n " + md + "\n```\n");
});

test("keep, alt and drop image modes also work for linked images", () => {
  const img = el("IMG", [], { alt: "chart", src: "diagram.png" });
  const link = el("A", [img], { href: "/chart" });
  assert.equal(render(img, { images: "alt" }), "chart\n");
  assert.equal(render(link, { images: "drop" }).trim(), "");
  assert.match(render(link), /\[!\[chart\]\(https:.*diagram.png\)\]\(https:.*chart\)/);
});

test("sliced walk yields, supports cancellation and has the same output as synchronous rendering", async () => {
  const list = el("UL", Array.from({ length: 1500 }, (_, i) => el("LI", ["row " + i])));
  let yields = 0;
  assert.equal(await core.elementToMarkdownAsync(list, url, {}, async () => { yields++; }), render(list));
  assert.ok(yields > 1);
  await assert.rejects(core.elementToMarkdownAsync(list, url, {}, async () => { throw new Error("cancelled"); }), /cancelled/);
});

test("a single large text node yields without inserting syntax or breaking whitespace at slice boundaries", async () => {
  const text = "a".repeat(65535) + "   # ordinary text " + "b ".repeat(300000);
  const root = el("P", [text]);
  let count = 0;
  const markdown = await core.elementToMarkdownAsync(root, url, {}, async () => count++);
  assert.ok(count > 1);
  assert.ok(markdown === text.replace(/\s+/g, " ").trim() + "\n");
});

test("cleanup of large fenced samples yields without changing code or blank lines", async () => {
  const sample = "\t\tvalue  \n\n".repeat(50000);
  const root = el("PRE", [sample]);
  let count = 0;
  const markdown = await core.elementToMarkdownAsync(root, url, {}, async () => count++);
  assert.ok(count > 1);
  assert.ok(markdown === "```\n" + sample + "```\n");
});

test("a shrinking live child list cannot trap the traversal after a yield", async () => {
  const list = el("MAIN", Array.from({ length: 2000 }, () => el("P", ["paragraph"])));
  let count = 0;
  const result = await core.elementToMarkdownAsync(list, url, {}, async () => {
    list.childNodes.length = 0;
    if (++count > 5) throw new Error("Walk did not terminate");
  });
  assert.match(result, /paragraph/);
});
