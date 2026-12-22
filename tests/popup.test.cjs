const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const settings = require("../settings.js");
const script = fs.readFileSync(require.resolve("../popup.js"), "utf8");
const url = "https://example.org/page?utm_source=tag";
const turn = () => new Promise(resolve => setImmediate(resolve));
const result = (markdown = "original") => ({
  ok: true, data: { url, displayTitle: "Title", suggestedFilename: "Title.md", markdown,
    stats: { words: 1, characters: markdown.length }, warnings: [], pageType: "web_page" }
});

function target() {
  const events = {};
  return {
    value: "", textContent: "", hidden: true, disabled: true, classList: { add() {} },
    replaceChildren() {}, focus() {}, select() {},
    addEventListener(type, fn) { events[type] = fn; },
    async fire(type = "click", event = {}) { await events[type]?.(event); await turn(); }
  };
}

function popup({ overrides = {}, draft = null, receive = async () => result(), failSave = false } = {}) {
  const nodes = {};
  for (const [, id] of fs.readFileSync(require.resolve("../popup.html"), "utf8").matchAll(/id="([^"]+)"/g)) nodes[id] = target();
  const document = Object.assign(target(), { querySelector: sel => nodes[sel.slice(1)], createElement: target });
  const log = { requests: [], drafts: [], copies: [], downloads: [], injections: 0, timers: new Map() };
  let update, progress;
  const api = {
    tabs: {
      query: async () => [{ id: 1, url }],
      sendMessage: async (_, message) => { log.requests.push(message); return receive(message); }
    },
    scripting: { executeScript: async () => { log.injections++; } },
    downloads: { download: async options => { log.downloads.push(options); return 1; } },
    runtime: {
      onMessage: { addListener(fn) { progress = fn; } },
      sendMessage: async message => {
        log.drafts.push(message);
        if (failSave && message.action === "save") return { ok: false, error: "Storage is full" };
        return { ok: true, draft: message.action === "get" ? draft : null };
      }
    }
  };
  const context = {
    document, chrome: api, crypto, URL, Blob, console, AbortController, DOMException,
    navigator: { clipboard: { writeText: async text => { log.copies.push(text); } } },
    PageSettings: { ...settings, load: async () => settings.normalize(overrides), subscribe(fn) { update = fn; } },
    setTimeout(fn, ms) { log.timers.set(fn, ms); return fn; },
    clearTimeout(fn) { log.timers.delete(fn); }
  };
  context.window = context;
  vm.runInNewContext(script, context);
  return {
    ...nodes, log, document, start: () => document.fire("DOMContentLoaded"),
    change: patch => update(settings.normalize(patch)), progress: message => progress(message, { tab: { id: 1 } })
  };
}

test("manifest registers the local worker, options tab and assignable action with only storage added", () => {
  const manifest = require("../manifest.json");
  assert.deepEqual(manifest.permissions.slice().sort(), ["activeTab", "downloads", "scripting", "storage"]);
  assert.deepEqual(manifest.options_ui, { page: "options.html", open_in_tab: true });
  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(manifest.commands._execute_action);
  for (const file of [manifest.options_ui.page, manifest.background.service_worker]) assert.ok(require.resolve("../" + file));
});

test("autosave sends text and filename immediately, restores before injecting and asks before replacing", async () => {
  const ui = popup();
  await ui.start();
  ui.markdown.value = "my edit";
  const saving = ui.markdown.fire("input");
  assert.equal(ui.log.drafts.at(-1)?.draft?.markdown, "my edit");
  await saving;
  ui.filename.value = "Custom.md";
  await ui.filename.fire("input");
  const { draft, url: key } = ui.log.drafts.at(-1);
  assert.equal(key, url);
  assert.equal(draft.filename, "Custom.md");
  const reopened = popup({ draft });
  await reopened.start();
  assert.equal(reopened.log.injections, 0);
  assert.equal(reopened.markdown.value, "my edit");
  assert.equal(reopened.captureButton.textContent, "Capture fresh");
  assert.match(reopened.statusDetail.textContent, /draft/i);
  await reopened.captureButton.fire();
  assert.equal(reopened.log.requests.length, 0);
  assert.equal(reopened.confirmPanel.hidden, false);
  await reopened.keepButton.fire();
  assert.equal(reopened.markdown.value, "my edit");
  await reopened.captureButton.fire();
  await reopened.replaceButton.fire();
  assert.equal(reopened.markdown.value, "original");
  assert.equal(reopened.log.drafts.at(-1).action, "remove");
  assert.equal(reopened.log.drafts.at(-1).expectedRevision, draft.revision);
});

