"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8");
const origin = "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com";
const images = Array.from({ length: 4 }, (_, index) => ({
  complete: true, naturalWidth: 320, naturalHeight: 180,
  currentSrc: `data:image/png;base64,NESTED${index}`,
  getAttribute(name) { return name === "src" ? this.currentSrc : ""; }
}));
const svgs = Array.from({ length: 9 }, (_, index) => ({
  getBoundingClientRect() { return index === 0 ? { width: 180, height: 100 } : { width: 12, height: 12 }; },
  getAttribute() { return ""; }
}));
const canvases = [{ width: 180, height: 100, toDataURL() { return "data:image/png;base64,NESTEDCANVAS"; } }];
const childDocument = {
  readyState: "complete",
  documentElement: {},
  body: { innerText: "Gallery content" },
  __elements: { img: images, svg: svgs, canvas: canvases, iframe: [], object: [], embed: [] }
};
const nestedFrame = {
  getAttribute(name) {
    if (name === "src") return "";
    if (name === "sandbox") return "allow-scripts allow-same-origin allow-forms";
    return "";
  },
  hasAttribute(name) { return name === "sandbox"; },
  contentWindow: { origin },
  contentDocument: childDocument
};
const parentDocument = {
  readyState: "complete",
  body: { innerText: "MCP widget" },
  __elements: { img: [], svg: [], canvas: [], iframe: [nestedFrame], object: [], embed: [] }
};
function queryAllOpenShadow(selector, rootDocument = parentDocument) {
  return rootDocument?.__elements?.[selector] || [];
}
const sandbox = {
  URL, Date, Math, Number, String, Array, Object, Set, Map, RegExp, Promise,
  window: { origin },
  location: { origin, hostname: new URL(origin).hostname, protocol: "https:", href: `${origin}/widget` },
  document: parentDocument,
  queryAllOpenShadow,
  frameUrlMetadata(raw) { return raw ? { scheme: new URL(raw, `${origin}/`).protocol.slice(0, -1), origin: null } : { scheme: "empty", origin: null }; },
  currentDocumentSecurityOrigin() { return origin; },
  isClaudeMcpContentFrame() { return true; },
  collectArtifactFrameDomDiagnostics() { return null; },
  boundedElementSummary() { return null; },
  frameImageSourceToDataUrl: async image => ({ dataUrl: image.currentSrc, reason: null }),
  svgWidgetToDataUrl() { return { dataUrl: "data:image/svg+xml;base64,SVGNESTED", width: 180, height: 100 }; },
  decodeImageDataUrlSvg(value) { return value; },
  getComputedStyle() { return { display: "block", visibility: "visible", opacity: "1" }; },
  XMLSerializer: class { serializeToString() { return "<svg></svg>"; } }
};

const helperStart = source.indexOf("function inspectNestedMcpFrames() {");
const helperEnd = source.indexOf("\nfunction collectFrameDocumentScan", helperStart);
const captureStart = source.indexOf("async function collectFrameImageAssets() {");
const captureEnd = source.indexOf("\nconst FRAME_ASSET_TRANSFER_STATE_KEY", captureStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart && captureStart >= 0 && captureEnd > captureStart);
vm.runInNewContext(`${source.slice(helperStart, helperEnd)}\n${source.slice(captureStart, captureEnd)}\nglobalThis.inspect = inspectNestedMcpFrames; globalThis.capture = collectFrameImageAssets;`, sandbox);

(async () => {
  const inspected = sandbox.inspect();
  assert.equal(inspected.descriptors.length, 1);
  assert.equal(inspected.descriptors[0].directAccess, "accessible");
  assert.equal(inspected.descriptors[0].childOriginMatchesParent, true);
  assert.equal(inspected.descriptors[0].imageElements, 4);
  assert.equal(inspected.descriptors[0].svgElements, 9);
  assert.equal(inspected.descriptors[0].canvasElements, 1);
  assert.equal(inspected.documents.length, 1);

  const result = await sandbox.capture();
  assert.equal(result.summary.nestedFrameCandidates, 1);
  assert.equal(result.summary.nestedFrameDocumentsAccessible, 1);
  assert.equal(result.summary.nestedFrameImagesSeen, 4);
  assert.equal(result.summary.nestedFrameSvgElementsSeen, 9);
  assert.equal(result.summary.nestedFrameCanvasElementsSeen, 1);
  assert.equal(result.summary.nestedFrameAssetsCaptured, 6, "four raster images, one useful SVG and one canvas should be available");
  assert.equal(result.items.length, 6);
  assert.equal(result.items.filter(item => item.name.startsWith("Nested widget")).length, 6);

  // A blank nested document with an opaque or different origin must never be read.
  nestedFrame.contentWindow.origin = "null";
  const rejected = sandbox.inspect();
  assert.equal(rejected.documents.length, 0);
  assert.equal(rejected.descriptors[0].directAccess, "origin-mismatch");

  console.log(JSON.stringify({
    test: "MCP parent safely inspects same-origin sandboxed about:blank gallery",
    status: "PASS",
    nestedFrameCandidates: 1,
    directAccessSucceeded: true,
    imagesSeen: 4,
    svgElementsSeen: 9,
    canvasElementsSeen: 1,
    assetsCaptured: result.items.length,
    opaqueOrMismatchedOriginRejected: true
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
