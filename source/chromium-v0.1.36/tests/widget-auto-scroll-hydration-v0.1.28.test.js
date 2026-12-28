"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const conversationId = "abcdef12-2222-4222-8222-222222222222";
const widgetOrigin = "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com";
const assistantText = "Това е съобщението, което съдържа визуалното каре с четирите оригинални фигури, създадено в Claude.";
let frameSrc = `${widgetOrigin}/visualize/session-1`;
let frameLive = false;
let scrollCalled = false;
let restoredScroll = null;
const frame = {
  getAttribute(name) {
    if (name === "src") return frameSrc;
    if (name === "width") return frameLive ? "720" : "1";
    if (name === "height") return frameLive ? "480" : "1";
    if (name === "title") return "visual widget";
    return "";
  },
  hasAttribute(name) { return name === "title"; },
  getBoundingClientRect() { return frameLive ? { width: 720, height: 480 } : { width: 1, height: 1 }; },
  contentDocument: null,
  contentWindow: null,
  parentElement: null // Claude may portal-mount the iframe under BODY, outside the transcript row.
};
const assistantRow = {
  tagName: "DIV",
  parentElement: null,
  innerText: assistantText,
  textContent: assistantText,
  scrollHeight: 120,
  clientHeight: 120,
  scrollTop: 0,
  scrollLeft: 0,
  contains() { return false; },
  getAttribute(name) { return name === "data-testid" ? "assistant-message" : null; },
  hasAttribute() { return false; },
  querySelectorAll() { return []; },
  scrollIntoView() {
    scrollCalled = true;
    setTimeout(() => {
      // The src is already present, but the iframe is only a 1×1 placeholder
      // until the message is brought into the viewport.
      frameLive = true;
    }, 260);
  }
};
const document = {
  documentElement: { querySelectorAll() { return []; } },
  body: { querySelectorAll() { return []; } },
  cookie: "",
  querySelectorAll(selector) {
    if (selector === "iframe") return [frame];
    if (selector === '[data-testid="assistant-message"]') return [assistantRow];
    if (selector === "*") return [];
    return [];
  },
  addEventListener() {},
  removeEventListener() {}
};
const sandbox = {
  console, URL, Date, Map, Set, Array, Object, String, Number, Math, RegExp, Promise,
  Uint8Array, TextEncoder, TextDecoder, ArrayBuffer, DataView,
  setTimeout, clearTimeout, setInterval, clearInterval,
  location: { href: `https://claude.ai/chat/${conversationId}`, origin: "https://claude.ai", pathname: `/chat/${conversationId}` },
  document,
  window: { top: null, scrollX: 0, scrollY: 900, scrollTo(x, y) { restoredScroll = { x, y }; } },
  browser: {
    runtime: {
      onMessage: { addListener() {} },
      async sendMessage(message) {
        if (message?.type !== "CLAUDE_EXPORTER_GET_FRAME_SCANS") return { ok: true };
        return {
          scans: [{
            schema: "claude-exporter-frame-scan@1",
            frameId: 44,
            origin: widgetOrigin,
            opaqueOrigin: false,
            assetCaptureSummary: { assetsCaptured: 4 },
            assetTransfer: { candidates: 4, deliveredImages: 4, failedImages: 0, complete: true, chunksSent: 8, charactersSent: 1200, failures: [] }
          }],
          assets: []
        };
      }
    }
  }
};
sandbox.window.top = sandbox.window;
sandbox.globalThis = sandbox;
const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
  "\nglobalThis.__hooks = { activateVisualWidgetMessages, collectIframeDiagnostics, frameUrlFingerprint };\n";
vm.runInNewContext(source, sandbox, { filename: "content.js" });

(async () => {
  const apiMessages = [
    { sender: "human", content: [{ type: "text", text: "Покажи карето." }] },
    { sender: "assistant", text: assistantText, content: [{ type: "text", text: assistantText }, { type: "tool_use", name: "visualize:show_widget", input: { widget_code: "<iframe/>" } }] }
  ];
  const hydration = await sandbox.__hooks.activateVisualWidgetMessages(apiMessages);
  assert.equal(scrollCalled, true, "the extension must automatically scroll to the assistant row that owns the widget call");
  assert.equal(hydration.audit.targetWidgetMessages, 1);
  assert.equal(hydration.audit.targetRowsFound, 1);
  assert.equal(hydration.audit.scrollsSucceeded, 1);
  assert.equal(hydration.audit.activatedFrameCount, 1, "lazy iframe activation must be detected after scrolling");
  assert.equal(hydration.audit.frameAssociations, 1);
  assert.equal(hydration.frameAssociations.size, 1);

  const fingerprint = sandbox.__hooks.frameUrlFingerprint(frameSrc);
  sandbox.__claudeExporterFrameAssetTransferState_v014 = {
    pending: new Map(), failures: [], currentConversationKey: conversationId,
    completed: ["svg", "png", "bmp", "jpeg"].map((format, index) => ({
      conversationKey: conversationId, frameId: 44, origin: widgetOrigin, frameUrlFingerprint: fingerprint,
      item: { name: `figure-${format}`, mimeType: format === "svg" ? "image/svg+xml" : `image/${format === "jpeg" ? "jpeg" : format}`, dataUrl: `data:image/${format};base64,${Buffer.from(`figure-${index}`).toString("base64")}`, width: 640, height: 480 }
    })),
    counters: { begins: 4, chunks: 8, bytes: 1200, completed: 4, failed: 0 }
  };
  const captured = await sandbox.__hooks.collectIframeDiagnostics(apiMessages, hydration.frameAssociations);
  assert.equal(captured.report.frameAssetsFound, 4);
  assert.equal(captured.report.frameAssetsAssociated, 4);
  assert.equal(captured.frameAssets.length, 1);
  assert.equal(captured.frameAssets[0].messageNumber, 2, "a body-level portal iframe must be associated with the API message whose row was scrolled into view");
  assert.equal(captured.report.topFrameIframes[0].messageAssociation.matchMethod, "scroll-activated-widget-message");
  hydration.restore();
  assert.deepEqual(restoredScroll, { x: 0, y: 900 }, "the original page scroll position must be restored after capture");

  console.log(JSON.stringify({
    test: "auto-scroll hydrates an existing 1x1 Claude iframe and associates a portal-mounted frame",
    status: "PASS",
    rowScrollTriggered: scrollCalled,
    frameAssociations: hydration.audit.frameAssociations,
    originalAssetsAssociated: captured.report.frameAssetsAssociated,
    restoredPagePosition: restoredScroll
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
