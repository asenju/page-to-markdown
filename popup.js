(function initializePopup() {
  "use strict";

  const elements = Object.fromEntries(Array.from(
    ["captureButton", "copyButton", "downloadButton", "filename", "markdown", "pageBadge", "captureStats",
      "statusDetail", "statusDot", "statusText", "warningList", "warningPanel", "privacy", "settingsLink",
      "cancelButton", "progress", "editButton", "confirmPanel", "keepButton", "replaceButton"],
    id => [id, document.querySelector("#" + id)]
  ));

  let settings = PageSettings.defaults;
  let current = null;
  let active = null;
  let statsTimer;
  let copyTimer;
  const TIMEOUT = 15000;
  const PREVIEW = 64 * 1024;

  function setStatus(kind, title, detail) {
    elements.statusDot.className = "status-dot";
    if (kind === "working") {
      elements.statusDot.classList.add("is-working");
    }
    if (kind === "error") {
      elements.statusDot.classList.add("is-error");
    }
    elements.statusText.textContent = title;
    elements.statusDetail.textContent = detail;
  }

  function setControlsEnabled(enabled) {
    elements.filename.disabled = !enabled;
    elements.markdown.disabled = !enabled;
    elements.copyButton.disabled = !enabled;
    elements.downloadButton.disabled = !enabled;
  }

  function showWarnings(warnings) {
    const items = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
    elements.warningList.replaceChildren(...items.map((warning) => {
      const item = document.createElement("li");
      item.textContent = warning;
      return item;
    }));
    elements.warningPanel.hidden = items.length === 0;
  }

  function safeFilename(value) {
    const cleaned = String(value || "page.md")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[. ]+(md$)?|[. ]+$/gi, "")
      .slice(0, 124);
    return /\.md$/i.test(cleaned) ? cleaned : `${cleaned || "page"}.md`;
  }

  function isRestrictedUrl(url) {
    return /^(chrome|chrome-extension|edge|brave|opera|vivaldi|about|view-source|devtools):/i.test(url) ||
      /^https:\/\/chromewebstore\.google\.com\//i.test(url);
  }

  function applySettings(next) {
    settings = next;
    elements.privacy.textContent = settings.autosave
      ? "Edits are saved on this device. Nothing is uploaded."
      : "Drafts are off. Copy or download edits before closing.";
  }

  function updateStats(stats) {
    clearTimeout(statsTimer);
    if (stats) {
      elements.captureStats.textContent = `${stats.words.toLocaleString()} words · ${stats.characters.toLocaleString()} characters`;
      return;
    }
    elements.captureStats.textContent = current.markdown.length.toLocaleString() + " characters";
    statsTimer = setTimeout(() => {
      const word = /\S+/g;
      let words = 0;
      while (word.test(current.markdown)) words++;
      updateStats({ words, characters: current.markdown.length });
    }, 200);
  }

  function showDocument(data, restored, previewShown) {
    current = data;
    const shortened = settings.largePageMode && data.markdown.length > 500000;
    if (!previewShown || !shortened) {
      elements.markdown.value = shortened ? data.markdown.slice(0, PREVIEW) : data.markdown;
    }
    elements.markdown.readOnly = shortened;
    elements.editButton.hidden = !shortened;
    elements.filename.value = data.filename;
    elements.pageBadge.textContent = data.selected ? "Selection" :
      data.pageType === "linkedin_profile" ? "LinkedIn profile" : "Web page";
    elements.pageBadge.hidden = false;
    elements.captureButton.textContent = restored ? "Capture fresh" : "Capture again";
    updateStats(data.stats);
    showWarnings(data.warnings);
    setStatus("ready", data.displayTitle || "Capture ready",
      restored ? "Draft restored from this device." : shortened
        ? "Showing the beginning. Copy and download include the full text."
        : "Review or edit the Markdown, then copy or download it.");
  }

  function editFullText() {
    if (!current || !elements.markdown.readOnly) return;
    elements.markdown.value = current.markdown;
    elements.markdown.readOnly = false;
    elements.editButton.hidden = true;
    elements.markdown.focus();
    setStatus("ready", current.displayTitle, "Editing the full Markdown file.");
  }

  function ensureActive(job) {
    if (job !== active || job.stopped) throw new Error("Capture cancelled.");
  }

  async function readPage(job, tab) {
    for (let attempt = 0; attempt < 2; attempt++) {
      ensureActive(job);
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["extractor-core.js", "content.js"]
      });
      ensureActive(job);
      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: "PAGE_TO_MARKDOWN_CAPTURE", settings, requestId: job.id, preview: settings.largePageMode
        });
        if (!response?.ok) throw new Error(response?.error || "The page did not return any capture data.");
        return response.data;
      } catch (error) {
        if (!/receiving end does not exist|could not establish connection/i.test(error.message)) throw error;
        if (attempt) throw new Error("Reload the page, then capture it again.");
      }
    }
  }

  async function drafts(action, url, extra = {}) {
    let timer;
    try {
      const response = await Promise.race([
        chrome.runtime.sendMessage({ type: "PAGE_TO_MARKDOWN_DRAFT", action, url, ...extra }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Draft storage timed out. Copy or download before closing.")), TIMEOUT);
        })
      ]);
      if (!response?.ok) throw new Error(response?.error || "Couldn’t access drafts. Copy or download before closing.");
      return response.draft;
    } finally {
      clearTimeout(timer);
    }
  }

  function edited(event) {
    if (!current || active) return;
    current.dirty = true;
    current.filename = elements.filename.value;
    if (event?.target === elements.markdown || !elements.markdown.readOnly) {
      current.markdown = elements.markdown.value;
      current.stats = null;
      updateStats();
    }
    elements.captureButton.textContent = "Capture fresh";
    if (!settings.autosave) return;
    const { markdown, filename, displayTitle, pageType, warnings } = current;
    const revision = current.revision = crypto.randomUUID();
    // Dispatch on input, while the popup is still alive. The worker owns the write queue.
    drafts("save", current.url, { draft: { markdown, filename, displayTitle, pageType, warnings, revision } })
      .then(() => {
        if (current?.revision === revision && !active) setStatus("ready", displayTitle, "Draft saved on this device.");
      }, error => {
        if (current?.revision === revision) setStatus("error", "Draft not saved", error.message);
      });
  }

  function progress(percent, detail) {
    elements.progress.hidden = elements.cancelButton.hidden = false;
    elements.progress.value = percent;
    elements.statusDetail.textContent = detail;
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === "PAGE_TO_MARKDOWN_PROGRESS" && active && !active.stopped &&
        active.id === message.requestId && sender.tab?.id === active.tabId && !active.receiving) {
      progress(message.percent, `Reading the page… ${message.percent}%`);
    }
    return false;
  });

  async function receiveText(job, data) {
    const length = data.stats.characters;
    job.receiving = true;
    // Do not touch an edited document until the entire replacement has arrived.
    if (!current?.dirty) {
      elements.markdown.value = data.markdown;
      elements.markdown.readOnly = true;
      job.previewShown = true;
    }
    elements.copyButton.disabled = elements.downloadButton.disabled = false;
    const pieces = [data.markdown];
    for (let offset = data.markdown.length; offset < length;) {
      const percent = Math.floor(offset / length * 100);
      progress(percent, `Receiving the full text… ${percent}%`);
      const chunk = await chrome.tabs.sendMessage(job.tabId, {
        type: "PAGE_TO_MARKDOWN_CHUNK", requestId: job.id, offset
      });
      ensureActive(job);
      if (!chunk?.ok || !chunk.text || offset + chunk.text.length > length) {
        throw new Error(chunk?.error || "Incomplete capture. Try again.");
      }
      pieces.push(chunk.text);
      offset += chunk.text.length;
    }
    data.markdown = pieces.join("");
  }

  async function loadDocument(job) {
    const [[tab], preferences] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }), PageSettings.load()
    ]);
    ensureActive(job);
    applySettings(preferences);
    if (!tab?.id || !tab.url) throw new Error("Chrome could not identify the active tab.");
    if (isRestrictedUrl(tab.url)) {
      throw new Error("Chrome cannot read this protected page. Open a regular website and try again.");
    }
    job.tabId = tab.id;
    if (settings.autosave && current?.url !== tab.url) {
      const saved = await drafts("get", tab.url);
      ensureActive(job);
      if (saved) {
        showDocument({ ...saved, url: tab.url, dirty: true }, true);
        return;
      }
    }

    const data = await readPage(job, tab);
    ensureActive(job);
    if (!data || typeof data.markdown !== "string" || !Number.isSafeInteger(data.stats?.characters) ||
        data.stats.characters < data.markdown.length) throw new Error("Invalid capture. Try again.");
    if (data.url !== tab.url) throw new Error("The page changed. Capture it again to read the new address.");
    if (data.markdown.length < data.stats.characters) await receiveText(job, data);
    ensureActive(job);
    const previous = current;
    showDocument({ ...data, filename: safeFilename(data.suggestedFilename) }, false, job.previewShown);
    if (previous?.revision && previous.url === data.url && settings.autosave) {
      drafts("remove", previous.url, { expectedRevision: previous.revision }).catch(error => {
        setStatus("error", "The previous draft may still be saved", error.message);
      });
    }
  }

  function stopCapture(timeout) {
    if (!active || active.stopped) return;
    active.stopped = true;
    active.reject(new Error(timeout ? "Capture timed out after 15 seconds. Try capturing again." : "Capture cancelled."));
    if (active.tabId) {
      chrome.tabs.sendMessage(active.tabId, { type: "PAGE_TO_MARKDOWN_CANCEL", requestId: active.id }).catch(() => {});
    }
  }

  async function captureActivePage() {
    if (active) return;
    const job = active = { id: crypto.randomUUID() };
    elements.confirmPanel.hidden = true;
    elements.captureButton.disabled = elements.editButton.disabled = true;
    setControlsEnabled(false);
    setStatus("working", "Reading this page…", "Collecting the content loaded in the active tab.");
    const stopped = new Promise((_, reject) => { job.reject = reject; });
    const timer = setTimeout(() => stopCapture(true), TIMEOUT);
    job.done = Promise.race([loadDocument(job), stopped]);
    try {
      await job.done;
    } catch (error) {
      if (job.previewShown) {
        if (current) showDocument(current, current.dirty);
        else elements.markdown.value = "";
      }
      const cancelled = error.message === "Capture cancelled.";
      setStatus(cancelled ? "ready" : "error", cancelled ? "Capture cancelled" : "Couldn’t capture this page",
        cancelled ? "You can capture the page again." : error.message);
      if (!current) elements.captureStats.textContent = "Capture unavailable";
    } finally {
      clearTimeout(timer);
      active = null;
      elements.cancelButton.hidden = elements.progress.hidden = true;
      elements.captureButton.disabled = elements.editButton.disabled = false;
      setControlsEnabled(!!current);
    }
  }

  async function copyMarkdown() {
    if (active) {
      try { await active.done; } catch { return; }
    }
    if (!current?.markdown) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(current.markdown);
      copied = true;
    } catch {
      editFullText();
      elements.markdown.focus();
      elements.markdown.select();
      try { copied = document.execCommand("copy"); } catch { /* Show the keyboard fallback below. */ }
    }
    elements.copyButton.textContent = copied ? "Copied" : "Copy failed";
    if (!copied) {
      setStatus("error", "Copy failed", "Chrome blocked the clipboard. Press Cmd+C or Ctrl+C to copy the selected Markdown.");
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { elements.copyButton.textContent = "Copy Markdown"; }, 1400);
  }

  async function downloadMarkdown() {
    if (active) {
      try { await active.done; } catch { return; }
    }
    if (!current?.markdown) return;
    const name = safeFilename(elements.filename.value);
    const filename = settings.skipSaveAs ? "Markdown/" + name : name;
    elements.filename.value = name;
    const objectUrl = URL.createObjectURL(new Blob([current.markdown], { type: "text/markdown;charset=utf-8" }));
    try {
      await chrome.downloads.download({
        url: objectUrl, filename, conflictAction: "uniquify", saveAs: !settings.skipSaveAs
      });
      setStatus("ready", "Download started", `${filename} is ready to save.`);
    } catch (error) {
      setStatus("error", "Download failed", error.message);
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    }
  }

  elements.captureButton.addEventListener("click", () => {
    if (!current?.dirty) return captureActivePage();
    elements.confirmPanel.hidden = false;
    elements.keepButton.focus();
  });
  elements.keepButton.addEventListener("click", () => {
    elements.confirmPanel.hidden = true;
    elements.markdown.focus();
  });
  elements.replaceButton.addEventListener("click", captureActivePage);
  elements.cancelButton.addEventListener("click", () => stopCapture(false));
  elements.editButton.addEventListener("click", editFullText);
  elements.markdown.addEventListener("input", edited);
  elements.filename.addEventListener("input", edited);
  elements.copyButton.addEventListener("click", copyMarkdown);
  elements.downloadButton.addEventListener("click", downloadMarkdown);
  elements.settingsLink.addEventListener("click", event => {
    event.preventDefault();
    chrome.runtime.openOptionsPage().catch(error => setStatus("error", "Couldn’t open settings", error.message));
  });
  document.addEventListener("keydown", event => {
    if (!settings.shortcuts || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const button = key === "s" && !event.shiftKey ? elements.downloadButton :
      key === "c" && event.shiftKey ? elements.copyButton : null;
    if (button && !button.disabled) {
      event.preventDefault();
      if (!event.repeat) return button === elements.copyButton ? copyMarkdown() : downloadMarkdown();
    }
  });
  PageSettings.subscribe(applySettings, () => setStatus("error", "Couldn’t load settings", "Reopen the popup to try again."));
  document.addEventListener("DOMContentLoaded", captureActivePage, { once: true });
})();
