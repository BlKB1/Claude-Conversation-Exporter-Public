"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const org = "11111111-1111-4111-8111-111111111111";
const conversation = "abcdef12-2222-4222-8222-222222222222";
const files = [
  { name: "torus-test.svg", mime: "image/svg+xml", bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><circle cx="320" cy="240" r="180"/></svg>') },
  { name: "torus-test.png", mime: "image/png", bytes: Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x01]) },
  { name: "torus-test.bmp", mime: "image/bmp", bytes: Buffer.from([0x42,0x4d,0x01,0x00,0x00,0x00]) },
  { name: "torus-test.jpg", mime: "image/jpeg", bytes: Buffer.from([0xff,0xd8,0xff,0xd9]) }
];
const paths = files.map(file => `/mnt/user-data/outputs/${file.name}`);
const fileIds = files.map((_, i) => `2222222${i}-2222-4222-8222-22222222222${i}`);

function varint(value) {
  const out = [];
  let n = value;
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return out;
}
function fieldBytes(number, value) {
  const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
  return Buffer.from([(number << 3) | 2, ...varint(bytes.length), ...bytes]);
}
function timelineStreamFrame() {
  const nestedRecords = files.map((_, i) => {
    const route = `/api/organizations/${org}/files/${fileIds[i]}/contents`;
    const record = Buffer.concat([fieldBytes(1, paths[i]), fieldBytes(2, route)]);
    return fieldBytes(1, record);
  });
  const payload = Buffer.concat(nestedRecords);
  const envelope = Buffer.alloc(5 + payload.length);
  envelope[0] = 0;
  envelope.writeUInt32BE(payload.length, 1);
  payload.copy(envelope, 5);
  return new Uint8Array(envelope);
}

const timelineFrame = timelineStreamFrame();
const fetched = [];
const fetchMock = async (url, options = {}) => {
  const method = options.method || "GET";
  fetched.push({ url: String(url), method });
  if (String(url).includes("/wiggle/list-files")) {
    return { ok: true, status: 200, async json() { return { files_metadata: files.map((file, i) => ({ path: paths[i], size: file.bytes.length, content_type: "text/plain" })) }; } };
  }
  if (String(url).includes("/wiggle/download-file")) {
    return { ok: false, status: 403, async arrayBuffer() { throw new Error("not expected"); } };
  }
  if (String(url).includes("/StreamTimeline")) {
    const body = new ReadableStream({ start(controller) { controller.enqueue(timelineFrame); controller.close(); } });
    return { ok: true, status: 200, body };
  }
  const fileIndex = fileIds.findIndex(id => String(url).endsWith(`/files/${id}/contents`));
  if (fileIndex >= 0) {
    const bytes = files[fileIndex].bytes;
    return {
      ok: true, status: 200,
      headers: { get(name) { return name.toLowerCase() === "content-type" ? "application/octet-stream" : null; } },
      async arrayBuffer() { return Uint8Array.from(bytes).buffer; }
    };
  }
  throw new Error(`Unexpected fetch ${method} ${url}`);
};

function fakeSvgDocument() {
  const attrs = {};
  const svg = {
    localName: "svg", tagName: "svg", attributes: [], firstChild: null,
    querySelectorAll() { return []; }, querySelector() { return null; },
    getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = String(value); },
    removeAttribute(name) { delete attrs[name]; }, insertBefore() {}
  };
  return { documentElement: svg, createElementNS() { return { textContent: "" }; } };
}
const sandbox = {
  console, URL, TextEncoder, TextDecoder, Uint8Array, DataView, ArrayBuffer,
  ReadableStream, setTimeout, clearTimeout, btoa, atob, fetch: fetchMock,
  location: { href: `https://claude.ai/chat/${conversation}`, origin: "https://claude.ai", pathname: `/chat/${conversation}` },
  document: { cookie: "", addEventListener() {}, removeEventListener() {} },
  DOMParser: class { parseFromString() { return fakeSvgDocument(); } },
  XMLSerializer: class { serializeToString() { return '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480"><circle cx="320" cy="240" r="180"/></svg>'; } },
  browser: { runtime: { onMessage: { addListener() {} } } }
};
sandbox.window = { top: null };
sandbox.window.top = sandbox.window;
sandbox.globalThis = sandbox;
const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
  "\nglobalThis.__claudeV25AssetTestHooks = { buildClaudeTimelineRequestBody, parseClaudeTimelineFileCopies, fetchWiggleAssets, assetsForPresentedFiles };\n";
