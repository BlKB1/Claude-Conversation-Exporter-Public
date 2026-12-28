"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const sandbox = {
  console, Date, URL, TextEncoder, Uint8Array, Uint16Array, Uint32Array,
  ArrayBuffer, Blob, Promise, Map, Set, WeakMap, WeakSet, Object, String,
  Number, Math, RegExp, Error, parseInt, parseFloat, isFinite,
  setTimeout, clearTimeout, setImmediate, atob,
  btoa: value => Buffer.from(value, "binary").toString("base64"),
  window: {},
  document: { createElement() { return { style: {}, appendChild() {}, remove() {}, querySelector() { return null; }, querySelectorAll() { return []; } }; }, body: { appendChild() {} } }
};
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "lib/jszip.min.js"), "utf8"), sandbox, { filename: "jszip.min.js" });
sandbox.JSZip = sandbox.window.JSZip || sandbox.JSZip;
vm.runInNewContext(fs.readFileSync(path.join(root, "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });
(async () => {
  const artifactUrl = "https://claude.ai/code/artifact/3f917407-cfb9-424a-80af-1b491b3f58be";
  const fileUrl = "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/conversations/abcdef12/wiggle/download-file?path=%2Fmnt%2Fuser-data%2Fuploads%2FHTML-Link-Test-Fixture-2026-12-12.html";
  const transcript = { title: "HTML Link Test Fixture", model: "Claude", messages: [
    { role: "user", blocks: [{ kind: "attachments", items: [{ name: "HTML-Link-Test-Fixture-2026-12-12.html", mimeType: "text/html", size: 2048, downloadUrl: fileUrl }, { name: "unresolved.html", mimeType: "text/html", size: 100, downloadUrl: "https://claude.ai/downloads" }] }] },
    { role: "assistant", blocks: [{
      kind: "artifact_file", title: "Claude Artifact", html: null, openUrl: artifactUrl, captureMode: "link-only"
    }, {
      kind: "artifact_file", title: "Тестов HTML файл за Conversation Exporter", html: null,
      openUrl: "https://claude.ai/artifact/1LBvR2TcSuM6sCGmcknhkB", captureMode: "link-only",
      linkKind: "artifact-card", routeFamily: "artifact-short-id",
      actionLinks: [{ openUrl: "https://claude.ai/code/artifact/77777777-7777-4777-8777-777777777777", actionKind: "view", source: "sidebar-card-panel", routeFamily: "code-artifact-uuid" }]
    }] }
  ], supplementalArtifacts: [{
    kind: "artifact_file", title: "Supplemental Artifact card", html: null,
    openUrl: "https://claude.ai/artifact/SupplementalCardRoute123",
    linkKind: "artifact-card", routeFamily: "artifact-short-id",
    actionLinks: [{ openUrl: "https://claude.ai/code/artifact/88888888-8888-4888-8888-888888888888", actionKind: "preview" }]
  }] };
  const blob = await sandbox.window.ClaudeExportRenderers.renderDocx(transcript, { includeThinking: false, includeTools: false, includeImages: true, includeAttachments: true });
  const zip = await sandbox.JSZip.loadAsync(await blob.arrayBuffer());
  const documentXml = await zip.file("word/document.xml").async("string");
  const relsXml = await zip.file("word/_rels/document.xml.rels").async("string");
  assert.match(documentXml, /The live HTML Artifact is hosted by Claude/);
  assert.match(documentXml, /Open original HTML Artifact in Claude/);
  assert.match(documentXml, /Artifact card: Тестов HTML файл за Conversation Exporter/);
  assert.match(documentXml, /Open Artifact card in Claude/);
  assert.match(documentXml, /Open HTML view in Claude/);
  assert.match(documentXml, /Supplemental Artifact card/);
  assert.match(documentXml, /Open Artifact preview in Claude/);
  assert.match(documentXml, /HTML-Link-Test-Fixture-2026-12-12\.html/);
  assert.match(relsXml, /https:\/\/claude\.ai\/code\/artifact\//);
  assert.match(relsXml, /https:\/\/claude\.ai\/artifact\/1LBvR2TcSuM6sCGmcknhkB/);
  assert.match(relsXml, /https:\/\/claude\.ai\/code\/artifact\/77777777-7777-4777-8777-777777777777/);
  assert.match(relsXml, /https:\/\/claude\.ai\/artifact\/SupplementalCardRoute123/);
  assert.match(relsXml, /https:\/\/claude\.ai\/code\/artifact\/88888888-8888-4888-8888-888888888888/);
  assert.match(relsXml, /download-file/);
  assert.doesNotMatch(relsXml, /https:\/\/claude\.ai\/downloads/, "DOCX must reject generic downloads landing pages as attachment hyperlinks");
  assert.doesNotMatch(relsXml, /data:application\/(?:octet-stream|text\/html)/);
  console.log(JSON.stringify({ test: "DOCX route-only Artifact and original HTML attachment hyperlinks", status: "PASS", artifactLink: true, originalFileLink: true, noDataUri: true, docxBytes: blob.size }));
})().catch(error => { console.error(error); process.exitCode = 1; });
