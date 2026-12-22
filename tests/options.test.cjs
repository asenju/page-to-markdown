const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const defaults = {
  autosave: true,
  selectionOnly: true,
  shortcuts: true,
  skipSaveAs: false,
  useTemplate: false,
  filenameTemplate: "{title}",
  stripTracking: true,
  cleanMode: false,
  codeLanguage: true,
  frontmatter: "full",
  images: "keep",
  largePageMode: true,
  tableOfContents: false
};

function source(filename) {
  const file = path.join(__dirname, "..", filename);
  assert.ok(fs.existsSync(file), `Missing ${filename}`);
  return fs.readFileSync(file, "utf8");
}

function fixture(values = {}) {
  const listeners = new Set();
  const changes = (patch, area = "local") => {
    for (const fn of listeners) fn(patch, area);
  };
  const local = {
    async get(keys) {
      assert.deepEqual(Array.from(keys).sort(), Object.keys(defaults).sort());
      return { ...values };
    },
    async set(patch) {
      Object.assign(values, patch);
      changes(Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }])));
    }
  };
  const onChanged = {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn)
  };
  const context = vm.createContext({ chrome: { storage: { local, onChanged } } });
  vm.runInContext(source("settings.js"), context);
  return { settings: context.PageSettings, values, local, changes, context };
}

test("settings default independently, validate stored types and never expose draft data", async () => {
  const { settings } = fixture({
    autosave: false, codeLanguage: "false", images: "invalid", frontmatter: "minimal",
    filenameTemplate: "  ", tableOfContents: true, drafts: ["private"]
  });
  assert.deepEqual({ ...settings.defaults }, defaults);
  assert.deepEqual({ ...settings.normalize(null) }, defaults);
  assert.deepEqual({ ...await settings.load() }, {
    ...defaults, autosave: false, frontmatter: "minimal", tableOfContents: true
  });
});

test("individual writes and reset never replace unrelated storage", async () => {
  const { settings, values } = fixture({ drafts: ["private"], other: "kept" });
  await Promise.all([settings.save("images", "alt"), settings.save("cleanMode", true)]);
  assert.deepEqual(values, { drafts: ["private"], other: "kept", images: "alt", cleanMode: true });
  await settings.save("filenameTemplate", "{date} - {site} - {title}");
  assert.equal((await settings.load()).filenameTemplate, "{date} - {site} - {title}");
  await assert.rejects(settings.save("drafts", []));
  await settings.reset();
  assert.deepEqual(values, { drafts: ["private"], other: "kept", ...defaults });
});

test("live settings ignore draft writes, sync changes and obsolete read results", async () => {
  const { settings, local, changes } = fixture();
  const reads = [];
  local.get = () => new Promise((resolve) => reads.push(resolve));
  const snapshots = [];
  const unsubscribe = settings.subscribe((snapshot) => snapshots.push({ ...snapshot }));
  changes({ drafts: {} });
  changes({ autosave: {} }, "sync");
  assert.equal(reads.length, 0);
  changes({ images: { newValue: "alt" } });
  changes({ images: { newValue: "drop" } });
  reads[1]({ images: "drop", frontmatter: "none" });
  reads[0]({ images: "alt" });
  await new Promise(setImmediate);
  assert.deepEqual(snapshots, [{ ...defaults, images: "drop", frontmatter: "none" }]);
  unsubscribe();
  changes({ images: {} });
  assert.equal(reads.length, 2);
});

test("storage failures reach the caller for visible feedback", async () => {
  const { settings, local, changes } = fixture();
  local.get = local.set = async () => { throw new Error("Storage unavailable"); };
  await assert.rejects(settings.load(), /Storage unavailable/);
  await assert.rejects(settings.save("autosave", true), /Storage unavailable/);
  await assert.rejects(settings.reset(), /Storage unavailable/);
  const errors = [];
  settings.subscribe(() => assert.fail("Unexpected update"), (error) => errors.push(error.message));
  changes({ autosave: {} });
  await new Promise(setImmediate);
  assert.deepEqual(errors, ["Storage unavailable"]);
});

