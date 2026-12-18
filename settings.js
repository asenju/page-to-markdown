(function initializeSettings(global) {
  "use strict";

  const defaults = Object.freeze({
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
  });
  const keys = Object.keys(defaults);
  const choices = {
    frontmatter: ["full", "minimal", "none"],
    images: ["keep", "alt", "drop"]
  };

  function normalize(raw) {
    const settings = { ...defaults };
    for (const key of keys) {
      const value = raw?.[key];
      if (key === "filenameTemplate") {
        if (typeof value === "string" && value.trim()) settings[key] = value.trim().slice(0, 180);
      } else if (choices[key] ? choices[key].includes(value) : typeof value === "boolean") {
        settings[key] = value;
      }
    }
    return settings;
  }

  async function load() {
    return normalize(await chrome.storage.local.get(keys));
  }

  async function save(key, value) {
    if (!keys.includes(key)) throw new Error("Unknown setting.");
    // A single-key write cannot overwrite a concurrent change to another setting.
    await chrome.storage.local.set({ [key]: normalize({ [key]: value })[key] });
  }

  async function reset() {
    await chrome.storage.local.set({ ...defaults });
  }

  function subscribe(callback, onError = console.error) {
    let revision = 0;
    async function changed(changes, area) {
      if (area !== "local" || !keys.some((key) => Object.hasOwn(changes, key))) return;
      const request = ++revision;
      try {
        const settings = await load();
        if (request === revision) callback(settings);
      } catch (error) {
        if (request === revision) onError(error);
      }
    }
    chrome.storage.onChanged.addListener(changed);
    return () => {
      revision++;
      chrome.storage.onChanged.removeListener(changed);
    };
  }

  const api = { defaults, normalize, load, save, reset, subscribe };
  global.PageSettings = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
