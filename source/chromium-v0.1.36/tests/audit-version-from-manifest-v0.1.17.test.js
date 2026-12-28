"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const root = path.join(__dirname, "..");
const sandbox = {
  console, Date, TextEncoder, URL, Set, Map, Array, Object, String, Number, RegExp, Math, Promise,
  crypto: webcrypto,
  browser: { runtime: { getManifest: () => ({ version: "0.1.25" }) } },
  window: {}
};
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "audit.js"), "utf8"), sandbox, { filename: "audit.js" });
(async () => {
  const report = await sandbox.window.ClaudeExportAudit.buildReport(
    { messages: [] },
    { includeThinking: false, includeTools: false, includeImages: true, includeAttachments: true },
    "pdf",
    {}
  );
  assert.equal(report.extensionVersion, "0.1.25", "audit must use the installed manifest version");
  console.log(JSON.stringify({ test: "audit extensionVersion from manifest", status: "PASS", extensionVersion: report.extensionVersion }));
})().catch(error => { console.error(error); process.exitCode = 1; });
