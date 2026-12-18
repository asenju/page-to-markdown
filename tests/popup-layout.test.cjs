const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.resolve(__dirname, "..", "popup.css"), "utf8");

function ruleFor(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] || "";
}

function pixelValue(rule, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = rule.match(new RegExp(`${escaped}\\s*:\\s*(\\d+)px`));
  return match ? Number(match[1]) : null;
}

test("popup does not require more than Chrome's 600px action-popup height", () => {
  for (const selector of ["body", ".shell"]) {
    const minimumHeight = pixelValue(ruleFor(selector), "min-height");
    assert.ok(
      minimumHeight === null || minimumHeight <= 600,
      `${selector} requires ${minimumHeight}px and forces Chrome to clip the popup`
    );
  }
});

test("capture progress uses a thin square track and the theme's accent fill in Chrome", () => {
  const progress = ruleFor("progress");
  const height = pixelValue(progress, "height");
  assert.ok(height >= 4 && height <= 6);
  assert.match(progress, /appearance:\s*none/);
  assert.match(progress, /border-radius:\s*0;/);
  assert.match(ruleFor("progress::-webkit-progress-bar"), /background:\s*var\(--(?:rule|sunk)\)/);
  assert.match(ruleFor("progress::-webkit-progress-value"), /background:\s*var\(--accent\)/);
});
