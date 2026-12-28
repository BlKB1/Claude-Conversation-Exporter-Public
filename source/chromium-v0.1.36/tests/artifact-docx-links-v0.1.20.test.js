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
  document: {
    createElement() { return { style: {}, appendChild() {}, remove() {}, querySelector() { return null; }, querySelectorAll() { return []; } }; },
    body: { appendChild() {} }
  }
};
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "lib/jszip.min.js"), "utf8"), sandbox, { filename: "jszip.min.js" });
sandbox.JSZip = sandbox.window.JSZip || sandbox.JSZip;
vm.runInNewContext(fs.readFileSync(path.join(root, "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });
(async () => {
  const html = "<!doctype html><html><head><title>offline</title></head><body>Captured original HTML payload</body></html>";
  const artifactUrl = "https://claude.ai/code/artifact/3f917407-cfb9-424a-80af-1b491b3f58be";
  const conversationUrl = "https://claude.ai/chat/abcdef12";
  const transcript = {
    title: "Artifact test", model: "Claude",
    messages: [{ role: "assistant", blocks: [
      { kind: "text", text: "Here is your artifact.", format: "plain" },
      { kind: "artifact_file", title: "Offline Artifact", filename: "offline-artifact.html", html,
        openUrl: artifactUrl, conversationUrl }
    ] }]
  };
  const blob = await sandbox.window.ClaudeExportRenderers.renderDocx(transcript, { includeThinking: false, includeTools: false, includeImages: true, includeAttachments: true });
  const zip = await sandbox.JSZip.loadAsync(await blob.arrayBuffer());
  const documentXml = await zip.file("word/document.xml").async("string");
  const relsXml = await zip.file("word/_rels/document.xml.rels").async("string");
  assert.match(documentXml, /HTML Artifact: Offline Artifact/);
  assert.match(documentXml, /Open original HTML Artifact in Claude/);
  assert.match(documentXml, /Open HTML preview panel in Claude/);
  assert.match(documentXml, /Open original conversation/);
  assert.doesNotMatch(documentXml, /Download captured HTML file/);
  assert.match(relsXml, /https:\/\/claude\.ai\/code\/artifact\//);
  assert.match(relsXml, /https:\/\/claude\.ai\/chat\//);
  assert.doesNotMatch(relsXml, /data:application\/(?:octet-stream|text\/html)/);
  assert.doesNotMatch(relsXml, /Captured%20original%20HTML%20payload/);
  console.log(JSON.stringify({ test: "DOCX Artifact preview links target Claude routes, with no data URI", status: "PASS", docxBytes: blob.size, artifactPanelLinks: 2, conversationLink: true, noDataUrlPayload: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
