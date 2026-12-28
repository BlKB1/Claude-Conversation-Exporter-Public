"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
  "\nglobalThis.__artifactLinkTestHooks = { canonicalClaudeArtifactOpenUrl, canonicalClaudeFileOpenUrl, recoverClaudeAttachmentLinksFromDom, requestArtifactLinkFallback, discoverClaudeArtifactDomLinks, artifactAnchorDomContext, collectArtifactDomDiagnostics };\n";
const artifactId = "3f917407-cfb9-424a-80af-1b491b3f58be";
const artifactUrl = `https://claude.ai/code/artifact/${artifactId}`;
const sidebarArtifactUrl = "https://claude.ai/artifact/1LBvR2TcSuM6sCGmcknhkB";
const bodyArtifactUrl = "https://claude.ai/artifact/AnotherBodyLinkId123";
const assistantText = "Създадох нов HTML Artifact, генериран от мен въз основа на качения файл. Съдържанието, таблицата, CSS и структурата са възпроизведени без промяна на текста.";

function makeElement(tagName, attrs = {}, parentElement = null, innerText = "") {
  return {
    tagName: tagName.toUpperCase(),
    parentElement,
    innerText,
    textContent: innerText,
    getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null; },
    hasAttribute(name) { return Object.hasOwn(attrs, name); },
    querySelectorAll() { return []; },
    contains(node) { for (let cur = node; cur; cur = cur.parentElement) if (cur === this) return true; return false; }
  };
}

function makeSidebarAnchor(route, title = "Тестов HTML файл за Conversation Exporter\nArtifact · Only you") {
  const aside = makeElement("aside", { "aria-label": "sidebar" });
  const sideWrap = makeElement("div", { class: "sidebar" }, aside);
  const nav = makeElement("nav", {}, sideWrap);
  const card = makeElement("div", {}, nav);
  return makeElement("a", { href: route }, card, title);
}

function makeBodyAnchor(route) {
  const outer = makeElement("div", { "data-testid": "assistant-message" }, null, assistantText);
  const paragraph = makeElement("p", {}, outer, `Artifact URL: ${route}`);
  const span = makeElement("span", {}, paragraph, route);
  return makeElement("a", { href: route }, span, route);
}

function loadHooks({ href = "https://claude.ai/chat/abcdef12", sidebarRoutes = [artifactUrl], bodyRoutes = [], otherRoutes = [] } = {}) {
  const sidebarAnchors = sidebarRoutes.map(route => makeSidebarAnchor(route));
  const bodyAnchors = bodyRoutes.map(route => makeBodyAnchor(route));
  const otherAnchors = otherRoutes.map(route => makeElement("a", { href: route }, null, ""));
  const anchorNodes = [...sidebarAnchors, ...bodyAnchors, ...otherAnchors];
  const document = {
    querySelectorAll(selector) {
      if (selector === "a[href]" || selector.startsWith("a[href],")) return anchorNodes;
      if (selector === '[data-testid="assistant-message"]') return [];
      return [];
    }
  };
  const windowRef = {};
  windowRef.top = windowRef;
  const sandbox = {
    window: windowRef,
    document,
    location: { href, origin: "https://claude.ai", hostname: "claude.ai" },
    URL,
    Date,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Math,
    RegExp,
    Promise,
    browser: { runtime: { onMessage: { addListener() {} } } }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "content.js" });
  return sandbox.__artifactLinkTestHooks;
}

{
  const hooks = loadHooks();
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl(artifactUrl), artifactUrl);
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl(`/code/artifact/${artifactId}/`), artifactUrl,
    "relative code-artifact route and optional trailing slash must normalize");
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl(sidebarArtifactUrl), sidebarArtifactUrl,
    "the observed /artifact/{shortId} route must be supported");
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl("/artifact/1LBvR2TcSuM6sCGmcknhkB"), sidebarArtifactUrl,
    "relative short-ID routes must normalize to the canonical Claude URL");
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl("/artifact/short"), null,
    "short IDs that are too short must fail closed");
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl("https://evil.example/artifact/1LBvR2TcSuM6sCGmcknhkB"), null);
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl(`https://evil.example/code/artifact/${artifactId}`), null);
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl(`https://claude.ai/chat/${artifactId}`), null);
  assert.equal(hooks.canonicalClaudeArtifactOpenUrl("javascript:alert(1)"), null);
}

