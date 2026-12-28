"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const JSZip = require("../lib/jszip.min.js");

const pixel = {
  png: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOUq7jEwMDAxMDAwMDAAAAQVgFssahfxgAAAABJRU5ErkJggg==",
  jpeg: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAgACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDySiiivy8/vAKKKKACiiigAooooA//2Q==",
  gif: "R0lGODdhAgACAIEAAB540gAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7",
  bmp: "Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAADEDgAAxA4AAAAAAAAAAAAA0nge0ngeAADSeB7SeB4AAA=="
};
const svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"2\" height=\"2\"><rect width=\"2\" height=\"2\" fill=\"#1e78d2\"/></svg>";

class FakeImage {
  constructor() { this.naturalWidth = 2; this.naturalHeight = 2; this.onload = null; this.onerror = null; }
  set src(value) { this._src = value; queueMicrotask(() => this.onload?.()); }
  get src() { return this._src; }
}
const canvasPng = `data:image/png;base64,${pixel.png}`;
const fakeDocument = {
  createElement(tag) {
    if (tag !== "canvas") throw new Error(`Unexpected document element ${tag}`);
    return {
      width: 0, height: 0,
      getContext() { return { fillStyle: "", fillRect() {}, drawImage() {} }; },
      toDataURL() { return canvasPng; }
    };
  }
};
const sandbox = {
  console, JSZip, Blob, URL, TextEncoder, Uint8Array, Array, Object, String, Set, Math, RegExp,
  setTimeout, clearTimeout, queueMicrotask, atob, btoa, Image: FakeImage, document: fakeDocument, fetch: async () => { throw new Error("Unexpected network fetch"); }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });

(async () => {
  const items = [
    { name: "PNG", caption: "PNG", mimeType: "image/png", dataUrl: `data:image/png;base64,${pixel.png}`, width: 2, height: 2 },
    { name: "JPG", caption: "JPG", mimeType: "image/jpeg", dataUrl: `data:image/jpeg;base64,${pixel.jpeg}`, width: 2, height: 2 },
    { name: "GIF", caption: "GIF", mimeType: "image/gif", dataUrl: `data:image/gif;base64,${pixel.gif}`, width: 2, height: 2 },
    { name: "BMP", caption: "BMP", mimeType: "image/bmp", dataUrl: `data:image/bmp;base64,${pixel.bmp}`, width: 2, height: 2 },
    { name: "SVG", caption: "SVG", mimeType: "image/svg+xml", dataUrl: `data:image/svg+xml,${encodeURIComponent(svg)}`, width: 2, height: 2 }
  ];
  const transcript = {
    title: "v0.1.12 image gallery fixture", model: "Claude", exportScope: "one", selectedMessageNumber: 1,
    originalMessageCount: 1, selectedMessageRole: "assistant", exportFileName: "image-gallery-test",
    messages: [{ role: "assistant", blocks: [{ kind: "image_gallery", title: "Five-format test", items }] }]
  };
  const html = sandbox.ClaudeExportRenderers.renderHtml(transcript, { includeImages: true, includeThinking: false, includeTools: false, includeAttachments: false });
  assert.equal((html.match(/<figure class="export-image">/g) || []).length, 5, "HTML gallery must include all five sources");

  const blob = await sandbox.ClaudeExportRenderers.renderDocx(transcript, { includeImages: true, includeThinking: false, includeTools: false, includeAttachments: false });
  assert.ok(blob.claudeImageStats, "DOCX image stats must be attached to output Blob");
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const media = Object.keys(zip.files).filter(name => name.startsWith("word/media/") && !zip.files[name].dir);
  const documentXml = await zip.file("word/document.xml").async("string");
  const relsXml = await zip.file("word/_rels/document.xml.rels").async("string");
  assert.equal(media.length, 5, "DOCX must embed all five image sources (BMP/SVG converted to PNG)");
  assert.equal((documentXml.match(/<w:drawing>/g) || []).length, 5, "DOCX must create five drawings");
  assert.equal((relsXml.match(/relationships\/image/g) || []).length, 5, "Every image drawing must have a relationship");
  assert.match(documentXml, /Claude image gallery/, "DOCX must preserve the gallery block");
  assert.equal(blob.claudeImageStats.galleryBlocks, 1);
  assert.equal(blob.claudeImageStats.galleryItems, 5);
  assert.equal(blob.claudeImageStats.embeddedImages, 5);
  assert.equal(blob.claudeImageStats.rasterizedImages, 2, "BMP and SVG must rasterize to PNG");
  assert.equal(blob.claudeImageStats.failedImages, 0);
  const out = process.argv[2];
  if (out) fs.writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
  console.log(JSON.stringify({
    test: "DOCX image gallery embedding / five input formats",
    status: "PASS",
    htmlGalleryImages: 5,
    docxMediaFiles: media.length,
    docxDrawingElements: (documentXml.match(/<w:drawing>/g) || []).length,
    imageRelationships: (relsXml.match(/relationships\/image/g) || []).length,
    stats: blob.claudeImageStats,
    mediaNames: media,
    outputDocx: out || null
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
