"use strict";

if (typeof importScripts === "function" && !globalThis.browser) importScripts("webextension-compat.js");

const PICKED_MESSAGE_KEY = "claudeExporterPickedMessage";
const FRAME_SCAN_PREFIX = "claudeExporterFrameScan:";
const FRAME_ASSET_PREFIX = "claudeExporterFrameAssets:";
const FRAME_SCAN_DIAGNOSTICS_PREFIX = "claudeExporterFrameScanDiagnostics:";
const frameScanDiagnosticQueues = new Map();

async function clearFrameScansForTab(tabId) {
  try {
    const all = await browser.storage.session.get(null);
    const prefix = `${FRAME_SCAN_PREFIX}${tabId}:`;
    const assetPrefix = `${FRAME_ASSET_PREFIX}${tabId}:`;
    const diagnosticsKey = `${FRAME_SCAN_DIAGNOSTICS_PREFIX}${tabId}`;
    const keys = Object.keys(all || {}).filter(key => key.startsWith(prefix) || key.startsWith(assetPrefix) || key === diagnosticsKey);
    if (keys.length) await browser.storage.session.remove(keys);
  } catch (_) {}
}

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo?.status === "loading") clearFrameScansForTab(tabId);
});
browser.tabs.onRemoved.addListener(tabId => clearFrameScansForTab(tabId));

function isAllowedMcpFrameUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && (url.hostname === "claudemcpcontent.com" || url.hostname.endsWith(".claudemcpcontent.com"));
  } catch (_) { return false; }
}

function isAllowedScanFrameUrl(value) {
  try {
    const url = new URL(String(value || ""));
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (
      host === "claude.ai" || host.endsWith(".claude.ai") ||
      host === "claudemcpcontent.com" || host.endsWith(".claudemcpcontent.com") ||
      host === "frame.claudeusercontent.com" || host.endsWith(".frame.claudeusercontent.com")
    );
  } catch (_) { return false; }
}

function classifySenderUrlScheme(value) {
  const raw = String(value || "").trim();
  if (!raw) return "empty";
  try {
    const protocol = new URL(raw).protocol.toLowerCase();
    if (protocol === "https:") return "https";
    if (protocol === "http:") return "http";
    if (protocol === "about:") return "about";
    if (protocol === "blob:") return "blob";
    if (protocol === "data:") return "data";
    if (protocol === "file:") return "file";
    return "other";
  } catch (_) { return "unparseable"; }
}

// Chromium may report sender.url as about:blank for a frame whose actual,
// inherited security origin is exposed separately as sender.origin. Trust that
// browser-provided origin only when it independently matches the narrow HTTPS
// allowlist and the message is still bound to a Claude conversation tab.
function resolveAllowedFrameSender(sender, allowMcpOnly = false) {
  const isAllowedHost = host => {
    const isMcp = host === "claudemcpcontent.com" || host.endsWith(".claudemcpcontent.com");
    const isClaude = host === "claude.ai" || host.endsWith(".claude.ai");
    const isArtifact = host === "frame.claudeusercontent.com" || host.endsWith(".frame.claudeusercontent.com");
    return allowMcpOnly ? isMcp : (isMcp || isClaude || isArtifact);
  };
  const parseCandidate = (value, source) => {
    try {
      const raw = String(value || "").trim();
      if (!raw) return null;
      const url = new URL(raw);
      if (url.protocol !== "https:" || url.username || url.password || !isAllowedHost(url.hostname.toLowerCase())) return null;
      return {
        origin: url.origin,
        source,
        fingerprintSeed: source === "url" ? raw : url.origin,
        senderUrlScheme: classifySenderUrlScheme(sender?.url)
      };
    } catch (_) { return null; }
  };

  // Prefer the browser-reported security origin. In particular, about:blank
  // may have an inherited HTTPS origin even though sender.url is not HTTPS.
  // An explicit opaque or unapproved sender.origin must fail closed; use URL
  // fallback only on browsers that omit the optional origin field entirely.
  const reportedOrigin = String(sender?.origin || "").trim();
  if (reportedOrigin) return parseCandidate(reportedOrigin, "sender-origin");
  return parseCandidate(sender?.url, "url");
}

