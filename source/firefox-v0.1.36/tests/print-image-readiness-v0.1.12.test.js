"use strict";
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), assert = require("node:assert/strict");
(async () => {
  let printCalled = false, resolvePrinted, resolveDecodes;
  const printed = new Promise(r => resolvePrinted = r);
  const allDecodesStarted = new Promise(r => resolveDecodes = r);
  const decodes = [], attrs = {};
  function makeImage(complete) {
    const listeners = new Map();
    return {
      complete, naturalWidth: complete ? 320 : 0, naturalHeight: complete ? 240 : 0,
      decode() { return new Promise(resolve => { decodes.push(resolve); if (decodes.length === 2) resolveDecodes(); }); },
      addEventListener(name, cb) { listeners.set(name, cb); },
      removeEventListener(name) { listeners.delete(name); },
      finishLoad() { this.complete = true; this.naturalWidth = 640; this.naturalHeight = 480; listeners.get("load")?.(); }
    };
  }
  const imageA = makeImage(true), imageB = makeImage(false);
  const document = {
    readyState: "complete", images: [], fonts: { ready: Promise.resolve() },
    documentElement: { setAttribute(k,v) { attrs[k] = v; } }, querySelectorAll() { return []; }, querySelector() { return { innerHTML: "" }; },
    open() {}, write() { this.images = [imageA, imageB]; }, close() {}
  };
  let tid = 0;
  const context = {
    console, URL, Promise, Array, String, Number, Object,
    setTimeout() { return ++tid; }, clearTimeout() {},
    requestAnimationFrame(cb) { cb(); }, location: { href: "moz-extension://unit-test/print.html?key=fixture" }, document,
    browser: { storage: { session: { async get() { return { fixture: "<!doctype html><html><body></body></html>" }; }, async remove() {} } } },
    focus() {}, print() { printCalled = true; resolvePrinted(); }
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "print.js"), "utf8"), context, { filename: "print.js" });
  await new Promise(r => queueMicrotask(r));
  assert.equal(printCalled, false, "Printing must wait while an image is still loading");
  imageB.finishLoad();
  await allDecodesStarted;
  assert.equal(decodes.length, 2);
  assert.equal(printCalled, false, "Printing must wait for decode() on every image");
  decodes.forEach(resolve => resolve());
  await printed;
  assert.equal(attrs["data-print-images-total"], "2");
  assert.equal(attrs["data-print-images-loaded"], "2");
  console.log(JSON.stringify({ test: "PDF print waits for all images to load and decode", status: "PASS", imagesTotal: attrs["data-print-images-total"], imagesLoaded: attrs["data-print-images-loaded"], printCalledOnlyAfterAllImagesDecoded: true }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
