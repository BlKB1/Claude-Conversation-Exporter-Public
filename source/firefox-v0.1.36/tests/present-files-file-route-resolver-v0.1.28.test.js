"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const org = "11111111-1111-4111-8111-111111111111";
const conversation = "abcdef12-2222-4222-8222-222222222222";
const pdfPath = "/mnt/user-data/outputs/HTML-Link-Test-Fixture-2026-12-12.pdf";
const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF", "utf8");

function createSandbox(fetchMock) {
  const sandbox = {
    console, URL, TextEncoder, TextDecoder, Uint8Array, DataView, ArrayBuffer,
    ReadableStream, setTimeout, clearTimeout, btoa, atob, fetch: fetchMock,
    location: { href: `https://claude.ai/chat/${conversation}`, origin: "https://claude.ai", pathname: `/chat/${conversation}` },
    document: { cookie: "", addEventListener() {}, removeEventListener() {} },
    browser: { runtime: { onMessage: { addListener() {} } } }
  };
  sandbox.window = { top: null };
  sandbox.window.top = sandbox.window;
  sandbox.globalThis = sandbox;
  const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
    "\nglobalThis.__claudeV028FileResolverTestHooks = { fetchWiggleAssets, assetsForPresentedFiles };\n";
  vm.runInNewContext(source, sandbox, { filename: "content.js" });
  return sandbox.__claudeV028FileResolverTestHooks;
}

function emptyTimelineBody() {
  return new ReadableStream({ start(controller) { controller.close(); } });
}

async function runWiggleFallbackCase() {
  const fetched = [];
  const fetchMock = async (url, options = {}) => {
    const method = options.method || "GET";
    fetched.push({ url: String(url), method });
    if (String(url).includes("/StreamTimeline")) return { ok: true, status: 200, body: emptyTimelineBody() };
    if (String(url).includes("/wiggle/download-file")) {
      return {
        ok: true, status: 200,
        headers: { get(name) { return name.toLowerCase() === "content-type" ? "application/pdf" : null; } },
        async arrayBuffer() { return Uint8Array.from(pdfBytes).buffer; }
      };
    }
    if (String(url).includes("/wiggle/list-files")) throw new Error("list-files must not run when present_files supplied the original path");
    throw new Error(`Unexpected fetch ${method} ${url}`);
  };
  const hooks = createSandbox(fetchMock);
  const warnings = [];
  const messages = [{ content: [{ type: "tool_use", name: "present_files", input: { filepaths: [pdfPath] } }] }];
  const context = await hooks.fetchWiggleAssets(org, conversation, messages, warnings);
  const blocks = hooks.assetsForPresentedFiles([pdfPath], context, "Presented PDF");
  const attachment = blocks.find(block => block.kind === "attachments")?.items?.[0];
  const timelineIndex = fetched.findIndex(item => item.url.includes("/StreamTimeline"));
  const wiggleIndex = fetched.findIndex(item => item.url.includes("/wiggle/download-file"));
  const expectedPath = `/api/organizations/${org}/conversations/${conversation}/wiggle/download-file?path=${encodeURIComponent(pdfPath)}`;
  assert.equal(timelineIndex >= 0, true, "StreamTimeline must be checked before the old sandbox download endpoint");
  assert.equal(wiggleIndex > timelineIndex, true, "wiggle fallback must follow the saved-copy lookup");
  assert.equal(fetched.some(item => item.url.includes("/wiggle/list-files")), false, "the original present_files path makes a separate list-files request unnecessary");
  assert.equal(context.stats.presentFilesPathCount, 1);
  assert.equal(context.stats.savedCopiesFound, 0);
  assert.equal(context.stats.wiggleFallbackAttempted, 1);
  assert.equal(context.stats.wiggleFallbackSucceeded, 1);
  assert.equal(context.stats.fileLinksRecovered, 1);
  assert.equal(context.stats.fileLinksUnavailable, 0);
  assert.equal(attachment.mimeType, "application/pdf");
  assert.equal(attachment.downloadUrl, `https://claude.ai${expectedPath}`);
  assert.equal(attachment.downloadSource, "wiggle-download");
  assert.equal(attachment.downloadIsDirect, true);
  assert.match(attachment.dataUrl, /^data:application\/pdf;base64,/);
  assert.equal(warnings.length, 0);
  return { fetched, attachment, stats: context.stats };
}


function varint(value) {
  const out = [];
  let n = value;
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return out;
}
function fieldBytes(number, value) {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.from([(number << 3) | 2, ...varint(bytes.length), ...bytes]);
}
function savedCopyTimelineBody(uuid) {
  const record = Buffer.concat([
    fieldBytes(1, pdfPath),
    fieldBytes(2, `/api/organizations/${org}/files/${uuid}/contents`)
  ]);
  const payload = fieldBytes(1, record);
  const envelope = Buffer.alloc(5 + payload.length);
  envelope[0] = 0;
  envelope.writeUInt32BE(payload.length, 1);
  payload.copy(envelope, 5);
  return new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(envelope)); controller.close(); } });
}

