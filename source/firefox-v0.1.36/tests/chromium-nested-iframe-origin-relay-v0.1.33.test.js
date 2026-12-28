"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const widgetOrigin = "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com";
const chatUrl = "https://claude.ai/chat/abcdef12-2222-4222-8222-222222222222";
const storage = new Map();
const bgListeners = [];
const forwarded = [];

const backgroundSandbox = {
  console, Date, Math, URL, Promise, Object, String, Number, Array, RegExp, Map, Set,
  importScripts() {},
  browser: {
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      async sendMessage(tabId, message, options) {
        assert.equal(tabId, 77);
        assert.equal(options?.frameId, 0);
        forwarded.push(message);
        return { ok: true, accepted: true };
      }
    },
    storage: { session: {
      async get(key) {
        if (key === null) return Object.fromEntries(storage.entries());
        if (typeof key === "string") return storage.has(key) ? { [key]: storage.get(key) } : {};
        return {};
      },
      async set(values) { for (const [key, value] of Object.entries(values)) storage.set(key, value); return {}; },
      async remove(keys) { for (const key of (Array.isArray(keys) ? keys : [keys])) storage.delete(key); }
    } },
    runtime: { onMessage: { addListener(fn) { bgListeners.push(fn); } } }
  }
};
backgroundSandbox.globalThis = backgroundSandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "background.js"), "utf8"), backgroundSandbox, { filename: "background.js" });

async function bgSend(message, sender) {
  let result;
  for (const listener of bgListeners) {
    const value = listener(message, sender);
    if (value !== undefined) result = await value;
  }
  return result;
}