{
  const hooks = loadHooks({ sidebarRoutes: [sidebarArtifactUrl], bodyRoutes: [bodyArtifactUrl] });
  const discovered = hooks.discoverClaudeArtifactDomLinks();
  assert.equal(discovered.sidebarRoutes.length, 1);
  assert.equal(discovered.bodyRoutes.length, 1);
  assert.equal(discovered.bodyTargetMatch, false, "different body and card URLs must remain distinct");
  const domAudit = hooks.collectArtifactDomDiagnostics();
  const routeCandidates = domAudit.candidates.filter(item => item.hrefClass === "same_origin_artifact_route");
  assert.equal(routeCandidates.length, 2);
  assert.equal(routeCandidates.find(item => item.sourceContext === "sidebar-card")?.artifactRouteFamily, "artifact-short-id");
  assert.equal(routeCandidates.find(item => item.sourceContext === "message-body")?.artifactRouteFamily, "artifact-short-id");
  assert.equal(JSON.stringify(domAudit).includes("1LBvR2TcSuM6sCGmcknhkB"), false,
    "DOM audit must retain route family/context but not the href or Artifact ID");

  const result = hooks.requestArtifactLinkFallback([{ sender: "assistant", text: assistantText }]);
  assert.equal(result.succeeded, true);
  assert.equal(result.method, "dom-sidebar-artifact-card-link-only");
  assert.equal(result.htmlAvailable, false, "link-only fallback must not claim that HTML source was captured");
  assert.equal(result.artifactUrlAvailable, true);
  assert.equal(result.linkFallbackUsed, true);
  assert.equal(result.artifactBlock.kind, "artifact_file");
  assert.equal(result.artifactBlock.openUrl, sidebarArtifactUrl,
    "the sidebar card URL must be exported, never replaced with the body URL");
  assert.equal(result.artifactBlock.linkKind, "artifact-card");
  assert.equal(result.artifactBlock.title, "Тестов HTML файл за Conversation Exporter");
  assert.equal(result.artifactBlock.messageNumber, null,
    "do not guess an assistant message association from a global sidebar card");
  assert.equal(result.artifactBlock.associationMethod, "sidebar-card-supplemental");
  assert.equal(result.artifactBlock.requireUniqueMessageAssociation, true);
  assert.equal(result.artifactBlock.captureMode, "link-only");
  assert.equal(result.linkDiscovery.status, "unique");
  assert.equal(result.linkDiscovery.source, "sidebar-card");
  assert.equal(result.linkDiscovery.routeFamily, "artifact-short-id");
  assert.equal(result.linkDiscovery.sameTargetAsMessageBody, false);
  assert.equal(JSON.stringify(result.linkDiscovery).includes("1LBvR2TcSuM6sCGmcknhkB"), false,
    "privacy-safe diagnostics must not include the short ID or full URL");
}

{
  const hooks = loadHooks({ sidebarRoutes: [], bodyRoutes: [sidebarArtifactUrl] });
  const result = hooks.requestArtifactLinkFallback([{ sender: "assistant", text: assistantText }]);
  assert.equal(result.succeeded, false);
  assert.equal(result.reason, "no-sidebar-artifact-route");
  assert.equal(result.linkDiscovery.status, "missing");
  assert.equal(result.linkDiscovery.bodyRouteCount, 1);
  assert.equal(result.artifactBlock, undefined,
    "a body-message URL must never be used as a fallback for a missing sidebar card");
}

