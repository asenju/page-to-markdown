(function initializePageCapture(global) {
  "use strict";

  const core = global.ProfileExportCore;
  if (!core?.elementToMarkdownAsync) {
    throw new Error("Page to Markdown could not load its extraction helpers.");
  }

  const LINKEDIN_SECTION_NAMES = [
    "About",
    "Experience",
    "Education",
    "Skills",
    "Recommendations",
    "Licenses & certifications",
    "Projects",
    "Volunteer experience",
    "Honors & awards",
    "Publications",
    "Courses",
    "Languages",
    "Interests",
    "Activity"
  ];

  const LINKEDIN_DETAIL_SECTIONS = {
    certifications: "Licenses & certifications",
    courses: "Courses",
    education: "Education",
    experience: "Experience",
    honors: "Honors & awards",
    interests: "Interests",
    languages: "Languages",
    projects: "Projects",
    publications: "Publications",
    recommendations: "Recommendations",
    skills: "Skills",
    "volunteering-experiences": "Volunteer experience"
  };

  function queryMeta(name, property = false) {
    const attribute = property ? "property" : "name";
    return core.normalizeInline(document.querySelector(`meta[${attribute}="${name}"]`)?.content);
  }

  function firstPersonJsonLd() {
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const parsed = JSON.parse(script.textContent);
        const candidates = Array.isArray(parsed) ? parsed : parsed?.["@graph"] || [parsed];
        const person = candidates.find((item) => {
          const type = item?.["@type"];
          return type === "Person" || (Array.isArray(type) && type.includes("Person"));
        });
        if (person) {
          return person;
        }
      } catch (_error) {
        // Ignore invalid or unrelated structured data blocks.
      }
    }
    return null;
  }

  function isLinkedInProfile() {
    return /(^|\.)linkedin\.com$/i.test(location.hostname) && /^\/in\//i.test(location.pathname);
  }

  function contentRoot() {
    // Capture a common ancestor once, including the post alongside any article comments.
    const mains = document.querySelectorAll("main, [role='main']");
    if (mains.length > 1) return document.body;
    if (mains.length) return mains[0];
    const articles = document.querySelectorAll("article");
    if (articles.length === 1 && articles[0].textContent.length >= 400 &&
        articles[0].textContent.length >= document.body.textContent.length * 0.6) return articles[0];
    return document.body;
  }

  function pageTitle() {
    const ogTitle = queryMeta("og:title", true);
    if (ogTitle) {
      // An SPA can leave both head tags on the previous route.
      const canonical = core.absoluteUrl(document.querySelector('link[rel="canonical"]')?.href, location.href, false);
      if (!canonical || new URL(canonical).pathname === location.pathname) return ogTitle;
    }
    return core.normalizeInline(document.querySelector("h1")?.textContent) ||
      core.normalizeInline(document.title) || location.hostname;
  }

  function indexSections(root) {
    const names = new Map();
    const sections = new Map();
    for (const name of LINKEDIN_SECTION_NAMES) {
      const key = core.normalizeForComparison(name);
      for (const variant of [key, key + " " + key, key + key]) names.set(variant, name);
    }
    const slug = location.pathname.match(/\/details\/([^/]+)/i)?.[1]?.toLowerCase();
    if (LINKEDIN_DETAIL_SECTIONS[slug]) sections.set(LINKEDIN_DETAIL_SECTIONS[slug], root);
    const match = text => names.get(core.normalizeForComparison(text));
    for (const h of root.querySelectorAll("h2, h3")) {
      const name = match(h.innerText) || match(h.textContent);
      if (name && !sections.has(name)) sections.set(name, h.closest("section") || h.parentElement);
    }
    for (const section of root.querySelectorAll("section")) {
      const name = match((section.innerText || "").trimStart().split("\n", 1)[0]);
      if (name && !sections.has(name)) sections.set(name, section);
    }
    return sections;
  }

  function linkedinTopCard(root, personData) {
    const nameElement = root.querySelector("h1");
    const headingName = core.normalizeInline(nameElement?.innerText);
    const headingIsSectionName = LINKEDIN_SECTION_NAMES.some(
      (sectionName) => core.normalizeForComparison(sectionName) === core.normalizeForComparison(headingName)
    );
    const titleName = pageTitle()
      .replace(/\s*\|\s*LinkedIn\s*$/i, "")
      .split(" - ")[0]
      .trim();
    const name =
      (headingIsSectionName ? "" : headingName) ||
      core.normalizeInline(personData?.name) ||
      titleName;
    const headlineElement = root.querySelector(
      ".text-body-medium.break-words, .pv-text-details__left-panel .text-body-medium, [data-generated-suggestion-target]"
    );
    const locationElement = root.querySelector(
      ".text-body-small.inline.t-black--light.break-words, .pv-text-details__left-panel .text-body-small"
    );

    let headline = core.normalizeInline(personData?.jobTitle) || core.normalizeInline(headlineElement?.innerText);
    let profileLocation = core.normalizeInline(locationElement?.innerText);

    if ((!headline || !profileLocation) && nameElement) {
      const nearby = core.textLines(nameElement.closest("section") || nameElement.parentElement?.parentElement)
        .filter((line) => core.normalizeForComparison(line) !== core.normalizeForComparison(name))
        .filter((line) => !/^(connect|message|more|follow|contact info)$/i.test(line));

      if (!headline) {
        headline = nearby.find((line) => !/connections?|followers?|contact info|mutual/i.test(line)) || "";
      }
      if (!profileLocation) {
        profileLocation = nearby.find((line) => /,/.test(line) && !/connections?|followers?/i.test(line)) || "";
      }
    }

    return { name, headline, location: profileLocation };
  }

  function findConnectionDate(lines) {
    const date = /\b(?:[a-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[a-z]{3,9}\s+\d{4}|\d{1,4}[./-]\d{1,2}[./-]\d{1,4})\b/i;
    for (let i = 0; i < lines.length; i++) {
      if (/^(connected(?: on| since)?|connection (?:date|since)):?$/i.test(lines[i])) {
        const next = lines[i + 1]?.match(date);
        if (next) return next[0];
      } else if (/\b(?:connected (?:on|since)|connection (?:date|since))\b/i.test(lines[i])) {
        return lines[i];
      }
    }
    return "";
  }

  function similaritySignals(lines) {
    const signals = lines.filter((line) =>
      /\b(mutual|in common|you both|both know|shared (?:interest|connection|school|company)|also attended|also worked)\b/i.test(line)
    );
    return [...new Set(signals)].slice(0, 20);
  }

  function frontmatter({ title, source, capturedAt, pageType, settings }) {
    if (settings.frontmatter === "none") return "";
    const lines = ["---", `title: ${core.yamlQuote(title)}`, `source: ${core.yamlQuote(source)}`];
    if (settings.frontmatter !== "minimal") {
      lines.push(`captured_at: ${core.yamlQuote(capturedAt)}`, `site: ${core.yamlQuote(location.hostname)}`,
        `page_type: ${core.yamlQuote(pageType)}`);
    }
    return lines.concat("---").join("\n") + "\n";
  }

  function addContents(body) {
    const anchors = new Set();
    const counts = new Map();
    const links = [];
    let fence = "";
    for (const line of body.split("\n")) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = "";
        continue;
      }
      if (fence) continue;
      const heading = /^(#{1,6}) (.+)$/.exec(line);
      if (!heading) continue;
      const label = heading[2].replace(/!?\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)/g, "$1").replace(/[`*\\]/g, "");
      const base = label.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
      if (!base) continue;
      let slug = base;
      let index = counts.get(base) || 0;
      while (anchors.has(slug)) slug = base + "-" + (++index);
      counts.set(base, index);
      anchors.add(slug);
      if (links.length || !line.startsWith("# ")) {
        links.push("- [" + core.escapeMarkdown(label) + "](#" + slug + ")");
      }
    }
    const first = body.indexOf("\n");
    return !links.length ? body : body.slice(0, first) + "\n\n**Table of contents**\n\n" + links.join("\n") + "\n" + body.slice(first);
  }

  async function linkedinMarkdown({ root, title, source, capturedAt, personData, settings, checkpoint }) {
    const topCard = linkedinTopCard(root, personData);
    const dialog = document.querySelector('[role="dialog"]:not([aria-hidden="true"])');
    const separate = dialog && !root.contains(dialog);
    const lines = [...core.textLines(root), ...(separate ? core.textLines(dialog) : [])];
    const connectionDate = findConnectionDate(lines);
    const similarities = similaritySignals(lines);
    const index = indexSections(root);
    // Collect section output on the way out of the same walk that renders the full profile.
    const sectionsByNode = new Map(Array.from(index.values(), node => [node, ""]));
    const profile = await core.elementToMarkdownAsync(root, document.baseURI, { ...settings, sections: sectionsByNode }, checkpoint);
    const sections = LINKEDIN_SECTION_NAMES.map(name => ({ name, markdown: sectionsByNode.get(index.get(name)) }))
      .filter(section => section.markdown?.trim());
    const dialogCapture = separate ? await core.elementToMarkdownAsync(dialog, document.baseURI, settings, checkpoint) : "";
    const completeCapture = [profile, dialogCapture].filter(Boolean).join("\n\n### Open detail panel\n\n");
    const parts = [
      `# ${core.escapeMarkdown(topCard.name || title)}`,
      "",
      "> Captured from the profile content loaded in this browser tab. LinkedIn may keep additional details in collapsed or separate views.",
      "",
      "## Profile summary",
      "",
      `- **Name:** ${topCard.name || "Not visible"}`,
      `- **Headline / current role:** ${topCard.headline || "Not visible"}`,
      `- **Location:** ${topCard.location || "Not visible"}`,
      `- **Connection date:** ${connectionDate || "Not visible on this page"}`,
      `- **Profile:** [${source}](${core.markdownDestination(source)})`,
      `- **Captured:** ${capturedAt}`
    ];

    if (similarities.length) {
      parts.push("", "## Similarity and relationship signals", "", ...similarities.map((signal) => `- ${signal}`));
    }

    if (sections.length) {
      parts.push("", "## Structured profile sections");
      for (const section of sections) {
        const markdown = section.markdown.replace(/^#{1,6}\s+[^\n]+\n*/, "").trim();
        parts.push("", `### ${section.name}`, "", markdown);
      }
    }

    parts.push("", "## Complete visible profile capture", "", completeCapture);

    const warnings = [
      "LinkedIn can place full Skills, Experience, Education, and other details behind “Show all” links. This file contains only content loaded in the current tab."
    ];
    if (!sections.some((section) => section.name === "Skills")) {
      warnings.push("No Skills section was visible. Open the profile’s full Skills view and capture again to export all loaded skills.");
    }
    if (!connectionDate) {
      warnings.push("No connection date was visible, so the export marks it as unavailable.");
    }

    return {
      markdown: core.cleanMarkdown(parts.join("\n")),
      warnings,
      displayTitle: topCard.name || title
    };
  }

  async function genericMarkdown({ root, title, source, capturedAt, personData, settings, checkpoint }) {
    const content = await core.elementToMarkdownAsync(root, document.baseURI || location.href, settings, checkpoint);
    const parts = [
      `# ${core.escapeMarkdown(title)}`,
      "",
      `- **Source:** [${source}](${core.markdownDestination(source)})`,
      `- **Captured:** ${capturedAt}`
    ];
    if (!settings.range) {
      const description = queryMeta("description") || queryMeta("og:description", true);
      const author = queryMeta("author") || core.normalizeInline(personData?.name);
      const published = queryMeta("article:published_time", true) ||
        core.normalizeInline(document.querySelector("time[datetime]")?.dateTime);
      if (author) parts.push(`- **Author:** ${author}`);
      if (published) parts.push(`- **Published:** ${published}`);
      if (description) parts.push("", "## Page summary", "", description);
    }
    parts.push("", settings.range ? "## Selection" : "## Page content", "");
    return {
      markdown: parts.join("\n") + "\n" + (content || "No readable page content was found.\n"),
      warnings: content ? [] : ["No readable text was found in the page’s main content area."],
      displayTitle: title
    };
  }

  function selectedRange() {
    const selection = global.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed || !selection.toString().trim()) return null;
    return selection.getRangeAt(0);
  }

  function selectionRoot(range) {
    const ancestor = range.commonAncestorContainer;
    const element = ancestor.nodeType === 3 ? ancestor.parentElement : ancestor;
    // A partial selection inside <pre><code> still needs the enclosing fence.
    return element?.closest?.("pre") || element || ancestor;
  }

  function yieldTask() {
    if (global.scheduler?.yield) return global.scheduler.yield();
    return new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }

  function makeCheckpoint(job, size, showProgress) {
    let lastYield = performance.now();
    let lastPercent = -1;
    return async (characters, force = false) => {
      if (job.cancelled) throw new Error("Capture cancelled.");
      if (showProgress) {
        const percent = Math.min(99, Math.floor(characters / size * 20) * 5);
        if (percent > lastPercent) {
          lastPercent = percent;
          // The popup may already be closed. No page content goes into progress events.
          chrome.runtime.sendMessage({ type: "PAGE_TO_MARKDOWN_PROGRESS", requestId: job.id, percent }).catch(() => {});
        }
      }
      if (force || performance.now() - lastYield >= 10) {
        await yieldTask();
        lastYield = performance.now();
        if (job.cancelled) throw new Error("Capture cancelled.");
      }
    };
  }

  async function capturePage(job, options) {
    const url = location.href;
    const range = options.selectionOnly !== false && selectedRange();
    const linkedIn = !range && isLinkedInProfile();
    const root = range ? selectionRoot(range) : contentRoot();
    const settings = { ...options, range, warnings: new Set() };
    const title = pageTitle();
    const source = settings.stripTracking === false ? url : core.stripTracking(url);
    const capturedAt = new Date().toISOString();
    const pageType = linkedIn ? "linkedin_profile" : "web_page";
    const text = root?.textContent || root?.nodeValue || "";
    const size = text.length;
    // Only the middle band can cross the threshold when encoded as UTF-8.
    const large = size >= 500000 || (size >= 166667 && new TextEncoder().encode(text).length >= 500000);
    const checkpoint = makeCheckpoint(job, size, large && job.id && settings.largePageMode !== false);
    if (large) await checkpoint(0, true);
    const context = { root, title, source, capturedAt, personData: range ? null : firstPersonJsonLd(), settings, checkpoint };
    const result = await (linkedIn ? linkedinMarkdown(context) : genericMarkdown(context));
    const displayTitle = result.displayTitle;
    const body = settings.tableOfContents ? addContents(result.markdown) : result.markdown;
    const markdown = frontmatter({ title: displayTitle, source, capturedAt, pageType, settings }) + body;
    const tokens = { title: displayTitle, site: location.hostname, date: capturedAt.slice(0, 10) };
    const filename = settings.useTemplate && settings.filenameTemplate
      ? settings.filenameTemplate.replace(/\{(title|site|date)\}/g, (_, key) => tokens[key]) : displayTitle;
    let words = 0;
    const word = /\S+/g;
    while (word.test(markdown)) {
      if (++words % 32768 === 0) await checkpoint(size);
    }
    if (location.href !== url) throw new Error("The page changed during capture. Try again.");
    if (job.cancelled) throw new Error("Capture cancelled.");
    return {
      url, markdown, displayTitle, pageType, selected: !!range, warnings: [...result.warnings, ...settings.warnings],
      suggestedFilename: core.sanitizeFilename(filename), stats: { characters: markdown.length, words }
    };
  }

  // Only an explicitly requested preview is split. Other callers still get the full response.
  const PREVIEW = 64 * 1024;
  const CHUNK = 192 * 1024;
  let active = null;
  let transfer = null;
  function release() {
    if (transfer) clearTimeout(transfer.expiry);
    transfer = null;
  }

  function listener(message, _sender, reply) {
    const id = message?.requestId;
    if (message?.type === "PAGE_TO_MARKDOWN_CANCEL") {
      if (active && active.id === id) active.cancelled = true;
      if (transfer && transfer.id === id) release();
      reply({ ok: true });
      return false;
    }
    if (message?.type === "PAGE_TO_MARKDOWN_CHUNK") {
      if (!transfer || transfer.id !== id || transfer.offset !== message.offset) {
        reply({ ok: false, error: "The preview expired. Capture the page again." });
      } else {
        const text = transfer.text.slice(transfer.offset, transfer.offset + CHUNK);
        transfer.offset += text.length;
        if (transfer.offset === transfer.text.length) release();
        reply({ ok: true, text });
      }
      return false;
    }
    if (message?.type !== "PAGE_TO_MARKDOWN_CAPTURE") return false;
    if (active) active.cancelled = true;
    release();
    const job = active = { id, cancelled: false };
    capturePage(job, message.settings || {}).then(data => {
      if (id && message.preview && data.markdown.length > 500000) {
        transfer = { id, text: data.markdown, offset: PREVIEW, expiry: setTimeout(release, 15000) };
        data.markdown = data.markdown.slice(0, PREVIEW);
      }
      reply({ ok: true, data });
    }, error => reply({ ok: false, error: error.message || "Couldn’t read this page." }))
      .finally(() => { if (active === job) active = null; });
    return true;
  }

  // Replace the previous listener, including a stale registration after an extension reload.
  const previous = global.__PAGE_TO_MARKDOWN_READY__;
  if (previous?.listener && previous.id === chrome.runtime.id) {
    chrome.runtime.onMessage.removeListener(previous.listener);
    previous.dispose();
  }
  chrome.runtime.onMessage.addListener(listener);
  global.__PAGE_TO_MARKDOWN_READY__ = {
    id: chrome.runtime.id, listener,
    dispose() {
      if (active) active.cancelled = true;
      release();
    }
  };
})(globalThis);