async function runSavedCopyFailureCase() {
  const fetched = [];
  const uuid = "22222222-2222-4222-8222-222222222222";
  const fetchMock = async (url, options = {}) => {
    const method = options.method || "GET";
    fetched.push({ url: String(url), method });
    if (String(url).includes("/StreamTimeline")) return { ok: true, status: 200, body: savedCopyTimelineBody(uuid) };
    if (String(url).includes(`/files/${uuid}/contents`)) return { ok: false, status: 503, async arrayBuffer() { return new ArrayBuffer(0); } };
    if (String(url).includes("/wiggle/download-file")) throw new Error("wiggle must not run when a saved-copy UUID was returned");
    throw new Error(`Unexpected fetch ${method} ${url}`);
  };
  const hooks = createSandbox(fetchMock);
  const warnings = [];
  const messages = [{ content: [{ type: "tool_use", name: "present_files", input: { filepaths: [pdfPath] } }] }];
  const context = await hooks.fetchWiggleAssets(org, conversation, messages, warnings);
  const blocks = hooks.assetsForPresentedFiles([pdfPath], context, "Presented PDF");
  const attachment = blocks.find(block => block.kind === "attachments")?.items?.[0];
  assert.equal(context.stats.savedCopiesFound, 1);
  assert.equal(context.stats.savedCopyFailures, 1);
  assert.equal(context.stats.wiggleFallbackAttempted, 0, "a returned UUID is authoritative; a failed UUID route must not be silently replaced with a wiggle route");
  assert.equal(attachment.downloadUrl, null);
  assert.match(attachment.downloadUnavailableReason, /saved-copy route http-503/i);
  assert.equal(warnings.length, 1);
  return { attachment, stats: context.stats, fetched };
}

async function runMissingFileCase() {
  const fetched = [];
  const fetchMock = async (url, options = {}) => {
    const method = options.method || "GET";
    fetched.push({ url: String(url), method });
    if (String(url).includes("/StreamTimeline")) return { ok: true, status: 200, body: emptyTimelineBody() };
    if (String(url).includes("/wiggle/download-file")) return { ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } };
    throw new Error(`Unexpected fetch ${method} ${url}`);
  };
  const hooks = createSandbox(fetchMock);
  const warnings = [];
  const messages = [{ content: [{ type: "tool_use", name: "present_files", input: { filepaths: [pdfPath] } }] }];
  const context = await hooks.fetchWiggleAssets(org, conversation, messages, warnings);
  const blocks = hooks.assetsForPresentedFiles([pdfPath], context, "Presented PDF");
  const attachment = blocks.find(block => block.kind === "attachments")?.items?.[0];
  assert.equal(context.stats.wiggleFallbackAttempted, 1);
  assert.equal(context.stats.wiggleFallbackSucceeded, 0);
  assert.equal(context.stats.fileLinksUnavailable, 1);
  assert.equal(context.stats.failedDownloads, 1);
  assert.equal(attachment.downloadUrl, null, "an unavailable file must never receive a fabricated URL");
  assert.equal(attachment.dataUrl, null);
  assert.match(attachment.downloadUnavailableReason, /wiggle fallback http-404/i);
  assert.match(attachment.downloadUnavailableReason, /No original file URL was generated/);
  assert.equal(warnings.length, 1);
  return { fetched, attachment, stats: context.stats };
}

(async () => {
  const fallback = await runWiggleFallbackCase();
  const savedCopyFailure = await runSavedCopyFailureCase();
  const missing = await runMissingFileCase();
  console.log(JSON.stringify({
    test: "present_files PDF resolver uses the original path, saved-copy lookup, and verified wiggle fallback",
    status: "PASS",
    successfulFallback: {
      routeSource: fallback.attachment.downloadSource,
      originalPdfLinkRecovered: !!fallback.attachment.downloadUrl,
      fileLinksRecovered: fallback.stats.fileLinksRecovered
    },
    savedCopyRouteFailure: {
      savedCopiesFound: savedCopyFailure.stats.savedCopiesFound,
      wiggleFallbackAttempted: savedCopyFailure.stats.wiggleFallbackAttempted,
      reasonRecorded: savedCopyFailure.attachment.downloadUnavailableReason
    },
    missingFile: {
      urlFabricated: !!missing.attachment.downloadUrl,
      reasonRecorded: missing.attachment.downloadUnavailableReason,
      fileLinksUnavailable: missing.stats.fileLinksUnavailable
    }
  }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
