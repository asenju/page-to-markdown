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
  const faded = el("DIV", ["modal"]);
  faded.style = { opacity: "0" };
  const transparent = el("DIV", ["story"]);
  transparent.style = { display: "contents", opacity: "0" };
  const root = el("MAIN", [faded, transparent, ...["NAV", "HEADER", "FOOTER", "ASIDE"].map(tag => el(tag, ["chrome"]))]);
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

const styled = (node, style) => Object.assign(node, { style });

test("spaces inside bold, italic, strikethrough and link tags stay outside the markers", () => {
  const p = (...parts) => render(el("P", parts));
  assert.equal(p(el("STRONG", ["Note: "]), "the deadline"), "**Note:** the deadline\n");
  assert.equal(p(el("A", ["the guide "], { href: "/a" }), "before"), "[the guide](https://example.org/a) before\n");
  assert.equal(p(el("EM", ["really "]), "do"), "_really_ do\n");
  assert.equal(p("a", el("B", [" bold"]), " c"), "a **bold** c\n");
  assert.equal(p("a ", el("DEL", [" old "]), " b"), "a ~~old~~ b\n");
  assert.equal(p("a", el("B", [" "]), "b"), "a b\n");
  assert.equal(p("a ", el("I", [" "]), " b"), "a b\n");
  assert.equal(p(el("B", ["one "]), el("I", [" two "]), el("A", [" three"], { href: "/t" })),
    "**one** _two_ [three](https://example.org/t)\n");
  assert.equal(p("see", el("B", [el("I", [" both "])]), "here"), "see **_both_** here\n");
  assert.equal(p(el("B", [" start"]), " and ", el("B", ["end "])), "**start** and **end**\n");
  assert.equal(p("x ", el("B", [el("CODE", ["a  b"]), " "]), "y"), "x **`a b`** y\n");
  assert.equal(render(el("DIV", [el("B", [" lead"])])), "**lead**\n");
});