vm.runInNewContext(source, sandbox, { filename: "content.js" });

(async () => {
  const hooks = sandbox.__claudeV25AssetTestHooks;
  const requestBody = hooks.buildClaudeTimelineRequestBody(conversation, "Europe/Zurich");
  assert.equal(requestBody[0], 0, "timeline request must use an uncompressed Connect data frame");
  assert.equal(new DataView(requestBody.buffer).getUint32(1), requestBody.length - 5, "Connect frame length must match request payload");

  const warnings = [];
  const messages = [{ content: [{ type: "tool_use", name: "present_files", input: { filepaths: paths } }] }];
  const context = await hooks.fetchWiggleAssets(org, conversation, messages, warnings);
  assert.equal(context.stats.savedCopiesLookupAttempted, true, "StreamTimeline saved-copy lookup must run before the legacy sandbox route");
  assert.equal(context.stats.savedCopiesFound, 4, "all four presented file paths must resolve to saved-copy IDs");
  assert.equal(context.stats.savedCopyFilesRecovered, 4, "all four source formats must be recovered through the saved-copy route");
  assert.equal(context.stats.wiggleFallbackAttempted, 0, "the wiggle fallback must not run when saved-copy UUIDs are available");
  assert.equal(context.stats.fileLinksRecovered, 4);
  assert.equal(context.stats.imagesDownloaded, 4);
  assert.equal(context.stats.failedDownloads, 0);
  assert.equal(context.byPath.get(paths[0]).mimeType, "image/svg+xml");
  assert.equal(context.byPath.get(paths[1]).mimeType, "image/png");
  assert.equal(context.byPath.get(paths[2]).mimeType, "image/bmp");
  assert.equal(context.byPath.get(paths[3]).mimeType, "image/jpeg");

  const blocks = hooks.assetsForPresentedFiles(paths, context, "Original files · 2×2");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "image_gallery");
  assert.equal(blocks[0].items.length, 4, "the gallery must contain exactly four source files");
  assert.deepEqual(Array.from(blocks[0].items, item => item.name), files.map(file => file.name), "gallery order must remain SVG, PNG, BMP, JPG");
  assert.equal(context.stats.presentFilesImagesEmbedded, 4);
  assert.equal(context.stats.imageGalleriesCreated, 1);
  assert.equal(warnings.length, 0, "successfully recovered saved copies must not produce missing-file warnings");
  const timelineIndex = fetched.findIndex(item => item.url.includes("/StreamTimeline") && item.method === "POST");
  const savedCopyIndexes = fetched.map((item, index) => item.url.includes("/files/") && item.url.endsWith("/contents") ? index : -1).filter(index => index >= 0);
  assert.equal(timelineIndex >= 0, true);
  assert.equal(savedCopyIndexes.length, 4);
  assert.equal(savedCopyIndexes.every(index => index > timelineIndex), true, "saved-copy file routes must be requested only after StreamTimeline returns their UUIDs");
  assert.equal(fetched.some(item => item.url.includes("/wiggle/download-file")), false, "wiggle/download-file must not be used when a saved-copy UUID exists");

  console.log(JSON.stringify({
    test: "Claude session saved-copy recovery for a four-format gallery",
    status: "PASS",
    recoveredFormats: ["SVG", "PNG", "BMP", "JPG"],
    galleryImages: blocks[0].items.length,
    preservedOrder: true,
    usedStreamTimelineSavedCopies: true,
    wiggleFallbackAttempted: context.stats.wiggleFallbackAttempted,
    warnings: warnings.length
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
