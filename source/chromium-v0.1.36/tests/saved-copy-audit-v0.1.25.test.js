"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const sandbox = {
  URL, TextEncoder, Uint8Array, Date, Map, Set, Array, Object, String, Number, Math, RegExp,
  browser: { runtime: { getManifest: () => ({ version: "0.1.25" }) } }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "audit.js"), "utf8"), sandbox, { filename: "audit.js" });
(async () => {
  const transcript = {
    exportScope: "all", messages: [{ role: "assistant", blocks: [{ kind: "image_gallery", items: [{ name: "source image" }] }] }],
    assetAudit: {
      listingAttempted: true, listingFailed: false,
      savedCopiesLookupAttempted: true, savedCopiesLookupFailed: false,
      savedCopiesFound: 4, savedCopyFilesRecovered: 4, savedCopyFailures: 0,
      presentFilesPathCount: 4, wiggleFallbackAttempted: 0, wiggleFallbackSucceeded: 0,
      fileLinksRecovered: 4, fileLinksUnavailable: 0,
      failedDownloads: 0, downloadedFiles: 4, imagesDownloaded: 4
    },
    iframeDiagnostics: {
      widgetHydration: {
        attempted: true, targetWidgetMessages: 1, targetRowsFound: 1,
        scrollsSucceeded: 1, activationWaitMs: 400, activatedFrameCount: 1,
        frameAssociations: 1, failureReason: null
      }
    }
  };
  const report = await sandbox.ClaudeExportAudit.buildReport(transcript, {
    includeTools: true, includeThinking: false, includeImages: true, includeAttachments: true
  }, "html", {});
  const assets = JSON.parse(JSON.stringify(report.assets));
  assert.equal(report.extensionVersion, "0.1.25");
  assert.equal(assets.savedCopiesLookupAttempted, true);
  assert.equal(assets.savedCopiesLookupFailed, false);
  assert.equal(assets.savedCopiesFound, 4);
  assert.equal(assets.savedCopyFilesRecovered, 4);
  assert.equal(assets.savedCopyFailures, 0);
  assert.equal(assets.presentFilesPathCount, 4);
  assert.equal(assets.wiggleFallbackAttempted, 0);
  assert.equal(assets.fileLinksRecovered, 4);
  const iframe = JSON.parse(JSON.stringify(report.iframeDiagnostics));
  assert.equal(iframe.widgetHydration.targetRowsFound, 1);
  assert.equal(iframe.widgetHydration.activatedFrameCount, 1);
  assert.equal(report.privacy.fullUrlsIncluded, false);
  assert.equal(report.privacy.conversationIdIncluded, false);
  console.log(JSON.stringify({
    test: "privacy-safe audit reports saved-copy fallback outcomes",
    status: "PASS",
    savedCopiesFound: assets.savedCopiesFound,
    savedCopyFilesRecovered: assets.savedCopyFilesRecovered,
    widgetHydrationRows: iframe.widgetHydration.targetRowsFound,
    fileLinksRecovered: assets.fileLinksRecovered,
    noURLsOrFileBytes: true
  }));
})().catch(error => { console.error(error); process.exitCode = 1; });
