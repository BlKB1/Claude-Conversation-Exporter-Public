"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const context = {
  window: {},
  browser: { runtime: { getManifest: () => ({ version: "0.1.36" }) } },
  TextEncoder, Uint8Array, URL, Date, Math, Number, String, Array, Object, RegExp, Set, Map, Promise
};
context.globalThis = context;
vm.runInNewContext(fs.readFileSync(path.join(root, "audit.js"), "utf8"), context, { filename: "audit.js" });

(async () => {
  const report = await context.window.ClaudeExportAudit.buildReport({
    messages: [],
    iframeDiagnostics: {
      schema: "claude-exporter-iframe-diagnostics@2",
      frameAssetWait: {
        attempted: true, targetFrameCount: 1, targetOriginCount: 1,
        matchingFrameReports: 2, polls: 8, waitMs: 1800,
        expectedAssets: 4, deliveredAssets: 4, completedAssets: 4,
        pendingTransfers: 0, completed: true, timedOut: false,
        deliveryDiagnostics: {
          reportsReceived: 2, reportsAccepted: 2, reportsRejected: 0,
          acceptedFromSenderOrigin: 1, senderUrlSchemes: { https: 1, about: 1 }, rejectionReasons: {}
        }
      },
      widgetHydration: {
        attempted: true, targetWidgetMessages: 1, targetRowsFound: 1, scrollsSucceeded: 1,
        activationWaitMs: 350, activatedFrameCount: 1, frameAssociations: 1,
        scrollScanAttempted: true, scrollRootFound: true, scrollRootType: "element",
        scrollScanSteps: 17, scrollScanWaitMs: 1700, scrollScanRestored: true, rowDiscoveryMethod: "virtualized-scroll-scan"
      },
      nestedFrameDiagnostics: {
        schema: "claude-exporter-nested-frame-diagnostics@1",
        nestedIframesDiscovered: 1, nestedEmptySrcFrames: 1,
        nestedSandboxedFrames: 1, nestedEmptySandboxedFrames: 1, nestedFrameReportsReceived: 1,
        nestedSandboxedFrameReportsReceived: 1, nestedEmptySandboxedFrameReportsReceived: 1, nestedFrameReportsWithMcpOrigin: 1,
        nestedFrameReportsWithVisuals: 1, nestedFrameImagesFound: 4,
        nestedFrameSvgElementsFound: 9, nestedFrameAssetsCaptured: 4,
        nestedFrameAssetsAssociated: 4, nestedFrameReportsMissing: 0
      }
    }
  }, { includeThinking: false, includeTools: false, includeImages: true, includeAttachments: true }, "html", {});
  const iframe = report.iframeDiagnostics;
  assert.equal(iframe.frameAssetWait.deliveryDiagnostics.reportsReceived, 2);
  assert.equal(iframe.frameAssetWait.deliveryDiagnostics.acceptedFromSenderOrigin, 1);
  assert.equal(iframe.nestedFrameDiagnostics.nestedFrameReportsReceived, 1);
  assert.equal(iframe.nestedFrameDiagnostics.nestedEmptySandboxedFrameReportsReceived, 1);
  assert.equal(iframe.nestedFrameDiagnostics.nestedFrameImagesFound, 4);
  assert.equal(iframe.nestedFrameDiagnostics.nestedFrameSvgElementsFound, 9);
  assert.equal(iframe.nestedFrameDiagnostics.nestedFrameAssetsAssociated, 4);
  assert.equal(iframe.widgetHydration.scrollScanAttempted, true);
  assert.equal(iframe.widgetHydration.scrollRootType, "element");
  assert.equal(iframe.widgetHydration.scrollScanSteps, 17);
  assert.equal(iframe.widgetHydration.scrollScanRestored, true);
  assert.equal(iframe.widgetHydration.rowDiscoveryMethod, "virtualized-scroll-scan");
  assert.equal(JSON.stringify(iframe).includes("data:image"), false, "audit must not include image payloads");
  console.log(JSON.stringify({ test: "Audit projection preserves frameAssetWait and nested-frame counters without payloads", status: "PASS" }));
})().catch(error => { console.error(error); process.exitCode = 1; });
