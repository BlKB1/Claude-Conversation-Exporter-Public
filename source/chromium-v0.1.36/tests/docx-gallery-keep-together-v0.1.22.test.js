"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const JSZip = require("../lib/jszip.min.js");

const pixelPng = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOUq7jEwMDAxMDAwMDAAAAQVgFssahfxgAAAABJRU5ErkJggg==";
const dataUrl = `data:image/png;base64,${pixelPng}`;
const fakeDocument = {
  createElement(tag) {
    if (tag !== "canvas") throw new Error(`Unexpected document element ${tag}`);
    return { width: 0, height: 0, getContext() { return { fillRect() {}, drawImage() {} }; }, toDataURL() { return dataUrl; } };
  }
};
const sandbox = {
  console, JSZip, Blob, URL, TextEncoder, Uint8Array, Array, Object, String, Set, Math, RegExp,
  setTimeout, clearTimeout, queueMicrotask, atob, btoa, document: fakeDocument,
  fetch: async () => { throw new Error("Unexpected network fetch"); }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });

(async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  assert.equal(manifest.version, "0.1.36", "the gallery fix must be built from the intended Claude release line");

  const dimensions = [[1536, 1024], [700, 1400], [1800, 500], [1000, 1000]];
  const items = ["SVG", "PNG", "BMP", "JPG"].map((name, index) => ({
    name,
    caption: name,
    mimeType: "image/png",
    dataUrl,
    width: dimensions[index][0],
    height: dimensions[index][1]
  }));
  const filler = Array.from({ length: 27 }, (_, i) =>
    `Pre-gallery paragraph ${i + 1}: this text deliberately places the 2x2 image gallery near a page boundary.`
  ).join("\n\n");
  const transcript = {
    title: "Claude v0.1.36 gallery pagination regression fixture",
    model: "Claude",
    exportScope: "one",
    selectedMessageNumber: 1,
    originalMessageCount: 1,
    selectedMessageRole: "assistant",
    exportFileName: "claude-gallery-keep-together",
    messages: [{ role: "assistant", blocks: [
      { kind: "text", text: filler },
      { kind: "image_gallery", title: "Original images · 2×2", items }
    ] }]
  };

  const blob = await sandbox.ClaudeExportRenderers.renderDocx(transcript, {
    includeImages: true, includeThinking: false, includeTools: false, includeAttachments: false
  });
  assert.equal(blob.claudeImageStats.embeddedImages, 4, "all four gallery images must be embedded");
  assert.equal(blob.claudeImageStats.failedImages, 0);

  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const media = Object.keys(zip.files).filter(name => name.startsWith("word/media/") && !zip.files[name].dir);
  const documentXml = await zip.file("word/document.xml").async("string");
  const relsXml = await zip.file("word/_rels/document.xml.rels").async("string");
  assert.equal(media.length, 4, "DOCX must contain four gallery media parts");
  assert.equal((documentXml.match(/<w:drawing>/g) || []).length, 4, "DOCX must contain four drawing elements");
  assert.equal((relsXml.match(/relationships\/image/g) || []).length, 4, "each drawing must have an image relationship");
  assert.doesNotMatch(documentXml, /<w:tblHeader\b/, "gallery rows must not be marked as repeatable table headers");

  const nestedGallery = /<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"\/><w:tblLayout w:type="fixed"\/><w:tblBorders>.*?<\/w:tblBorders><\/w:tblPr><w:tblGrid><w:gridCol w:w="9360"\/><\/w:tblGrid><w:tr><w:trPr><w:cantSplit\/><\/w:trPr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"\/>.*?<w:tbl><w:tblPr><w:tblCaption w:val="Claude image gallery"\/>/s;
  assert.match(documentXml, nestedGallery, "a <=4-image gallery must be nested in a one-row cantSplit wrapper table");
  assert.equal((documentXml.match(/<w:tr><w:trPr><w:cantSplit\/><\/w:trPr>/g) || []).length, 3,
    "the wrapper row and both inner gallery rows must be non-splittable");

  const extents = [...documentXml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map(m => ({ cx: Number(m[1]), cy: Number(m[2]) }));
  assert.equal(extents.length, 4);
  const maxWidth = 2.75 * 914400;
  const maxHeight = 2.0 * 914400;
  for (const extent of extents) {
    assert.ok(extent.cx <= maxWidth, `image width ${extent.cx} EMU exceeds the existing 2.75in cell cap`);
    assert.ok(extent.cy <= maxHeight, `image height ${extent.cy} EMU exceeds the existing 2in cell cap`);
  }

  const out = process.argv[2];
  if (out) fs.writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
  console.log(JSON.stringify({
    test: "DOCX 2x2 gallery stays together and scales varied aspect ratios",
    status: "PASS",
    version: manifest.version,
    imagesEmbedded: media.length,
    drawings: extents.length,
    imageMaxWidthIn: 2.75,
    imageMaxHeightIn: 2.0,
    galleryWrapper: "one-cell / one-row / cantSplit",
    innerRowsCantSplit: 2,
    variedSourceAspectRatios: dimensions.map(([w,h]) => Number((w/h).toFixed(3))),
    repeatHeader: false,
    outputDocx: out || null
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
