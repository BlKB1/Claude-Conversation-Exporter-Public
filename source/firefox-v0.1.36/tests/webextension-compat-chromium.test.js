"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "webextension-compat.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const popup = fs.readFileSync(path.join(root, "popup.html"), "utf8");
const print = fs.readFileSync(path.join(root, "print.html"), "utf8");
const background = fs.readFileSync(path.join(root, "background.js"), "utf8");

const listenerList = [];
const chromeApi = {
  runtime: {
    id: "chromium-test",
    getManifest() { return { version: "0.1.36" }; },
    onMessage: { addListener(fn) { listenerList.push(fn); } }
  },
  storage: { session: { get() { return Promise.resolve({ ok: true }); } } },
  tabs: {}
};
const chromiumContext = { chrome: chromeApi, Promise, TypeError };
chromiumContext.globalThis = chromiumContext;
vm.runInNewContext(source, chromiumContext, { filename: "webextension-compat.js" });
assert.ok(chromiumContext.browser, "Chromium bridge must expose browser.*");
assert.equal(chromiumContext.browser.runtime.getManifest().version, "0.1.36");
assert.equal(typeof chromiumContext.browser.storage.session.get, "function");

// Promise result -> sendResponse + return true (works before Chrome 148).
let asyncResponse;
chromiumContext.browser.runtime.onMessage.addListener(message => Promise.resolve({ ok: message.ok }));
const keepOpen = listenerList[0]({ ok: true }, {}, value => { asyncResponse = value; });
assert.equal(keepOpen, true);
Promise.resolve().then(() => Promise.resolve()).then(() => {
  assert.deepEqual(JSON.parse(JSON.stringify(asyncResponse)), { ok: true });

  // A synchronous returned object is bridged too.
  let syncResponse;
  chromiumContext.browser.runtime.onMessage.addListener(() => ({ ok: "sync" }));
  const syncKeepOpen = listenerList[1]({}, {}, value => { syncResponse = value; });
  assert.equal(syncKeepOpen, false);
  assert.deepEqual(JSON.parse(JSON.stringify(syncResponse)), { ok: "sync" });

  // Explicit sendResponse + return true must remain callback-compatible.
  let explicitResponse;
  chromiumContext.browser.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
    sendResponse({ ok: "explicit" });
    return true;
  });
  const explicitKeepOpen = listenerList[2]({}, {}, value => { explicitResponse = value; });
  assert.equal(explicitKeepOpen, true);
  assert.deepEqual(JSON.parse(JSON.stringify(explicitResponse)), { ok: "explicit" });

  // Do not overwrite a native browser namespace (Firefox / newer Chromium).
  const firefoxBrowser = { runtime: { id: "native-browser" } };
  const firefoxContext = { browser: firefoxBrowser, chrome: chromeApi };
  firefoxContext.globalThis = firefoxContext;
  vm.runInNewContext(source, firefoxContext, { filename: "webextension-compat.js" });
  assert.equal(firefoxContext.browser, firefoxBrowser);

  assert.ok(popup.indexOf('<script src="webextension-compat.js"></script>') < popup.indexOf('<script src="popup.js"></script>'));
  assert.ok(print.indexOf('<script src="webextension-compat.js"></script>') < print.indexOf('<script src="print.js"></script>'));
  assert.ok(manifest.content_scripts.every(item => item.js.indexOf("webextension-compat.js") < item.js.indexOf("content.js")));
  assert.match(background, /importScripts\("webextension-compat\.js"\)/);
  console.log(JSON.stringify({ test: "Chromium browser namespace and callback/Promise compatibility bridge", status: "PASS", browserNamespaceMapped: true, promiseResponsesAdapted: true, synchronousResponsesAdapted: true, explicitSendResponsePreserved: true, nativeBrowserPreserved: true, popupPrintContentAndWorkerCovered: true }));
}).catch(error => { console.error(error); process.exitCode = 1; });
