"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
for (const size of [16, 32, 48, 96, 128]) {
  const file = path.join(root, "icons", `icon-${size}.png`);
  assert.ok(fs.existsSync(file), `icon-${size}.png must exist`);
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.readUInt32BE(0), 0x89504e47, `${size}px icon must be a PNG`);
  assert.equal(manifest.icons[String(size)], `icons/icon-${size}.png`);
  assert.equal(manifest.action.default_icon[String(size)], `icons/icon-${size}.png`);
}
const popup = fs.readFileSync(path.join(root, "popup.html"), "utf8");
assert.match(popup, /rel="icon"[^>]+icons\/icon-32\.png/);
assert.match(popup, /class="brand-icon"[^>]+icons\/icon-48\.png/);
console.log(JSON.stringify({ test: "Claude extension icon and popup favicon assets", status: "PASS", sizes: [16, 32, 48, 96, 128] }));
