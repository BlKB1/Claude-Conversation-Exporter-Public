"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const auditSource = fs.readFileSync(path.join(root, "audit.js"), "utf8");
const api = {
  schema: "claude-artifact-api-diagnostics@2",
  totals: { messagesScanned: 2, contentBlockTypes: { tool_use: 1, tool_result: 1 } },
  artifactToolDiagnostics: {
    schema: "claude-artifact-tool-diagnostics@1",
    toolNameCounts: { artifact: 1, create_file: 1 },
    artifactInputKeyCounts: { title: 1, favicon: 1, file_path: 1 },
    artifactToolUseCount: 1,
    artifactToolUseWithIdCount: 1,
    artifactToolUseWithoutIdCount: 0,
    toolResultsWithMatchingUseId: 1,
    toolResultsWithoutUseId: 0,
    artifactToolUsesWithoutMatchedResult: 0,
    ambiguousToolUseIdMatches: 0,
    toolResultsWithArtifactRoute: 1,
    distinctArtifactRouteCandidates: 1,
    sourceFileMatches: 1,
    selectedRouteAvailable: true,
    selectedRouteFamily: "artifact-short-id",
    selectedTitlePresent: true,
    selectedFilePathPresent: true,
    selectedSourceFileMatched: true,
    selectedAction: "publish",
    selectedMessageAssociationAvailable: true,
    resultRouteShapeCounts: { "artifact-short-id": 1 }
  }
};
const win = {};
const sandbox = {
  window: win,
  browser: { runtime: { getManifest: () => ({ version: "0.1.36" }) } },
  Date, Math, Number, String, Boolean, Object, Array, Set, Map, RegExp, URL,
  crypto: { subtle: { digest: async () => new ArrayBuffer(32) } },
  TextEncoder
};
sandbox.globalThis = sandbox;
vm.runInNewContext(auditSource, sandbox, { filename: "audit.js" });

(async () => {
  const transcript = {
    messages: [{ role: "assistant", blocks: [] }],
    originalMessageCount: 1,
    artifactDiagnostics: { api, dom: { sidebarArtifactLikeAnchorCount: 1, sidebarRejectedRouteCount: 1, sidebarRejectedRouteShapes: { "artifacts-plural-short-id": 1 } } },
    artifactCapture: {
      attempted: true,
      succeeded: true,
      artifactUrlAvailable: true,
      linkFallbackUsed: true,
      linkRecovered: true,
      cardLinkAvailable: true,
      cardLinkSource: "api-artifact-tool-result",
      cardActionKind: "publish",
      actionLinksRecovered: 0,
      linkDiscovery: {
        schema: "claude-artifact-link-discovery@2",
        status: "unique",
        source: "api-artifact-tool-result",
        routeFamily: "artifacts-plural-short-id",
        apiArtifactToolUseCount: 1,
        apiToolResultsMatched: 1,
        apiToolResultsWithArtifactRoute: 1,
        apiDistinctRouteCount: 1,
        apiSourceFileMatches: 1,
        apiMessageAssociationAvailable: true,
        apiRouteAvailable: true,
        apiRouteMatchesDom: false,
        sameTargetAsMessageBody: false,
        reason: "unique-api-artifact-tool-result-route"
      }
    }
  };
  const report = await win.ClaudeExportAudit.buildReport(transcript, {
    includeTools: false, includeThinking: false, includeImages: true, includeAttachments: true
  }, "html", {});
  assert.equal(report.artifactCapture.cardLinkSource, "api-artifact-tool-result");
  assert.equal(report.artifactCapture.linkDiscovery.source, "api-artifact-tool-result");
  assert.equal(report.artifactCapture.linkDiscovery.routeFamily, "artifacts-plural-short-id");
  assert.equal(report.artifactCapture.linkDiscovery.apiArtifactToolUseCount, 1);
  const serialized = JSON.stringify(report);
  for (const secret of ["ArtifactTarget123", "/mnt/data/claude-test/output.html", "toolu_"]) assert.equal(serialized.includes(secret), false);
  console.log(JSON.stringify({ test: "Artifact API audit route-source and privacy contract", status: "PASS", apiSourceSerialized: true, routeFamilySerialized: true, idsUrlsAndFilePathsExcluded: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
