const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = path.resolve(__dirname, "../background.js");
const page = "https://example.org/page?tab=a#one";
const sender = { id: "test", url: "chrome-extension://test/popup.html" };
const draft = (revision, markdown = "edited") => ({
  markdown, filename: "Renamed.md", displayTitle: "Title",
  pageType: "web_page", warnings: ["Note"], revision
});

// Start the real worker anew for each restart. Only storage survives.
function start(store, UrlClass = URL) {
  let listener;
  const runtime = {
    id: sender.id,
    getURL: (file) => "chrome-extension://test/" + file,
    onMessage: { addListener(fn) { listener = fn; } }
  };
  const local = {
    async get(key) {
      return structuredClone({ [key]: store.data[key] });
    },
    async set(changes) {
      await new Promise((resolve) => setImmediate(resolve));
      if (store.fail) throw new Error("QUOTA_BYTES exceeded");
      Object.assign(store.data, structuredClone(changes));
      store.writes++;
    }
  };
  local.remove = async (keys) => {
    if (store.fail) throw new Error("Storage unavailable");
    for (const key of [].concat(keys)) delete store.data[key];
  };
  if (fs.existsSync(script)) {
    vm.runInNewContext(fs.readFileSync(script, "utf8"), {
      chrome: { runtime, storage: { local } }, TextEncoder, URL: UrlClass
    });
  }
  assert.equal(typeof listener, "function", "worker should install a message listener on startup");
  const send = (action, url, extra, from = sender) => {
    const message = { type: "PAGE_TO_MARKDOWN_DRAFT", action, url, ...extra };
    let reply;
    const response = new Promise((resolve) => { reply = resolve; });
    assert.equal(listener(message, from, (r) => reply(structuredClone(r))), true);
    return response;
  };
  return {
    listener, send,
    get: (url = page) => send("get", url),
    save: (value, url = page) => send("save", url, { draft: value }),
    remove: (expectedRevision) => send("remove", page, { expectedRevision })
  };
}

const storage = () => ({ data: { settings: { unrelated: true } }, writes: 0 });

test("URL validation works on older Chrome without URL.canParse", async () => {
  const { save, get } = start(storage(), class extends URL { static canParse = undefined; });
  assert.equal((await save(draft("1"))).ok, true);
  assert.equal((await get()).draft.revision, "1");
});

test("saved text, empty edits, filename and warnings survive a worker restart by exact URL", async () => {
  const store = storage();
  const first = start(store);
  const other = page.replace("#one", "#two");
  await first.save(draft("1"));
  await first.save(draft("2", ""), other);
  const reopened = start(store);
  assert.deepEqual(await reopened.get(), { ok: true, draft: draft("1") });
  assert.deepEqual((await reopened.get(other)).draft, draft("2", ""));
  assert.deepEqual(await reopened.get(page.replace("tab=a", "tab=b")), { ok: true, draft: null });
});

test("concurrent edits and reads serialize without losing another URL or re-saving the same revision", async () => {
  const store = storage();
  const { save, get } = start(store);
  const other = page + "2";
  const results = await Promise.all([
    save(draft("1")), save(draft("2"), other), save(draft("3")), get(),
    save(draft("3")), get(other)
  ]);
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(results[3].draft, draft("3"));
  assert.deepEqual(results[5].draft, draft("2"));
  assert.equal(store.writes, 3);
});

test("fresh capture only removes the revision that was confirmed", async () => {
  const store = storage();
  const { save, get, remove } = start(store);
  await save(draft("original"));
  await save(draft("newer"));
  await remove("original");
  await remove(null);
  assert.equal((await get()).draft.revision, "newer");
  assert.equal((await remove("newer")).ok, true);
  assert.equal((await start(store).get()).draft, null);
  assert.ok(!JSON.stringify(store.data).includes("edited"));
});

test("a damaged slot gives a visible error instead of restoring the wrong page", async () => {
  const store = storage();
  const { save, get } = start(store);
  await save(draft("1"));
  Object.values(store.data).find((item) => item.revision === "1").revision = "other";
  const result = await get();
  assert.equal(result.ok, false);
  assert.match(result.error, /draft/);
});

test("retain the last 20 saves, refreshing recency on edit and preserving settings", async () => {
  const store = storage();
  const { save, get } = start(store);
  for (let i = 0; i < 20; i++) await save(draft(String(i)), page + i);
  await save(draft("refreshed"), page + 0);
  await save(draft("last"), page + 20);
  assert.equal((await get(page + 0)).draft.revision, "refreshed");
  assert.equal((await get(page + 1)).draft, null);
  for (let i = 2; i <= 20; i++) assert.ok((await get(page + i)).draft);
  assert.deepEqual(store.data.settings, { unrelated: true });
});

test("UTF-8 cap evicts oldest first and rejects oversized replacements without destroying prior edits", async () => {
  const store = storage();
  const { save, get } = start(store);
  const text = "例".repeat(800_000);
  assert.ok((await save(draft("big", text))).ok);
  assert.ok((await save(draft("small"), page + "2")).ok);
  assert.ok((await save(draft("bigger", text), page + "3")).ok);
  assert.equal((await get()).draft, null);
  assert.equal((await get(page + "2")).draft.revision, "small");
  const failed = await save(draft("too big", text + text), page + "3");
  assert.equal(failed.ok, false);
  assert.match(failed.error, /too large|too big/i);
  assert.equal((await get(page + "3")).draft.revision, "bigger");
  assert.ok(Buffer.byteLength(JSON.stringify(store.data)) < 4 * 1024 * 1024);
});

test("quota failure during eviction keeps all 20 drafts and the next save still runs", async () => {
  const store = storage();
  const { save, get } = start(store);
  for (let i = 0; i < 20; i++) await save(draft(String(i)), page + i);
  store.fail = true;
  const result = await save(draft("failed"));
  assert.equal(result.ok, false);
  assert.match(result.error, /storage|space|quota/i);
  for (let i = 0; i < 20; i++) assert.equal((await get(page + i)).draft.revision, String(i));
  store.fail = false;
  assert.ok((await save(draft("retry"))).ok);
  assert.equal((await get()).draft.revision, "retry");
});

test("worker ignores other protocols and rejects content scripts, malformed URLs and invalid drafts", async () => {
  const store = storage();
  const { listener, send, save } = start(store);
  assert.equal(listener({ type: "PAGE_TO_MARKDOWN_CAPTURE" }, sender, assert.fail), false);
  assert.equal((await send("get", page, {}, { id: "test", url: page })).ok, false);
  assert.equal((await send("get", "not a URL")).ok, false);
  assert.equal((await send("bogus", page)).ok, false);
  assert.equal((await save({ markdown: "partial" })).ok, false);
  assert.equal(store.writes, 0);
});

test("clear removes the draft index and every slot, after queued saves, and nothing else", async () => {
  const store = storage();
  const { save, get, send } = start(store);
  const saves = [save(draft("1")), save(draft("2"), page + "2")];
  store.data["pageToMarkdownDraft:19"] = draft("orphan");
  const cleared = send("clear");
  await Promise.all(saves);
  assert.deepEqual(await cleared, { ok: true, draft: null });
  assert.deepEqual(store.data, { settings: { unrelated: true } });
  assert.equal((await get()).draft, null);
  assert.equal((await send("clear", undefined, {}, { id: "other" })).ok, false);
});
