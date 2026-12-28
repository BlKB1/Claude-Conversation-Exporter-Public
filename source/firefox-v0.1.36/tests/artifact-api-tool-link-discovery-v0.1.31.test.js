"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
  "\nglobalThis.__artifactApiHooks = { canonicalClaudeArtifactOpenUrl, artifactRouteShape, requestArtifactApiLinkFallback, discoverClaudeArtifactToolLinks, combineArtifactLinkFallbacks, collectArtifactApiDiagnostics };\n";

function makeDocument() {
  return {
    querySelectorAll() { return []; },
    getElementById() { return null; }
  };
}
function hooks() {
  const windowRef = {};
  windowRef.top = windowRef;
  const sandbox = {
    window: windowRef,
    document: makeDocument(),
    location: { href: "https://claude.ai/chat/abcdef12", origin: "https://claude.ai", hostname: "claude.ai", pathname: "/chat/abcdef12" },
    URL, Date, Map, Set, Array, Object, String, Number, Math, RegExp, Promise,
    browser: { runtime: { onMessage: { addListener() {} } } }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "content.js" });
  return sandbox.__artifactApiHooks;
}

const publishedUrl = "https://claude.ai/artifact/PublishedArtifactTarget123";
const previousPath = "/mnt/data/claude-test/output.html";
function publishedConversation() {
  return [
    { sender: "human", content: [{ type: "text", text: "Please create and publish this HTML fixture." }] },
    {
      sender: "assistant",
      content: [
        { type: "tool_use", id: "toolu_create_001", name: "create_file", input: { path: previousPath, file_text: "<html><body>private html source</body></html>" } },
        { type: "tool_use", id: "toolu_artifact_002", name: "Artifact", input: { title: "Тестов HTML файл за Conversation Exporter", favicon: "file", file_path: previousPath, action: "publish" } }
      ]
    },
    {
      sender: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_artifact_002", content: [{ type: "text", text: `Published Artifact: ${publishedUrl}` }] }
      ]
    }
  ];
}

// The new singular Artifact tool and its result are correlated by tool_use_id;
// a previous create_file with the same path adds an independent consistency check.
{
  const h = hooks();
  const messages = publishedConversation();
  const found = h.discoverClaudeArtifactToolLinks(messages);
  assert.ok(found.candidate);
  assert.equal(found.candidate.canonicalUrl, publishedUrl);
  assert.equal(found.candidate.routeFamily, "artifact-short-id");
  assert.equal(found.candidate.messageNumber, 2);
  assert.equal(found.candidate.sourceFileMatched, true);
  assert.equal(found.diagnostics.artifactToolUseCount, 1);
  assert.equal(found.diagnostics.toolResultsWithMatchingUseId, 1);
  assert.equal(found.diagnostics.toolResultsWithArtifactRoute, 1);
  assert.equal(found.diagnostics.sourceFileMatches, 1);

  const fallback = h.requestArtifactApiLinkFallback(messages);
  assert.equal(fallback.succeeded, true);
  assert.equal(fallback.method, "api-artifact-tool-result-link-only");
  assert.equal(fallback.artifactBlock.openUrl, publishedUrl);
  assert.equal(fallback.artifactBlock.messageNumber, 2);
  assert.equal(fallback.artifactBlock.linkKind, "artifact-card");
  assert.equal(fallback.artifactBlock.cardLinkSource, "api-artifact-tool-result");

  const audit = h.collectArtifactApiDiagnostics(messages);
  const auditText = JSON.stringify(audit);
  for (const privateValue of ["toolu_artifact_002", previousPath, publishedUrl, "PublishedArtifactTarget123", "private html source"]) {
    assert.equal(auditText.includes(privateValue), false, `audit leaked ${privateValue}`);
  }
  assert.equal(audit.artifactToolDiagnostics.selectedRouteAvailable, true);
  assert.equal(audit.artifactToolDiagnostics.selectedTitlePresent, true);
  assert.equal(audit.artifactToolDiagnostics.selectedFilePathPresent, true);
  assert.equal(audit.artifactToolDiagnostics.selectedSourceFileMatched, true);
  assert.equal(audit.artifactToolDiagnostics.selectedMessageAssociationAvailable, true);
  assert.equal(audit.artifactToolDiagnostics.toolNameCounts.artifact, 1);
  assert.equal(audit.artifactToolDiagnostics.artifactInputKeyCounts.file_path, 1);
}

// A tool_result with another use id is not allowed to supply this Artifact link.
{
  const h = hooks();
  const messages = publishedConversation();
  messages[2].content[0].tool_use_id = "toolu_unrelated_999";
  const found = h.discoverClaudeArtifactToolLinks(messages);
  assert.equal(found.candidate, null);
  assert.equal(found.diagnostics.artifactToolUsesWithoutMatchedResult, 1);
  const fallback = h.requestArtifactApiLinkFallback(messages);
  assert.equal(fallback.succeeded, false);
  assert.equal(fallback.linkDiscovery.status, "missing");
}

