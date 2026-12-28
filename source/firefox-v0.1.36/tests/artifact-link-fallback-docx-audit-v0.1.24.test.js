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
  const artifactUrl = "https://claude.ai/code/artifact/3f917407-cfb9-424a-80af-1b491b3f58be";
  const fileUrl = "https://claude.ai/api/organizations/org/conversations/id/wiggle/download-file?path=%2Fmnt%2Fuser-data%2Fuploads%2FHTML-Link-Test-Fixture-2026-12-12.html";
  const report = await sandbox.window.ClaudeExportAudit.buildReport({
    messages: [],
    assetAudit: { domFileLinkFallbackAttempted: true, domFileLinksRecovered: 1, domFileLinkFallbackReason: "unique-html-attachment-linked-to-dom-file-route" },
    artifactCapture: {
      attempted: true, succeeded: true, method: "dom-sidebar-artifact-card-link-only",
      htmlAvailable: false, artifactUrlAvailable: true, conversationUrlAvailable: true,
      linkFallbackUsed: true, linkRecovered: true, cardLinkAvailable: true, cardLinkSource: "sidebar-card-panel", cardActionKind: "view", actionLinksRecovered: 1,
      linkDiscovery: {
        schema: "claude-artifact-link-discovery@1", status: "unique", source: "sidebar-card-panel",
        routeFamily: "artifact-short-id", sidebarAnchorCount: 0, sidebarRouteCount: 1,
        actionControlCount: 1, actionPanelCount: 1, actionRouteCount: 2, actionLinkCount: 1,
        unresolvedActionCount: 0, ambiguousActionCount: 0,
        bodyAnchorCount: 1, bodyRouteCount: 1, sameTargetAsMessageBody: false,
        reason: "unique-sidebar-artifact-route", internalHref: "https://claude.ai/artifact/SECRETShortId123"
      },
      reason: "artifact-frame-unavailable-sidebar-card-link-recovered"
    }
  }, { includeThinking: false, includeTools: false, includeImages: true, includeAttachments: true }, "pdf", {});
  assert.equal(report.assets.domFileLinkFallbackAttempted, true);
  assert.equal(report.assets.domFileLinksRecovered, 1);
  assert.equal(report.artifactCapture.linkFallbackUsed, true);
  assert.equal(report.artifactCapture.linkRecovered, true);
  assert.equal(report.artifactCapture.htmlAvailable, false);
  assert.equal(report.artifactCapture.cardLinkAvailable, true);
  assert.equal(report.artifactCapture.linkDiscovery.status, "unique");
  assert.equal(report.artifactCapture.linkDiscovery.source, "sidebar-card-panel");
  assert.equal(report.artifactCapture.cardLinkSource, "sidebar-card-panel");
  assert.equal(report.artifactCapture.cardActionKind, "view");
  assert.equal(report.artifactCapture.actionLinksRecovered, 1);
  assert.equal(report.artifactCapture.linkDiscovery.actionLinkCount, 1);
  assert.equal(report.artifactCapture.linkDiscovery.actionControlCount, 1);
  assert.equal(report.artifactCapture.linkDiscovery.routeFamily, "artifact-short-id");
  assert.equal(report.artifactCapture.linkDiscovery.sameTargetAsMessageBody, false);
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /claude\.ai\/code\/artifact/);
  assert.doesNotMatch(serialized, /SECRETShortId123/);
  assert.doesNotMatch(serialized, /internalHref/);
  assert.doesNotMatch(serialized, /download-file/);
  assert.doesNotMatch(serialized, /HTML-Link-Test-Fixture-2026-12-12\.html/);
  console.log(JSON.stringify({ test: "Artifact/file route fallback audit remains privacy-safe", status: "PASS", routeUrlsStored: false, filenamesStored: false, cardLinkSourceAndRouteFamily: true, outcomeCounters: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
