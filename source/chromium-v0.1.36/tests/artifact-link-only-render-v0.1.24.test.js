"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const sandbox = { console, Date, URL, TextEncoder, Uint8Array, Array, Object, String, Number, RegExp, Math, Map, Set, Promise, btoa: value => Buffer.from(value, "binary").toString("base64"), window: {} };
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });
const artifactUrl = "https://claude.ai/code/artifact/3f917407-cfb9-424a-80af-1b491b3f58be";
const transcript = {
  title: "HTML Link Test Fixture — 12.12.2026",
  model: "Claude",
  messages: [
    { role: "user", createdAt: null, blocks: [{ kind: "attachments", items: [{
      name: "HTML-Link-Test-Fixture-2026-12-12.html", mimeType: "text/html", size: 2048,
      extractedText: "<!doctype html>", downloadUrl: "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/conversations/abcdef12/wiggle/download-file?path=%2Fmnt%2Fuser-data%2Fuploads%2FHTML-Link-Test-Fixture-2026-12-12.html"
    }, {
      name: "HTML-Link-Test-Fixture-2026-12-12.pdf", mimeType: "application/pdf", size: 512,
      dataUrl: "data:application/pdf;base64,JVBERi0xLjQK",
      downloadUrl: "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222/contents",
      downloadSource: "streamtimeline-saved-copy", downloadIsDirect: true
    }, {
      name: "unresolved.html", mimeType: "text/html", size: 100, downloadUrl: "https://claude.ai/downloads"
    }] }] },
    { role: "assistant", createdAt: null, blocks: [{
      kind: "artifact_file", title: "Claude Artifact", filename: "claude-artifact.html",
      html: null, openUrl: artifactUrl, conversationUrl: "https://claude.ai/chat/abcdef12", captureMode: "link-only"
    }, {
      kind: "artifact_file", title: "Тестов HTML файл за Conversation Exporter", filename: "claude-artifact.html",
      html: null, openUrl: "https://claude.ai/artifact/1LBvR2TcSuM6sCGmcknhkB", conversationUrl: null,
      captureMode: "link-only", linkKind: "artifact-card", routeFamily: "artifact-short-id",
      actionLinks: [{ openUrl: "https://claude.ai/code/artifact/77777777-7777-4777-8777-777777777777", actionKind: "view", source: "sidebar-card-panel", routeFamily: "code-artifact-uuid" }]
    }] }
  ],
  supplementalArtifacts: [{
    kind: "artifact_file", title: "Supplemental Artifact card", filename: "claude-artifact.html",
    html: null, openUrl: "https://claude.ai/artifact/SupplementalCardRoute123",
    linkKind: "artifact-card", routeFamily: "artifact-short-id",
    actionLinks: [{ openUrl: "https://claude.ai/code/artifact/88888888-8888-4888-8888-888888888888", actionKind: "preview" }]
  }]
};
const html = sandbox.window.ClaudeExportRenderers.renderHtml(transcript, { includeThinking: false, includeTools: false, includeImages: true, includeAttachments: true });
assert.match(html, /The live HTML Artifact is hosted by Claude/);
assert.match(html, /Open original HTML Artifact in Claude/);
assert.match(html, /Open HTML preview panel in Claude/);
assert.match(html, new RegExp(`href="${artifactUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
assert.match(html, /Artifact card: Тестов HTML файл за Conversation Exporter/);
assert.match(html, /Open Artifact card in Claude/);
assert.match(html, /Open HTML view in Claude/);
assert.match(html, /https:\/\/claude\.ai\/artifact\/1LBvR2TcSuM6sCGmcknhkB/);
assert.match(html, /https:\/\/claude\.ai\/code\/artifact\/77777777-7777-4777-8777-777777777777/);
assert.match(html, /Supplemental Artifact card/);
assert.match(html, /Open Artifact preview in Claude/);
assert.match(html, /https:\/\/claude\.ai\/code\/artifact\/88888888-8888-4888-8888-888888888888/);
assert.doesNotMatch(html, /The generated HTML was captured locally/);
assert.doesNotMatch(html, /data:application\/(?:octet-stream|text\/html)/);
assert.match(html, /HTML-Link-Test-Fixture-2026-12-12\.html/);
assert.match(html, /Download original file/);
const savedPdfRoute = "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222/contents";
assert.match(html, new RegExp(`href="${savedPdfRoute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), "the PDF hyperlink must point to the verified saved-copy UUID route");
assert.match(html, /<object class="pdf-attachment-preview" data="data:application\/pdf;base64,JVBERi0xLjQK"/ , "the embedded data URL must remain available for the offline PDF preview");
assert.match(html, /href="https:\/\/claude\.ai\/api\/organizations\/11111111-1111-4111-8111-111111111111\/conversations\/abcdef12\/wiggle\/download-file/);
assert.doesNotMatch(html, /href="https:\/\/claude\.ai\/downloads/ , "a generic landing page must never be exported as the original file link");
console.log(JSON.stringify({ test: "HTML/PDF renderer emits Artifact preview and original HTML attachment links", status: "PASS", artifactUrlAnchors: (html.match(new RegExp(artifactUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length, originalHtmlAttachmentLink: true, noFalseLocalCaptureClaim: true }));