// Multiple distinct published routes from Artifact tool results fail closed.
{
  const h = hooks();
  const messages = publishedConversation();
  messages[2].content[0].content = [
    { type: "text", text: `First ${publishedUrl}` },
    { type: "text", text: "Second https://claude.ai/artifact/AnotherPublishedArtifact456" }
  ];
  const found = h.discoverClaudeArtifactToolLinks(messages);
  assert.equal(found.candidate, null);
  assert.equal(found.candidates.length, 2);
  const fallback = h.requestArtifactApiLinkFallback(messages);
  assert.equal(fallback.succeeded, false);
  assert.equal(fallback.linkDiscovery.status, "ambiguous");
}

// The API result must not be correlated to an unrelated tool with no Artifact name.
{
  const h = hooks();
  const messages = [{
    sender: "assistant",
    content: [{ type: "tool_use", id: "toolu_other_001", name: "create_file", input: { path: previousPath } }]
  }, {
    sender: "user",
    content: [{ type: "tool_result", tool_use_id: "toolu_other_001", content: `https://claude.ai/artifact/NotAnArtifactToolResult123` }]
  }];
  const found = h.discoverClaudeArtifactToolLinks(messages);
  assert.equal(found.candidate, null);
  assert.equal(found.diagnostics.artifactToolUseCount, 0);
}

// An external-host Artifact path embedded in a tool result is never rebased to claude.ai.
{
  const h = hooks();
  const messages = publishedConversation();
  messages[2].content[0].content = "Published at https://not-claude.example/?next=/artifact/ExternalArtifactTarget123";
  const found = h.discoverClaudeArtifactToolLinks(messages);
  assert.equal(found.candidate, null);
  assert.equal(found.candidates.length, 0);
}

// The plural /artifacts route shape is supported distinctly from the two original routes.
{
  const h = hooks();
  const plural = "https://claude.ai/artifacts/PluralArtifactRoute123";
  assert.equal(h.canonicalClaudeArtifactOpenUrl(plural), plural);
  assert.equal(h.artifactRouteShape(plural), "artifacts-plural-short-id");
  assert.equal(h.canonicalClaudeArtifactOpenUrl("https://claude.ai/artifact/short"), null);
  assert.equal(h.artifactRouteShape("https://claude.ai/artifact/short"), "artifact-id-invalid-characters-or-length");
}

// A unique API result complements rather than replaces a different DOM card/action route.
{
  const h = hooks();
  const messages = publishedConversation();
  const api = h.requestArtifactApiLinkFallback(messages);
  const dom = {
    succeeded: true,
    artifactBlock: {
      kind: "artifact_file", title: "DOM card", openUrl: "https://claude.ai/artifact/DomCardTarget123",
      linkKind: "artifact-card", cardLinkSource: "sidebar-card", actionLinks: []
    },
    linkDiscovery: { status: "unique", source: "sidebar-card", sidebarAnchorCount: 1, sidebarRouteCount: 1, bodyRouteCount: 1, bodyAnchorCount: 1, sameTargetAsMessageBody: false },
    bodyRouteTargets: ["https://claude.ai/artifact/SeparateBodyTarget456"]
  };
  const merged = h.combineArtifactLinkFallbacks(dom, api);
  assert.equal(merged.artifactBlock.openUrl, "https://claude.ai/artifact/DomCardTarget123");
  assert.equal(merged.artifactBlock.actionLinks.length, 1);
  assert.equal(merged.artifactBlock.actionLinks[0].openUrl, publishedUrl);
  assert.equal(merged.linkDiscovery.apiRouteMatchesDom, false);
  assert.equal(merged.linkDiscovery.sameTargetAsMessageBody, false);
}

// A unique API route is supplemental when no DOM card route can be read.
{
  const h = hooks();
  const messages = publishedConversation();
  const api = h.requestArtifactApiLinkFallback(messages, { status: "missing", bodyAnchorCount: 0, bodyRouteCount: 0 });
  const merged = h.combineArtifactLinkFallbacks({ succeeded: false, linkDiscovery: { status: "missing", reason: "no-sidebar-artifact-route" } }, api);
  assert.equal(merged.succeeded, true);
  assert.equal(merged.artifactBlock.openUrl, publishedUrl);
  assert.equal(merged.artifactBlock.associationMethod, "artifact-tool-use-result-id");
}

// A genuinely ambiguous DOM must not be silently overridden by a unique API candidate.
{
  const h = hooks();
  const messages = publishedConversation();
  const api = h.requestArtifactApiLinkFallback(messages);
  const dom = { succeeded: false, linkDiscovery: { status: "ambiguous", reason: "multiple-sidebar-artifact-routes" } };
  const merged = h.combineArtifactLinkFallbacks(dom, api);
  assert.equal(merged.succeeded, false);
  assert.equal(merged.artifactBlock, undefined);
  assert.equal(merged.linkDiscovery.reason, "dom-ambiguous-api-route-not-selected");
}

console.log(JSON.stringify({
  test: "Claude Artifact API tool-use/result route discovery",
  status: "PASS",
  singularArtifactToolRecognized: true,
  resultMatchedByToolUseId: true,
  createdFilePathMatchedInMemory: true,
  apiRouteRecoveredAsArtifactCard: true,
  unmatchedToolResultRejected: true,
  conflictingApiRoutesFailClosed: true,
  pluralArtifactRouteSupported: true,
  apiAndDomTargetsRemainDistinct: true,
  apiRouteWorksWithoutOpenSidebarPanel: true,
  ambiguousDomNotOverridden: true,
  auditPrivacy: true
}));