test("forms keep their text, and buttons keep it only in headings and summaries", () => {
  const form = el("FORM", [el("H1", ["Court record"]), el("P", ["Body"]), el("INPUT"),
    el("SELECT", [el("OPTION", ["choice"])]), el("TEXTAREA", ["typed"]), el("BUTTON", ["Submit"])]);
  assert.equal(render(el("BODY", [form])), "# Court record\n\nBody\n");
  const faq = el("MAIN", [el("H3", [el("BUTTON", [el("SPAN", ["What is the refund policy?"])])]),
    el("DIV", ["Thirty days."]), el("DETAILS", [el("SUMMARY", [el("BUTTON", ["More"])]), "Inside"]),
    el("BUTTON", ["Share"])]);
  const output = render(faq);
  assert.match(output, /^### What is the refund policy\?\n\nThirty days\.\n/);
  assert.match(output, /More\nInside/);
  assert.doesNotMatch(output, /Share/);
});

test("links around blocks sit on the first heading or line", () => {
  const card = el("A", [el("H3", ["Card title"]), el("P", ["Card summary text."])], { href: "/story" });
  assert.equal(render(card), "### [Card title](https://example.org/story)\n\nCard summary text.\n");
  const divs = el("A", [el("DIV", ["Div card"]), el("DIV", ["More"])], { href: "/s2" });
  assert.equal(render(divs), "[Div card](https://example.org/s2)\n\nMore\n");
  assert.equal(render(el("A", [el("H3", ["Only"])], { href: "/o" })), "### [Only](https://example.org/o)\n");
  const eyebrow = el("A", [el("P", ["News"]), el("H2", ["Title"])], { href: "/n" });
  assert.equal(render(eyebrow), "News\n\n## [Title](https://example.org/n)\n");
  const image = el("IMG", [], { alt: "chart", src: "c.png" });
  const captioned = el("A", [image, el("P", ["Caption"])], { href: "/c" });
  assert.equal(render(captioned), "[![chart](https://example.org/posts/c.png)](https://example.org/c)\n\nCaption\n");
  const inline = el("A", [image, " Home"], { href: "/" });
  assert.equal(render(inline), "[![chart](https://example.org/posts/c.png) Home](https://example.org/)\n");
  const code = el("A", [el("PRE", ["x = 1"])], { href: "/x" });
  assert.equal(render(code), "```\nx = 1\n```\n\n[https://example.org/x](https://example.org/x)\n");
});

test("bold around several blocks wraps each one separately", () => {
  const two = el("B", [el("P", ["Para one"]), el("P", ["Para two"])]);
  assert.equal(render(two), "**Para one**\n\n**Para two**\n");
  const mixed = el("EM", [el("H2", ["Head"]), el("UL", [el("LI", ["item"])]), el("PRE", ["a\n\nb"])]);
  assert.equal(render(mixed), "## _Head_\n\n- _item_\n\n```\na\n\nb\n```\n");
  assert.equal(render(el("P", [el("B", ["one", el("BR"), "two"])])), "**one\ntwo**\n");
});

test("elements that are not rendered are left out, but visible children of hidden ones stay", () => {
  const root = el("MAIN", [
    styled(el("DIV", ["HIDDEN MODAL"]), { display: "none" }),
    styled(el("DIV", ["secret ", styled(el("SPAN", ["shown"]), { visibility: "visible" }),
      el("IMG", [], { alt: "no", src: "n.png" })]), { visibility: "hidden" }),
    styled(el("DIV", ["skipped"]), { contentVisibility: "hidden" }),
    styled(el("TABLE", [el("TR", [el("TD", ["gone"])])]), { visibility: "hidden" }),
    el("DETAILS", [el("SUMMARY", ["Q"]), el("P", ["collapsed answer"])]),
    el("PRE", ["npm ", styled(el("SPAN", ["HIDDEN"]), { display: "none" }), "test"]),
    el("P", [el("CODE", ["a", styled(el("SPAN", ["HIDDEN"]), { visibility: "hidden" })])])
  ]);
  const output = render(root);
  assert.equal(output, "shown\n\nQ\n\ncollapsed answer\n\n```\nnpm test\n```\n\n`a`\n");
});

test("nav and role=navigation behave the same with Clean mode off and on", () => {
  const root = el("BODY", [el("NAV", ["plain"]), el("DIV", ["role"], { role: "navigation" }), el("P", ["post"])]);
  assert.match(render(root), /plain[\s\S]*role[\s\S]*post/);
  assert.equal(render(root, { cleanMode: true }), "post\n");
});

// A heading button and the panel it controls, both findable by id from the button.
function accordion(buttonAttrs, panel, tag = "H3") {
  const button = el("BUTTON", ["Question?"], { "aria-controls": "none panel", "aria-expanded": "false", ...buttonAttrs });
  button.getRootNode = () => ({ getElementById: id => (id === "panel" ? panel : null) });
  return el("MAIN", [el(tag, [button]), panel, el("P", ["after"])]);
}
const hiddenPanel = (parts, attrs = {}, tag = "DIV") => Object.assign(el(tag, parts, attrs), { hidden: true });

test("a closed standard accordion exports the question and then the answer", () => {
  const nested = styled(el("SPAN", ["NESTED-HIDDEN"]), { display: "none" });
  const panel = hiddenPanel([el("P", ["Answer.", nested]), el("PRE", ["code"])], { "aria-hidden": "true" });
  const expected = "### Question?\n\nAnswer.\n\n```\ncode\n```\n\nafter\n";
  for (const cleanMode of [false, true]) assert.equal(render(accordion({}, panel), { cleanMode }), expected);
  const invisible = styled(el("DIV", ["Answer."]), { display: "none", visibility: "hidden", opacity: "0" });
  assert.match(render(accordion({}, invisible), { cleanMode: true }), /Question\?\n\nAnswer\./);
});

test("menus, dialogs, tabs, open buttons and ordinary buttons reveal nothing", () => {
  const out = (attrs, panel = hiddenPanel(["SECRET"]), tag) => render(accordion(attrs, panel, tag));
  assert.doesNotMatch(out({ "aria-haspopup": "true" }), /SECRET/);
  assert.doesNotMatch(out({ "aria-expanded": "true" }), /SECRET/);
  assert.doesNotMatch(out({ role: "tab" }), /SECRET/);
  assert.doesNotMatch(out({}, hiddenPanel(["SECRET"], { role: "tabpanel" })), /SECRET/);
  assert.doesNotMatch(out({}, hiddenPanel(["SECRET"], { role: "dialog" })), /SECRET/);
  assert.doesNotMatch(out({}, hiddenPanel(["SECRET"], {}, "DIALOG")), /SECRET/);
  assert.doesNotMatch(out({}, hiddenPanel(["SECRET"]), "DIV"), /SECRET|Question/);
});
