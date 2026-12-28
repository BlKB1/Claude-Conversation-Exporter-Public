"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8");
const assistantText = "Това е тестовото съобщение, което съдържа визуалното каре с четирите оригинални фигури, създадено в Claude.";
const widgetOrigin = "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com";

function createSandbox({ insertTarget }) {
  let rootScrollTop = 14000;
  let mountedRows = [];
  let rowScrollCalled = false;
  let frameLive = false;
  let windowRestored = null;
  const frameSrc = `${widgetOrigin}/visualize/virtualized-test`;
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
    parentElement: null
  };
  const scrollRoot = {
    tagName: "DIV",
    parentElement: null,
    clientHeight: 800,
    clientWidth: 1100,
    scrollHeight: 15000,
    scrollWidth: 1100,
    style: { overflowY: "auto" },
    getBoundingClientRect() { return { left: 20, top: 0, right: 1120, bottom: 800, width: 1100, height: 800 }; },
    querySelectorAll() { return []; }
  };
  Object.defineProperty(scrollRoot, "scrollTop", {
    get() { return rootScrollTop; },
    set(value) {
      rootScrollTop = Math.max(0, Math.min(14200, Number(value) || 0));
      if (insertTarget && rootScrollTop <= 7000 && rootScrollTop >= 4800 && mountedRows.length === 0) {
        mountedRows = [assistantRow];
      }
    }
  });
  const assistantRow = {
    tagName: "DIV",
    parentElement: scrollRoot,
    innerText: assistantText,
    textContent: assistantText,
    scrollHeight: 180,
    clientHeight: 180,
    scrollTop: 0,
    scrollLeft: 0,
    contains() { return false; },
    getAttribute(name) { return name === "data-testid" ? "assistant-message" : null; },
    hasAttribute() { return false; },
    querySelectorAll() { return []; },
    scrollIntoView() {
      rowScrollCalled = true;
      frameLive = true;
    }
  };
  const documentElement = {
    clientHeight: 800,
    clientWidth: 1200,
    scrollHeight: 800,
    scrollWidth: 1200,
    querySelectorAll() { return []; }
  };
  const body = { querySelectorAll() { return []; }, parentElement: null };
  const document = {
    scrollingElement: documentElement,
    documentElement,
    body,
    cookie: "",
    querySelectorAll(selector) {
      if (selector === "iframe") return [frame];
      if (selector === '[data-testid="assistant-message"]') return mountedRows;
      if (selector === "*") return [scrollRoot];
      return [];
    },
    addEventListener() {},
    removeEventListener() {}
  };
  const window = {
    top: null,
    innerWidth: 1200,
    innerHeight: 800,
    scrollX: 35,
    scrollY: 275,
    scrollTo(x, y) { windowRestored = { x, y }; this.scrollX = x; this.scrollY = y; }
  };
  const sandbox = {
    console, URL, Date, Map, Set, Array, Object, String, Number, Math, RegExp, Promise,
    Uint8Array, TextEncoder, TextDecoder, ArrayBuffer, DataView,
    setTimeout, clearTimeout, setInterval, clearInterval,
    location: { href: "https://claude.ai/chat/abcdef12-2222-4222-8222-222222222222", origin: "https://claude.ai", pathname: "/chat/abcdef12-2222-4222-8222-222222222222" },
    document,
    window,
    browser: { runtime: { onMessage: { addListener() {} } } }
  };
  window.top = window;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source + "\nglobalThis.__hooks = { activateVisualWidgetMessages };\n", sandbox, { filename: "content.js" });
  return {
    sandbox,
    scrollRoot,
    get rootScrollTop() { return rootScrollTop; },
    get rowScrollCalled() { return rowScrollCalled; },
    get windowRestored() { return windowRestored; }
  };
}

(async () => {
  const apiMessages = [
    { sender: "human", content: [{ type: "text", text: "Покажи карето." }] },
    { sender: "assistant", text: assistantText, content: [
      { type: "text", text: assistantText },
      { type: "tool_use", name: "visualize:show_widget", input: { widget_code: "<iframe/>" } }
    ] }
  ];

  const matching = createSandbox({ insertTarget: true });
  const hydration = await matching.sandbox.__hooks.activateVisualWidgetMessages(apiMessages);
  assert.equal(hydration.audit.scrollScanAttempted, true, "missing initial DOM row must trigger virtualized transcript discovery");
  assert.equal(hydration.audit.scrollRootFound, true);
  assert.equal(hydration.audit.rowDiscoveryMethod, "virtualized-scroll-scan");
  assert.ok(hydration.audit.scrollScanSteps > 0 && hydration.audit.scrollScanSteps < 64);
  assert.equal(hydration.audit.targetRowsFound, 1);
  assert.equal(hydration.audit.scrollsSucceeded, 1);
  assert.equal(hydration.audit.activatedFrameCount, 1);
  assert.equal(hydration.audit.frameAssociations, 1);
  assert.equal(matching.rowScrollCalled, true, "the discovered row must be brought into view to hydrate its lazy widget");
  assert.equal(matching.rootScrollTop < 8000, true, "the scan should reach the virtualized message region");
  hydration.restore();
  assert.equal(hydration.audit.scrollScanRestored, true);
  assert.equal(matching.rootScrollTop, 14000, "the original conversation scroller position must be restored");
  assert.deepEqual(matching.windowRestored, { x: 35, y: 275 }, "the original window position must also be restored");

  const missing = createSandbox({ insertTarget: false });
  const noMatchMessages = [
    { sender: "assistant", text: "Неприсъстващо уникално съобщение за проверка на липсващ ред.", content: [
      { type: "text", text: "Неприсъстващо уникално съобщение за проверка на липсващ ред." },
      { type: "tool_use", name: "show_widget", input: {} }
    ] }
  ];
  const failed = await missing.sandbox.__hooks.activateVisualWidgetMessages(noMatchMessages);
  assert.equal(failed.audit.targetRowsFound, 0);
  assert.equal(failed.audit.failureReason, "assistant-widget-message-row-not-found");
  assert.equal(failed.audit.scrollScanRestored, true);
  assert.equal(missing.rootScrollTop, 14000, "a failed search must not leave the conversation at a different position");
  assert.deepEqual(missing.windowRestored, { x: 35, y: 275 });

  console.log(JSON.stringify({
    test: "Automatically discover a virtualized show_widget row and restore the original viewport",
    status: "PASS",
    matchingCase: {
      scanSteps: hydration.audit.scrollScanSteps,
      discoveredBy: hydration.audit.rowDiscoveryMethod,
      widgetActivated: hydration.audit.activatedFrameCount === 1,
      restoredScrollerTop: matching.rootScrollTop,
      restoredWindow: matching.windowRestored
    },
    noMatchCase: {
      failedClosed: failed.audit.failureReason === "assistant-widget-message-row-not-found",
      restoredScrollerTop: missing.rootScrollTop,
      restoredWindow: missing.windowRestored
    }
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
