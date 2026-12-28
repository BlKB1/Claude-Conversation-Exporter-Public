"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const root = path.join(__dirname, "..");
const listeners = [];
const fakeWindow = {}; fakeWindow.top = fakeWindow;
const sandbox = {
  console, Date, Math, Map, Set, Object, String, Number, Array, RegExp, Promise, URL,
  location: { href: "https://claude.ai/chat/abcdef12", pathname: "/chat/abcdef12", origin: "https://claude.ai" },
  window: fakeWindow,
  document: { addEventListener(){}, removeEventListener(){}, documentElement: null },
  browser: { runtime: { onMessage: { addListener(fn){ listeners.push(fn); } } } }
};
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, "content.js"), "utf8"), sandbox, { filename: "content.js" });
assert.equal(listeners.length, 1, "top-frame listener should register");
const listener = listeners[0];
function dispatch(message) {
  let response;
  let sent = false;
  const returnValue = listener(message, { id: "test-extension" }, value => { response = value; sent = true; });
  assert.equal(returnValue, false, "asset ACK must be synchronous");
  assert.equal(sent, true, "top frame must call sendResponse for every transfer message");
  return response;
}
const dataUrl = "data:image/png;base64,AAAA";
const transferId = "transfer-test-abcdef";
const begin = dispatch({
  type: "CLAUDE_EXPORTER_TOP_FRAME_ASSET_BEGIN", transferId, frameId: 42,
  origin: "https://6859b9b94314dff8bbaf96db83b23023.claudemcpcontent.com",
  conversationKey: "abcdef12", frameUrlFingerprint: "fnv1a32-test",
  assetIndex: 0, totalLength: dataUrl.length, chunkCount: 1,
  meta: { name: "widget.png", mimeType: "image/png", width: 1, height: 1 }
});
assert.equal(begin.ok, true, begin.error);
const chunk = dispatch({ type: "CLAUDE_EXPORTER_TOP_FRAME_ASSET_CHUNK", transferId, frameId: 42, chunkIndex: 0, chunk: dataUrl });
assert.equal(chunk.ok, true, chunk.error);
const end = dispatch({ type: "CLAUDE_EXPORTER_TOP_FRAME_ASSET_END", transferId, frameId: 42 });
assert.equal(end.ok, true, end.error);
assert.equal(end.completed, true);
assert.equal(sandbox.__claudeExporterFrameAssetTransferState_v014.completed.length, 1);
console.log(JSON.stringify({ test: "Firefox explicit sendResponse ACK", status: "PASS", beginAck: begin.ok, chunkAck: chunk.ok, endAck: end.ok, completedImages: 1 }));