function emptyFrameScanDiagnostics() {
  return {
    reportsReceived: 0,
    reportsAccepted: 0,
    reportsRejected: 0,
    acceptedFromSenderOrigin: 0,
    senderUrlSchemes: {},
    rejectionReasons: {}
  };
}

function recordFrameScanDiagnostic(tabId, kind, detail = "") {
  if (!Number.isInteger(tabId)) return Promise.resolve(null);
  const previous = frameScanDiagnosticQueues.get(tabId) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const key = `${FRAME_SCAN_DIAGNOSTICS_PREFIX}${tabId}`;
    try {
      const stored = await browser.storage.session.get(key);
      const value = { ...emptyFrameScanDiagnostics(), ...(stored?.[key] || {}) };
      if (kind === "received") {
        value.reportsReceived = Math.min(1000, (Number(value.reportsReceived) || 0) + 1);
        const scheme = classifySenderUrlScheme(detail || "");
        value.senderUrlSchemes = { ...(value.senderUrlSchemes || {}) };
        value.senderUrlSchemes[scheme] = Math.min(1000, (Number(value.senderUrlSchemes[scheme]) || 0) + 1);
      } else if (kind === "accepted-url" || kind === "accepted-sender-origin") {
        value.reportsAccepted = Math.min(1000, (Number(value.reportsAccepted) || 0) + 1);
        if (kind === "accepted-sender-origin") value.acceptedFromSenderOrigin = Math.min(1000, (Number(value.acceptedFromSenderOrigin) || 0) + 1);
      } else if (kind === "rejected") {
        value.reportsRejected = Math.min(1000, (Number(value.reportsRejected) || 0) + 1);
        const reason = /^[a-z0-9-]{1,64}$/i.test(String(detail || "")) ? String(detail) : "unspecified";
        value.rejectionReasons = { ...(value.rejectionReasons || {}) };
        value.rejectionReasons[reason] = Math.min(1000, (Number(value.rejectionReasons[reason]) || 0) + 1);
      }
      await browser.storage.session.set({ [key]: value });
      return value;
    } catch (_) { return null; }
  });
  const tracked = operation.finally(() => {
    if (frameScanDiagnosticQueues.get(tabId) === tracked) frameScanDiagnosticQueues.delete(tabId);
  });
  frameScanDiagnosticQueues.set(tabId, tracked);
  return tracked;
}