(async () => {
  const nestedSender = {
    tab: { id: 77, url: chatUrl },
    frameId: 51,
    url: "about:blank",
    origin: widgetOrigin
  };
  const scan = {
    schema: "claude-exporter-frame-scan@1",
    isTopFrame: false,
    origin: widgetOrigin,
    protocol: "https:",
    opaqueOrigin: false,
    bodyTextCharacters: 207,
    images: { total: 4, loaded: 4, scanned: 4 },
    svgElements: 9,
    canvas: [],
    nestedIframes: [],
    parentFrame: { srcScheme: "empty", sandboxTokens: ["allow-scripts", "allow-same-origin", "allow-forms"] },
    mutationScanCount: 1,
    assetCaptureSummary: { imageElementsSeen: 4, assetsCaptured: 4, totalDataUrlCharacters: 1177617 },
    assetTransfer: { candidates: 4, deliveredImages: 4, failedImages: 0, complete: true }
  };
  const accepted = await bgSend({ type: "CLAUDE_EXPORTER_FRAME_SCAN_REPORT", scan }, nestedSender);
  assert.equal(accepted?.ok, true, "trusted inherited MCP origin must admit an about:blank child report");

  const topSender = { tab: { id: 77, url: chatUrl }, frameId: 0, url: chatUrl, origin: "https://claude.ai" };
  const fetched = await bgSend({ type: "CLAUDE_EXPORTER_GET_FRAME_SCANS" }, topSender);
  assert.equal(fetched?.scans?.length, 1);
  assert.equal(fetched.scans[0].frameId, 51);
  assert.equal(fetched.scans[0].senderOriginSource, "sender-origin");
  assert.equal(fetched.scans[0].senderUrlScheme, "about");
  assert.equal(fetched.scans[0].images.total, 4);
  assert.equal(fetched.scans[0].svgElements, 9);
  assert.equal(fetched.deliveryDiagnostics.reportsReceived, 1);
  assert.equal(fetched.deliveryDiagnostics.reportsAccepted, 1);
  assert.equal(fetched.deliveryDiagnostics.acceptedFromSenderOrigin, 1);
  assert.equal(fetched.deliveryDiagnostics.senderUrlSchemes.about, 1);

  const begin = await bgSend({
    type: "CLAUDE_EXPORTER_FRAME_ASSET_BEGIN",
    transferId: "nested-asset-001",
    assetIndex: 0,
    totalLength: 24,
    chunkCount: 1,
    meta: { mimeType: "image/png", width: 12, height: 12 }
  }, nestedSender);
  assert.equal(begin?.ok, true, "asset transfer must use the same inherited-origin validation");
  assert.equal(forwarded.at(-1)?.origin, widgetOrigin);
  assert.equal(forwarded.at(-1)?.frameId, 51);
  assert.equal(forwarded.at(-1)?.type, "CLAUDE_EXPORTER_TOP_FRAME_ASSET_BEGIN");

  const opaqueRejected = await bgSend({
    type: "CLAUDE_EXPORTER_FRAME_ASSET_BEGIN",
    transferId: "nested-asset-002",
    assetIndex: 0,
    totalLength: 24,
    chunkCount: 1,
    meta: { mimeType: "image/png" }
  }, { ...nestedSender, frameId: 52, origin: "null" });
  assert.equal(opaqueRejected?.ok, false, "opaque sandbox origin must stay fail-closed");

  const childFrameSource = fs.readFileSync(path.join(root, "content.js"), "utf8");
  const checkerMatch = childFrameSource.match(/function isClaudeMcpContentFrame\(\) \{[\s\S]*?\n\}/);
  assert.ok(checkerMatch, "MCP frame checker must exist");
  const fixtureHtml = fs.readFileSync(path.join(root, "tests/fixtures/nested-mcp-sandbox-gallery.html"), "utf8");
  assert.match(fixtureHtml, /outer-widget/);
  assert.match(fixtureHtml, /allow-scripts allow-same-origin allow-forms/);
  assert.match(fixtureHtml, /data:image\/png;base64/);
  assert.match(fixtureHtml, /createElementNS\("http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(fixtureHtml, /createElement\("canvas"\)/);

  const checkerContext = {
    URL,
    window: { origin: widgetOrigin },
    location: { origin: "null", hostname: "", protocol: "about:" }
  };
  const originHelperMatch = childFrameSource.match(/function currentDocumentSecurityOrigin\(\) \{[\s\S]*?\n\}/);
  assert.ok(originHelperMatch, "security-origin helper must exist");
  vm.runInNewContext(`${originHelperMatch[0]}\n${checkerMatch[0]}\nglobalThis.checkMcp = isClaudeMcpContentFrame;`, checkerContext);
  assert.equal(checkerContext.checkMcp(), true, "inherited MCP security origin must identify a blank child frame");
  checkerContext.window.origin = "null";
  assert.equal(checkerContext.checkMcp(), false, "opaque/non-MCP inherited origin must not be treated as MCP");

  // Exercise the actual child-frame document scan in an about:blank context
  // whose inherited origin is MCP, then exercise the existing asset capture
  // routine with a synthetic image/SVG/canvas DOM.
  const nestedHelperStart = childFrameSource.indexOf("function inspectNestedMcpFrames() {");
  const nestedHelperEnd = childFrameSource.indexOf("\nfunction collectFrameDocumentScan", nestedHelperStart);
  const scanStart = childFrameSource.indexOf("function collectFrameDocumentScan(");
  const scanEnd = childFrameSource.indexOf("\n\n\nconst CLAUDE_ARTIFACT_HTML_MAX_CHARS", scanStart);
  const captureStart = childFrameSource.indexOf("async function collectFrameImageAssets() {");
  const captureEnd = childFrameSource.indexOf("\nconst FRAME_ASSET_TRANSFER_STATE_KEY", captureStart);
  assert.ok(nestedHelperStart >= 0 && nestedHelperEnd > nestedHelperStart && scanStart >= 0 && scanEnd > scanStart && captureStart >= 0 && captureEnd > captureStart);
  const images = Array.from({ length: 4 }, (_, i) => ({
    complete: true, naturalWidth: 100, naturalHeight: 80,
    currentSrc: `data:image/png;base64,AAAA${i}`,
    getAttribute(name) { return name === "src" ? this.currentSrc : ""; }
  }));
  const svgs = Array.from({ length: 9 }, (_, i) => ({
    getBoundingClientRect() { return i === 0 ? { width: 180, height: 100 } : { width: 12, height: 12 }; },
    getAttribute() { return ""; }
  }));
  const canvases = [{ width: 180, height: 100, toDataURL() { return "data:image/png;base64,CANVAS"; } }];
  const childContext = {
    URL, Date, Math, Number, String, Array, Object, Set, Map, RegExp, Promise,
    window: { origin: widgetOrigin },
    location: { origin: "null", hostname: "", protocol: "about:", href: "about:blank" },
    document: { body: { innerText: "Synthetic nested gallery" } },
    queryAllOpenShadow(selector) {
      if (selector === "img") return images;
      if (selector === "svg") return svgs;
      if (selector === "canvas") return canvases;
      if (selector === "iframe") return [];
      if (selector === "object" || selector === "embed") return [];
      return [];
    },
    frameUrlMetadata() { return { scheme: "empty", origin: null }; },
    artifactHtmlElementCounts() { return {}; },
    collectArtifactFrameDomDiagnostics() { return null; },
    boundedElementSummary() { return { srcScheme: "empty", sandboxTokens: ["allow-scripts", "allow-same-origin", "allow-forms"] }; },
    frameImageSourceToDataUrl: async img => ({ dataUrl: img.currentSrc, reason: null }),
    svgWidgetToDataUrl: () => ({ dataUrl: "data:image/svg+xml;base64,SVGA", width: 180, height: 100 }),
    decodeImageDataUrlSvg: () => "data:image/png;base64,SVGA",
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    XMLSerializer: class { serializeToString() { return "<svg></svg>"; } }
  };
  vm.runInNewContext(`${originHelperMatch[0]}\n${checkerMatch[0]}\n${childFrameSource.slice(nestedHelperStart, nestedHelperEnd)}\n${childFrameSource.slice(scanStart, scanEnd)}\n${childFrameSource.slice(captureStart, captureEnd)}\nglobalThis.checkMcp = isClaudeMcpContentFrame;`, childContext);
  assert.equal(childContext.checkMcp(), true);
  const nestedScan = childContext.collectFrameDocumentScan(1);
  assert.equal(nestedScan.origin, widgetOrigin);
  assert.equal(nestedScan.protocol, "about:");
  assert.equal(nestedScan.images.total, 4);
  assert.equal(nestedScan.svgElements, 9);
  assert.deepEqual(Array.from(nestedScan.parentFrame.sandboxTokens), ["allow-scripts", "allow-same-origin", "allow-forms"]);
  const captured = await childContext.collectFrameImageAssets();
  assert.equal(captured.summary.imageElementsSeen, 4);
  assert.equal(captured.summary.svgElementsSeen, 9);
  assert.equal(captured.summary.canvasElementsSeen, 1);
  assert.equal(captured.items.length, 6, "synthetic nested frame yields four images, a meaningful SVG, and a canvas capture");

  const senderOriginSpoofRejected = await bgSend({
    type: "CLAUDE_EXPORTER_FRAME_SCAN_REPORT", scan
  }, { ...nestedSender, frameId: 53, url: `${widgetOrigin}/widget`, origin: "https://evil.example" });
  assert.equal(senderOriginSpoofRejected?.ok, false, "explicit untrusted security origin must not fall back to an allowlisted URL");

  console.log(JSON.stringify({
    test: "Chromium nested blank-frame inherited-origin report and asset relay",
    status: "PASS",
    blankFrameSenderUrl: "about",
    inheritedOriginAccepted: true,
    scanReportsReceived: fetched.deliveryDiagnostics.reportsReceived,
    scanReportsAccepted: fetched.deliveryDiagnostics.reportsAccepted,
    acceptedFromSenderOrigin: fetched.deliveryDiagnostics.acceptedFromSenderOrigin,
    capturedImageElementsInFixture: fetched.scans[0].images.total,
    capturedSvgElementsInFixture: fetched.scans[0].svgElements,
    assetBeginRelayed: true,
    nestedScanFoundImages: nestedScan.images.total,
    nestedScanFoundSvgElements: nestedScan.svgElements,
    nestedAssetsCapturedFromFixture: captured.items.length,
    opaqueOriginRejected: true,
    spoofedSenderOriginRejected: true
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
