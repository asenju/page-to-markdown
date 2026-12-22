"use strict";

// Keep a small, oldest-first index so typing in one popup never reads or
// rewrites the Markdown from the other pages. The worker is the only writer.
const INDEX = "pageToMarkdownDraftIndex";
const LIMIT = 20;
const slotKey = (slot) => "pageToMarkdownDraft:" + slot;
// Leave room for settings even on Chrome 109's 5 MiB quota. Reserve 1 KiB
// within this budget for the index key, slot keys and empty slot values.
const BUDGET = 4 * 1024 * 1024 - 1024;
const encoder = new TextEncoder();
const byteSize = (value) => encoder.encode(JSON.stringify(value)).length;

function validDraft(draft) {
  return draft && typeof draft.revision === "string" && draft.revision.length > 0 &&
    typeof draft.markdown === "string" && typeof draft.filename === "string" &&
    typeof draft.displayTitle === "string" && typeof draft.pageType === "string" &&
    Array.isArray(draft.warnings) && draft.warnings.every((note) => typeof note === "string");
}

async function handleDraft({ action, url, draft, expectedRevision }, sender) {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    throw new Error("Open Page to Markdown to access drafts.");
  }
  const local = chrome.storage.local;
  if (action === "clear") {
    // Every slot, so text left behind by an earlier failure goes too.
    await local.remove([INDEX, ...Array.from({ length: LIMIT }, (_, slot) => slotKey(slot))]);
    return null;
  }
  try {
    new URL(typeof url === "string" ? url : "");
  } catch {
    throw new Error("Couldn’t identify the page for this draft.");
  }

  const { [INDEX]: index = [] } = await local.get(INDEX);
  const current = index.find((entry) => entry.url === url);
  if (action === "get") {
    if (!current) return null;
    const key = slotKey(current.slot);
    const saved = (await local.get(key))[key];
    if (!validDraft(saved) || saved.revision !== current.revision) {
      throw new Error("Couldn’t read this draft. Try reopening the extension.");
    }
    return saved;
  }

  const next = index.filter((entry) => entry !== current);
  if (action === "remove") {
    if (expectedRevision && current?.revision === expectedRevision) {
      await local.set({ [INDEX]: next, [slotKey(current.slot)]: null });
    }
    return null;
  }
  if (action !== "save" || !validDraft(draft)) {
    throw new Error("Couldn’t save this draft. Copy or download the text before closing.");
  }
  if (current?.revision === draft.revision) return null;

  let slot = current?.slot;
  if (slot === undefined) {
    if (next.length === LIMIT) slot = next.shift().slot;
    else {
      const used = new Set(next.map((entry) => entry.slot));
      slot = 0;
      while (used.has(slot)) slot++;
    }
  }

  const changes = { [INDEX]: next, [slotKey(slot)]: draft };
  next.push({ url, slot, revision: draft.revision, bytes: byteSize(draft) });
  let bytes = next.reduce((sum, entry) => sum + entry.bytes, 0);
  while (bytes + byteSize(next) > BUDGET) {
    if (next.length === 1) {
      throw new Error("This draft is too large to autosave. Copy or download it before closing.");
    }
    const oldest = next.shift();
    changes[slotKey(oldest.slot)] = null;
    bytes -= oldest.bytes;
  }
  // Commit evictions, the new text and the index together. A failed quota
  // check must never remove another page's draft or the previous revision.
  await local.set(changes);
  return null;
}

// Include reads in the queue: a freshly reopened popup should see the last
// keystroke, even if the previous popup closed before its write completed.
let pending = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "PAGE_TO_MARKDOWN_DRAFT") return false;
  const operation = pending.then(() => handleDraft(message, sender));
  pending = operation.catch(() => {});
  operation.then(
    (draft) => reply({ ok: true, draft }),
    (error) => reply({
      ok: false,
      error: /quota/i.test(error.message)
        ? "Chrome storage is full. Copy or download the text before closing."
        : error.message || "Couldn’t access drafts in Chrome storage."
    })
  );
  return true;
});