{
  const secondSidebarUrl = "https://claude.ai/artifact/SecondSidebarArtifact123";
  const hooks = loadHooks({ sidebarRoutes: [sidebarArtifactUrl, secondSidebarUrl], bodyRoutes: [sidebarArtifactUrl] });
  const result = hooks.requestArtifactLinkFallback([{ sender: "assistant", text: assistantText }]);
  assert.equal(result.succeeded, false);
  assert.equal(result.artifactBlock, undefined, "do not guess when multiple sidebar Artifact targets are present");
  assert.equal(result.reason, "multiple-sidebar-artifact-routes");
  assert.equal(result.linkDiscovery.status, "ambiguous");
  assert.equal(result.linkDiscovery.sameTargetAsMessageBody, null,
    "body match is deliberately not used to disambiguate multiple card targets");
}

{
  const hooks = loadHooks({ sidebarRoutes: [sidebarArtifactUrl], bodyRoutes: [sidebarArtifactUrl] });
  const result = hooks.requestArtifactLinkFallback([{ sender: "assistant", text: assistantText }]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, sidebarArtifactUrl);
  assert.equal(result.linkDiscovery.sameTargetAsMessageBody, true,
    "even when targets match, the card link must be sourced from the sidebar anchor");
  assert.equal(result.linkDiscovery.source, "sidebar-card");
}

{
  const fileRoute = "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/conversations/abcdef12/wiggle/download-file?path=%2Fmnt%2Fuser-data%2Fuploads%2FHTML-Link-Test-Fixture-2026-12-12.html";
  const hooks = loadHooks({ sidebarRoutes: [], bodyRoutes: [], otherRoutes: ["https://claude.ai/downloads", fileRoute] });
  const attachment = { name: "HTML-Link-Test-Fixture-2026-12-12.html", mimeType: "text/html", downloadUrl: "https://claude.ai/downloads", extractedText: "<!doctype html>" };
  const messages = [{ role: "user", blocks: [{ kind: "attachments", items: [attachment] }] }];
  const result = hooks.recoverClaudeAttachmentLinksFromDom(messages);
  assert.equal(hooks.canonicalClaudeFileOpenUrl(fileRoute), fileRoute);
  assert.equal(hooks.canonicalClaudeFileOpenUrl("https://claude.ai/downloads"), null, "generic downloads landing page is not a file URL");
  assert.equal(result.recovered, 1, "generic /downloads must not prevent the DOM fallback");
  assert.equal(attachment.downloadUrl, fileRoute);
  assert.equal(attachment.downloadSource, "dom-file-route");
  assert.equal(attachment.downloadIsDirect, true);
}

{
  const hooks = loadHooks({ sidebarRoutes: [], bodyRoutes: [], otherRoutes: [] });
  assert.equal(hooks.canonicalClaudeFileOpenUrl("https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222/contents"), "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222/contents");
  assert.equal(hooks.canonicalClaudeFileOpenUrl("https://claude.ai/api/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222/document_pdf"), "https://claude.ai/api/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222/document_pdf");
  assert.equal(hooks.canonicalClaudeFileOpenUrl("https://claude.ai/downloads"), null);
  assert.equal(hooks.canonicalClaudeFileOpenUrl("https://claude.ai/chat/abcdef12"), null);
}

{
  const fileRoute = "https://claude.ai/files/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const hooks = loadHooks({ sidebarRoutes: [], bodyRoutes: [], otherRoutes: [fileRoute] });
  const attachments = [
    { name: "one.html", mimeType: "text/html" },
    { name: "two.html", mimeType: "text/html" }
  ];
  const result = hooks.recoverClaudeAttachmentLinksFromDom([{ role: "user", blocks: [{ kind: "attachments", items: attachments }] }]);
  assert.equal(result.recovered, 0);
  assert.equal(attachments.some(item => item.downloadUrl), false, "do not guess if several HTML attachments could match");
}

console.log(JSON.stringify({
  test: "Claude sidebar Artifact card route extraction and body-link separation",
  status: "PASS",
  shortArtifactRoute: true,
  sidebarCardSource: true,
  bodyLinkNeverFallback: true,
  ambiguousCardRoutesFailClosed: true,
  distinctBodyAndCardTargets: true,
  noMessageGuessing: true,
  fileRouteRecoveryPreserved: true
}));
