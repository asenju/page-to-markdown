const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

test("manifest uses on-demand access instead of permanent host access", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes("activeTab"));
  assert.ok(manifest.permissions.includes("scripting"));
  assert.equal(manifest.host_permissions, undefined);
});

test("manifest references files that exist", () => {
  const referencedFiles = [
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon)
  ];

  for (const filename of referencedFiles) {
    assert.ok(fs.existsSync(path.join(root, filename)), `Missing manifest file: ${filename}`);
  }
});
