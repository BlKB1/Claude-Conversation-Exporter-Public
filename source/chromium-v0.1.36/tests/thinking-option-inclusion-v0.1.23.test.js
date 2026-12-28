"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const JSZip = require("../lib/jszip.min.js");
const root = path.join(__dirname, "..");
const fakeDocument = {
  createElement(tag) {
    if (tag === "canvas") return { width: 0, height: 0, getContext() { return { fillRect() {}, drawImage() {} }; }, toDataURL() { return ""; } };
    return { style: {}, setAttribute() {}, appendChild() {}, remove() {}, click() {}, select() {} };
  }
};
const sandbox = {
  console, JSZip, Blob, URL, TextEncoder, TextDecoder, Uint8Array, Array, Object, String, Set, Map, Math, RegExp,
  Date, Promise, Number, Boolean, JSON, parseInt, parseFloat, isFinite,
  setTimeout, clearTimeout, queueMicrotask, atob, btoa, document: fakeDocument,
  fetch: async () => { throw new Error("Unexpected network fetch"); }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });

(async () => {
  const transcript = {
    title: "Thinking option regression fixture",
    model: "Claude",
    exportScope: "all",
    messages: [{ role: "assistant", blocks: [
      { kind: "text", text: "Visible answer." },
      { kind: "thinking", text: "PRIVATE THINKING FIXTURE CONTENT", summarized: false }
    ] }]
  };
  const baseOptions = { includeTools: true, includeImages: true, includeAttachments: true };
  const htmlOn = sandbox.ClaudeExportRenderers.renderHtml(transcript, { ...baseOptions, includeThinking: true });
  const htmlOff = sandbox.ClaudeExportRenderers.renderHtml(transcript, { ...baseOptions, includeThinking: false });
  assert.match(htmlOn, /details class="thinking"/);
  assert.match(htmlOn, /PRIVATE THINKING FIXTURE CONTENT/);
  assert.doesNotMatch(htmlOff, /PRIVATE THINKING FIXTURE CONTENT/);
  assert.doesNotMatch(htmlOff, /details class="thinking"/);

  const docxOn = await sandbox.ClaudeExportRenderers.renderDocx(transcript, { ...baseOptions, includeThinking: true });
  const docxOff = await sandbox.ClaudeExportRenderers.renderDocx(transcript, { ...baseOptions, includeThinking: false });
  const zipOn = await JSZip.loadAsync(await docxOn.arrayBuffer());
  const zipOff = await JSZip.loadAsync(await docxOff.arrayBuffer());
  const xmlOn = await zipOn.file("word/document.xml").async("string");
  const xmlOff = await zipOff.file("word/document.xml").async("string");
  assert.match(xmlOn, /Thinking block 01/);
  assert.match(xmlOn, /PRIVATE THINKING FIXTURE CONTENT/);
  assert.doesNotMatch(xmlOff, /PRIVATE THINKING FIXTURE CONTENT/);
  assert.doesNotMatch(xmlOff, /Thinking block 01/);

  const popup = fs.readFileSync(path.join(root, "popup.js"), "utf8");
  assert.match(popup, /includeThinking:\s*\$\("include-thinking"\)\.checked/);
  assert.match(popup, /const html = ClaudeExportRenderers\.renderHtml\(transcript, options\);/);
  assert.match(popup, /renderDocx\(transcript, options\)/);
  assert.match(popup, /"include-thinking"[\s\S]*?addEventListener\("change"/);
  console.log(JSON.stringify({ test: "Thinking ON/OFF inclusion for HTML, PDF source and DOCX", status: "PASS", htmlOn: true, htmlOff: true, pdfUsesSameHtml: true, docxOn: true, docxOff: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