function forwardFrameAssetMessage(message, sender, targetType) {
  const tabId = sender?.tab?.id;
  const frameId = Number.isInteger(sender?.frameId) ? sender.frameId : null;
  if (!Number.isInteger(tabId) || frameId === null || frameId === 0) return Promise.resolve({ ok: false, error: "invalid-sender-frame" });
  const trustedSender = resolveAllowedFrameSender(sender, true);
  if (!trustedSender || !/^https:\/\/claude\.ai\/chat\//i.test(String(sender?.tab?.url || ""))) return Promise.resolve({ ok: false, error: "frame-origin-not-allowlisted" });
  const origin = trustedSender.origin;
  const frameUrlFingerprint = stableUrlFingerprint(trustedSender.fingerprintSeed);
  const conversationKey = (() => {
    try {
      const tabUrl = new URL(String(sender?.tab?.url || ""));
      const match = /^\/chat\/([^/]+)/.exec(tabUrl.pathname);
      return match ? decodeURIComponent(match[1]).slice(0, 256) : "";
    } catch (_) { return ""; }
  })();
  if (!conversationKey) return Promise.resolve({ ok: false, error: "sender-tab-is-not-a-Claude-chat" });
  const forwarded = { ...message, type: targetType, frameId, origin, frameUrlFingerprint, conversationKey };
  return browser.tabs.sendMessage(tabId, forwarded, { frameId: 0 })
    .then(response => {
      if (response?.ok === true) return { ok: true, ...response };
      if (response === undefined || response === null) return { ok: false, error: "top-frame-no-response" };
      return { ok: false, error: String(response.error || "top-frame-explicit-negative-ack").slice(0, 120) };
    })
    .catch(error => ({ ok: false, error: String(error?.message || error?.name || "top-frame-forward-failed").slice(0, 120) }));
}

function stableUrlFingerprint(value) {
  const input = String(value || "");
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a32-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function sanitizeFrameAssetReport(message, sender) {
  if (!resolveAllowedFrameSender(sender, true)) return null;
  const items = [];
  let totalChars = 0;
  for (const item of Array.isArray(message?.items) ? message.items.slice(0, 12) : []) {
    const dataUrl = typeof item?.dataUrl === "string" ? item.dataUrl : "";
    const comma = dataUrl.indexOf(",");
    const header = comma > 0 ? dataUrl.slice(0, comma) : "";
    const mimeMatch = header.match(/^data:(image\/(?:png|jpeg|jpg|gif|webp|bmp|svg\+xml))(?:;[^;,]+)*;base64$/i);
    const payload = comma > 0 ? dataUrl.slice(comma + 1) : "";
    if (!mimeMatch || !/^[A-Za-z0-9+/=\r\n]+$/.test(payload) || dataUrl.length > 4_200_000 || totalChars + dataUrl.length > 7_000_000) continue;
    const mimeType = mimeMatch[1].toLowerCase().replace("image/jpg", "image/jpeg");
    items.push({
      name: `Widget image ${items.length + 1}`,
      mimeType,
      dataUrl: dataUrl.replace(/\s+/g, ""),
      width: Math.max(0, Math.min(12000, Number(item.width) || 0)) || null,
      height: Math.max(0, Math.min(12000, Number(item.height) || 0)) || null
    });
    totalChars += dataUrl.length;
  }
  const summary = message?.summary && typeof message.summary === "object" ? {
    imageElementsSeen: Math.max(0, Math.min(500, Number(message.summary.imageElementsSeen) || 0)),
    svgElementsSeen: Math.max(0, Math.min(500, Number(message.summary.svgElementsSeen) || 0)),
    canvasElementsSeen: Math.max(0, Math.min(500, Number(message.summary.canvasElementsSeen) || 0)),
    nestedFrameCandidates: Math.max(0, Math.min(20, Number(message.summary.nestedFrameCandidates) || 0)),
    nestedFrameDocumentsAccessible: Math.max(0, Math.min(20, Number(message.summary.nestedFrameDocumentsAccessible) || 0)),
    nestedFrameImagesSeen: Math.max(0, Math.min(500, Number(message.summary.nestedFrameImagesSeen) || 0)),
    nestedFrameSvgElementsSeen: Math.max(0, Math.min(500, Number(message.summary.nestedFrameSvgElementsSeen) || 0)),
    nestedFrameCanvasElementsSeen: Math.max(0, Math.min(100, Number(message.summary.nestedFrameCanvasElementsSeen) || 0)),
    nestedFrameAssetsCaptured: Math.max(0, Math.min(12, Number(message.summary.nestedFrameAssetsCaptured) || 0)),
    assetsCaptured: items.length,
    totalDataUrlCharacters: totalChars,
    skippedReasons: message.summary.skippedReasons && typeof message.summary.skippedReasons === "object" ? message.summary.skippedReasons : {}
  } : { assetsCaptured: items.length, totalDataUrlCharacters: totalChars, skippedReasons: {} };
  return { items, summary };
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "CLAUDE_EXPORTER_PICK_RESULT") {
    const pageUrl = sender?.tab?.url || sender?.url || "";
    if (!/^https:\/\/claude\.ai\/chat\//i.test(pageUrl)) {
      return Promise.resolve({ ok: false, error: "Selection messages are accepted only from a Claude conversation tab." });
    }
    const selection = message.selection;
    if (!selection || typeof selection.messageId !== "string" || !selection.conversationId) {
      return Promise.resolve({ ok: false, error: "The selected message reference is incomplete." });
    }
    return browser.storage.session.set({ [PICKED_MESSAGE_KEY]: selection })
      .then(() => ({ ok: true }))
      .catch(() => ({ ok: false, error: "The selection could not be stored in this browser session." }));
  }

  if (message?.type === "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML") {
    const tabId = sender?.tab?.id;
    const senderUrl = String(sender?.tab?.url || sender?.url || "");
    const requestedFrameId = Number(message.frameId);
    const requestedOrigin = String(message.origin || "");
    let originUrl = null;
    try { originUrl = new URL(requestedOrigin); } catch (_) {}
    const uuidMatch = originUrl?.hostname?.toLowerCase().match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.frame\.claudeusercontent\.com$/i);
    if (!Number.isInteger(tabId) || sender?.frameId !== 0 || !/^https:\/\/claude\.ai\/chat\//i.test(senderUrl) ||
        !Number.isInteger(requestedFrameId) || requestedFrameId <= 0 || !originUrl || originUrl.protocol !== "https:" || !uuidMatch) {
      return Promise.resolve({ ok: false, error: "artifact-capture-request-not-authorized" });
    }
    return (async () => {
      const key = `${FRAME_SCAN_PREFIX}${tabId}:${requestedFrameId}`;
      const stored = await browser.storage.session.get(key);
      const scan = stored?.[key];
      if (!scan || scan.origin !== requestedOrigin || scan.artifactFrameDiagnostics?.candidateFrame !== true) {
        return { ok: false, error: "artifact-frame-not-verified-in-this-tab" };
      }
      let response;
      try {
        response = await browser.tabs.sendMessage(tabId, { type: "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML_IN_FRAME" }, { frameId: requestedFrameId });
      } catch (error) {
        return { ok: false, error: String(error?.message || error?.name || "artifact-frame-unreachable").slice(0, 120) };
      }
      if (!response?.ok || typeof response.html !== "string" || !response.html.trim() || response.html.length > 8 * 1024 * 1024) {
        return { ok: false, error: String(response?.error || "artifact-html-payload-invalid").slice(0, 120) };
      }
      if (response.frameOrigin !== requestedOrigin || response.frameUuid !== uuidMatch[1].toLowerCase()) {
        return { ok: false, error: "artifact-frame-origin-or-id-mismatch" };
      }
      return {
        ok: true, html: response.html, captureMethod: response.captureMethod,
        responseContentType: response.responseContentType, responseStatus: response.responseStatus,
        frameOrigin: response.frameOrigin, htmlCharacters: response.htmlCharacters,
        titleCharacters: response.titleCharacters, elementCounts: response.elementCounts,
        artifactUrl: `https://claude.ai/code/artifact/${uuidMatch[1].toLowerCase()}`
      };
    })().catch(error => ({ ok: false, error: String(error?.message || error?.name || "artifact-capture-relay-failed").slice(0, 120) }));
  }

  if (message?.type === "CLAUDE_EXPORTER_FRAME_SCAN_REPORT") {
    const tabId = sender?.tab?.id;
    const frameId = Number.isInteger(sender?.frameId) ? sender.frameId : null;
    const senderUrlScheme = classifySenderUrlScheme(sender?.url);
    return (async () => {
      if (Number.isInteger(tabId)) await recordFrameScanDiagnostic(tabId, "received", sender?.url);
      const reject = async reason => {
        if (Number.isInteger(tabId)) await recordFrameScanDiagnostic(tabId, "rejected", reason);
        return { ok: false, error: reason };
      };
      if (!Number.isInteger(tabId) || frameId === null || frameId === 0 || !/^https:\/\/claude\.ai\/chat\//i.test(String(sender?.tab?.url || ""))) return reject("invalid-chat-or-frame");
      const scan = message.scan;
      if (!scan || scan.schema !== "claude-exporter-frame-scan@1" || scan.isTopFrame !== false) return reject("scan-schema-invalid");
      const trustedSender = resolveAllowedFrameSender(sender, false);
      if (!trustedSender) return reject("sender-origin-not-allowlisted");
      if (trustedSender.origin !== String(scan.origin || "")) return reject("sender-origin-mismatch");
      // Only structural counters, origin/scheme metadata and bounded element summaries are retained.
      const safe = {
      schema: scan.schema,
      frameId,
      senderOriginSource: trustedSender.source,
      senderUrlScheme,
      scannedAt: typeof scan.scannedAt === "string" ? scan.scannedAt : new Date().toISOString(),
      origin: typeof scan.origin === "string" ? scan.origin.slice(0, 200) : "unknown",
      protocol: typeof scan.protocol === "string" ? scan.protocol.slice(0, 24) : "unknown",
      opaqueOrigin: scan.opaqueOrigin === true,
      bodyTextCharacters: Math.max(0, Math.min(10000000, Number(scan.bodyTextCharacters) || 0)),
      images: scan.images && typeof scan.images === "object" ? scan.images : {},
      svgElements: Math.max(0, Math.min(100000, Number(scan.svgElements) || 0)),
      canvas: Array.isArray(scan.canvas) ? scan.canvas.slice(0, 30) : [],
      nestedIframes: Array.isArray(scan.nestedIframes) ? scan.nestedIframes.slice(0, 20) : [],
      artifactFrameDiagnostics: scan.artifactFrameDiagnostics && typeof scan.artifactFrameDiagnostics === "object" && scan.artifactFrameDiagnostics.schema === "claude-artifact-frame-dom@1" ? {
        schema: "claude-artifact-frame-dom@1",
        candidateFrame: scan.artifactFrameDiagnostics.candidateFrame === true,
        contentType: String(scan.artifactFrameDiagnostics.contentType || "").slice(0, 80),
        documentElementPresent: scan.artifactFrameDiagnostics.documentElementPresent === true,
        titleCharacters: Math.max(0, Math.min(10000, Number(scan.artifactFrameDiagnostics.titleCharacters) || 0)),
        bodyTextCharacters: Math.max(0, Math.min(10000000, Number(scan.artifactFrameDiagnostics.bodyTextCharacters) || 0)),
        elementCounts: scan.artifactFrameDiagnostics.elementCounts && typeof scan.artifactFrameDiagnostics.elementCounts === "object" ? Object.fromEntries(Object.entries(scan.artifactFrameDiagnostics.elementCounts).slice(0, 30).map(([key, value]) => [String(key).slice(0, 40), Math.max(0, Math.min(100000, Number(value) || 0))])) : {},
        downloadAttributeCount: Math.max(0, Math.min(100000, Number(scan.artifactFrameDiagnostics.downloadAttributeCount) || 0)),
        linkSchemeCounts: scan.artifactFrameDiagnostics.linkSchemeCounts && typeof scan.artifactFrameDiagnostics.linkSchemeCounts === "object" ? Object.fromEntries(Object.entries(scan.artifactFrameDiagnostics.linkSchemeCounts).slice(0, 10).map(([key, value]) => [String(key).slice(0, 40), Math.max(0, Math.min(100000, Number(value) || 0))])) : {},
        semanticTokenCounts: scan.artifactFrameDiagnostics.semanticTokenCounts && typeof scan.artifactFrameDiagnostics.semanticTokenCounts === "object" ? Object.fromEntries(Object.entries(scan.artifactFrameDiagnostics.semanticTokenCounts).slice(0, 20).map(([key, value]) => [String(key).slice(0, 40), Math.max(0, Math.min(100000, Number(value) || 0))])) : {},
        note: "Metadata only; no HTML source, rendered text, attribute values, filenames, IDs or link URLs are recorded."
      } : null,
      objectElements: Math.max(0, Math.min(100000, Number(scan.objectElements) || 0)),
      embedElements: Math.max(0, Math.min(100000, Number(scan.embedElements) || 0)),
      parentFrame: scan.parentFrame && typeof scan.parentFrame === "object" ? scan.parentFrame : null,
      mutationScanCount: Math.max(1, Math.min(30, Number(scan.mutationScanCount) || 1)),
      assetCaptureSummary: scan.assetCaptureSummary && typeof scan.assetCaptureSummary === "object" ? {
        imageElementsSeen: Math.max(0, Math.min(500, Number(scan.assetCaptureSummary.imageElementsSeen) || 0)),
        nestedFrameCandidates: Math.max(0, Math.min(20, Number(scan.assetCaptureSummary.nestedFrameCandidates) || 0)),
        nestedFrameDocumentsAccessible: Math.max(0, Math.min(20, Number(scan.assetCaptureSummary.nestedFrameDocumentsAccessible) || 0)),
        nestedFrameImagesSeen: Math.max(0, Math.min(500, Number(scan.assetCaptureSummary.nestedFrameImagesSeen) || 0)),
        nestedFrameSvgElementsSeen: Math.max(0, Math.min(500, Number(scan.assetCaptureSummary.nestedFrameSvgElementsSeen) || 0)),
        nestedFrameCanvasElementsSeen: Math.max(0, Math.min(100, Number(scan.assetCaptureSummary.nestedFrameCanvasElementsSeen) || 0)),
        nestedFrameAssetsCaptured: Math.max(0, Math.min(12, Number(scan.assetCaptureSummary.nestedFrameAssetsCaptured) || 0)),
        assetsCaptured: Math.max(0, Math.min(50, Number(scan.assetCaptureSummary.assetsCaptured) || 0)),
        totalDataUrlCharacters: Math.max(0, Math.min(12_000_000, Number(scan.assetCaptureSummary.totalDataUrlCharacters) || 0)),
        skippedReasons: scan.assetCaptureSummary.skippedReasons && typeof scan.assetCaptureSummary.skippedReasons === "object" ? scan.assetCaptureSummary.skippedReasons : {}
      } : null,
      assetTransfer: scan.assetTransfer && typeof scan.assetTransfer === "object" ? {
        candidates: Math.max(0, Math.min(50, Number(scan.assetTransfer.candidates) || 0)),
        deliveredImages: Math.max(0, Math.min(50, Number(scan.assetTransfer.deliveredImages) || 0)),
        failedImages: Math.max(0, Math.min(50, Number(scan.assetTransfer.failedImages) || 0)),
        chunksSent: Math.max(0, Math.min(1000, Number(scan.assetTransfer.chunksSent) || 0)),
        charactersSent: Math.max(0, Math.min(12_000_000, Number(scan.assetTransfer.charactersSent) || 0)),
        failures: Array.isArray(scan.assetTransfer.failures) ? scan.assetTransfer.failures.slice(0, 30) : [],
        complete: scan.assetTransfer.complete === true,
        reusedPriorTransfer: scan.assetTransfer.reusedPriorTransfer === true
      } : null
      };
      const key = `${FRAME_SCAN_PREFIX}${tabId}:${frameId}`;
      try {
        await browser.storage.session.set({ [key]: safe });
        await recordFrameScanDiagnostic(tabId, trustedSender.source === "sender-origin" ? "accepted-sender-origin" : "accepted-url");
        return { ok: true };
      } catch (_) {
        return reject("scan-storage-write-failed");
      }
    })();
  }

  if (message?.type === "CLAUDE_EXPORTER_FRAME_ASSET_BEGIN") {
    const transferId = String(message.transferId || "");
    const totalLength = Number(message.totalLength) || 0;
    const chunkCount = Number(message.chunkCount) || 0;
    const mimeType = String(message.meta?.mimeType || "").toLowerCase();
    if (!/^[a-z0-9-]{8,100}$/i.test(transferId) || totalLength < 1 || totalLength > 8_500_000 || chunkCount < 1 || chunkCount > 64 || !/^image\/(?:png|jpeg|jpg|gif|webp|bmp|svg\+xml)$/.test(mimeType)) {
      return Promise.resolve({ ok: false, error: "asset-begin-validation-failed" });
    }
    return forwardFrameAssetMessage({ transferId, assetIndex: Number(message.assetIndex) || 0, totalLength, chunkCount, meta: {
      name: String(message.meta?.name || "Widget image").slice(0, 120), mimeType,
      width: Number(message.meta?.width) || null, height: Number(message.meta?.height) || null
    } }, sender, "CLAUDE_EXPORTER_TOP_FRAME_ASSET_BEGIN");
  }

  if (message?.type === "CLAUDE_EXPORTER_FRAME_ASSET_CHUNK") {
    const transferId = String(message.transferId || "");
    const chunkIndex = Number(message.chunkIndex);
    const chunk = typeof message.chunk === "string" ? message.chunk : "";
    if (!/^[a-z0-9-]{8,100}$/i.test(transferId) || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 63 || !chunk || chunk.length > 200_000) {
      return Promise.resolve({ ok: false, error: "asset-chunk-validation-failed" });
    }
    return forwardFrameAssetMessage({ transferId, chunkIndex, chunk }, sender, "CLAUDE_EXPORTER_TOP_FRAME_ASSET_CHUNK");
  }

  if (message?.type === "CLAUDE_EXPORTER_FRAME_ASSET_END") {
    const transferId = String(message.transferId || "");
    if (!/^[a-z0-9-]{8,100}$/i.test(transferId)) return Promise.resolve({ ok: false, error: "asset-end-validation-failed" });
    return forwardFrameAssetMessage({ transferId }, sender, "CLAUDE_EXPORTER_TOP_FRAME_ASSET_END");
  }

  if (message?.type === "CLAUDE_EXPORTER_FRAME_ASSET_REPORT") {
    const tabId = sender?.tab?.id;
    const frameId = Number.isInteger(sender?.frameId) ? sender.frameId : null;
    if (!Number.isInteger(tabId) || frameId === null || frameId === 0) return Promise.resolve({ ok: false });
    const trustedSender = resolveAllowedFrameSender(sender, true);
    const safe = sanitizeFrameAssetReport(message, sender);
    if (!safe || !trustedSender) return Promise.resolve({ ok: false, error: "Frame origin is not in the Claude MCP widget allowlist." });
    const key = `${FRAME_ASSET_PREFIX}${tabId}:${frameId}`;
    return browser.storage.session.set({ [key]: {
      frameId,
      origin: trustedSender.origin,
      frameUrlFingerprint: stableUrlFingerprint(trustedSender.fingerprintSeed),
      ...safe
    } })
      .then(() => ({ ok: true, assetsCaptured: safe.items.length }))
      .catch(() => ({ ok: false, error: "Frame assets could not be kept in temporary session storage." }));
  }

  if (message?.type === "CLAUDE_EXPORTER_GET_FRAME_SCANS") {
    const tabId = sender?.tab?.id;
    const pageUrl = sender?.url || "";
    if (!Number.isInteger(tabId) || sender?.frameId !== 0 || !/^https:\/\/claude\.ai\/chat\//i.test(pageUrl)) return Promise.resolve({ scans: [], assets: [] });
    return browser.storage.session.get(null).then(async all => {
      const prefix = `${FRAME_SCAN_PREFIX}${tabId}:`;
      const assetPrefix = `${FRAME_ASSET_PREFIX}${tabId}:`;
      const diagnosticsKey = `${FRAME_SCAN_DIAGNOSTICS_PREFIX}${tabId}`;
      const scans = Object.entries(all || {})
        .filter(([key, value]) => key.startsWith(prefix) && value && typeof value === "object")
        .map(([, value]) => value)
        .sort((a, b) => Number(a.frameId) - Number(b.frameId));
      const assetEntries = Object.entries(all || {})
        .filter(([key, value]) => key.startsWith(assetPrefix) && value && typeof value === "object")
        .map(([, value]) => value)
        .sort((a, b) => Number(a.frameId) - Number(b.frameId));
      const assetKeys = Object.keys(all || {}).filter(key => key.startsWith(assetPrefix));
      if (assetKeys.length) await browser.storage.session.remove(assetKeys);
      return { scans, assets: assetEntries, deliveryDiagnostics: all?.[diagnosticsKey] || emptyFrameScanDiagnostics() };
    }).catch(() => ({ scans: [], assets: [] }));
  }

  return undefined;
});
