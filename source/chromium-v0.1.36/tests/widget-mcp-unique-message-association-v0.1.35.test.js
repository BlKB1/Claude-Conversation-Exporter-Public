"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8");
const auditSource = fs.readFileSync(path.join(root, "audit.js"), "utf8");
const backgroundSource = fs.readFileSync(path.join(root, "background.js"), "utf8");
const start = source.indexOf("function visualWidgetMessageIndexes(apiMessages) {");
const end = source.indexOf("\nfunction visualWidgetAssistantRow", start);
assert.ok(start >= 0 && end > start, "widget association helper block should exist");
const context = { URL, Map, Set, Array, Number, String, Object, RegExp };
vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.infer = inferUniqueWidgetMcpFrameAssociation;`, context);

const mcpOrigin = "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com";
const claudeOrigin = "https://claude.ai";
const apiMessages = [
  { sender: "human", content: [{ type: "text", text: "User question" }] },
  { sender: "assistant", content: [{ type: "text", text: "Ordinary response" }] },
  { sender: "assistant", content: [{ type: "tool_use", name: "show_widget", id: "tool-use-test" }] }
];
const childReports = [
  { frameId: 92, origin: claudeOrigin, opaqueOrigin: false, parentFrame: { srcScheme: "empty", srcdocPresent: true } },
  { frameId: 96, origin: mcpOrigin, opaqueOrigin: false, assetCaptureSummary: { assetsCaptured: 4, nestedFrameAssetsCaptured: 4 }, scannedAt: "2026-12-16T13:54:06.059Z" }
];
const completedTransfers = Array.from({ length: 4 }, (_, index) => ({
  frameId: 96,
  origin: mcpOrigin,
  item: { mimeType: "image/png", dataUrl: `data:image/png;base64,IMAGE${index}` }
}));

const accepted = context.infer(apiMessages, childReports, completedTransfers);
assert.equal(accepted.result.attempted, true);
assert.equal(accepted.result.applied, true);
assert.equal(accepted.result.targetWidgetMessages, 1);
assert.equal(accepted.result.mcpReportsWithAssets, 1);
assert.equal(accepted.result.messageNumber, 3);
assert.equal(accepted.group.messageRole, "assistant");
assert.equal(accepted.group.frameId, 96);
assert.equal(accepted.group.items.length, 4);
assert.equal(accepted.group.associationMethod, "unique-widget-message-single-mcp-frame");

const duplicateWidget = context.infer(
  [...apiMessages, { sender: "assistant", content: [{ type: "tool_use", name: "show_widget", id: "another-widget" }] }],
  childReports,
  completedTransfers
);
assert.equal(duplicateWidget.group, null);
assert.equal(duplicateWidget.result.reason, "widget-message-count-ambiguous");

const duplicateMcpFrame = context.infer(
  apiMessages,
  [...childReports, { frameId: 97, origin: "https://other.claudemcpcontent.com", opaqueOrigin: false }],
  [...completedTransfers, { frameId: 97, origin: "https://other.claudemcpcontent.com", item: { dataUrl: "data:image/png;base64,OTHER" } }]
);
assert.equal(duplicateMcpFrame.group, null);
assert.equal(duplicateMcpFrame.result.reason, "mcp-frame-count-ambiguous");

const nonMcpOrigin = context.infer(apiMessages, [{ frameId: 96, origin: claudeOrigin, opaqueOrigin: false }], completedTransfers);
assert.equal(nonMcpOrigin.group, null);
assert.equal(nonMcpOrigin.result.reason, "no-unique-mcp-frame-with-assets");

const opaqueMcp = context.infer(apiMessages, [{ frameId: 96, origin: mcpOrigin, opaqueOrigin: true }], completedTransfers);
assert.equal(opaqueMcp.group, null);
assert.equal(opaqueMcp.result.reason, "no-unique-mcp-frame-with-assets");

const frameOriginMismatch = context.infer(
  apiMessages,
  [{ frameId: 96, origin: mcpOrigin, opaqueOrigin: false }],
  completedTransfers.map(entry => ({ ...entry, origin: "https://different.claudemcpcontent.com" }))
);
assert.equal(frameOriginMismatch.group, null);
assert.equal(frameOriginMismatch.result.reason, "no-unique-mcp-frame-with-assets");

const alreadyAssociated = context.infer(apiMessages, childReports, completedTransfers, new Set([96]));
assert.equal(alreadyAssociated.group, null);
assert.equal(alreadyAssociated.result.reason, "no-unique-mcp-frame-with-assets");

// Exercise the real collectIframeDiagnostics integration with the user's
// v0.1.34 shape: no top-level iframe element, one MCP report, and four
// completed transfers waiting for an assistant-message association.
const collectorStart = source.indexOf("async function collectIframeDiagnostics(apiMessages, widgetFrameAssociations = new Map()) {");
const collectorEnd = source.indexOf("\nfunction canonicalClaudeFileOpenUrl", collectorStart);
assert.ok(collectorStart >= 0 && collectorEnd > collectorStart, "iframe diagnostics collector should exist");
const collectorContext = {
  URL, Map, Set, Array, Number, String, Object, RegExp, Date, Math, Promise,
  queryAllOpenShadow() { return []; },
  frameUrlMetadata() { return { scheme: "empty", origin: null }; },
  findFrameMessageAssociation() { return null; },
  frameUrlFingerprint() { return null; },
  conversationIdFromPath() { return "conversation-test"; },
  location: { origin: "https://claude.ai", href: "https://claude.ai/chat/conversation-test" },
  async waitForChildFrameAssets() {
    return { childReports, diagnostics: { attempted: true, targetFrameCount: 0, targetOriginCount: 0, matchingFrameReports: 0, polls: 1, waitMs: 0, expectedAssets: 0, deliveredAssets: 0, completedAssets: 0, pendingTransfers: 0, completed: false, timedOut: true } };
  },
  getFrameAssetTransferState() {
    return {
      completed: completedTransfers.map(entry => ({ ...entry, conversationKey: "conversation-test" })),
      counters: { begins: 4, chunks: 4, bytes: 100, completed: 4, failed: 0 },
      failures: []
    };
  }
};
vm.runInNewContext(
  `${source.slice(start, end)}\n${source.slice(collectorStart, collectorEnd)}\nglobalThis.collect = collectIframeDiagnostics;`,
  collectorContext
);
const multiMessageNoWidget = context.infer(
  [{ sender: "human", content: [{ type: "text", text: "No widget" }] }],
  childReports,
  completedTransfers
);
assert.equal(multiMessageNoWidget.group, null);
assert.equal(multiMessageNoWidget.result.reason, "no-widget-message");

for (const field of [
  "widgetMessageAssociationFallbackAttempted",
  "widgetMessageAssociationFallbackApplied",
  "widgetMessageAssociationFallbackMcpFramesWithAssets",
  "widgetMessageAssociationFallbackReason"
]) assert.ok(auditSource.includes(field), `audit projection should serialize ${field}`);
assert.ok(backgroundSource.includes("resolveAllowedFrameSender(sender, true)"), "MCP frame allowlist gate remains in place");
assert.ok(!backgroundSource.includes("parentFrameId"), "do not rely on an unsupported runtime.MessageSender.parentFrameId field");

(async () => {
  const collected = await collectorContext.collect(apiMessages);
  assert.equal(collected.report.topFrameIframesDetected, 0);
  assert.equal(collected.report.frameAssetsFound, 4);
  assert.equal(collected.report.frameAssetsAssociated, 4);
  assert.equal(collected.report.frameAssetsUnassociated, 0);
  assert.equal(collected.frameAssets.length, 1);
  assert.equal(collected.frameAssets[0].messageNumber, 3);
  assert.equal(collected.frameAssets[0].items.length, 4);
  assert.equal(collected.report.nestedFrameDiagnostics.widgetMessageAssociationFallbackApplied, true);
  assert.equal(collected.report.nestedFrameDiagnostics.widgetMessageAssociationFallbackMethod, "unique-widget-message-single-mcp-frame");
  console.log(JSON.stringify({
    test: "Associate captured MCP assets to one unique API show_widget message when Claude has unmounted the DOM row",
    status: "PASS",
    uniqueWidgetAndMcpFrame: true,
    capturedAssetsAssociatedToWidgetMessage: accepted.group.items.length,
    integratedCollectorFrameAssetsAssociated: collected.report.frameAssetsAssociated,
    integratedCollectorFrameAssetsUnassociated: collected.report.frameAssetsUnassociated,
    ambiguousWidgetsRejected: true,
    ambiguousMcpFramesRejected: true,
    nonMcpAndOpaqueOriginsRejected: true,
    alreadyAssociatedFramesNotDuplicated: true,
    auditProjectionPresent: true
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
