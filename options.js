(function initializeOptions() {
  "use strict";

  const preferences = document.getElementById("preferences");
  const reset = document.getElementById("reset");
  const status = document.getElementById("status");
  const template = document.getElementById("filenameTemplate");
  const deleteDrafts = document.getElementById("deleteDrafts");
  const draftConfirm = document.getElementById("draftConfirm");
  const keepDrafts = document.getElementById("keepDrafts");
  const confirmDelete = document.getElementById("confirmDelete");
  let current;
  let revision = 0;

  function notice(text, error = false) {
    status.textContent = text;
    status.className = error ? "error" : "";
  }

  function display(settings) {
    current = settings;
    for (const [key, value] of Object.entries(settings)) {
      const control = document.getElementById(key);
      if (control.type === "checkbox") control.checked = value;
      else if (control !== template || document.activeElement !== template) control.value = value;
    }
    template.disabled = !settings.useTemplate;
    preferences.disabled = reset.disabled = false;
  }

  function loadFailed() {
    notice("Couldn’t load settings. Reload this page to try again.", true);
  }

  async function save({ target }) {
    const request = ++revision;
    const value = target.type === "checkbox" ? target.checked : target.value;
    try {
      await PageSettings.save(target.id, value);
      if (request === revision) notice("Settings saved on this device.");
    } catch {
      if (request !== revision) return;
      display(current);
      notice("Couldn’t save this change. Check Chrome’s storage and try again.", true);
    }
  }

  // Closing a tab need not blur a text field. Keep the last input even in that case.
  template.addEventListener("input", save);
  preferences.addEventListener("change", (event) => {
    if (event.target !== template) return save(event);
    template.value = PageSettings.normalize({ filenameTemplate: template.value }).filenameTemplate;
  });
  reset.addEventListener("click", async () => {
    revision++;
    preferences.disabled = reset.disabled = true;
    try {
      await PageSettings.reset();
      display(PageSettings.defaults);
      notice("Default settings restored. Saved drafts are unchanged.");
    } catch {
      display(current);
      notice("Couldn’t reset settings. Check Chrome’s storage and try again.", true);
    }
  });

  function askToDelete(asking) {
    draftConfirm.hidden = !asking;
    deleteDrafts.disabled = asking;
    (asking ? keepDrafts : deleteDrafts).focus();
  }

  deleteDrafts.addEventListener("click", () => askToDelete(true));
  keepDrafts.addEventListener("click", () => askToDelete(false));
  confirmDelete.addEventListener("click", async () => {
    revision++;
    askToDelete(false);
    try {
      const response = await chrome.runtime.sendMessage({ type: "PAGE_TO_MARKDOWN_DRAFT", action: "clear" });
      if (!response?.ok) throw new Error();
      notice("Saved drafts deleted.");
    } catch {
      notice("Couldn’t delete saved drafts. Reload this page and try again.", true);
    }
  });

  PageSettings.subscribe(display, loadFailed);
  PageSettings.load().then((settings) => {
    if (!current) display(settings);
    notice("Changes are saved on this device.");
  }, loadFailed);
})();
