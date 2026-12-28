"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const conversationId = "abcdef12-2222-4222-8222-222222222222";
const widgetOrigin = "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com";
const fingerprint = "fnv1a32-12345678";
let polls = 0;
const sandbox = {
  console, URL, Date, Map, Set, Array, Object, String, Number, Math, RegExp, Promise,
  Uint8Array, TextEncoder, TextDecoder, ArrayBuffer, DataView,
  setTimeout, clearTimeout, setInterval, clearInterval,
  location: { href: `https://claude.ai/chat/${conversationId}`, origin: "https://claude.ai", pathname: `/chat/${conversationId}` },
  document: { documentElement: { querySelectorAll() { return []; } }, body: { querySelectorAll() { return []; } }, cookie: "", querySelectorAll() { return []; } },
  window: { top: null, scrollX: 0, scrollY: 0, scrollTo() {} },
  browser: { runtime: { onMessage: { addListener() {} }, async sendMessage(message) {
    if (message?.type !== "CLAUDE_EXPORTER_GET_FRAME_SCANS") return { ok: true };
    polls++;
    if (polls < 3) return { scans: [] };
    const state = sandbox.__claudeExporterFrameAssetTransferState_v014;
    if (!state.completed.length) {
      for (let i = 0; i < 4; i++) state.completed.push({
        conversationKey: conversationId, origin: widgetOrigin, frameId: 45,
        frameUrlFingerprint: fingerprint,
        item: { dataUrl: `data:image/png;base64,${Buffer.from(`img-${i}`).toString("base64")}` }
      });
    }
    return { scans: [{
      schema: "claude-exporter-frame-scan@1", frameId: 45, origin: widgetOrigin,
      assetTransfer: { candidates: 4, deliveredImages: 4, failedImages: 0, complete: true }
    }] };
  } } }
};
sandbox.window.top = sandbox.window;
sandbox.globalThis = sandbox;
const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
  "\nglobalThis.__waitForChildFrameAssets = waitForChildFrameAssets;\n";
vm.runInNewContext(source, sandbox, { filename: "content.js" });
sandbox.__claudeExporterFrameAssetTransferState_v014 = {
  pending: new Map(), completed: [], failures: [],
  counters: { begins: 0, chunks: 0, bytes: 0, completed: 0, failed: 0 },
  currentConversationKey: conversationId
};

(async () => {
  const frames = [{ srcOrigin: widgetOrigin, _srcFingerprint: fingerprint }];
  const associations = new Map([[fingerprint, { messageNumber: 6, messageRole: "assistant" }]]);
  const result = await sandbox.__waitForChildFrameAssets(frames, associations, {
    maxWaitMs: 500, pollIntervalMs: 5, quietPeriodMs: 10
  });
  assert.ok(polls >= 3, "waiter must keep polling when the service worker has not yet reported the complete transfer");
  assert.equal(result.diagnostics.completed, true);
  assert.equal(result.diagnostics.expectedAssets, 4);
  assert.equal(result.diagnostics.deliveredAssets, 4);
  assert.equal(result.diagnostics.pendingTransfers, 0);
  assert.equal(result.diagnostics.timedOut, false);
  assert.equal(result.childReports.length, 1);
  console.log(JSON.stringify({
    test: "Chromium waits for delayed service-worker/iframe asset acknowledgements before snapshot",
    status: "PASS",
    polls,
    expectedAssets: result.diagnostics.expectedAssets,
    deliveredAssets: result.diagnostics.deliveredAssets,
    quietWaitMs: result.diagnostics.waitMs
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
