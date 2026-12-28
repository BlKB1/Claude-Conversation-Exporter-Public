"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const stored = {};
const listeners = [];
const calls = [];
const artifactOrigin = "https://3f917407-cfb9-424a-80af-1b491b3f58be.frame.claudeusercontent.com";
const testHtml = "<!doctype html><html><head><title>Artifact test</title></head><body><main><h1>test</h1><table><tr><td>ok</td></tr></table></main></body></html>";
const backgroundSandbox = {
  console, Date, URL, Promise, Object, String, Number, Array, RegExp, Math, importScripts() {},
  browser: {
    tabs: {
      onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      async sendMessage(tabId, message, options) {
        calls.push({ tabId, message, options });
        return { ok: true, html: testHtml, captureMethod: "fetch-current-frame", responseContentType: "text/html", responseStatus: 200, frameOrigin: artifactOrigin, frameUuid: "3f917407-cfb9-424a-80af-1b491b3f58be", htmlCharacters: testHtml.length, titleCharacters: 13, elementCounts: { tables: 1 } };
      }
    },
    storage: { session: {
      async get(key) { return { [key]: stored[key] }; },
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
  const tabId = 81, frameId = 12;
  const key = `claudeExporterFrameScan:${tabId}:${frameId}`;
  stored[key] = { frameId, origin: artifactOrigin, artifactFrameDiagnostics: { candidateFrame: true } };
  const sender = { tab: { id: tabId, url: "https://claude.ai/chat/abcdef12" }, frameId: 0, url: "https://claude.ai/chat/abcdef12" };
  const result = await send({ type: "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML", frameId, origin: artifactOrigin }, sender);
  assert.equal(result?.ok, true);
  assert.equal(result?.html, testHtml);
  assert.equal(result?.artifactUrl, "https://claude.ai/code/artifact/3f917407-cfb9-424a-80af-1b491b3f58be");
  assert.equal(calls[0].options.frameId, frameId, "request must target the verified child frame");
  const blocked = await send({ type: "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML", frameId, origin: "https://evil.example" }, sender);
  assert.equal(blocked?.ok, false, "unapproved origins must be rejected");
  const blockedSender = await send({ type: "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML", frameId, origin: artifactOrigin }, { ...sender, frameId: 3 });
  assert.equal(blockedSender?.ok, false, "requests from non-top frames must be rejected");
  console.log(JSON.stringify({ test: "on-demand Artifact HTML capture relay", status: "PASS", frameTargeted: true, canonicalArtifactLink: true, unapprovedOriginRejected: true, nonTopSenderRejected: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
