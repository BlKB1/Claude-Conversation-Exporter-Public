"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
assert.equal(manifest.version, "0.1.36");
assert.ok(manifest.host_permissions.includes("https://*.frame.claudeusercontent.com/*"));
assert.ok(manifest.content_scripts.some(x => x.all_frames === true && x.matches.includes("https://*.frame.claudeusercontent.com/*")));

const stored = {};
const listeners = [];
const backgroundSandbox = {
  console, Date, URL, Promise, Object, String, Number, Array, RegExp, Math, importScripts() {},
  browser: {
    tabs: { onUpdated: { addListener() {} }, onRemoved: { addListener() {} } },
    storage: { session: {
      async get() { return { ...stored }; },
      async set(values) { Object.assign(stored, values); return {}; },
      async remove(keys) { for (const key of keys) delete stored[key]; return {}; }
    } },
    runtime: { onMessage: { addListener(fn) { listeners.push(fn); } } }
  }
};
backgroundSandbox.globalThis = backgroundSandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "background.js"), "utf8"), backgroundSandbox, { filename: "background.js" });

async function send(message, sender) {
  let result;
  for (const listener of listeners) {
    const maybe = listener(message, sender);
    if (maybe !== undefined) result = await maybe;
  }
  return result;
}

(async () => {
  const artifactOrigin = "https://3f917407-cfb9-424a-80af-1b491b3f58be.frame.claudeusercontent.com";
  const sender = { tab: { id: 71, url: "https://claude.ai/chat/abcdef12" }, frameId: 9, url: `${artifactOrigin}/render` };
  const scan = {
    schema: "claude-exporter-frame-scan@1", isTopFrame: false, origin: artifactOrigin,
    protocol: "https:", bodyTextCharacters: 420, images: { total: 0, scanned: 0, loaded: 0, brokenOrIncomplete: 0, sourceSchemes: {}, mimeHints: {} },
    svgElements: 0, canvas: [], nestedIframes: [], objectElements: 0, embedElements: 0,
    artifactFrameDiagnostics: {
      schema: "claude-artifact-frame-dom@1", candidateFrame: true, contentType: "text/html",
      documentElementPresent: true, titleCharacters: 18, bodyTextCharacters: 420,
      elementCounts: { html: 1, body: 1, main: 1, anchors: 2, buttons: 1, pre: 0, code: 0, scripts: 3 },
      downloadAttributeCount: 1,
      linkSchemeCounts: { sameOrigin: 1, data: 0, blob: 0, httpsExternal: 1, httpExternal: 0, empty: 0, other: 0 },
      semanticTokenCounts: { html: 2, artifact: 1, download: 1 },
      note: "metadata only"
    }
  };
  const accepted = await send({ type: "CLAUDE_EXPORTER_FRAME_SCAN_REPORT", scan }, sender);
  assert.equal(accepted?.ok, true, "Artifact frame scan should be accepted from the narrow allowlist");

  const rejectedSender = { ...sender, url: "https://evil.example/render" };
  const rejected = await send({ type: "CLAUDE_EXPORTER_FRAME_SCAN_REPORT", scan }, rejectedSender);
  assert.equal(rejected?.ok, false, "unapproved frame origins must be rejected");

  const get = await send({ type: "CLAUDE_EXPORTER_GET_FRAME_SCANS" }, { tab: { id: 71 }, frameId: 0, url: "https://claude.ai/chat/abcdef12" });
  assert.equal(get.scans.length, 1);
  assert.equal(get.scans[0].origin, artifactOrigin);
  assert.equal(get.scans[0].artifactFrameDiagnostics.contentType, "text/html");
  assert.equal(get.scans[0].artifactFrameDiagnostics.elementCounts.anchors, 2);
  assert.equal(JSON.stringify(get.scans).includes("rendered secret text"), false);
  console.log(JSON.stringify({ test: "Claude Artifact content-frame probe allowlist and metadata relay", status: "PASS", artifactHostPermission: true, reportOriginVerified: true, unapprovedOriginRejected: true, metadataRelayed: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