test("options page has a labeled control and description for every setting", () => {
  const html = source("options.html");
  for (const key of Object.keys(defaults)) {
    assert.match(html, new RegExp(`<(input|select) [^>]*id="${key}"[^>]*aria-describedby="${key}Help"`));
    assert.ok(html.includes(`for="${key}"`));
    assert.ok(html.includes(`id="${key}Help"`));
  }
  assert.match(html, /Reset to defaults/);
  assert.match(html, /href="family\.css"[\s\S]*href="options\.css"/);
  assert.match(html, /src="settings\.js"[\s\S]*src="options\.js"/);
});

function openOptions({ context }) {
  const nodes = {};
  const extra = ["preferences", "status", "reset", "deleteDrafts", "draftConfirm", "confirmDelete", "keepDrafts"];
  for (const id of [...Object.keys(defaults), ...extra]) {
    nodes[id] = {
      id, type: typeof defaults[id] === "boolean" ? "checkbox" : "text",
      disabled: ["preferences", "reset", "filenameTemplate"].includes(id),
      hidden: id === "draftConfirm",
      focus() {},
      addEventListener(name, fn) { this[name] = fn; }
    };
  }
  context.document = { getElementById: (id) => nodes[id] };
  vm.runInContext(source("options.js"), context);
  return nodes;
}

test("options enable the template on demand, update live and reset without touching drafts", async () => {
  const api = fixture({ drafts: ["private"] });
  const ui = openOptions(api);
  await new Promise(setImmediate);
  assert.equal(ui.preferences.disabled, false);
  assert.equal(ui.filenameTemplate.disabled, true);
  ui.useTemplate.checked = true;
  await ui.preferences.change({ target: ui.useTemplate });
  await new Promise(setImmediate);
  assert.equal(ui.filenameTemplate.disabled, false);
  assert.equal(api.values.useTemplate, true);
  await api.settings.save("images", "alt");
  await new Promise(setImmediate);
  assert.equal(ui.images.value, "alt");
  await ui.reset.click();
  await new Promise(setImmediate);
  assert.deepEqual(api.values, { drafts: ["private"], ...defaults });
  assert.equal(ui.images.value, "keep");
  assert.equal(ui.filenameTemplate.disabled, true);
});

test("a failed save restores the previous choice and tells the user", async () => {
  const api = fixture({ images: "alt" });
  const ui = openOptions(api);
  await new Promise(setImmediate);
  api.local.set = async () => { throw new Error("QUOTA_BYTES"); };
  ui.images.value = "drop";
  await ui.preferences.change({ target: ui.images });
  await new Promise(setImmediate);
  assert.equal(ui.images.value, "alt");
  assert.match(ui.status.textContent, /couldn.t save/i);
});

test("template input saves before tab close without overwriting text still being typed", async () => {
  const api = fixture({ useTemplate: true });
  const ui = openOptions(api);
  await new Promise(setImmediate);
  const input = ui.filenameTemplate;
  api.context.document.activeElement = input;
  input.value = "{date} ";
  assert.equal(typeof input.input, "function", "Listen while typing, before blur");
  await input.input({ target: input });
  await new Promise(setImmediate);
  assert.equal(input.value, "{date} ");
  assert.equal(api.values.filenameTemplate, "{date}");
  input.value += "{title}";
  await input.input({ target: input });
  assert.equal(api.values.filenameTemplate, "{date} {title}");
});

test("deleting saved drafts asks first and reports the result", async () => {
  const api = fixture();
  const sent = [];
  let reply = { ok: true, draft: null };
  api.context.chrome.runtime = { sendMessage: async (message) => { sent.push({ ...message }); return reply; } };
  const ui = openOptions(api);
  await new Promise(setImmediate);
  ui.deleteDrafts.click();
  assert.equal(ui.draftConfirm.hidden, false);
  assert.equal(sent.length, 0);
  ui.keepDrafts.click();
  assert.equal(ui.draftConfirm.hidden, true);
  assert.equal(sent.length, 0);
  ui.deleteDrafts.click();
  await ui.confirmDelete.click();
  assert.deepEqual(sent, [{ type: "PAGE_TO_MARKDOWN_DRAFT", action: "clear" }]);
  assert.equal(ui.draftConfirm.hidden, true);
  assert.equal(ui.status.textContent, "Saved drafts deleted.");
  reply = { ok: false };
  ui.deleteDrafts.click();
  await ui.confirmDelete.click();
  assert.match(ui.status.textContent, /couldn.t delete/i);
  assert.equal(ui.status.className, "error");
});