test("failed fresh capture leaves edits usable, saved and protected even with autosave off", async () => {
  let calls = 0;
  const ui = popup({ overrides: { autosave: false }, receive: async () =>
    ++calls === 1 ? result() : { ok: false, error: "Cannot capture" } });
  await ui.start();
  ui.markdown.value = "precious";
  await ui.markdown.fire("input");
  await ui.captureButton.fire();
  assert.equal(calls, 1);
  await ui.replaceButton.fire();
  assert.equal(ui.markdown.value, "precious");
  assert.equal(ui.copyButton.disabled, false);
  assert.equal(ui.log.drafts.length, 0);
  assert.match(ui.statusDetail.textContent, /Cannot capture/);
});

test("quota failure is visible and does not disable copying", async () => {
  const ui = popup({ failSave: true });
  await ui.start();
  ui.markdown.value = "text to keep";
  await ui.markdown.fire("input");
  assert.match(ui.statusDetail.textContent, /full/);
  await ui.copyButton.fire();
  assert.deepEqual(ui.log.copies, ["text to keep"]);
});

test("missing receiver reinjects and retries once, including after reload", async () => {
  let attempts = 0;
  const ui = popup({ receive: async () => {
    if (!attempts++) throw new Error("Could not establish connection. Receiving end does not exist.");
    return result();
  } });
  await ui.start();
  assert.equal(ui.log.injections, 2);
  assert.equal(ui.markdown.value, "original");
  const broken = popup({ receive: async () => { throw new Error("Receiving end does not exist."); } });
  await broken.start();
  assert.equal(broken.log.injections, 2);
  assert.match(broken.statusDetail.textContent, /reload/i);
});

test("large preview always copies and downloads the full text and can switch to full editing", async () => {
  const first = "head".repeat(16000);
  const tail = "end".repeat(160000);
  const response = result(first);
  response.data.stats.characters += tail.length;
  const ui = popup({ receive: async message => message.type === "PAGE_TO_MARKDOWN_CHUNK"
    ? { ok: true, text: tail } : response });
  await ui.start();
  assert.equal(ui.markdown.value.length, first.length);
  assert.equal(ui.markdown.readOnly, true);
  assert.equal(ui.editButton.hidden, false);
  await ui.copyButton.fire();
  assert.equal(ui.log.copies[0]?.length, first.length + tail.length);
  await ui.downloadButton.fire();
  assert.equal(ui.log.downloads[0].saveAs, true);
  const blob = require("node:buffer").resolveObjectURL(ui.log.downloads[0].url);
  assert.ok((await blob.text()) === first + tail);
  URL.revokeObjectURL(ui.log.downloads[0].url);
  await ui.editButton.fire();
  assert.ok(ui.markdown.value === first + tail);
  assert.equal(ui.markdown.readOnly, false);
});

test("shortcuts, Save As settings and local subfolder follow live settings", async () => {
  const ui = popup();
  await ui.start();
  const key = (key, mods) => ui.document.fire("keydown", { key, preventDefault() {}, ...mods });
  await key("C", { shiftKey: true, ctrlKey: true });
  assert.deepEqual(ui.log.copies, ["original"]);
  ui.change({ skipSaveAs: true });
  await key("s", { metaKey: true });
  assert.equal(ui.log.downloads[0].filename, "Markdown/Title.md");
  assert.equal(ui.log.downloads[0].saveAs, false);
  URL.revokeObjectURL(ui.log.downloads[0].url);
  ui.change({ shortcuts: false });
  await key("s", { ctrlKey: true });
  assert.equal(ui.log.downloads.length, 1);
});

test("cancel, timeout and late responses cannot replace a later capture", async () => {
  for (const cancel of [false, true]) {
    let finish;
    const ui = popup({ receive: message => message.type === "PAGE_TO_MARKDOWN_CANCEL" ? { ok: true }
      : finish ? result("new") : new Promise(resolve => { finish = resolve; }) });
    const pending = ui.start();
    await turn();
    const requestId = ui.log.requests[0].requestId;
    ui.progress({ type: "PAGE_TO_MARKDOWN_PROGRESS", requestId, percent: 40 });
    assert.equal(ui.cancelButton.hidden, false);
    if (cancel) await ui.cancelButton.fire();
    else for (const [fn, ms] of [...ui.log.timers]) if (ms === 15000) fn();
    await pending;
    assert.match(ui.statusText.textContent + ui.statusDetail.textContent, cancel ? /cancel/i : /timed out/i);
    assert.equal(ui.captureButton.disabled, false);
    assert.ok(ui.log.requests.some(m => m.type === "PAGE_TO_MARKDOWN_CANCEL"));
    await ui.captureButton.fire();
    finish(result("late"));
    await turn();
    assert.equal(ui.markdown.value, "new");
  }
});

test("download strips leading dots and spaces from a typed filename", async () => {
  const ui = popup();
  await ui.start();
  for (const [typed, saved] of [[".NET 9.md", "NET 9.md"], [" ..env", "env.md"], [".md", "page.md"], ["...", "page.md"]]) {
    ui.filename.value = typed;
    await ui.downloadButton.fire();
    assert.equal(ui.log.downloads.at(-1).filename, saved);
    URL.revokeObjectURL(ui.log.downloads.at(-1).url);
  }
});
