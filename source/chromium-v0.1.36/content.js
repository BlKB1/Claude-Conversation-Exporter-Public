/* Claude Conversation Exporter — local API adapter (WebExtension MV3) */
"use strict";

const CLAUDE_EXPORTER_IS_TOP_FRAME = (() => {
  try { return window.top === window; } catch (_) { return false; }
})();

function queryAllOpenShadow(selector, root = document) {
  const found = [];
  const seen = new Set();
  const visit = current => {
    if (!current || seen.has(current)) return;
    seen.add(current);
    try { found.push(...Array.from(current.querySelectorAll(selector))); } catch (_) {}
    let nodes = [];
    try { nodes = Array.from(current.querySelectorAll("*")); } catch (_) {}
    for (const node of nodes) {
      try { if (node.shadowRoot && node.shadowRoot.mode === "open") visit(node.shadowRoot); } catch (_) {}
    }
  };
  visit(root);
  return [...new Set(found)];
}

function composedParent(node) {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  try { return node.getRootNode?.()?.host || null; } catch (_) { return null; }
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

function frameUrlFingerprint(rawValue) {
  try { return stableUrlFingerprint(new URL(String(rawValue || ""), location.href).href); }
  catch (_) { return null; }
}

function frameUrlMetadata(rawValue) {
  const raw = String(rawValue || "").trim();
  if (!raw) return { scheme: "empty", origin: null };
  try {
    const url = new URL(raw, location.href);
    return {
      scheme: String(url.protocol || "").replace(/:$/, "").slice(0, 24) || "unknown",
      origin: ["http:", "https:"].includes(url.protocol) ? url.origin.slice(0, 200) : null
    };
  } catch (_) { return { scheme: "unparseable", origin: null }; }
}

function boundedElementSummary(frame) {
  let parentFrame = null;
  try {
    const element = window.frameElement;
    if (element) {
      const meta = frameUrlMetadata(element.getAttribute("src") || "");
      parentFrame = {
        namePresent: !!element.getAttribute("name"),
        titlePresent: !!element.getAttribute("title"),
        srcScheme: meta.scheme,
        srcOrigin: meta.origin,
        srcdocPresent: element.hasAttribute("srcdoc"),
        sandboxTokens: String(element.getAttribute("sandbox") || "").split(/\s+/).filter(Boolean).slice(0, 12)
      };
    }
  } catch (_) {}
  return parentFrame;
}

function currentDocumentSecurityOrigin() {
  // Window.origin serializes the active Document/global security origin.
  // Unlike location.origin, it reflects an origin inherited by about:blank.
  try {
    const inheritedOrigin = String(window.origin || "").trim();
    if (inheritedOrigin) return inheritedOrigin;
  } catch (_) {}
  try { return String(location.origin || "null"); }
  catch (_) { return "unknown"; }
}

function inspectNestedMcpFrames() {
  const descriptors = [];
  const documents = [];
  if (!isClaudeMcpContentFrame()) return { descriptors, documents };
  const parentOrigin = currentDocumentSecurityOrigin();
  const frames = queryAllOpenShadow("iframe").slice(0, 20);
  frames.forEach((frame, index) => {
    const rawSrc = String(frame.getAttribute?.("src") || "");
    const meta = frameUrlMetadata(rawSrc);
    const sandboxTokens = String(frame.getAttribute?.("sandbox") || "").split(/\s+/).filter(Boolean).slice(0, 12);
    const srcdocPresent = !!frame.hasAttribute?.("srcdoc");
    const target = meta.scheme === "empty" && !srcdocPresent
      && sandboxTokens.includes("allow-scripts")
      && sandboxTokens.includes("allow-same-origin");
    const descriptor = {
      index: index + 1,
      srcScheme: meta.scheme,
      srcOrigin: meta.origin,
      srcdocPresent,
      sandboxTokens,
      directAccess: target ? "pending" : "not-targeted",
      childOriginMatchesParent: false,
      documentReadyState: null,
      documentElementPresent: false,
      imageElements: 0,
      svgElements: 0,
      canvasElements: 0,
      bodyTextCharacters: 0
    };
    if (target) {
      try {
        const childWindow = frame.contentWindow;
        const childDocument = frame.contentDocument;
        const childOrigin = String(childWindow?.origin || "").trim();
        if (!childDocument) {
          descriptor.directAccess = "document-unavailable";
        } else if (!childOrigin || childOrigin !== parentOrigin) {
          descriptor.directAccess = "origin-mismatch";
        } else {
          descriptor.directAccess = "accessible";
          descriptor.childOriginMatchesParent = true;
          descriptor.documentReadyState = String(childDocument.readyState || "unknown").slice(0, 20);
          descriptor.documentElementPresent = !!childDocument.documentElement;
          descriptor.imageElements = queryAllOpenShadow("img", childDocument).length;
          descriptor.svgElements = queryAllOpenShadow("svg", childDocument).length;
          descriptor.canvasElements = queryAllOpenShadow("canvas", childDocument).length;
          descriptor.bodyTextCharacters = Math.min(10000000, String(childDocument.body?.innerText || childDocument.body?.textContent || "").length);
          documents.push({ index: index + 1, document: childDocument });
        }
      } catch (_) {
        descriptor.directAccess = "cross-origin-or-sandbox-blocked";
      }
    }
    descriptors.push(descriptor);
  });
  return { descriptors, documents };
}

function collectFrameDocumentScan(mutationScanCount = 1) {
  const origin = currentDocumentSecurityOrigin();
  const imageSchemes = { data: 0, blob: 0, https: 0, http: 0, other: 0, empty: 0 };
  const imageMimeHints = {};
  let imageLoaded = 0, imageBroken = 0;
  const images = queryAllOpenShadow("img");
  for (const img of images.slice(0, 500)) {
    const src = String(img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || "").trim();
    let scheme = "empty";
    if (/^data:/i.test(src)) scheme = "data";
    else if (/^blob:/i.test(src)) scheme = "blob";
    else if (/^https:/i.test(src)) scheme = "https";
    else if (/^http:/i.test(src)) scheme = "http";
    else if (src) scheme = "other";
    imageSchemes[scheme] = (imageSchemes[scheme] || 0) + 1;
    const mimeMatch = src.match(/^data:(image\/[a-z0-9.+-]+)/i);
    const mime = mimeMatch ? mimeMatch[1].toLowerCase() : "non-data-or-unknown";
    imageMimeHints[mime] = (imageMimeHints[mime] || 0) + 1;
    if (img.complete && img.naturalWidth > 0) imageLoaded++;
    else if (img.complete && src) imageBroken++;
  }
  const canvas = queryAllOpenShadow("canvas").slice(0, 30).map(node => ({
    width: Math.max(0, Number(node.width) || 0),
    height: Math.max(0, Number(node.height) || 0),
    cssWidthPresent: !!node.style?.width,
    cssHeightPresent: !!node.style?.height
  }));
  const nestedFrameInspection = inspectNestedMcpFrames();
  const nestedIframes = nestedFrameInspection.descriptors.length
    ? nestedFrameInspection.descriptors
    : queryAllOpenShadow("iframe").slice(0, 20).map((frame, index) => {
      const meta = frameUrlMetadata(frame.getAttribute("src") || "");
      return {
        index: index + 1,
        srcScheme: meta.scheme,
        srcOrigin: meta.origin,
        srcdocPresent: frame.hasAttribute("srcdoc"),
        sandboxTokens: String(frame.getAttribute("sandbox") || "").split(/\s+/).filter(Boolean).slice(0, 12)
      };
    });
  return {
    schema: "claude-exporter-frame-scan@1",
    isTopFrame: false,
    scannedAt: new Date().toISOString(),
    origin: String(origin).slice(0, 200),
    protocol: String(location.protocol || "").slice(0, 24),
    opaqueOrigin: origin === "null",
    bodyTextCharacters: Math.min(10000000, String(document.body?.innerText || document.body?.textContent || "").length),
    images: {
      total: images.length,
      scanned: Math.min(images.length, 500),
      loaded: imageLoaded,
      brokenOrIncomplete: imageBroken,
      sourceSchemes: imageSchemes,
      mimeHints: imageMimeHints
    },
    svgElements: queryAllOpenShadow("svg").length,
    canvas,
    nestedIframes,
    objectElements: queryAllOpenShadow("object").length,
    embedElements: queryAllOpenShadow("embed").length,
    artifactFrameDiagnostics: collectArtifactFrameDomDiagnostics(),
    parentFrame: boundedElementSummary(),
    mutationScanCount
  };
}


const CLAUDE_ARTIFACT_HTML_MAX_CHARS = 8 * 1024 * 1024;

function artifactFrameUuidFromHost(hostname = location.hostname) {
  const match = String(hostname || "").toLowerCase().match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.frame\.claudeusercontent\.com$/i);
  return match ? match[1].toLowerCase() : null;
}

function artifactHtmlElementCounts(root = document) {
  const count = selector => { try { return queryAllOpenShadow(selector, root).length; } catch (_) { return 0; } };
  return {
    html: count("html"), body: count("body"), main: count("main"), headings: count("h1,h2,h3,h4"),
    paragraphs: count("p"), tables: count("table"), tableRows: count("tr"), tableCells: count("th,td"),
    anchors: count("a"), buttons: count("button"), pre: count("pre"), code: count("code"),
    images: count("img"), svg: count("svg"), canvas: count("canvas"), scripts: count("script"),
    stylesheets: count("link[rel~='stylesheet']"), iframes: count("iframe")
  };
}

async function captureArtifactHtmlFromInsideFrame() {
  if (!isClaudeArtifactContentFrame()) return { ok: false, error: "not-an-artifact-frame" };
  const frameUuid = artifactFrameUuidFromHost();
  if (!frameUuid) return { ok: false, error: "artifact-frame-host-uuid-not-recognized" };
  let html = "";
  let captureMethod = "fetch-current-frame";
  let responseContentType = "";
  let responseStatus = null;
  try {
    // The HTML is fetched from inside its own authenticated artifact frame.
    // This preserves Claude's per-session frame token without copying it into an export URL.
    const response = await fetch(location.href, { method: "GET", credentials: "include", cache: "no-store" });
    responseStatus = Number(response.status) || null;
    responseContentType = String(response.headers?.get?.("content-type") || "").slice(0, 120);
    let responseOrigin = "";
    try { responseOrigin = new URL(response.url || location.href).origin; } catch (_) {}
    if (response.ok && responseOrigin === location.origin && /(?:text\/html|application\/xhtml\+xml)/i.test(responseContentType)) {
      html = await response.text();
    }
  } catch (_) {
    // Fall back to the already-rendered document below.
  }
  if (!html) {
    captureMethod = "dom-serialization-fallback";
    try { html = `<!doctype html>\n${document.documentElement?.outerHTML || ""}`; } catch (_) {}
  }
  if (!html || !/<html[\s>]/i.test(html) || html.length > CLAUDE_ARTIFACT_HTML_MAX_CHARS) {
    return { ok: false, error: !html ? "artifact-html-empty" : html.length > CLAUDE_ARTIFACT_HTML_MAX_CHARS ? "artifact-html-over-size-limit" : "artifact-html-document-not-recognized", frameUuid, responseStatus, responseContentType };
  }
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#39);/g, " ").trim() : "";
  return {
    ok: true, html, captureMethod, responseContentType, responseStatus,
    frameOrigin: location.origin, frameUuid, htmlCharacters: html.length,
    titleCharacters: titleText.length, bodyTextCharacters: String(document.body?.innerText || document.body?.textContent || "").length,
    elementCounts: artifactHtmlElementCounts(document)
  };
}

function startArtifactHtmlCaptureResponder() {
  if (CLAUDE_EXPORTER_IS_TOP_FRAME || !isClaudeArtifactContentFrame() || !globalThis.browser?.runtime?.onMessage) return;
  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML_IN_FRAME") return undefined;
    captureArtifactHtmlFromInsideFrame()
      .then(result => { try { sendResponse(result); } catch (_) {} })
      .catch(error => { try { sendResponse({ ok: false, error: String(error?.message || error?.name || "artifact-capture-failed").slice(0, 120) }); } catch (_) {} });
    return true;
  });
}

function isClaudeMcpContentFrame() {
  try {
    // about:blank child frames inherit the active Document origin even while
    // their URL scheme is still about:. Use Window.origin (the document's
    // security origin), not only Location.origin/hostname (URL metadata).
    const originUrl = new URL(currentDocumentSecurityOrigin());
    const host = String(originUrl.hostname || "").toLowerCase();
    return originUrl.protocol === "https:" && (host === "claudemcpcontent.com" || host.endsWith(".claudemcpcontent.com"));
  } catch (_) { return false; }
}

// Claude's HTML Artifact preview was observed inside a nested
// <uuid>.frame.claudeusercontent.com iframe. Keep this match narrow:
// do not grant access to every claudeusercontent.com subdomain.
function isClaudeArtifactContentFrame() {
  try {
    const host = String(location.hostname || "").toLowerCase();
    return host === "frame.claudeusercontent.com" || host.endsWith(".frame.claudeusercontent.com");
  } catch (_) { return false; }
}

function collectArtifactFrameDomDiagnostics() {
  if (!isClaudeArtifactContentFrame()) return null;
  const count = selector => {
    try { return queryAllOpenShadow(selector).length; } catch (_) { return 0; }
  };
  const tokenAllowlist = new Set(["html", "artifact", "preview", "download", "file", "copy", "open", "save", "link", "code", "document"]);
  const semanticTokenCounts = {};
  const elements = queryAllOpenShadow("[aria-label], [title], [role], [data-testid], [data-test-id], [class]").slice(0, 500);
  for (const element of elements) {
    let attributes = [];
    for (const name of ["aria-label", "title", "role", "data-testid", "data-test-id", "class"]) {
      const value = String(element.getAttribute?.(name) || "").toLowerCase();
      if (value) attributes.push(value);
    }
    const words = attributes.join(" ").match(/[a-z][a-z0-9_-]{0,30}/g) || [];
    for (const word of new Set(words)) {
      const normalized = word.replace(/[_-]+/g, "");
      if (!tokenAllowlist.has(normalized)) continue;
      semanticTokenCounts[normalized] = (semanticTokenCounts[normalized] || 0) + 1;
    }
  }
  const linkSchemes = { sameOrigin: 0, data: 0, blob: 0, httpsExternal: 0, httpExternal: 0, empty: 0, other: 0 };
  const links = queryAllOpenShadow("a[href]").slice(0, 300);
  for (const link of links) {
    const raw = String(link.getAttribute("href") || "").trim();
    if (!raw) { linkSchemes.empty++; continue; }
    if (/^data:/i.test(raw)) { linkSchemes.data++; continue; }
    if (/^blob:/i.test(raw)) { linkSchemes.blob++; continue; }
    try {
      const url = new URL(raw, location.href);
      if (url.origin === location.origin) linkSchemes.sameOrigin++;
      else if (url.protocol === "https:") linkSchemes.httpsExternal++;
      else if (url.protocol === "http:") linkSchemes.httpExternal++;
      else linkSchemes.other++;
    } catch (_) { linkSchemes.other++; }
  }
  return {
    schema: "claude-artifact-frame-dom@1",
    candidateFrame: true,
    contentType: String(document.contentType || "").slice(0, 80),
    documentElementPresent: !!document.documentElement,
    titleCharacters: String(document.title || "").length,
    bodyTextCharacters: Math.min(10000000, String(document.body?.innerText || document.body?.textContent || "").length),
    elementCounts: {
      html: count("html"), body: count("body"), main: count("main"), article: count("article"),
      headings: count("h1, h2, h3, h4"), paragraphs: count("p"), anchors: count("a"), buttons: count("button"),
      pre: count("pre"), code: count("code"), images: count("img"), svg: count("svg"), canvas: count("canvas"),
      scripts: count("script"), stylesheets: count("link[rel~='stylesheet']"), iframes: count("iframe"),
      objects: count("object"), embeds: count("embed")
    },
    downloadAttributeCount: count("[download]"),
    linkSchemeCounts: linkSchemes,
    semanticTokenCounts,
    note: "Metadata only. No HTML source, rendered text, attribute values, filenames, IDs or link URLs are recorded."
  };
}

function blobToDataUrl(blob) {
  return new Promise(resolve => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    } catch (_) { resolve(null); }
  });
}

async function frameImageSourceToDataUrl(img) {
  const raw = String(img?.currentSrc || img?.getAttribute?.("src") || img?.getAttribute?.("data-src") || "").trim();
  if (!raw) return { dataUrl: null, reason: "empty-source" };
  if (/^data:image\//i.test(raw)) {
    if (raw.length > 8_500_000) return { dataUrl: null, reason: "oversize-data-url-over-8_5mb" };
    if (/;base64,/i.test(raw)) return { dataUrl: raw, reason: null };
    try {
      const response = await fetch(raw);
      if (!response.ok) return { dataUrl: null, reason: `data-url-http-${response.status}` };
      const blob = await response.blob();
      if (blob.size > 3 * 1024 * 1024 || !String(blob.type || "").toLowerCase().startsWith("image/")) return { dataUrl: null, reason: "data-url-size-or-mime-rejected" };
      return { dataUrl: await blobToDataUrl(blob), reason: null };
    } catch (_) { return { dataUrl: null, reason: "data-url-normalization-failed" }; }
  }
  try {
    const url = new URL(raw, location.href);
    // Only fetch data/blob or same-origin resources. Do not broaden access to
    // arbitrary image hosts based on a widget-provided URL.
    if (url.protocol === "blob:") {
      const response = await fetch(url.href);
      if (!response.ok) return { dataUrl: null, reason: `blob-http-${response.status}` };
      const blob = await response.blob();
      if (blob.size > 3 * 1024 * 1024) return { dataUrl: null, reason: "oversize-blob" };
      if (!String(blob.type || "").toLowerCase().startsWith("image/")) return { dataUrl: null, reason: "blob-not-image" };
      return { dataUrl: await blobToDataUrl(blob), reason: null };
    }
    if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === location.origin) {
      const response = await fetch(url.href, { credentials: "include", cache: "no-store" });
      if (!response.ok) return { dataUrl: null, reason: `same-origin-http-${response.status}` };
      const blob = await response.blob();
      if (blob.size > 3 * 1024 * 1024) return { dataUrl: null, reason: "oversize-same-origin-image" };
      const type = String(blob.type || response.headers.get("content-type") || "").split(";")[0].toLowerCase();
      if (!type.startsWith("image/")) return { dataUrl: null, reason: "same-origin-resource-not-image" };
      return { dataUrl: await blobToDataUrl(blob), reason: null };
    }
    return { dataUrl: null, reason: "external-image-origin-not-authorized" };
  } catch (error) {
    return { dataUrl: null, reason: String(error?.name || "image-read-failed").slice(0, 60) };
  }
}

async function collectFrameImageAssets() {
  const items = [];
  const seen = new Set();
  const reasons = {};
  let totalCharacters = 0;
  const maxItems = 12;
  const maxTotalCharacters = 12_000_000;
  let inlineSvgCaptured = 0;
  let decorativeSvgSkipped = 0;
  const nestedInspection = inspectNestedMcpFrames();
  const roots = [{ index: 0, document }, ...nestedInspection.documents];
  const collect = selector => roots.flatMap(root => queryAllOpenShadow(selector, root.document).map(node => ({ node, nestedIndex: root.index })));
  const imageEntries = collect("img");
  const svgEntries = collect("svg");
  const canvasEntries = collect("canvas");
  let nestedFrameAssetsCaptured = 0;
  const push = (dataUrl, mimeType, width, height, label, nested = false) => {
    if (typeof dataUrl !== "string" || !/^data:image\//i.test(dataUrl)) return false;
    let normalized = String(dataUrl).replace(/^data:image\/jpg;/i, "data:image/jpeg;");
    if (/^data:image\/svg\+xml/i.test(normalized)) normalized = decodeImageDataUrlSvg(normalized) || "";
    if (!normalized || normalized.length > 8_500_000 || totalCharacters + normalized.length > maxTotalCharacters || items.length >= maxItems) {
      reasons.oversizeOrItemLimit = (reasons.oversizeOrItemLimit || 0) + 1;
      return false;
    }
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    totalCharacters += normalized.length;
    items.push({
      name: String(label || `Widget image ${items.length + 1}`).slice(0, 120),
      mimeType: String(mimeType || normalized.slice(5, normalized.indexOf(";") > 0 ? normalized.indexOf(";") : normalized.indexOf(","))).toLowerCase(),
      dataUrl: normalized,
      width: Math.max(0, Number(width) || 0) || null,
      height: Math.max(0, Number(height) || 0) || null
    });
    if (nested) nestedFrameAssetsCaptured++;
    return true;
  };

  for (const { node: img, nestedIndex } of imageEntries.slice(0, 60)) {
    if (!img.complete || !(img.naturalWidth > 0 && img.naturalHeight > 0)) {
      reasons.imageNotLoaded = (reasons.imageNotLoaded || 0) + 1;
      continue;
    }
    const result = await frameImageSourceToDataUrl(img);
    if (result.dataUrl) {
      const alt = nestedIndex ? "" : String(img.getAttribute?.("alt") || "").trim();
      push(result.dataUrl, "", img.naturalWidth, img.naturalHeight,
        nestedIndex ? `Nested widget image ${nestedIndex}-${items.length + 1}` : (alt || `Widget image ${items.length + 1}`),
        nestedIndex > 0);
    }
    else if (result.reason) reasons[result.reason] = (reasons[result.reason] || 0) + 1;
  }

  // Inline SVG controls and hidden symbol sprites are excluded. This same
  // visibility/size rule applies to the parent MCP document and accessible
  // same-origin sandboxed blank child documents.
  for (const { node: svg, nestedIndex } of svgEntries.slice(0, 60)) {
    if (items.length >= maxItems) break;
    try {
      const rect = svg.getBoundingClientRect?.();
      const width = Math.max(0, Number(rect?.width) || 0);
      const height = Math.max(0, Number(rect?.height) || 0);
      const style = typeof getComputedStyle === "function" ? getComputedStyle(svg) : null;
      const hidden = String(svg.getAttribute?.("aria-hidden") || "").toLowerCase() === "true"
        || String(svg.getAttribute?.("role") || "").toLowerCase() === "presentation"
        || style?.display === "none"
        || style?.visibility === "hidden"
        || Number(style?.opacity) === 0;
      const usefulSize = Math.max(width, height) >= 64 && width * height >= 4096;
      if (hidden || !usefulSize) {
        decorativeSvgSkipped++;
        reasons.svgHelperOrHiddenSkipped = (reasons.svgHelperOrHiddenSkipped || 0) + 1;
        continue;
      }
      const safe = svgWidgetToDataUrl(new XMLSerializer().serializeToString(svg));
      if (safe && push(safe.dataUrl, "image/svg+xml", safe.width || width, safe.height || height,
        nestedIndex ? `Nested widget SVG ${nestedIndex}-${inlineSvgCaptured + 1}` : `Widget SVG ${inlineSvgCaptured + 1}`,
        nestedIndex > 0)) inlineSvgCaptured++;
      else if (!safe) reasons.svgSanitizationFailed = (reasons.svgSanitizationFailed || 0) + 1;
    } catch (_) { reasons.svgSerializationFailed = (reasons.svgSerializationFailed || 0) + 1; }
  }

  for (const { node: canvas, nestedIndex } of canvasEntries.slice(0, 24)) {
    if (items.length >= maxItems) break;
    const width = Math.max(0, Number(canvas.width) || 0);
    const height = Math.max(0, Number(canvas.height) || 0);
    if (!width || !height || width * height > 16_000_000) { reasons.canvasSizeRejected = (reasons.canvasSizeRejected || 0) + 1; continue; }
    try {
      const dataUrl = canvas.toDataURL("image/png");
      push(dataUrl, "image/png", width, height, nestedIndex ? `Nested widget canvas ${nestedIndex}` : "Widget canvas", nestedIndex > 0);
    } catch (_) { reasons.canvasTaintedOrUnreadable = (reasons.canvasTaintedOrUnreadable || 0) + 1; }
  }

  return {
    items,
    summary: {
      imageElementsSeen: imageEntries.length,
      svgElementsSeen: svgEntries.length,
      inlineSvgCaptured,
      decorativeSvgSkipped,
      canvasElementsSeen: canvasEntries.length,
      nestedFrameCandidates: nestedInspection.descriptors.filter(item => item.directAccess !== "not-targeted").length,
      nestedFrameDocumentsAccessible: nestedInspection.documents.length,
      nestedFrameImagesSeen: nestedInspection.descriptors.reduce((sum, item) => sum + (Number(item.imageElements) || 0), 0),
      nestedFrameSvgElementsSeen: nestedInspection.descriptors.reduce((sum, item) => sum + (Number(item.svgElements) || 0), 0),
      nestedFrameCanvasElementsSeen: nestedInspection.descriptors.reduce((sum, item) => sum + (Number(item.canvasElements) || 0), 0),
      nestedFrameAssetsCaptured,
      assetsCaptured: items.length,
      totalDataUrlCharacters: totalCharacters,
      skippedReasons: reasons
    }
  };
}

const FRAME_ASSET_TRANSFER_STATE_KEY = "__claudeExporterFrameAssetTransferState_v014";
const FRAME_ASSET_CHUNK_CHARACTERS = 192_000;
const FRAME_ASSET_MAX_CHARS = 8_500_000;

function getFrameAssetTransferState() {
  if (!CLAUDE_EXPORTER_IS_TOP_FRAME) return null;
  let state = globalThis[FRAME_ASSET_TRANSFER_STATE_KEY];
  if (!state || !(state.pending instanceof Map) || !Array.isArray(state.completed)) {
    state = { pending: new Map(), completed: [], failures: [], counters: { begins: 0, chunks: 0, bytes: 0, completed: 0, failed: 0 } };
    try { Object.defineProperty(globalThis, FRAME_ASSET_TRANSFER_STATE_KEY, { value: state, configurable: true }); }
    catch (_) { globalThis[FRAME_ASSET_TRANSFER_STATE_KEY] = state; }
  }
  return state;
}

function receiveFrameAssetTransferMessage(message) {
  const state = getFrameAssetTransferState();
  if (!state || !message || typeof message !== "object") return undefined;
  const transferId = String(message.transferId || "").slice(0, 100);
  if (!/^[a-z0-9-]{8,100}$/i.test(transferId)) return { ok: false, error: "invalid-transfer-id" };
  const key = `${Number(message.frameId) || 0}:${transferId}`;
  if (message.type === "CLAUDE_EXPORTER_TOP_FRAME_ASSET_BEGIN") {
    const origin = String(message.origin || "");
    if (!/^https:\/\/[a-z0-9.-]+\.claudemcpcontent\.com$/i.test(origin)) return { ok: false, error: "origin-rejected" };
    const activeConversationKey = conversationIdFromPath();
    const conversationKey = String(message.conversationKey || "").slice(0, 256);
    if (!activeConversationKey || !conversationKey || conversationKey !== activeConversationKey) return { ok: false, error: "conversation-mismatch" };
    // Drop transfers/counters from a previous SPA conversation before accepting
    // assets for the current chat; this prevents cross-chat bleed and stale audit counts.
    if (state.currentConversationKey !== conversationKey) {
      state.completed = [];
      state.pending.clear();
      state.failures = [];
      state.counters = { begins: 0, chunks: 0, bytes: 0, completed: 0, failed: 0 };
      state.currentConversationKey = conversationKey;
    }
    const totalLength = Number(message.totalLength) || 0;
    const chunkCount = Number(message.chunkCount) || 0;
    if (totalLength < 1 || totalLength > FRAME_ASSET_MAX_CHARS || chunkCount < 1 || chunkCount > 64) return { ok: false, error: "transfer-size-rejected" };
    state.pending.set(key, {
      transferId, frameId: Number(message.frameId) || 0, origin, conversationKey,
      frameUrlFingerprint: String(message.frameUrlFingerprint || "").slice(0, 40),
      assetIndex: Math.max(0, Math.min(50, Number(message.assetIndex) || 0)),
      meta: {
        name: String(message.meta?.name || "Widget image").slice(0, 120),
        mimeType: String(message.meta?.mimeType || "image/png").toLowerCase().slice(0, 60),
        width: Math.max(0, Math.min(12000, Number(message.meta?.width) || 0)) || null,
        height: Math.max(0, Math.min(12000, Number(message.meta?.height) || 0)) || null
      },
      totalLength, chunkCount, chunks: new Array(chunkCount), received: 0, receivedChars: 0, startedAt: Date.now()
    });
    state.counters.begins++;
    return { ok: true, transferId };
  }
  const pending = state.pending.get(key);
  if (!pending) return { ok: false, error: "transfer-not-started" };
  if (message.type === "CLAUDE_EXPORTER_TOP_FRAME_ASSET_CHUNK") {
    const index = Number(message.chunkIndex);
    const chunk = typeof message.chunk === "string" ? message.chunk : "";
    if (!Number.isInteger(index) || index < 0 || index >= pending.chunkCount || !chunk || chunk.length > 200_000) return { ok: false, error: "invalid-chunk" };
    if (pending.chunks[index] === undefined) {
      pending.chunks[index] = chunk;
      pending.received++;
      pending.receivedChars += chunk.length;
      state.counters.chunks++;
      state.counters.bytes += chunk.length;
    }
    if (pending.receivedChars > pending.totalLength || pending.receivedChars > FRAME_ASSET_MAX_CHARS) {
      state.pending.delete(key); state.counters.failed++; state.failures.push({ frameId: pending.frameId, reason: "chunk-total-overflow" });
      return { ok: false, error: "chunk-total-overflow" };
    }
    return { ok: true, receivedChunks: pending.received };
  }
  if (message.type === "CLAUDE_EXPORTER_TOP_FRAME_ASSET_END") {
    state.pending.delete(key);
    if (pending.received !== pending.chunkCount || pending.receivedChars !== pending.totalLength) {
      state.counters.failed++;
      const reason = pending.received !== pending.chunkCount ? "missing-chunks" : "length-mismatch";
      state.failures.push({ frameId: pending.frameId, assetIndex: pending.assetIndex, reason });
      return { ok: false, error: reason, receivedChunks: pending.received, expectedChunks: pending.chunkCount, receivedChars: pending.receivedChars, expectedChars: pending.totalLength };
    }
    const dataUrl = pending.chunks.join("");
    if (!/^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml)(?:;[^,]*)?,/i.test(dataUrl)) {
      state.counters.failed++;
      state.failures.push({ frameId: pending.frameId, assetIndex: pending.assetIndex, reason: "invalid-image-data-url" });
      return { ok: false, error: "invalid-image-data-url" };
    }
    const previousIndex = state.completed.findIndex(entry => Number(entry.frameId) === pending.frameId
      && Number(entry.assetIndex) === pending.assetIndex
      && entry.origin === pending.origin);
    const previousChars = previousIndex >= 0 ? String(state.completed[previousIndex]?.item?.dataUrl || "").length : 0;
    const storedChars = state.completed.reduce((sum, entry) => sum + String(entry?.item?.dataUrl || "").length, 0);
    if (storedChars - previousChars + dataUrl.length > 24_000_000) {
      state.counters.failed++;
      state.failures.push({ frameId: pending.frameId, assetIndex: pending.assetIndex, reason: "conversation-image-memory-budget-exceeded" });
      return { ok: false, error: "conversation-image-memory-budget-exceeded" };
    }
    if (previousIndex >= 0) state.completed.splice(previousIndex, 1);
    state.completed.push({
      frameId: pending.frameId, origin: pending.origin,
      conversationKey: pending.conversationKey, frameUrlFingerprint: pending.frameUrlFingerprint,
      assetIndex: pending.assetIndex, item: { ...pending.meta, dataUrl }, completedAt: new Date().toISOString()
    });
    state.counters.completed++;
    return { ok: true, completed: true, totalChars: dataUrl.length };
  }
  return undefined;
}

async function sendFrameAssetsInChunks(items, scanCount) {
  const result = { candidates: items.length, deliveredImages: 0, failedImages: 0, chunksSent: 0, charactersSent: 0, failures: [] };
  const frameFingerprint = stableUrlFingerprint(location.href);
  for (let assetIndex = 0; assetIndex < items.length; assetIndex++) {
    const item = items[assetIndex];
    const dataUrl = String(item?.dataUrl || "");
    if (!/^data:image\//i.test(dataUrl) || dataUrl.length > FRAME_ASSET_MAX_CHARS) {
      result.failedImages++;
      result.failures.push({ assetIndex, reason: dataUrl.length > FRAME_ASSET_MAX_CHARS ? "asset-over-8_5mb" : "invalid-data-url" });
      continue;
    }
    const transferId = `${Date.now().toString(36)}-${scanCount.toString(36)}-${assetIndex.toString(36)}-${Math.random().toString(36).slice(2,8)}`;
    const chunks = [];
    for (let offset = 0; offset < dataUrl.length; offset += FRAME_ASSET_CHUNK_CHARACTERS) chunks.push(dataUrl.slice(offset, offset + FRAME_ASSET_CHUNK_CHARACTERS));
    const meta = { name: String(item.name || `Widget image ${assetIndex + 1}`).slice(0,120), mimeType: String(item.mimeType || "image/png"), width: item.width || null, height: item.height || null };
    try {
      const begin = await browser.runtime.sendMessage({
        type: "CLAUDE_EXPORTER_FRAME_ASSET_BEGIN", transferId, assetIndex,
        totalLength: dataUrl.length, chunkCount: chunks.length, meta, frameUrlFingerprint: frameFingerprint
      });
      if (!begin?.ok) throw new Error(begin?.error || "begin-not-acknowledged");
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
        const ack = await browser.runtime.sendMessage({ type: "CLAUDE_EXPORTER_FRAME_ASSET_CHUNK", transferId, chunkIndex, chunk: chunks[chunkIndex] });
        if (!ack?.ok) throw new Error(ack?.error || `chunk-${chunkIndex}-not-acknowledged`);
        result.chunksSent++;
        result.charactersSent += chunks[chunkIndex].length;
      }
      const finish = await browser.runtime.sendMessage({ type: "CLAUDE_EXPORTER_FRAME_ASSET_END", transferId });
      if (!finish?.ok || !finish.completed) throw new Error(finish?.error || "end-not-acknowledged");
      result.deliveredImages++;
    } catch (error) {
      result.failedImages++;
      result.failures.push({ assetIndex, reason: String(error?.message || error?.name || "transfer-failed").slice(0,100) });
    }
  }
  result.complete = result.failedImages === 0 && result.deliveredImages === result.candidates;
  return result;
}

function startChildFrameDiagnosticReporter() {
  if (CLAUDE_EXPORTER_IS_TOP_FRAME || !globalThis.browser?.runtime?.sendMessage) return;
  let lastSignature = "";
  let lastAssetSignature = "";
  let timer = null;
  let scanCount = 0;
  let stopped = false;
  let sending = false;
  const isMcpFrame = isClaudeMcpContentFrame();
  const send = async () => {
    if (stopped || sending) return;
    sending = true;
    scanCount++;
    const scan = collectFrameDocumentScan(scanCount);
    try {
      if (isMcpFrame) {
        const captured = await collectFrameImageAssets();
        const assetSignature = JSON.stringify(captured.items.map(item => [item.mimeType, item.width, item.height, item.dataUrl.length, item.dataUrl.slice(0, 96)]));
        if (assetSignature !== lastAssetSignature || scanCount === 1) {
          const transfer = await sendFrameAssetsInChunks(captured.items, scanCount);
          scan.assetCaptureSummary = captured.summary;
          scan.assetTransfer = transfer;
          // Retry the same assets on the next scan if any chunk was not acknowledged.
          if (transfer.complete) lastAssetSignature = assetSignature;
        } else {
          scan.assetCaptureSummary = captured.summary;
          scan.assetTransfer = { candidates: captured.items.length, deliveredImages: captured.items.length, failedImages: 0, chunksSent: 0, charactersSent: 0, failures: [], complete: true, reusedPriorTransfer: true };
        }
      }
      const signature = JSON.stringify({ images: scan.images, svg: scan.svgElements, canvas: scan.canvas, nested: scan.nestedIframes, objects: scan.objectElements, embeds: scan.embedElements, bodyChars: scan.bodyTextCharacters, artifactFrameDiagnostics: scan.artifactFrameDiagnostics, assetTransfer: scan.assetTransfer || null });
      if (signature !== lastSignature || scanCount === 1) {
        lastSignature = signature;
        try { await browser.runtime.sendMessage({ type: "CLAUDE_EXPORTER_FRAME_SCAN_REPORT", scan }); } catch (_) {}
      }
    } catch (error) {
      try {
        scan.assetTransfer = { candidates: 0, deliveredImages: 0, failedImages: 1, chunksSent: 0, charactersSent: 0, failures: [{ reason: String(error?.message || error?.name || "frame-scan-failed").slice(0,100) }], complete: false };
        await browser.runtime.sendMessage({ type: "CLAUDE_EXPORTER_FRAME_SCAN_REPORT", scan });
      } catch (_) {}
    } finally { sending = false; }
  };
  const schedule = () => {
    if (timer || stopped || scanCount >= 30) return;
    timer = setTimeout(() => { timer = null; send(); }, 500);
  };
  send();
  let observer = null;
  try {
    observer = new MutationObserver(schedule);
    if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset", "data-src", "width", "height"] });
  } catch (_) {}
  document.addEventListener("load", schedule, true);
  const retry = setInterval(() => { if (!stopped) schedule(); }, 1500);
  setTimeout(() => {
    stopped = true;
    try { observer?.disconnect(); } catch (_) {}
    document.removeEventListener("load", schedule, true);
    if (timer) clearTimeout(timer);
    clearInterval(retry);
  }, 25000);
}

function normalizeFrameMatchText(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase().replace(/https?:\/\/[^\s<>"']+/g, " URL ").replace(/\s+/g, " ").trim();
}

function messageVisibleTextForFrameMatch(message) {
  const out = [];
  if (typeof message?.text === "string") out.push(message.text);
  for (const block of Array.isArray(message?.content) ? message.content : []) {
    if (block?.type === "text" && typeof block.text === "string") out.push(block.text);
    if (block?.type === "tool_use" && typeof block.message === "string") out.push(block.message);
  }
  return normalizeFrameMatchText(out.join("\n"));
}

function findFrameMessageAssociation(frame, apiMessages) {
  const ancestors = [];
  let node = frame?.parentElement || null;
  for (let depth = 1; node && depth <= 12; depth++, node = composedParent(node)) {
    const text = normalizeFrameMatchText(node.innerText || node.textContent || "");
    if (text.length >= 24 && text.length <= 100000) ancestors.push({ node, text, depth });
  }
  for (const ancestor of ancestors) {
    const matched = [];
    (apiMessages || []).forEach((message, index) => {
      const content = messageVisibleTextForFrameMatch(message);
      if (content.length < 30) return;
      const anchors = [content.slice(0, 72), content.slice(-72)];
      const middle = Math.max(0, Math.floor(content.length / 2) - 36);
      anchors.push(content.slice(middle, middle + 72));
      if (anchors.some(anchor => anchor.length >= 36 && ancestor.text.includes(anchor))) {
        matched.push({ messageNumber: index + 1, role: message.sender === "human" || message.role === "user" ? "user" : "assistant" });
      }
    });
    if (matched.length === 1) {
      const testId = ancestor.node.getAttribute?.("data-testid") || "";
      const role = ancestor.node.getAttribute?.("role") || "";
      return {
        messageNumber: matched[0].messageNumber,
        messageRole: matched[0].role,
        matchMethod: "unique-visible-text-anchor",
        ancestorDepth: ancestor.depth,
        ancestorTag: String(ancestor.node.tagName || "").toLowerCase(),
        ancestorTestId: String(testId).slice(0, 80),
        ancestorRole: String(role).slice(0, 40),
        ancestorTextCharacters: ancestor.text.length
      };
    }
  }
  let fallback = frame?.parentElement || null;
  for (let depth = 1; fallback && depth <= 12; depth++, fallback = composedParent(fallback)) {
    const testId = fallback.getAttribute?.("data-testid") || "";
    const role = fallback.getAttribute?.("role") || "";
    if (/message|response|turn/i.test(testId) || role === "article" || String(fallback.tagName).toLowerCase() === "article") {
      // If text anchors are unavailable (common for tool-only visual widgets),
      // use the ordinal of the containing assistant message in the rendered DOM.
      // Map that ordinal to assistant messages in the API's active branch.
      if (/assistant-message/i.test(testId)) {
        const allAssistantContainers = queryAllOpenShadow('[data-testid="assistant-message"]');
        const assistantContainers = allAssistantContainers.filter(node =>
          !allAssistantContainers.some(other => other !== node && other.contains?.(node))
        );
        const containerIndex = assistantContainers.findIndex(node => node === fallback || node.contains?.(frame));
        const apiAssistantIndexes = [];
        (apiMessages || []).forEach((message, index) => {
          if (message?.sender === "assistant" || message?.role === "assistant") apiAssistantIndexes.push(index);
        });
        if (assistantContainers.length !== apiAssistantIndexes.length) {
          return {
            messageNumber: null,
            messageRole: null,
            matchMethod: "assistant-dom-count-mismatch",
            assistantDomCount: assistantContainers.length,
            apiAssistantCount: apiAssistantIndexes.length,
            ancestorDepth: depth,
            ancestorTag: String(fallback.tagName || "").toLowerCase(),
            ancestorTestId: String(testId).slice(0, 80),
            ancestorRole: String(role).slice(0, 40),
            ancestorTextCharacters: String(fallback.innerText || fallback.textContent || "").length
          };
        }
        if (containerIndex >= 0 && containerIndex < apiAssistantIndexes.length) {
          const apiIndex = apiAssistantIndexes[containerIndex];
          const apiMessage = apiMessages[apiIndex];
          return {
            messageNumber: apiIndex + 1,
            messageRole: "assistant",
            matchMethod: "assistant-dom-order",
            assistantOrdinal: containerIndex + 1,
            ancestorDepth: depth,
            ancestorTag: String(fallback.tagName || "").toLowerCase(),
            ancestorTestId: String(testId).slice(0, 80),
            ancestorRole: String(role).slice(0, 40),
            ancestorTextCharacters: String(fallback.innerText || fallback.textContent || "").length,
            apiMessageHasUuid: !!apiMessage?.uuid
          };
        }
      }
      return {
        messageNumber: null,
        messageRole: null,
        matchMethod: "container-hint-only",
        ancestorDepth: depth,
        ancestorTag: String(fallback.tagName || "").toLowerCase(),
        ancestorTestId: String(testId).slice(0, 80),
        ancestorRole: String(role).slice(0, 40),
        ancestorTextCharacters: String(fallback.innerText || fallback.textContent || "").length
      };
    }
  }
  return { messageNumber: null, messageRole: null, matchMethod: "no-message-container-match" };
}

function safeArtifactMime(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(raw)) return raw.slice(0, 80);
  if (/^(claude_docs|code|artifact|document|unknown)$/.test(raw)) return raw;
  return raw ? 'other' : null;
}

function artifactIdKind(value) {
  const id = String(value || '');
  if (id.startsWith('claude_artifact_version_')) return 'claude_artifact_version';
  if (id.startsWith('claude_artifact_')) return 'claude_artifact';
  if (id.startsWith('cart_')) return 'cart_code_artifact';
  if (id.startsWith('claude_gen_file_')) return 'claude_gen_file';
  if (id.startsWith('claude_file_')) return 'claude_file';
  return id ? 'other_id' : null;
}

function artifactFileMetaSummary(row) {
  const filename = String(row?.filename || row?.file_name || row?.name || '');
  const extension = filename.match(/\.([a-z0-9]{1,10})$/i)?.[1]?.toLowerCase() || null;
  return {
    idKind: artifactIdKind(row?.id || row?.version_id || row?.file_uuid || row?.file_id),
    versionIdPresent: !!row?.version_id,
    mimeType: safeArtifactMime(row?.artifact_type || row?.mime_type || row?.file_type),
    extension,
    titlePresent: !!(row?.title || row?.filename || row?.file_name || row?.name),
    sizeBytesPresent: Number(row?.size_bytes || row?.file_size || row?.size) > 0
  };
}

function collectArtifactApiDiagnostics(apiMessages) {
  const perMessage = [];
  const totals = {
    messagesScanned: 0,
    messagesWithArtifactsArray: 0,
    artifactsArrayItems: 0,
    messagesWithGeneratedFiles: 0,
    generatedFilesItems: 0,
    messagesWithTopLevelFiles: 0,
    topLevelFilesItems: 0,
    messagesWithFilesV2: 0,
    filesV2Items: 0,
    legacyArtifactToolUses: 0,
    legacyArtifactToolUseWithContent: 0,
    legacyArtifactHtmlContentCandidates: 0,
    otherArtifactLikeTopLevelKeys: 0,
    contentBlockTypes: {}
  };
  const safeKey = key => /^[a-z][a-z0-9_]{0,48}$/i.test(String(key || '')) ? String(key) : 'other';
  for (const message of apiMessages || []) {
    if (!message || typeof message !== 'object') continue;
    totals.messagesScanned++;
    const role = String(message.sender || message.role || 'unknown').toLowerCase();
    const summary = {
      messageNumber: totals.messagesScanned,
      role: role === 'assistant' || role === 'user' || role === 'human' ? role : 'other',
      messageUuidPresent: typeof message.uuid === 'string' || typeof message.id === 'string',
      artifactsArrayCount: Array.isArray(message.artifacts) ? message.artifacts.length : null,
      generatedFilesCount: Array.isArray(message.generated_files) ? message.generated_files.length : null,
      filesCount: Array.isArray(message.files) ? message.files.length : null,
      filesV2Count: Array.isArray(message.files_v2) ? message.files_v2.length : null,
      artifactLikeTopLevelKeys: Object.keys(message).filter(key => /artifact|generated_file/i.test(key)).map(safeKey).slice(0, 12),
      artifacts: [],
      generatedFiles: [],
      files: [],
      filesV2: [],
      legacyArtifactToolUses: [],
      contentBlockTypes: {}
    };
    if (Array.isArray(message.artifacts)) {
      totals.messagesWithArtifactsArray++;
      totals.artifactsArrayItems += message.artifacts.length;
      summary.artifacts = message.artifacts.slice(0, 12).map(artifactFileMetaSummary);
    }
    if (Array.isArray(message.generated_files)) {
      totals.messagesWithGeneratedFiles++;
      totals.generatedFilesItems += message.generated_files.length;
      summary.generatedFiles = message.generated_files.slice(0, 12).map(artifactFileMetaSummary);
    }
    if (Array.isArray(message.files)) {
      totals.messagesWithTopLevelFiles++;
      totals.topLevelFilesItems += message.files.length;
      summary.files = message.files.slice(0, 12).map(artifactFileMetaSummary);
    }
    if (Array.isArray(message.files_v2)) {
      totals.messagesWithFilesV2++;
      totals.filesV2Items += message.files_v2.length;
      summary.filesV2 = message.files_v2.slice(0, 12).map(artifactFileMetaSummary);
    }
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      const type = safeKey(block?.type || 'unknown');
      summary.contentBlockTypes[type] = (summary.contentBlockTypes[type] || 0) + 1;
      totals.contentBlockTypes[type] = (totals.contentBlockTypes[type] || 0) + 1;
      if (block?.type !== 'tool_use' || String(block.name || '').toLowerCase() !== 'artifacts') continue;
      totals.legacyArtifactToolUses++;
      const input = block.input && typeof block.input === 'object' ? block.input : {};
      const artifactContent = typeof input.content === 'string' ? input.content : '';
      const command = ['create', 'update', 'delete', 'rename', 'other'].includes(String(input.command || '').toLowerCase()) ? String(input.command || '').toLowerCase() : (input.command ? 'other' : null);
      const htmlLike = /<!doctype\s+html|<html\b|<body\b/i.test(artifactContent);
      const row = {
        command,
        idPresent: !!input.id,
        titlePresent: !!input.title,
        languagePresent: !!input.language,
        artifactType: safeArtifactMime(input.type || input.artifact_type || input.mime_type),
        contentCharacters: [...artifactContent].length,
        contentLooksHtml: htmlLike,
        contentHasAnchorTags: /<a\b/i.test(artifactContent),
        contentHasHrefAttributes: /\bhref\s*=/i.test(artifactContent)
      };
      summary.legacyArtifactToolUses.push(row);
      if (artifactContent) totals.legacyArtifactToolUseWithContent++;
      if (htmlLike) totals.legacyArtifactHtmlContentCandidates++;
    }
    totals.otherArtifactLikeTopLevelKeys += summary.artifactLikeTopLevelKeys.length;
    perMessage.push(summary);
  }
  const artifactToolDiagnostics = discoverClaudeArtifactToolLinks(apiMessages).diagnostics;
  return {
    schema: 'claude-artifact-api-diagnostics@2',
    totals,
    messages: perMessage.slice(0, 80),
    artifactToolDiagnostics,
    note: 'Privacy-safe metadata only. No message text, artifact content, IDs, file paths, filenames, conversation IDs or full URLs are stored.'
  };
}

function artifactDomRouteClass(rawHref) {
  const raw = String(rawHref || '').trim();
  if (!raw) return 'empty';
  if (raw.startsWith('blob:')) return 'blob';
  if (raw.startsWith('data:')) return 'data';
  try {
    const url = new URL(raw, location.href);
    if (!['http:', 'https:'].includes(url.protocol)) return 'other_scheme';
    const path = url.pathname.toLowerCase();
    const route = /\/artifact(?:s)?(?:\/|$)/.test(path) ? 'artifact_route'
      : /\/chat\//.test(path) ? 'chat_route'
      : /download|\/file(?:s)?\//.test(path) ? 'file_route'
      : 'other_route';
    return `${url.origin === location.origin ? 'same_origin' : 'external_origin'}_${route}`;
  } catch (_) { return 'unparseable'; }
}

function safeUiTokens(value) {
  const allow = new Set(['artifact','artifacts','html','preview','download','file','files','attachment','generated','open','view','share','publish','export','code','canvas','document','panel','sidebar','copy','save','link','iframe','action','only','you','card','button','navigation','target']);
  return [...new Set(String(value || '').toLowerCase().match(/[a-z0-9_-]+/g) || [])]
    .filter(token => allow.has(token)).slice(0, 10);
}

function collectArtifactDomDiagnostics() {
  const candidates = [];
  const tokenCounts = {};
  const selector = 'a[href],button,iframe,[role],[aria-label],[title],[data-testid],[data-test-id]';
  const elements = queryAllOpenShadow(selector);
  let anchors = 0, iframes = 0, downloadAttributes = 0;
  let sidebarArtifactLikeAnchorCount = 0, sidebarRejectedRouteCount = 0;
  const sidebarRejectedRouteShapes = {};
  const pushTokens = tokens => tokens.forEach(token => { tokenCounts[token] = (tokenCounts[token] || 0) + 1; });
  for (const el of elements) {
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'a') anchors++;
    if (tag === 'iframe') iframes++;
    if (el.hasAttribute?.('download')) downloadAttributes++;
    const attrs = ['aria-label','title','data-testid','data-test-id','data-action','data-command','data-slot','name','type'];
    const tokenMap = {};
    for (const attr of attrs) {
      const tokens = safeUiTokens(el.getAttribute?.(attr));
      if (tokens.length) tokenMap[attr] = tokens;
      pushTokens(tokens);
    }
    const allTokens = [...new Set(Object.values(tokenMap).flat())];
    const href = tag === 'a' ? (el.getAttribute('href') || '') : '';
    if (tag === 'a' && /same_origin_artifact_route/.test(artifactDomRouteClass(href)) && artifactAnchorDomContext(el).isSidebar) {
      sidebarArtifactLikeAnchorCount++;
      if (!claudeArtifactRouteDetails(href)) {
        sidebarRejectedRouteCount++;
        const shape = artifactRouteShape(href);
        sidebarRejectedRouteShapes[shape] = (sidebarRejectedRouteShapes[shape] || 0) + 1;
      }
    }
    const isRelevant = allTokens.length > 0 || tag === 'iframe' || (tag === 'a' && /artifact|html|preview|download|file/i.test(href));
    if (!isRelevant || candidates.length >= 60) continue;
    const ancestors = [];
    let parent = composedParent(el);
    for (let depth = 0; parent && depth < 4; depth++, parent = composedParent(parent)) {
      ancestors.push({
        tag: String(parent.tagName || 'shadow-root').toLowerCase(),
        role: ['button','link','tab','menuitem','dialog','group','region','document','main'].includes(String(parent.getAttribute?.('role') || '').toLowerCase()) ? String(parent.getAttribute('role')).toLowerCase() : null,
        tokens: [...new Set(['aria-label','title','data-testid','data-test-id'].flatMap(attr => safeUiTokens(parent.getAttribute?.(attr))))].slice(0, 8)
      });
    }
    candidates.push({
      tag,
      role: ['button','link','tab','menuitem','dialog','group','region','document','main'].includes(String(el.getAttribute?.('role') || '').toLowerCase()) ? String(el.getAttribute('role')).toLowerCase() : null,
      tokens: tokenMap,
      hrefClass: href ? artifactDomRouteClass(href) : null,
      sourceContext: tag === 'a' ? artifactAnchorDomContext(el).source : null,
      artifactRouteFamily: tag === 'a' ? claudeArtifactRouteDetails(href)?.routeFamily || null : null,
      artifactRouteShape: tag === 'a' && /artifact_route/.test(artifactDomRouteClass(href)) ? artifactRouteShape(href) : null,
      downloadAttribute: !!el.hasAttribute?.('download'),
      iframeSrc: tag === 'iframe' ? frameUrlMetadata(el.getAttribute('src') || '') : null,
      ancestors
    });
  }
  const cardActionDiscovery = discoverClaudeArtifactDomLinks();
  return {
    schema: 'claude-artifact-dom-diagnostics@1',
    scannedElements: elements.length,
    anchors,
    iframes,
    downloadAttributes,
    sidebarArtifactLikeAnchorCount,
    sidebarRejectedRouteCount,
    sidebarRejectedRouteShapes,
    semanticTokenCounts: tokenCounts,
    candidates,
    cardActionDiagnostics: {
      controlsFound: cardActionDiscovery.actionControlCount,
      controlsWithDirectRoute: cardActionDiscovery.actionDirectRouteCount,
      controlsWithAssociatedPanel: cardActionDiscovery.actionPanelCount,
      routesRecovered: cardActionDiscovery.actionRouteCount,
      unresolvedControls: cardActionDiscovery.unresolvedActionCount,
      ambiguousControls: cardActionDiscovery.ambiguousActionCount,
      actions: cardActionDiscovery.actionSummaries
    },
    note: 'Captures only element roles, allowlisted semantic tokens, route classes and ancestor tags; no visible text, filenames, IDs, data values or full URLs are stored.'
  };
}

function visualWidgetMessageIndexes(apiMessages) {
  const indexes = [];
  (apiMessages || []).forEach((message, index) => {
    const isAssistant = message?.sender === 'assistant' || message?.role === 'assistant';
    if (!isAssistant) return;
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (blocks.some(block => block?.type === 'tool_use' && /show_widget/i.test(String(block.name || '')))) indexes.push(index);
  });
  return indexes;
}

function isClaudeMcpOriginValue(value) {
  try {
    const url = new URL(String(value || ""));
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "claudemcpcontent.com" || host.endsWith(".claudemcpcontent.com"));
  } catch (_) { return false; }
}

// If Claude has virtualized/unmounted the assistant DOM row, the MCP child
// report can still be associated safely only when there is exactly one API
// show_widget message and exactly one trusted MCP frame with captured assets.
// The frame ID and origin are supplied by the browser/content-script relay;
// ambiguous multi-widget or multi-frame cases fail closed.
function inferUniqueWidgetMcpFrameAssociation(apiMessages, childReports, completedTransfers, alreadyAssociatedFrameIds = new Set()) {
  const widgetIndexes = visualWidgetMessageIndexes(apiMessages);
  const reports = (Array.isArray(childReports) ? childReports : []).filter(scan =>
    isClaudeMcpOriginValue(scan?.origin) && scan?.opaqueOrigin !== true
      && Number.isInteger(scan?.frameId) && scan.frameId > 0
  );
  const reportByFrameId = new Map();
  for (const report of reports) {
    const key = Number(report.frameId);
    if (!reportByFrameId.has(key)) reportByFrameId.set(key, report);
    else reportByFrameId.set(key, null); // duplicate/ambiguous reports for the same frame
  }
  const transferGroups = new Map();
  for (const entry of Array.isArray(completedTransfers) ? completedTransfers : []) {
    const frameId = Number(entry?.frameId);
    if (!Number.isInteger(frameId) || frameId <= 0
      || !isClaudeMcpOriginValue(entry?.origin) || !entry?.item || typeof entry.item.dataUrl !== "string"
      || !/^data:image\//i.test(entry.item.dataUrl) || alreadyAssociatedFrameIds.has(frameId)) continue;
    const group = transferGroups.get(frameId) || { origin: entry.origin, items: [] };
    if (group.origin !== entry.origin) continue;
    group.items.push(entry.item);
    transferGroups.set(frameId, group);
  }
  const candidates = [...transferGroups.entries()].filter(([frameId, group]) => {
    const report = reportByFrameId.get(frameId);
    return group.items.length > 0 && report && report.origin === group.origin;
  });
  const result = {
    attempted: widgetIndexes.length > 0,
    targetWidgetMessages: widgetIndexes.length,
    mcpReportsWithAssets: candidates.length,
    applied: false,
    messageNumber: null,
    method: null,
    reason: null
  };
  if (widgetIndexes.length !== 1) {
    result.reason = widgetIndexes.length ? "widget-message-count-ambiguous" : "no-widget-message";
    return { result, group: null };
  }
  if (candidates.length !== 1) {
    result.reason = candidates.length ? "mcp-frame-count-ambiguous" : "no-unique-mcp-frame-with-assets";
    return { result, group: null };
  }
  const [frameId, group] = candidates[0];
  const report = reportByFrameId.get(frameId);
  result.applied = true;
  result.messageNumber = widgetIndexes[0] + 1;
  result.method = "unique-widget-message-single-mcp-frame";
  result.reason = null;
  return {
    result,
    group: {
      messageNumber: widgetIndexes[0] + 1,
      messageRole: "assistant",
      frameIndex: null,
      frameId,
      origin: group.origin,
      associationMethod: result.method,
      reportScannedAt: report.scannedAt || null,
      items: group.items
    }
  };
}

function visualWidgetAssistantRow(apiMessages, messageIndex) {
  const message = apiMessages?.[messageIndex];
  if (!message) return null;
  const rows = queryAllOpenShadow('[data-testid="assistant-message"]');
  const uniqueRows = rows.filter(node => !rows.some(other => other !== node && other.contains?.(node)));
  const content = messageVisibleTextForFrameMatch(message);
  const anchors = [];
  if (content.length >= 30) {
    anchors.push(content.slice(0, 72), content.slice(-72));
    const middle = Math.max(0, Math.floor(content.length / 2) - 36);
    anchors.push(content.slice(middle, middle + 72));
  }
  if (anchors.length) {
    const matches = uniqueRows.filter(node => {
      const text = normalizeFrameMatchText(node.innerText || node.textContent || '');
      return anchors.some(anchor => anchor.length >= 36 && text.includes(anchor));
    });
    if (matches.length === 1) return { node: matches[0], method: 'unique-visible-text-anchor' };
  }
  const assistantApiIndexes = [];
  (apiMessages || []).forEach((item, index) => {
    if (item?.sender === 'assistant' || item?.role === 'assistant') assistantApiIndexes.push(index);
  });
  if (uniqueRows.length === assistantApiIndexes.length) {
    const ordinal = assistantApiIndexes.indexOf(messageIndex);
    if (ordinal >= 0 && uniqueRows[ordinal]) return { node: uniqueRows[ordinal], method: 'assistant-dom-order' };
  }
  return null;
}

function captureScrollPositions(targets) {
  const positions = new Map();
  for (const target of targets || []) {
    let node = target;
    for (let depth = 0; node && depth < 24; depth++, node = composedParent(node)) {
      if (node === document || node === document.documentElement || node === document.body) continue;
      const scrollable = Number(node.scrollHeight) > Number(node.clientHeight) + 2
        || Number(node.scrollWidth) > Number(node.clientWidth) + 2;
      if (scrollable && !positions.has(node)) positions.set(node, { top: Number(node.scrollTop) || 0, left: Number(node.scrollLeft) || 0 });
    }
  }
  const windowPosition = { x: Number(window.scrollX ?? window.pageXOffset) || 0, y: Number(window.scrollY ?? window.pageYOffset) || 0 };
  return () => {
    // Restore outer scrollers first, then nested scrollers.
    for (const [node, position] of [...positions.entries()].reverse()) {
      try { node.scrollTop = position.top; node.scrollLeft = position.left; } catch (_) {}
    }
    try { window.scrollTo?.(windowPosition.x, windowPosition.y); } catch (_) {}
  };
}

function visualWidgetScrollRootCandidates() {
  const docRoot = document.scrollingElement || document.documentElement || document.body || null;
  const nodes = [docRoot, ...queryAllOpenShadow('*')].filter(Boolean);
  const unique = [...new Set(nodes)];
  const viewportWidth = Math.max(1, Number(window.innerWidth) || Number(document.documentElement?.clientWidth) || 1200);
  const viewportHeight = Math.max(1, Number(window.innerHeight) || Number(document.documentElement?.clientHeight) || 800);
  const candidates = [];

  for (const node of unique) {
    let scrollHeight = 0;
    let clientHeight = 0;
    let scrollWidth = 0;
    let clientWidth = 0;
    try {
      scrollHeight = Number(node.scrollHeight) || 0;
      clientHeight = Number(node.clientHeight) || 0;
      scrollWidth = Number(node.scrollWidth) || 0;
      clientWidth = Number(node.clientWidth) || 0;
    } catch (_) { continue; }
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    if (maxScroll < 180 || clientHeight < 140) continue;

    let rect = null;
    try { rect = node.getBoundingClientRect?.() || null; } catch (_) {}
    const rectWidth = Number(rect?.width) || clientWidth || viewportWidth;
    const rectHeight = Number(rect?.height) || clientHeight || viewportHeight;
    const widthRatio = rectWidth / viewportWidth;
    const heightRatio = rectHeight / viewportHeight;
    if (widthRatio < 0.48 || heightRatio < 0.34) continue;
    if (rect && (Number(rect.right) < 0 || Number(rect.left) > viewportWidth
      || Number(rect.bottom) < 0 || Number(rect.top) > viewportHeight)) continue;

    let overflowY = '';
    try {
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(node) : node.style;
      overflowY = String(style?.overflowY || style?.overflow || '').toLowerCase();
    } catch (_) {}
    const declaredScrollable = /auto|scroll|overlay/.test(overflowY);
    const isDocumentRoot = node === docRoot;
    const areaRatio = Math.min(1.5, widthRatio) * Math.min(1.5, heightRatio);
    const rangeRatio = maxScroll / Math.max(1, clientHeight);
    const centerX = rect ? (Number(rect.left) + rectWidth / 2) / viewportWidth : 0.5;
    const centrality = Math.max(0, 1 - Math.abs(centerX - 0.5) * 1.5);
    const score = areaRatio * (1 + Math.min(5, Math.log1p(rangeRatio))) * (declaredScrollable ? 1.2 : 1) * centrality;
    candidates.push({
      node,
      maxScroll,
      clientHeight,
      score: score + (isDocumentRoot ? 0.02 : 0),
      isWindowScroller: isDocumentRoot,
      rootType: isDocumentRoot ? 'document' : 'element'
    });
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 3);
}

function visualWidgetScrollRootPosition(candidate) {
  if (!candidate) return 0;
  if (candidate.isWindowScroller) return Math.max(0, Number(window.scrollY ?? window.pageYOffset) || Number(candidate.node?.scrollTop) || 0);
  return Math.max(0, Number(candidate.node?.scrollTop) || 0);
}

function setVisualWidgetScrollRootPosition(candidate, position) {
  if (!candidate) return false;
  const bounded = Math.max(0, Math.min(candidate.maxScroll, Number(position) || 0));
  try {
    if (candidate.isWindowScroller) window.scrollTo?.(Number(window.scrollX) || 0, bounded);
    else candidate.node.scrollTop = bounded;
    return true;
  } catch (_) { return false; }
}

function visualWidgetScanPositions(candidate, maxSteps = 64) {
  const maxScroll = Math.max(0, Number(candidate?.maxScroll) || 0);
  const current = Math.max(0, Math.min(maxScroll, visualWidgetScrollRootPosition(candidate)));
  const stride = Math.max(140, Math.floor(Math.max(160, Number(candidate?.clientHeight) || 700) * 0.58));
  const positions = [current];
  const nearTop = current <= stride * 1.1;
  const nearBottom = maxScroll - current <= stride * 1.1;
  for (let step = 1; positions.length < maxSteps; step++) {
    let additions;
    if (nearBottom) additions = [current - step * stride];
    else if (nearTop) additions = [current + step * stride];
    else additions = [current - step * stride, current + step * stride];
    let added = false;
    for (const value of additions) {
      if (value < 0 || value > maxScroll) continue;
      if (!positions.some(existing => Math.abs(existing - value) < 2)) {
        positions.push(value);
        added = true;
        if (positions.length >= maxSteps) break;
      }
    }
    if (!added && ((nearBottom && current - step * stride < 0) || (nearTop && current + step * stride > maxScroll)
      || (!nearTop && !nearBottom && current - step * stride < 0 && current + step * stride > maxScroll))) break;
  }
  if (positions.length < maxSteps) {
    for (const edge of [0, maxScroll]) {
      if (!positions.some(value => Math.abs(value - edge) < 2)) positions.push(edge);
      if (positions.length >= maxSteps) break;
    }
  }
  return positions.slice(0, maxSteps);
}

async function scanForVisualWidgetRows(apiMessages, indexes, audit) {
  const candidates = visualWidgetScrollRootCandidates();
  audit.scrollScanAttempted = true;
  audit.scrollRootFound = candidates.length > 0;
  if (!candidates.length) return { targets: [], restore: () => {}, found: false };

  const candidate = candidates[0];
  audit.scrollScanRootType = candidate.rootType;
  const restoreScanPosition = captureScrollPositions([candidate.node]);
  const positions = visualWidgetScanPositions(candidate, 64);
  const startedAt = Date.now();
  let targets = [];
  for (const position of positions) {
    if (!setVisualWidgetScrollRootPosition(candidate, position)) continue;
    audit.scrollScanSteps++;
    // Let scroll events and Claude's virtualized transcript commit the newly
    // visible rows before looking for the API message's unique text anchors.
    await new Promise(resolve => setTimeout(resolve, 100));
    targets = indexes.map(messageIndex => ({ messageIndex, row: visualWidgetAssistantRow(apiMessages, messageIndex) }))
      .filter(item => item.row?.node);
    if (targets.length === indexes.length) break;
  }
  audit.scrollScanWaitMs = Math.max(0, Date.now() - startedAt);
  audit.rowDiscoveryMethod = targets.length ? 'virtualized-scroll-scan' : 'not-found';
  return { targets, restore: restoreScanPosition, found: targets.length > 0 };
}

function liveVisualWidgetFrameFingerprints(excludeFingerprints = null) {
  const found = [];
  for (const frame of queryAllOpenShadow('iframe').slice(0, 80)) {
    const meta = frameUrlMetadata(frame.getAttribute?.('src') || '');
    if (!meta.origin || !/\.claudemcpcontent\.com$/i.test(meta.origin.replace(/^https:\/\//i, ''))) continue;
    let rect = null;
    try { rect = frame.getBoundingClientRect?.() || null; } catch (_) {}
    const width = Number(rect?.width ?? frame.getAttribute?.('width')) || 0;
    const height = Number(rect?.height ?? frame.getAttribute?.('height')) || 0;
    const rendered = !rect || (width > 2 && height > 2);
    const fingerprint = frameUrlFingerprint(frame.getAttribute?.('src') || '');
    if (rendered && fingerprint && !(excludeFingerprints instanceof Set && excludeFingerprints.has(fingerprint))) found.push(fingerprint);
  }
  return [...new Set(found)];
}

async function activateVisualWidgetMessages(apiMessages) {
  const indexes = visualWidgetMessageIndexes(apiMessages);
  const audit = {
    attempted: indexes.length > 0,
    targetWidgetMessages: indexes.length,
    targetRowsFound: 0,
    scrollsSucceeded: 0,
    activationWaitMs: 0,
    activatedFrameCount: 0,
    frameAssociations: 0,
    scrollScanAttempted: false,
    scrollRootFound: false,
    scrollRootType: null,
    scrollScanSteps: 0,
    scrollScanWaitMs: 0,
    scrollScanRestored: false,
    rowDiscoveryMethod: 'initial-dom',
    failureReason: null
  };
  const frameAssociations = new Map();
  if (!indexes.length) return { audit, frameAssociations, restore: () => {} };

  let targets = indexes.map(messageIndex => ({ messageIndex, row: visualWidgetAssistantRow(apiMessages, messageIndex) }))
    .filter(item => item.row?.node);
  let restoreScanPosition = () => {};
  if (!targets.length) {
    const scan = await scanForVisualWidgetRows(apiMessages, indexes, audit);
    targets = scan.targets;
    restoreScanPosition = scan.restore;
    audit.scrollRootType = audit.scrollScanRootType || null;
  }
  audit.targetRowsFound = targets.length;
  if (!targets.length) {
    audit.failureReason = audit.scrollScanAttempted
      ? (audit.scrollRootFound ? 'assistant-widget-message-row-not-found' : 'widget-scroll-root-not-found')
      : 'assistant-widget-message-row-not-found';
    try { restoreScanPosition(); audit.scrollScanRestored = audit.scrollScanAttempted; } catch (_) {}
    return { audit, frameAssociations, restore: () => {} };
  }

  const restoreTargetPositions = captureScrollPositions(targets.map(item => item.row.node));
  const restore = () => {
    try { restoreTargetPositions(); } finally {
      try { restoreScanPosition(); } catch (_) {}
      if (audit.scrollScanAttempted) audit.scrollScanRestored = true;
    }
  };
  for (const target of targets) {
    // Exclude only frames which are already live and dimensioned. An iframe
    // that has a src but is still a 1×1 lazy placeholder must count as newly
    // activated when scrolling expands it.
    const beforeFingerprints = new Set(liveVisualWidgetFrameFingerprints());
    try {
      target.row.node.scrollIntoView?.({ behavior: 'auto', block: 'center', inline: 'nearest' });
      audit.scrollsSucceeded++;
    } catch (_) {
      audit.failureReason = 'scroll-into-view-failed';
      continue;
    }
    const waitStarted = Date.now();
    const activationLimitMs = 1800;
    while (Date.now() - waitStarted < activationLimitMs && !liveVisualWidgetFrameFingerprints(beforeFingerprints).length) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    let activatedFingerprints = liveVisualWidgetFrameFingerprints(beforeFingerprints);
    // If the widget was already hydrated before the export began, a single
    // widget call plus a single live MCP frame is still an unambiguous match.
    if (!activatedFingerprints.length && indexes.length === 1) {
      const live = liveVisualWidgetFrameFingerprints();
      if (live.length === 1) activatedFingerprints = live;
    }
    audit.activationWaitMs += Math.max(0, Date.now() - waitStarted);
    if (activatedFingerprints.length) {
      audit.activatedFrameCount += activatedFingerprints.length;
      // The iframe is now real and sized. Give the widget's first render and
      // the child-frame reporter one short cycle to collect its visible assets.
      await new Promise(resolve => setTimeout(resolve, 500));
      for (const fingerprint of activatedFingerprints) {
        if (frameAssociations.has(fingerprint)) continue;
        frameAssociations.set(fingerprint, {
          messageNumber: target.messageIndex + 1,
          messageRole: 'assistant',
          matchMethod: audit.rowDiscoveryMethod === 'virtualized-scroll-scan'
            ? 'virtualized-scroll-scan'
            : 'scroll-activated-widget-message',
          apiMessageIndex: target.messageIndex
        });
        audit.frameAssociations++;
      }
    } else if (!audit.failureReason) {
      audit.failureReason = 'visual-widget-iframe-not-activated-after-scroll';
    }
  }
  return { audit, frameAssociations, restore };
}

async function waitForChildFrameAssets(frames, widgetFrameAssociations = new Map(), options = {}) {
  const targetFingerprints = widgetFrameAssociations instanceof Map ? new Set(widgetFrameAssociations.keys()) : new Set();
  const allMcpFrames = (frames || []).filter(frame => {
    try {
      const host = new URL(String(frame?.srcOrigin || "")).hostname.toLowerCase();
      return host === "claudemcpcontent.com" || host.endsWith(".claudemcpcontent.com");
    } catch (_) { return false; }
  });
  const matchedFrames = targetFingerprints.size
    ? allMcpFrames.filter(frame => targetFingerprints.has(frame._srcFingerprint))
    : allMcpFrames;
  // If the iframe src changes during viewport activation, retain the relevant
  // MCP frame set rather than falling back to the old one-shot wait.
  const targetFrames = matchedFrames.length ? matchedFrames : allMcpFrames;
  const targetOrigins = new Set(targetFrames.map(frame => frame.srcOrigin).filter(Boolean));
  const maxWaitMs = Math.max(0, Math.min(12000, Number(options.maxWaitMs ?? (targetFrames.length ? 10500 : 1800)) || 0));
  const pollIntervalMs = Math.max(25, Math.min(1000, Number(options.pollIntervalMs) || 250));
  const quietPeriodMs = Math.max(0, Math.min(3000, Number(options.quietPeriodMs ?? 1800) || 0));
  const startedAt = Date.now();
  let polls = 0;
  let childReports = [];
  let lastErrorCode = null;
  let readySince = null;
  let lastProgressSignature = "";
  let expectedAssets = 0;
  let deliveredAssets = 0;
  let completedAssets = 0;
  let pendingTransfers = 0;
  let matchingFrameReports = 0;
  let deliveryDiagnostics = null;
  let ready = false;

  do {
    polls++;
    try {
      const response = await browser.runtime.sendMessage({ type: "CLAUDE_EXPORTER_GET_FRAME_SCANS" });
      childReports = Array.isArray(response?.scans) ? response.scans.slice(0, 40) : [];
      deliveryDiagnostics = response?.deliveryDiagnostics && typeof response.deliveryDiagnostics === "object" ? response.deliveryDiagnostics : deliveryDiagnostics;
      lastErrorCode = null;
    } catch (error) {
      lastErrorCode = String(error?.name || "frame-scan-query-failed").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) || "frame-scan-query-failed";
    }

    const matching = childReports.filter(scan => targetOrigins.has(String(scan?.origin || "")));
    matchingFrameReports = matching.length;
    const transferState = getFrameAssetTransferState();
    const completedTransfers = Array.isArray(transferState?.completed)
      ? transferState.completed.filter(entry => entry?.conversationKey === conversationIdFromPath() && targetOrigins.has(String(entry?.origin || "")))
      : [];
    const relevantPending = transferState?.pending instanceof Map
      ? [...transferState.pending.values()].filter(item => targetOrigins.has(String(item?.origin || "")))
      : [];
    pendingTransfers = relevantPending.length;
    completedAssets = completedTransfers.length;

    expectedAssets = 0;
    deliveredAssets = 0;
    let allOriginsReportedComplete = targetOrigins.size > 0;
    for (const origin of targetOrigins) {
      const originReports = matching.filter(scan => String(scan?.origin || "") === origin);
      const originTransfers = originReports.map(scan => scan?.assetTransfer).filter(transfer =>
        transfer && Number(transfer.candidates) > 0
      );
      const originExpected = originTransfers.reduce((max, transfer) => Math.max(max, Number(transfer.candidates) || 0), 0);
      const originDelivered = originTransfers.reduce((max, transfer) => Math.max(max, Number(transfer.deliveredImages) || 0), 0);
      expectedAssets += originExpected;
      deliveredAssets += originDelivered;
      const originComplete = originTransfers.some(transfer =>
        transfer.complete === true && Number(transfer.deliveredImages) >= Number(transfer.candidates)
      );
      if (!originComplete) allOriginsReportedComplete = false;
    }

    // Match the same way collectIframeDiagnostics will associate a transfer:
    // exact frame fingerprint, or unique-origin fallback when only one top
    // frame uses that origin. This also handles two widgets in separate frames.
    const allTargetFramesHaveAssets = targetFrames.length > 0 && targetFrames.every(frame => {
      const sameOriginFrames = (frames || []).filter(item => item.srcOrigin === frame.srcOrigin);
      return completedTransfers.some(entry => {
        if (frame._srcFingerprint && entry.frameUrlFingerprint === frame._srcFingerprint) return true;
        return sameOriginFrames.length === 1 && entry.origin === frame.srcOrigin;
      });
    });

    if (allOriginsReportedComplete && allTargetFramesHaveAssets && pendingTransfers === 0) {
      const signature = `${expectedAssets}:${deliveredAssets}:${completedAssets}:${matchingFrameReports}`;
      if (signature !== lastProgressSignature) {
        lastProgressSignature = signature;
        readySince = Date.now();
      } else if (Date.now() - Number(readySince || Date.now()) >= quietPeriodMs) {
        ready = true;
        break;
      }
    } else {
      readySince = null;
      lastProgressSignature = "";
    }

    if (Date.now() - startedAt >= maxWaitMs) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(pollIntervalMs, Math.max(0, maxWaitMs - (Date.now() - startedAt)))));
  } while (Date.now() - startedAt < maxWaitMs);

  const waitMs = Math.max(0, Date.now() - startedAt);
  return {
    childReports,
    diagnostics: {
      attempted: true,
      targetFrameCount: targetFrames.length,
      targetOriginCount: targetOrigins.size,
      matchingFrameReports,
      polls,
      waitMs,
      expectedAssets,
      deliveredAssets,
      completedAssets,
      pendingTransfers,
      completed: ready,
      timedOut: !ready && waitMs >= maxWaitMs,
      errorCode: lastErrorCode,
      deliveryDiagnostics: deliveryDiagnostics ? {
        reportsReceived: Math.max(0, Math.min(1000, Number(deliveryDiagnostics.reportsReceived) || 0)),
        reportsAccepted: Math.max(0, Math.min(1000, Number(deliveryDiagnostics.reportsAccepted) || 0)),
        reportsRejected: Math.max(0, Math.min(1000, Number(deliveryDiagnostics.reportsRejected) || 0)),
        acceptedFromSenderOrigin: Math.max(0, Math.min(1000, Number(deliveryDiagnostics.acceptedFromSenderOrigin) || 0)),
        senderUrlSchemes: deliveryDiagnostics.senderUrlSchemes && typeof deliveryDiagnostics.senderUrlSchemes === "object" ? deliveryDiagnostics.senderUrlSchemes : {},
        rejectionReasons: deliveryDiagnostics.rejectionReasons && typeof deliveryDiagnostics.rejectionReasons === "object" ? deliveryDiagnostics.rejectionReasons : {}
      } : null
    }
  };
}
async function collectIframeDiagnostics(apiMessages, widgetFrameAssociations = new Map()) {
  const frames = queryAllOpenShadow("iframe").slice(0, 80).map((frame, index) => {
    const rawSrc = frame.getAttribute("src") || "";
    const meta = frameUrlMetadata(rawSrc);
    let directAccess = "not-tested";
    let accessibleDocument = null;
    try {
      accessibleDocument = frame.contentDocument;
      if (accessibleDocument) directAccess = "accessible";
      else if (!frame.contentWindow) directAccess = "no-window";
      else {
        try { void frame.contentWindow.location.href; directAccess = "no-document-yet"; }
        catch (_) { directAccess = "cross-origin-blocked"; }
      }
    } catch (_) { directAccess = "cross-origin-blocked"; }
    let innerCounts = null;
    if (accessibleDocument) {
      try {
        innerCounts = {
          images: accessibleDocument.querySelectorAll("img").length,
          svg: accessibleDocument.querySelectorAll("svg").length,
          canvas: accessibleDocument.querySelectorAll("canvas").length
        };
      } catch (_) {}
    }
    const parent = findFrameMessageAssociation(frame, apiMessages);
    const fingerprint = frameUrlFingerprint(rawSrc);
    const scrollAssociation = widgetFrameAssociations instanceof Map ? widgetFrameAssociations.get(fingerprint) : null;
    const association = Number.isInteger(parent?.messageNumber) ? parent : (scrollAssociation || parent);
    return {
      frameIndex: index + 1,
      _srcFingerprint: fingerprint,
      srcScheme: meta.scheme,
      srcOrigin: meta.origin,
      srcdocPresent: frame.hasAttribute("srcdoc"),
      srcdocCharacters: frame.hasAttribute("srcdoc") ? String(frame.getAttribute("srcdoc") || "").length : 0,
      sandboxTokens: String(frame.getAttribute("sandbox") || "").split(/\s+/).filter(Boolean).slice(0, 12),
      namePresent: !!frame.getAttribute("name"),
      titlePresent: !!frame.getAttribute("title"),
      loading: String(frame.getAttribute("loading") || "").slice(0, 20),
      width: Math.max(0, Number(frame.getAttribute("width")) || 0),
      height: Math.max(0, Number(frame.getAttribute("height")) || 0),
      directAccess,
      accessibleDocumentCounts: innerCounts,
      messageAssociation: association,
      childFrameAssetsCaptured: 0
    };
  });
  const frameScanWait = await waitForChildFrameAssets(frames, widgetFrameAssociations);
  const childReports = frameScanWait.childReports;
  const transferState = getFrameAssetTransferState();
  const activeConversationKey = conversationIdFromPath();
  const completedTransfers = Array.isArray(transferState?.completed)
    ? transferState.completed.filter(entry => entry.conversationKey === activeConversationKey).slice()
    : [];
  const frameAssets = [];
  for (const frame of frames) {
    const sameOriginFrames = frames.filter(item => item.srcOrigin === frame.srcOrigin);
    const matchingScans = childReports.filter(scan => scan.origin === frame.srcOrigin && scan.opaqueOrigin !== true);
    const childReport = matchingScans.length === 1 ? matchingScans[0] : matchingScans.find(scan => {
      return completedTransfers.some(entry => Number(entry.frameId) === Number(scan.frameId) && entry.origin === frame.srcOrigin);
    });
    if (childReport) frame.childFrameReportMatched = true;
    const matchingTransfers = completedTransfers.filter(entry => {
      if (frame._srcFingerprint && entry.frameUrlFingerprint === frame._srcFingerprint) return true;
      return sameOriginFrames.length === 1 && entry.origin === frame.srcOrigin;
    });
    const items = matchingTransfers.map(entry => entry.item).filter(item => item && typeof item.dataUrl === "string");
    frame.childFrameAssetsCaptured = items.length;
    const association = frame.messageAssociation || {};
    if (!items.length || !Number.isInteger(association.messageNumber) || association.messageNumber < 1) continue;
    frameAssets.push({
      messageNumber: association.messageNumber,
      messageRole: association.messageRole || "assistant",
      frameIndex: frame.frameIndex,
      frameId: Number(matchingTransfers[0]?.frameId || childReport?.frameId || 0),
      origin: frame.srcOrigin,
      items
    });
  }

  if (widgetFrameAssociations instanceof Map && widgetFrameAssociations.size) {
    const alreadyGrouped = new Set(frameAssets.flatMap(group =>
      completedTransfers.filter(entry => Number(entry.frameId) === Number(group.frameId) && entry.origin === group.origin).map(entry => entry.frameUrlFingerprint)
    ));
    for (const [fingerprint, association] of widgetFrameAssociations) {
      if (alreadyGrouped.has(fingerprint)) continue;
      const transfers = completedTransfers.filter(entry => entry.frameUrlFingerprint === fingerprint && entry.item?.dataUrl);
      if (!transfers.length || !Number.isInteger(association?.messageNumber)) continue;
      frameAssets.push({
        messageNumber: association.messageNumber,
        messageRole: association.messageRole || 'assistant',
        frameIndex: null,
        frameId: Number(transfers[0].frameId) || 0,
        origin: transfers[0].origin,
        items: transfers.map(entry => entry.item)
      });
    }
  }

  const alreadyAssociatedFrameIds = new Set(frameAssets.map(group => Number(group.frameId)).filter(Number.isInteger));
  const widgetMessageAssociation = inferUniqueWidgetMcpFrameAssociation(
    apiMessages, childReports, completedTransfers, alreadyAssociatedFrameIds
  );
  if (widgetMessageAssociation.group) frameAssets.push(widgetMessageAssociation.group);

  const nestedFrameDescriptors = childReports.flatMap(scan => Array.isArray(scan.nestedIframes) ? scan.nestedIframes : []);
  const nestedFrameReports = childReports.filter(scan => scan.parentFrame && typeof scan.parentFrame === "object");
  const emptySandboxTokens = tokens => Array.isArray(tokens) && tokens.includes("allow-scripts") && tokens.includes("allow-same-origin");
  const emptySandboxDescriptors = nestedFrameDescriptors.filter(frame => frame?.srcScheme === "empty" && emptySandboxTokens(frame?.sandboxTokens));
  const emptySandboxReports = nestedFrameReports.filter(scan => scan.parentFrame?.srcScheme === "empty" && emptySandboxTokens(scan.parentFrame?.sandboxTokens));
  const nestedFrameIds = new Set(nestedFrameReports.map(scan => Number(scan.frameId)).filter(Number.isFinite));
  const nestedFrameTransfers = completedTransfers.filter(entry => nestedFrameIds.has(Number(entry.frameId)));
  const nestedFrameAssociatedIds = new Set(frameAssets.filter(group => nestedFrameIds.has(Number(group.frameId))).map(group => Number(group.frameId)));
  const nestedFrameDiagnostics = {
    schema: "claude-exporter-nested-frame-diagnostics@1",
    nestedIframesDiscovered: Math.min(200, nestedFrameDescriptors.length),
    nestedEmptySrcFrames: Math.min(200, nestedFrameDescriptors.filter(frame => frame?.srcScheme === "empty").length),
    nestedSandboxedFrames: Math.min(200, nestedFrameDescriptors.filter(frame => Array.isArray(frame?.sandboxTokens) && frame.sandboxTokens.length > 0).length),
    nestedEmptySandboxedFrames: Math.min(200, emptySandboxDescriptors.length),
    nestedFrameReportsReceived: Math.min(80, nestedFrameReports.length),
    nestedSandboxedFrameReportsReceived: Math.min(80, nestedFrameReports.filter(scan => Array.isArray(scan.parentFrame?.sandboxTokens) && scan.parentFrame.sandboxTokens.length > 0).length),
    nestedEmptySandboxedFrameReportsReceived: Math.min(80, emptySandboxReports.length),
    nestedFrameReportsWithMcpOrigin: Math.min(80, nestedFrameReports.filter(scan => {
      return isClaudeMcpOriginValue(scan.origin);
    }).length),
    nestedFrameReportsWithVisuals: Math.min(80, nestedFrameReports.filter(scan => Number(scan.images?.total) > 0 || Number(scan.svgElements) > 0 || (Array.isArray(scan.canvas) && scan.canvas.length > 0)).length),
    nestedFrameImagesFound: Math.min(500, nestedFrameReports.reduce((sum, scan) => sum + (Number(scan.images?.total) || 0), 0)),
    nestedFrameSvgElementsFound: Math.min(100000, nestedFrameReports.reduce((sum, scan) => sum + (Number(scan.svgElements) || 0), 0)),
    nestedFrameAssetsCaptured: Math.min(100, nestedFrameTransfers.length),
    nestedFrameAssetsAssociated: Math.min(100, nestedFrameTransfers.filter(entry => nestedFrameAssociatedIds.has(Number(entry.frameId))).length),
    nestedFrameReportsMissing: Math.max(0, Math.min(200, emptySandboxDescriptors.length - emptySandboxReports.length)),
    nestedFrameDirectAccessSucceeded: Math.min(200, nestedFrameDescriptors.filter(frame => frame?.directAccess === "accessible").length),
    nestedFrameDirectAccessBlocked: Math.min(200, nestedFrameDescriptors.filter(frame => ["cross-origin-or-sandbox-blocked", "origin-mismatch", "document-unavailable"].includes(frame?.directAccess)).length),
    nestedFrameImagesSeenByParent: Math.min(500, nestedFrameDescriptors.reduce((sum, frame) => sum + (Number(frame?.imageElements) || 0), 0)),
    nestedFrameSvgSeenByParent: Math.min(100000, nestedFrameDescriptors.reduce((sum, frame) => sum + (Number(frame?.svgElements) || 0), 0)),
    nestedFrameCanvasSeenByParent: Math.min(100, nestedFrameDescriptors.reduce((sum, frame) => sum + (Number(frame?.canvasElements) || 0), 0)),
    nestedFrameAssetsCapturedByParent: Math.min(12, childReports.reduce((sum, scan) => sum + (Number(scan.assetCaptureSummary?.nestedFrameAssetsCaptured) || 0), 0)),
    widgetMessageAssociationFallbackAttempted: widgetMessageAssociation.result.attempted,
    widgetMessageAssociationFallbackApplied: widgetMessageAssociation.result.applied,
    widgetMessageAssociationFallbackTargetMessages: Math.max(0, Math.min(40, widgetMessageAssociation.result.targetWidgetMessages)),
    widgetMessageAssociationFallbackMcpFramesWithAssets: Math.max(0, Math.min(80, widgetMessageAssociation.result.mcpReportsWithAssets)),
    widgetMessageAssociationFallbackMethod: widgetMessageAssociation.result.method,
    widgetMessageAssociationFallbackReason: widgetMessageAssociation.result.reason
  };
  const senderTransfers = childReports.map(scan => scan.assetTransfer).filter(item => item && typeof item === "object");
  const senderTransferTotals = senderTransfers.reduce((total, item) => {
    total.candidates += Number(item.candidates) || 0;
    total.deliveredImages += Number(item.deliveredImages) || 0;
    total.failedImages += Number(item.failedImages) || 0;
    total.chunksSent += Number(item.chunksSent) || 0;
    total.charactersSent += Number(item.charactersSent) || 0;
    if (Array.isArray(item.failures)) total.failures.push(...item.failures.slice(0, 12));
    return total;
  }, { candidates: 0, deliveredImages: 0, failedImages: 0, chunksSent: 0, charactersSent: 0, failures: [] });
  const origin = (() => { try { return location.origin; } catch (_) { return "unknown"; } })();
  const report = {
    schema: "claude-exporter-iframe-diagnostics@2",
    capturedAt: new Date().toISOString(),
    topFrameOrigin: String(origin).slice(0, 200),
    topFrameIframesDetected: frames.length,
    topFrameIframes: frames.map(({ _srcFingerprint, ...safeFrame }) => safeFrame),
    childFramesScanned: childReports.length,
    childFrameReportsMatchedToTopIframes: frames.filter(frame => frame.childFrameReportMatched === true).length,
    frameAssetWait: frameScanWait.diagnostics,
    nestedFrameDiagnostics,
    childFrameReports: childReports.map(scan => ({
      ...scan,
      assetsCaptured: completedTransfers.filter(item => Number(item.frameId) === Number(scan.frameId)).length,
      assetCaptureSummary: scan.assetCaptureSummary || null,
      assetTransfer: scan.assetTransfer || null
    })),
    frameAssetsFound: completedTransfers.length,
    frameAssetsAssociated: frameAssets.reduce((sum, item) => sum + item.items.length, 0),
    frameAssetsUnassociated: Math.max(0, completedTransfers.length - frameAssets.reduce((sum, item) => sum + item.items.length, 0)),
    assetTransferDiagnostics: {
      // Top-frame counters prove how much the receiver assembled.
      begins: Number(transferState?.counters?.begins) || 0,
      chunks: Number(transferState?.counters?.chunks) || 0,
      charactersTransferred: Number(transferState?.counters?.bytes) || 0,
      completedImages: Number(transferState?.counters?.completed) || 0,
      receiverFailedImages: Number(transferState?.counters?.failed) || 0,
      // Child-frame counters prove what the sender attempted and whether it
      // received ACKs. Keep them separate to avoid hiding a lost response.
      senderCandidates: senderTransferTotals.candidates,
      senderDeliveredImages: senderTransferTotals.deliveredImages,
      senderFailedImages: senderTransferTotals.failedImages,
      senderChunksSent: senderTransferTotals.chunksSent,
      senderCharactersSent: senderTransferTotals.charactersSent,
      failedImages: (Number(transferState?.counters?.failed) || 0) + senderTransferTotals.failedImages,
      failures: [
        ...(Array.isArray(transferState?.failures) ? transferState.failures.slice(0, 15) : []),
        ...senderTransferTotals.failures.slice(0, 15)
      ]
    },
    limitation: "Only Claude conversation frames, the specific claudemcpcontent.com MCP widget origin and the narrow *.frame.claudeusercontent.com Artifact frame origin are inspected. MCP image data is forwarded to the top Claude frame in acknowledged chunks and held in memory only for the active export; Artifact frame diagnostics contain metadata only, not HTML source, rendered text or full URLs."
  };
  return { report, frameAssets };
}

function canonicalClaudeFileOpenUrl(rawHref) {
  try {
    const url = new URL(String(rawHref || ''), location.href);
    if (url.protocol !== 'https:' || url.origin !== 'https://claude.ai') return null;
    const path = url.pathname.toLowerCase();
    const key = '[0-9a-f-]{8,}';
    const isWiggleFile = new RegExp(`^/api/organizations/${key}/conversations/${key}/wiggle/download-file$`, 'i').test(path);
    const isContentsFile = new RegExp(`^/api/organizations/${key}/files/${key}/contents$`, 'i').test(path);
    const isDocumentFile = new RegExp(`^/api/${key}/files/${key}/document(?:_(?:pdf|html|docx|txt))?$`, 'i').test(path);
    const isFilePage = new RegExp(`^/files/${key}(?:/(?:download|preview))?$`, 'i').test(path);
    if (isWiggleFile) {
      const filePath = url.searchParams.get('path') || '';
      if (!/^\/mnt\/user-data\/(?:uploads|outputs)\/[^\u0000-\u001f]+$/i.test(filePath)) return null;
      if ([...url.searchParams.keys()].some(name => name !== 'path')) return null;
    } else if (!isContentsFile && !isDocumentFile && !isFilePage) {
      // In particular, /downloads is only a generic landing page, not a file.
      return null;
    }
    url.hash = '';
    return url.href;
  } catch (_) {
    return null;
  }
}

function safeAttachmentUrl(value) {
  const safe = safeHttpUrl(value);
  if (!safe) return null;
  try {
    const url = new URL(safe);
    if (url.origin === 'https://claude.ai') return canonicalClaudeFileOpenUrl(url.href);
    return safe;
  } catch (_) { return null; }
}

// If Claude exposes a single same-origin file route in its file sidebar and
// the transcript contains exactly one unlinked HTML attachment, retain that
// route as a clickable open/download action. We never guess across multiple
// routes or multiple HTML attachment candidates.
function recoverClaudeAttachmentLinksFromDom(messages) {
  const routeUrls = [...new Set(queryAllOpenShadow('a[href]')
    .map(anchor => canonicalClaudeFileOpenUrl(anchor.getAttribute?.('href')))
    .filter(Boolean))];
  const targets = [];
  for (const turn of messages || []) {
    for (const block of turn?.blocks || []) {
      if (block?.kind !== 'attachments') continue;
      for (const item of block.items || []) {
        const name = String(item?.name || '');
        const mimeType = String(item?.mimeType || '').toLowerCase();
        const isHtml = /\.html?$/i.test(name) || mimeType === 'text/html' || mimeType === 'application/xhtml+xml';
        if (isHtml && !canonicalClaudeFileOpenUrl(item?.downloadUrl)) targets.push(item);
      }
    }
  }
  if (routeUrls.length !== 1 || targets.length !== 1) {
    return {
      attempted: true, recovered: 0,
      reason: routeUrls.length > 1 ? 'multiple-canonical-file-routes'
        : routeUrls.length === 0 ? 'no-canonical-file-route'
          : targets.length === 0 ? 'no-unlinked-html-attachment'
            : 'multiple-unlinked-html-attachments'
    };
  }
  targets[0].downloadUrl = routeUrls[0];
  targets[0].downloadSource = 'dom-file-route';
  targets[0].downloadIsDirect = /download/i.test(new URL(routeUrls[0]).pathname);
  return { attempted: true, recovered: 1, reason: 'unique-html-attachment-linked-to-dom-file-route' };
}

function claudeArtifactRouteDetails(rawHref) {
  try {
    const url = new URL(String(rawHref || ''), location.href);
    if (url.protocol !== 'https:' || url.origin !== 'https://claude.ai') return null;
    const codeMatch = url.pathname.match(/^\/code\/artifact\/([0-9a-f-]{36})\/?$/i);
    const shortMatch = url.pathname.match(/^\/artifact\/([a-z0-9_-]{8,128})\/?$/i);
    const pluralMatch = url.pathname.match(/^\/artifacts\/([a-z0-9_-]{8,128})\/?$/i);
    if (!codeMatch && !shortMatch && !pluralMatch) return null;
    url.search = '';
    url.hash = '';
    const routeFamily = codeMatch ? 'code-artifact-uuid' : pluralMatch ? 'artifacts-plural-short-id' : 'artifact-short-id';
    const canonicalUrl = codeMatch
      ? `https://claude.ai/code/artifact/${codeMatch[1].toLowerCase()}`
      : pluralMatch ? `https://claude.ai/artifacts/${pluralMatch[1]}`
        : `https://claude.ai/artifact/${shortMatch[1]}`;
    return { canonicalUrl, routeFamily };
  } catch (_) {
    return null;
  }
}

// Return only a structural classification of a rejected route. Never retain
// its path segment, hostname, query, hash, or identifier in diagnostics.
function artifactRouteShape(rawHref) {
  try {
    const url = new URL(String(rawHref || ''), location.href);
    if (url.protocol !== 'https:') return 'non-https';
    if (url.origin !== 'https://claude.ai') return 'non-claude-origin';
    const path = url.pathname;
    if (/^\/code\/artifact\/[0-9a-f-]{36}\/?$/i.test(path)) return 'code-artifact-uuid';
    if (/^\/artifact\/[a-z0-9_-]{8,128}\/?$/i.test(path)) return 'artifact-short-id';
    if (/^\/artifacts\/[a-z0-9_-]{8,128}\/?$/i.test(path)) return 'artifacts-plural-short-id';
    if (/^\/artifact\/?$/i.test(path)) return 'artifact-empty-id';
    if (/^\/artifacts\/?$/i.test(path)) return 'artifacts-empty-id';
    if (/^\/artifact\/[^/]+\/.+$/i.test(path) || /^\/artifacts\/[^/]+\/.+$/i.test(path)) return 'artifact-extra-path-segment';
    if (/^\/code\/artifact\/[^/]+\/?$/i.test(path)) return 'code-artifact-non-uuid-id';
    if (/^\/artifact\/[^/]+\/?$/i.test(path) || /^\/artifacts\/[^/]+\/?$/i.test(path)) return 'artifact-id-invalid-characters-or-length';
    if (/\/artifacts?(?:\/|$)/i.test(path)) return 'artifact-path-other-shape';
    return 'not-artifact-path';
  } catch (_) { return 'unparseable-route'; }
}

function canonicalClaudeArtifactOpenUrl(rawHref) {
  return claudeArtifactRouteDetails(rawHref)?.canonicalUrl || null;
}

// Classify DOM ancestry separately from visible labels. Claude's observed
// Library/Artifact card is inside nav -> aside[sidebar], while a body URL is
// inside a paragraph/message row. This separation prevents body links from
// being substituted for the card target.
function artifactElementDomContext(element) {
  let hasNav = false, hasSidebarAside = false, hasParagraph = false, hasMessageContainer = false;
  let node = element;
  for (let depth = 0; node && depth < 14; depth++, node = composedParent(node)) {
    const tag = String(node.tagName || '').toLowerCase();
    const tokens = safeUiTokens([
      node.getAttribute?.('aria-label'), node.getAttribute?.('title'),
      node.getAttribute?.('data-testid'), node.getAttribute?.('data-test-id'),
      node.getAttribute?.('class')
    ].filter(Boolean).join(' '));
    if (tag === 'nav') hasNav = true;
    if (tag === 'aside' && tokens.includes('sidebar')) hasSidebarAside = true;
    if (tag === 'p') hasParagraph = true;
    const testId = String(node.getAttribute?.('data-testid') || node.getAttribute?.('data-test-id') || '');
    const role = String(node.getAttribute?.('role') || '').toLowerCase();
    if (/assistant-message|transcript-row|chat-message|message-container/i.test(testId) ||
      role === 'article' || tag === 'article') hasMessageContainer = true;
  }
  if (hasNav && hasSidebarAside) return { source: 'sidebar-card', isSidebar: true, isMessageBody: false };
  if (hasParagraph || hasMessageContainer) return { source: 'message-body', isSidebar: false, isMessageBody: true };
  return { source: 'other', isSidebar: false, isMessageBody: false };
}

function artifactAnchorDomContext(anchor) {
  return artifactElementDomContext(anchor);
}

function artifactCardTitleFromNode(node) {
  const lines = String(node?.innerText || node?.textContent || '')
    .split(/\r?\n/)
    .map(line => line.replace(/\s*artifact\s*[·•]\s*only\s+you.*$/i, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .filter(line => !/^artifact(?:\s*[·•]\s*only you)?$/i.test(line) &&
      !/^only you$/i.test(line) && !/^(view|view html|open|download|copy link)$/i.test(line));
  return (lines[0] || 'Claude Artifact').slice(0, 160);
}

function artifactCardTitle(anchor) {
  return artifactCardTitleFromNode(anchor);
}

const CLAUDE_ARTIFACT_ACTION_ROUTE_ATTRIBUTES = Object.freeze([
  'href', 'formaction', 'data-artifact-url', 'data-href', 'data-url',
  'data-target-url', 'data-open-url', 'data-navigation-url', 'data-route',
  'data-clipboard-text', 'data-copy-text'
]);

function artifactActionTokens(element) {
  const values = [
    element?.getAttribute?.('aria-label'), element?.getAttribute?.('title'),
    element?.getAttribute?.('data-testid'), element?.getAttribute?.('data-test-id'),
    element?.getAttribute?.('data-action'), element?.getAttribute?.('data-command'),
    element?.getAttribute?.('data-slot'), element?.getAttribute?.('role'),
    element?.innerText, element?.textContent
  ].filter(Boolean).join(' ');
  return safeUiTokens(values);
}

function artifactCardContainerForAction(element) {
  let node = element;
  for (let depth = 0; node && depth < 12; depth++, node = composedParent(node)) {
    const text = String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
    const attrs = [
      node.getAttribute?.('aria-label'), node.getAttribute?.('title'),
      node.getAttribute?.('data-testid'), node.getAttribute?.('data-test-id'),
      node.getAttribute?.('data-action'), node.getAttribute?.('class')
    ].filter(Boolean).join(' ');
    const tokens = safeUiTokens(attrs);
    const explicitArtifactLabel = /\bartifact\s*[·•]\s*only\s+you\b/i.test(text);
    const htmlArtifactLabel = /\bhtml\s+artifact\b/i.test(text) && text.length <= 3000;
    const semanticCard = tokens.includes('artifact') && (tokens.includes('card') || tokens.includes('html') || tokens.includes('preview'));
    if ((explicitArtifactLabel || htmlArtifactLabel || semanticCard) && text.length <= 5000) return node;
  }
  return null;
}

function artifactActionKindFromTokens(tokens) {
  if (tokens.includes('download')) return 'download';
  if (tokens.includes('preview')) return 'preview';
  if (tokens.includes('view')) return 'view';
  if (tokens.includes('open')) return 'open';
  if (tokens.includes('publish')) return 'publish';
  if (tokens.includes('share')) return 'share';
  if (tokens.includes('link')) return 'link';
  return 'artifact-action';
}

function routeStringsFromActionAttribute(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return [];
  const found = [];
  const direct = claudeArtifactRouteDetails(raw);
  if (direct) found.push(direct);
  // Some controls expose a copy/target attribute containing a short label
  // followed by the route. Extract only the strict Claude Artifact route form;
  // never evaluate inline JavaScript or application event handlers.
  const absoluteMatches = raw.match(/https:\/\/claude\.ai\/(?:code\/artifact|artifacts?)\/[a-z0-9_-]{8,128}\/?/ig) || [];
  const relativeSource = raw.replace(/https?:\/\/[^\s<>\"'`]+/ig, ' ');
  const matches = [
    ...absoluteMatches,
    ...(relativeSource.match(/(?<![a-z0-9:/.])\/(?:code\/artifact|artifacts?)\/[a-z0-9_-]{8,128}\/?/ig) || [])
  ];
  for (const value of matches) {
    const details = claudeArtifactRouteDetails(value);
    if (details && !found.some(item => item.canonicalUrl === details.canonicalUrl)) found.push(details);
  }
  return found;
}

function artifactToolNameKind(name) {
  const normalized = String(name || '').trim().toLowerCase();
  if (normalized === 'artifact') return 'artifact';
  if (normalized === 'artifacts') return 'artifacts';
  return null;
}

function artifactInputPath(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of ['file_path', 'filepath', 'path', 'filePath']) {
    if (typeof input[key] === 'string' && input[key].trim()) return input[key].trim();
  }
  return '';
}

function safeArtifactAction(input) {
  const raw = String(input?.action || input?.command || input?.operation || '').trim().toLowerCase();
  return ['publish', 'create', 'update', 'edit', 'view', 'open', 'download', 'share', 'export'].includes(raw)
    ? raw : raw ? 'other' : null;
}

function artifactRoutesInResultValue(value, state = { visited: 0, routes: new Map() }, depth = 0) {
  if (state.visited >= 300 || depth > 7 || value == null) return state;
  state.visited++;
  if (typeof value === 'string') {
    const raw = value.slice(0, 262144);
    const absoluteMatches = raw.match(/https:\/\/claude\.ai\/(?:code\/artifact|artifacts?)\/[a-z0-9_-]{1,128}\/?/ig) || [];
    const relativeSource = raw.replace(/https?:\/\/[^\s<>\"'`]+/ig, ' ');
    const matches = [
      ...absoluteMatches,
      ...(relativeSource.match(/(?<![a-z0-9:/.])\/(?:code\/artifact|artifacts?)\/[a-z0-9_-]{1,128}\/?/ig) || [])
    ];
    for (let candidate of matches) {
      candidate = candidate.replace(/[.,!?;:]+$/g, '');
      const details = claudeArtifactRouteDetails(candidate);
      if (details && !state.routes.has(details.canonicalUrl)) state.routes.set(details.canonicalUrl, details);
    }
    return state;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) artifactRoutesInResultValue(item, state, depth + 1);
    return state;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value).slice(0, 100)) {
      // Do not inspect binary-like or payload fields; textual result/URL fields
      // and nested structured content remain available for route extraction.
      if (/^(?:data|bytes|base64|file_text|html|source_code)$/i.test(key)) continue;
      artifactRoutesInResultValue(child, state, depth + 1);
    }
  }
  return state;
}

function discoverClaudeArtifactToolLinks(apiMessages) {
  const calls = [];
  const results = [];
  const fileCreates = new Map();
  const assistantTurnForApiIndex = new Map();
  const toolNameCounts = {};
  const artifactInputKeyCounts = {};
  let exportedTurnNumber = 0;
  const messages = Array.isArray(apiMessages) ? apiMessages : [];

  messages.forEach((message, messageIndex) => {
    const role = String(message?.sender || message?.role || '').toLowerCase();
    if (role === 'assistant' || role === 'user' || role === 'human') {
      exportedTurnNumber++;
      assistantTurnForApiIndex.set(messageIndex, role === 'assistant' ? exportedTurnNumber : null);
    }
    const content = Array.isArray(message?.content) ? message.content : [];
    for (const block of content) {
      if (block?.type === 'tool_use') {
        const name = String(block.name || '');
        const normalizedName = name.trim().toLowerCase();
        const nameBucket = ['artifact', 'artifacts', 'create_file', 'write_file', 'present_files', 'file_edit', 'edit_file'].includes(normalizedName) ? normalizedName : 'other';
        toolNameCounts[nameBucket] = (toolNameCounts[nameBucket] || 0) + 1;
        const toolKind = artifactToolNameKind(name);
        const input = block.input && typeof block.input === 'object' ? block.input : {};
        if (toolKind) {
          for (const key of Object.keys(input).slice(0, 40)) {
            const safeInputKey = /^[a-z][a-z0-9_]{0,40}$/i.test(key) ? key.toLowerCase() : 'other';
            artifactInputKeyCounts[safeInputKey] = (artifactInputKeyCounts[safeInputKey] || 0) + 1;
          }
        }
        const pathValue = artifactInputPath(input);
        if (/^(?:create_file|createfile|write_file|writefile)$/i.test(name) && pathValue) {
          const list = fileCreates.get(pathValue) || [];
          list.push({ messageIndex, input });
          fileCreates.set(pathValue, list);
        }
        if (!toolKind) continue;
        calls.push({
          toolKind,
          id: String(block.id || block.tool_use_id || ''),
          messageIndex,
          assistantTurnNumber: assistantTurnForApiIndex.get(messageIndex) || null,
          input,
          title: String(input.title || input.name || input.artifact_title || 'Claude Artifact').slice(0, 160),
          titlePresent: !!(input.title || input.name || input.artifact_title),
          filePath: pathValue,
          action: safeArtifactAction(input)
        });
      } else if (block?.type === 'tool_result') {
        results.push({
          toolUseId: String(block.tool_use_id || block.toolUseId || ''),
          content: block.content,
          isError: block.is_error === true,
          messageIndex
        });
      }
    }
  });

  const callsById = new Map();
  for (const call of calls) {
    if (!call.id) continue;
    const list = callsById.get(call.id) || [];
    list.push(call);
    callsById.set(call.id, list);
  }

  const routeCandidates = new Map();
  let matchedResultCount = 0;
  let resultsWithRouteCount = 0;
  let resultWithoutToolUseIdCount = 0;
  let ambiguousCallResultCount = 0;
  let sourceFileMatches = 0;
  const matchedArtifactCallIds = new Set();
  let artifactCallsWithId = 0;
  let artifactCallsWithoutId = 0;
  const callsByRoute = new Map();

  for (const call of calls) {
    if (call.id) artifactCallsWithId++;
    else artifactCallsWithoutId++;
  }

  for (const result of results) {
    if (!result.toolUseId) { resultWithoutToolUseIdCount++; continue; }
    const linkedCalls = callsById.get(result.toolUseId) || [];
    if (!linkedCalls.length) continue;
    if (linkedCalls.length !== 1) { ambiguousCallResultCount++; continue; }
    const call = linkedCalls[0];
    if (result.isError) continue;
    matchedResultCount++;
    matchedArtifactCallIds.add(call.id);
    const parsed = artifactRoutesInResultValue(result.content);
    if (!parsed.routes.size) continue;
    resultsWithRouteCount++;
    if (call.filePath && (fileCreates.get(call.filePath) || []).some(item => item.messageIndex <= call.messageIndex)) sourceFileMatches++;
    for (const route of parsed.routes.values()) {
      const existing = routeCandidates.get(route.canonicalUrl) || {
        ...route,
        title: call.title,
        titlePresent: call.titlePresent,
        action: call.action || 'publish',
        calls: [],
        messageNumbers: [],
        sourceFileMatched: false
      };
      existing.calls.push(call);
      if (!existing.titlePresent && call.titlePresent) {
        existing.title = call.title;
        existing.titlePresent = true;
      }
      if (call.assistantTurnNumber && !existing.messageNumbers.includes(call.assistantTurnNumber)) existing.messageNumbers.push(call.assistantTurnNumber);
      if (call.filePath && (fileCreates.get(call.filePath) || []).some(item => item.messageIndex <= call.messageIndex)) existing.sourceFileMatched = true;
      routeCandidates.set(route.canonicalUrl, existing);
      callsByRoute.set(route.canonicalUrl, (callsByRoute.get(route.canonicalUrl) || 0) + 1);
    }
  }

  const candidates = [...routeCandidates.values()];
  const selected = candidates.length === 1 ? candidates[0] : null;
  const uniqueMessageNumber = selected && selected.messageNumbers.length === 1 ? selected.messageNumbers[0] : null;
  const diagnostics = {
    schema: 'claude-artifact-tool-diagnostics@1',
    toolNameCounts,
    artifactInputKeyCounts,
    artifactToolUseCount: calls.length,
    artifactToolUseWithIdCount: artifactCallsWithId,
    artifactToolUseWithoutIdCount: artifactCallsWithoutId,
    toolResultsWithMatchingUseId: matchedResultCount,
    toolResultsWithoutUseId: resultWithoutToolUseIdCount,
    artifactToolUsesWithoutMatchedResult: calls.filter(call => !call.id || !matchedArtifactCallIds.has(call.id)).length,
    ambiguousToolUseIdMatches: ambiguousCallResultCount,
    toolResultsWithArtifactRoute: resultsWithRouteCount,
    distinctArtifactRouteCandidates: candidates.length,
    sourceFileMatches,
    selectedRouteAvailable: !!selected,
    selectedRouteFamily: selected?.routeFamily || null,
    selectedTitlePresent: !!selected?.titlePresent,
    selectedFilePathPresent: !!selected?.calls?.some(call => !!call.filePath),
    selectedSourceFileMatched: !!selected?.sourceFileMatched,
    selectedAction: selected?.action || null,
    selectedMessageAssociationAvailable: !!uniqueMessageNumber,
    resultRouteShapeCounts: candidates.reduce((out, candidate) => {
      out[candidate.routeFamily] = (out[candidate.routeFamily] || 0) + 1;
      return out;
    }, {})
  };

  return {
    candidate: selected ? {
      canonicalUrl: selected.canonicalUrl,
      routeFamily: selected.routeFamily,
      title: selected.title,
      titlePresent: selected.titlePresent,
      action: selected.action,
      messageNumber: uniqueMessageNumber,
      sourceFileMatched: selected.sourceFileMatched,
      matchedCallCount: selected.calls.length
    } : null,
    candidates,
    diagnostics
  };
}

function requestArtifactApiLinkFallback(apiMessages, domLinkDiscovery = null) {
  const discovered = discoverClaudeArtifactToolLinks(apiMessages);
  const candidate = discovered.candidate;
  const domMeta = domLinkDiscovery?.linkDiscovery || domLinkDiscovery || {};
  const bodyRouteTargets = Array.isArray(domLinkDiscovery?.bodyRouteTargets) ? domLinkDiscovery.bodyRouteTargets : [];
  const linkDiscovery = {
    schema: 'claude-artifact-link-discovery@2',
    status: candidate ? 'unique' : discovered.candidates.length > 1 ? 'ambiguous' : 'missing',
    source: candidate ? 'api-artifact-tool-result' : null,
    routeFamily: candidate?.routeFamily || null,
    sidebarAnchorCount: Number(domMeta?.sidebarAnchorCount) || 0,
    sidebarRouteCount: Number(domMeta?.sidebarRouteCount) || 0,
    bodyAnchorCount: Number(domMeta?.bodyAnchorCount) || 0,
    bodyRouteCount: Number(domMeta?.bodyRouteCount) || 0,
    actionControlCount: Number(domMeta?.actionControlCount) || 0,
    actionDirectRouteCount: Number(domMeta?.actionDirectRouteCount) || 0,
    actionPanelCount: Number(domMeta?.actionPanelCount) || 0,
    actionRouteCount: Number(domMeta?.actionRouteCount) || 0,
    actionLinkCount: Number(domMeta?.actionLinkCount) || 0,
    unresolvedActionCount: Number(domMeta?.unresolvedActionCount) || 0,
    ambiguousActionCount: Number(domMeta?.ambiguousActionCount) || 0,
    sameTargetAsMessageBody: candidate && bodyRouteTargets.length === 1 ? candidate.canonicalUrl === bodyRouteTargets[0] : null,
    apiArtifactToolUseCount: discovered.diagnostics.artifactToolUseCount,
    apiToolResultsMatched: discovered.diagnostics.toolResultsWithMatchingUseId,
    apiToolResultsWithArtifactRoute: discovered.diagnostics.toolResultsWithArtifactRoute,
    apiDistinctRouteCount: discovered.diagnostics.distinctArtifactRouteCandidates,
    apiSourceFileMatches: discovered.diagnostics.sourceFileMatches,
    apiMessageAssociationAvailable: !!candidate?.messageNumber,
    reason: candidate ? 'unique-api-artifact-tool-result-route'
      : discovered.candidates.length > 1 ? 'multiple-api-artifact-tool-result-routes'
        : discovered.diagnostics.artifactToolUseCount > 0 ? 'artifact-tool-result-route-not-found' : 'no-artifact-tool-use'
  };
  if (!candidate) return {
    attempted: discovered.diagnostics.artifactToolUseCount > 0,
    succeeded: false,
    linkFallbackUsed: false,
    artifactUrlAvailable: false,
    reason: linkDiscovery.reason,
    linkDiscovery,
    artifactToolDiagnostics: discovered.diagnostics
  };

  let conversationUrl = null;
  try {
    const url = new URL(location.href);
    url.hash = '';
    if (url.origin === 'https://claude.ai' && /^\/chat\//.test(url.pathname)) conversationUrl = url.href;
  } catch (_) {}
  return {
    attempted: true,
    succeeded: true,
    method: 'api-artifact-tool-result-link-only',
    contentType: null,
    htmlCharacters: 0,
    titleCharacters: candidate.title.length,
    elementCounts: {},
    candidateFrameCount: 0,
    messageAssociationMethod: candidate.messageNumber ? 'artifact-tool-use-result-id' : 'artifact-tool-result-supplemental',
    htmlAvailable: false,
    artifactUrlAvailable: true,
    conversationUrlAvailable: !!conversationUrl,
    linkFallbackUsed: true,
    reason: 'artifact-published-tool-result-route-recovered',
    linkDiscovery,
    artifactToolDiagnostics: discovered.diagnostics,
    artifactBlock: {
      kind: 'artifact_file',
      title: candidate.title,
      filename: 'claude-artifact.html',
      html: null,
      openUrl: candidate.canonicalUrl,
      conversationUrl,
      messageNumber: candidate.messageNumber,
      associationMethod: candidate.messageNumber ? 'artifact-tool-use-result-id' : 'artifact-tool-result-supplemental',
      captureMode: 'link-only',
      linkKind: 'artifact-card',
      routeFamily: candidate.routeFamily,
      cardActionKind: candidate.action || 'publish',
      cardLinkSource: 'api-artifact-tool-result',
      actionLinks: [],
      requireUniqueMessageAssociation: true
    }
  };
}

function artifactRoutesExposedByElement(element) {
  const routes = new Map();
  for (const attr of CLAUDE_ARTIFACT_ACTION_ROUTE_ATTRIBUTES) {
    const raw = element?.getAttribute?.(attr);
    for (const route of routeStringsFromActionAttribute(raw)) {
      if (!routes.has(route.canonicalUrl)) routes.set(route.canonicalUrl, { ...route, exposedBy: attr });
    }
  }
  // Inline onclick attributes are inspected as inert strings only. React/Vue
  // callbacks are not invoked or introspected, and no code is executed.
  const inlineAction = element?.getAttribute?.('onclick');
  for (const route of routeStringsFromActionAttribute(inlineAction)) {
    if (!routes.has(route.canonicalUrl)) routes.set(route.canonicalUrl, { ...route, exposedBy: 'onclick-route-literal' });
  }
  return [...routes.values()];
}

function findDomElementById(id) {
  const wanted = String(id || '').trim();
  if (!wanted) return null;
  try {
    const direct = document.getElementById?.(wanted);
    if (direct) return direct;
  } catch (_) {}
  return queryAllOpenShadow('[id]').find(node => node.getAttribute?.('id') === wanted) || null;
}

function controlledPanelElements(control) {
  const rawIds = [
    control?.getAttribute?.('aria-controls'), control?.getAttribute?.('aria-owns'),
    control?.getAttribute?.('data-controls'), control?.getAttribute?.('data-panel-id'),
    control?.getAttribute?.('data-target')
  ].filter(Boolean).join(' ');
  const ids = [...new Set(rawIds.split(/\s+/).map(value => value.replace(/^#/, '').trim()).filter(Boolean))];
  const panels = [];
  for (const id of ids) {
    const panel = findDomElementById(id);
    if (panel && !panels.includes(panel)) panels.push(panel);
  }

  // Some interfaces expose the reverse ARIA relationship: the open panel is
  // labelled by the control instead of being named in aria-controls.
  const controlId = String(control?.getAttribute?.('id') || '').trim();
  if (controlId) {
    for (const panel of queryAllOpenShadow('[aria-labelledby]')) {
      const labelledBy = String(panel.getAttribute?.('aria-labelledby') || '').split(/\s+/);
      if (labelledBy.includes(controlId) && !panels.includes(panel)) panels.push(panel);
    }
  }
  return panels;
}

function routesInsideAssociatedPanel(panel) {
  const candidates = [panel, ...queryAllOpenShadow(
    'a[href],[role="link"],[data-artifact-url],[data-href],[data-url],[data-target-url],[data-open-url],[data-route]', panel
  )];
  const routes = new Map();
  for (const element of candidates) {
    for (const route of artifactRoutesExposedByElement(element)) {
      if (!routes.has(route.canonicalUrl)) routes.set(route.canonicalUrl, route);
    }
  }
  return [...routes.values()];
}

function inspectArtifactCardAction(control) {
  const tag = String(control?.tagName || '').toLowerCase();
  const role = String(control?.getAttribute?.('role') || '').toLowerCase();
  if (tag === 'a') return null;
  const isInteractive = tag === 'button' || ['button', 'link', 'menuitem'].includes(role) ||
    control?.hasAttribute?.('onclick') || control?.hasAttribute?.('tabindex') ||
    CLAUDE_ARTIFACT_ACTION_ROUTE_ATTRIBUTES.some(attr => control?.hasAttribute?.(attr));
  if (!isInteractive) return null;
  const domContext = artifactElementDomContext(control);
  if (!domContext.isSidebar) return null;
  const card = artifactCardContainerForAction(control);
  const tokens = artifactActionTokens(control);
  const directRoutes = artifactRoutesExposedByElement(control);
  const explicitArtifactRoute = !!control?.hasAttribute?.('data-artifact-url');
  const actionLabelMatches = tokens.includes('artifact') ||
    (tokens.includes('html') && ['view', 'open', 'preview', 'link', 'download', 'publish'].some(token => tokens.includes(token))) ||
    ['view', 'open', 'preview', 'link', 'download', 'publish', 'share'].some(token => tokens.includes(token));
  // A generic route-bearing control elsewhere in the sidebar is not enough.
  // Require either the identifiable Artifact card context or the explicit
  // data-artifact-url contract on the control itself.
  if (!card && !explicitArtifactRoute) return null;
  if (!actionLabelMatches && !explicitArtifactRoute) return null;

  const panels = controlledPanelElements(control);
  const panelRoutes = new Map();
  for (const panel of panels) {
    for (const route of routesInsideAssociatedPanel(panel)) {
      if (!panelRoutes.has(route.canonicalUrl)) panelRoutes.set(route.canonicalUrl, route);
    }
  }
  const combinedRoutes = new Map();
  for (const route of directRoutes) combinedRoutes.set(route.canonicalUrl, { ...route, resolution: 'direct-action-attribute' });
  for (const route of panelRoutes.values()) {
    if (!combinedRoutes.has(route.canonicalUrl)) combinedRoutes.set(route.canonicalUrl, { ...route, resolution: 'associated-panel' });
  }
  const actionKind = artifactActionKindFromTokens(tokens);
  return {
    control, card,
    actionKind,
    directRoutes,
    panelRoutes: [...panelRoutes.values()],
    panelsFound: panels.length,
    routes: [...combinedRoutes.values()],
    resolution: combinedRoutes.size > 1 ? 'ambiguous' : combinedRoutes.size === 1
      ? [...combinedRoutes.values()][0].resolution : 'unresolved'
  };
}

function discoverClaudeArtifactDomLinks() {
  // Keep direct card anchors and secondary card actions separate. A card can
  // expose its own href plus a distinct "View HTML" action; these are two
  // legitimate targets, not an ambiguity between two cards.
  const sidebarAnchors = new Map(), body = new Map(), actionTargets = new Map();
  let sidebarAnchorCount = 0, bodyAnchorCount = 0;
  const addUnique = (map, route, candidate) => {
    const existing = map.get(route.canonicalUrl);
    if (!existing) map.set(route.canonicalUrl, { ...route, ...candidate });
    else if (candidate.source && existing.source !== candidate.source) {
      existing.sources = [...new Set([...(existing.sources || [existing.source]), candidate.source])];
    }
  };
  for (const anchor of queryAllOpenShadow('a[href]')) {
    const route = claudeArtifactRouteDetails(anchor.getAttribute?.('href'));
    if (!route) continue;
    const context = artifactAnchorDomContext(anchor);
    if (context.isSidebar) {
      sidebarAnchorCount++;
      addUnique(sidebarAnchors, route, { source: 'sidebar-card', element: anchor, title: artifactCardTitle(anchor), actionKind: null });
    } else if (context.isMessageBody) {
      bodyAnchorCount++;
      if (!body.has(route.canonicalUrl)) body.set(route.canonicalUrl, { ...route, source: 'message-body', element: anchor });
    }
  }

  const actionControls = queryAllOpenShadow(
    'button,[role="button"],[role="link"],[data-action],[onclick],[tabindex],[aria-haspopup],[data-controls],[data-panel-id],[data-artifact-url],[data-href],[data-url],[data-target-url],[data-open-url],[data-route]'
  );
  const actionSummaries = [];
  let actionDirectRouteCount = 0, actionPanelCount = 0, actionRouteCount = 0;
  let unresolvedActionCount = 0, ambiguousActionCount = 0, actionControlCount = 0;
  for (const control of actionControls) {
    const action = inspectArtifactCardAction(control);
    if (!action) continue;
    actionControlCount++;
    if (action.directRoutes.length) actionDirectRouteCount++;
    if (action.panelsFound) actionPanelCount++;
    if (action.resolution === 'unresolved') unresolvedActionCount++;
    if (action.resolution === 'ambiguous') ambiguousActionCount++;
    actionSummaries.push({
      actionKind: action.actionKind,
      resolution: action.resolution,
      directRouteCount: action.directRoutes.length,
      associatedPanelCount: action.panelsFound,
      associatedPanelRouteCount: action.panelRoutes.length,
      routeCount: action.routes.length,
      routeFamily: action.routes.length === 1 ? action.routes[0].routeFamily : null
    });
    // An ambiguous single control must not contribute an arbitrary URL. It
    // does not invalidate a separately unique direct card anchor, though.
    if (action.resolution !== 'ambiguous') {
      for (const route of action.routes) {
        actionRouteCount++;
        const source = route.resolution === 'associated-panel' ? 'sidebar-card-panel' : 'sidebar-card-action';
        const prior = actionTargets.get(route.canonicalUrl);
        if (!prior) {
          actionTargets.set(route.canonicalUrl, {
            ...route,
            source,
            actionKind: action.actionKind,
            actionKinds: [action.actionKind],
            title: artifactCardTitleFromNode(action.card || action.control)
          });
        } else {
          prior.actionKinds = [...new Set([...(prior.actionKinds || [prior.actionKind]), action.actionKind])];
          // Prefer the explicit attribute target source over a panel-discovered
          // duplicate, while retaining the distinct action labels.
          if (prior.source !== 'sidebar-card-action' && source === 'sidebar-card-action') prior.source = source;
        }
      }
    }
  }

  const sidebarRoutes = [...sidebarAnchors.values()];
  const actionRoutes = [...actionTargets.values()];
  const bodyRoutes = [...body.values()];
  const primaryCandidate = sidebarRoutes.length === 1 ? sidebarRoutes[0]
    : sidebarRoutes.length === 0 && actionRoutes.length === 1 && ambiguousActionCount === 0 ? actionRoutes[0]
      : null;
  const actionLinks = primaryCandidate
    ? actionRoutes.filter(route => route.canonicalUrl !== primaryCandidate.canonicalUrl).map(route => ({
        openUrl: route.canonicalUrl,
        actionKind: route.actionKind || 'artifact-action',
        source: route.source,
        routeFamily: route.routeFamily
      }))
    : [];
  const bodyTargetMatch = primaryCandidate && bodyRoutes.length === 1
    ? primaryCandidate.canonicalUrl === bodyRoutes[0].canonicalUrl
    : null;
  const actionOnlyAmbiguous = sidebarRoutes.length === 0 && (actionRoutes.length > 1 || ambiguousActionCount > 0);
  return {
    sidebarRoutes, actionRoutes, actionLinks, bodyRoutes, sidebarAnchorCount, bodyAnchorCount, bodyTargetMatch,
    actionControlCount, actionDirectRouteCount, actionPanelCount, actionRouteCount,
    unresolvedActionCount, ambiguousActionCount, actionSummaries: actionSummaries.slice(0, 40),
    primaryCandidate,
    actionOnlyAmbiguous
  };
}

// A card URL can be supplied by an anchor, a link-like action's explicit URL
// attribute, or a panel explicitly associated with that action via ARIA/data
// controls. We never click controls: that could navigate away or mutate Claude.
// React event handlers are not executed or inspected. If no target is exposed
// by DOM attributes or the associated panel, the action is recorded unresolved.
function requestArtifactLinkFallback(apiMessages) {
  const discovery = discoverClaudeArtifactDomLinks();
  const candidate = discovery.primaryCandidate;
  const hasDirectCardAmbiguity = discovery.sidebarRoutes.length > 1;
  const hasActionOnlyAmbiguity = discovery.actionOnlyAmbiguous;
  const linkDiscovery = {
    schema: 'claude-artifact-link-discovery@1',
    status: candidate ? 'unique' : (hasDirectCardAmbiguity || hasActionOnlyAmbiguity) ? 'ambiguous' : 'missing',
    source: candidate?.source || null,
    routeFamily: candidate?.routeFamily || null,
    sidebarAnchorCount: discovery.sidebarAnchorCount,
    sidebarRouteCount: discovery.sidebarRoutes.length,
    bodyAnchorCount: discovery.bodyAnchorCount,
    bodyRouteCount: discovery.bodyRoutes.length,
    actionControlCount: discovery.actionControlCount,
    actionDirectRouteCount: discovery.actionDirectRouteCount,
    actionPanelCount: discovery.actionPanelCount,
    actionRouteCount: discovery.actionRouteCount,
    actionLinkCount: discovery.actionLinks.length,
    unresolvedActionCount: discovery.unresolvedActionCount,
    ambiguousActionCount: discovery.ambiguousActionCount,
    sameTargetAsMessageBody: discovery.bodyTargetMatch,
    reason: hasDirectCardAmbiguity ? 'multiple-sidebar-artifact-routes'
      : hasActionOnlyAmbiguity ? 'multiple-sidebar-artifact-action-targets'
        : !candidate && discovery.unresolvedActionCount > 0 ? 'card-action-target-not-exposed'
          : !candidate ? 'no-sidebar-artifact-route' : 'unique-sidebar-artifact-target'
  };
  if (!candidate) {
    return {
      attempted: true, succeeded: false, linkFallbackUsed: false,
      artifactUrlAvailable: false, reason: linkDiscovery.reason, linkDiscovery,
      bodyRouteTargets: discovery.bodyRoutes.map(route => route.canonicalUrl)
    };
  }

  const rawAssociation = findFrameMessageAssociation(candidate.element, apiMessages);
  const association = rawAssociation && rawAssociation.messageRole === 'assistant' &&
    Number.isInteger(rawAssociation.messageNumber) &&
    ['unique-visible-text-anchor', 'assistant-dom-order'].includes(rawAssociation.matchMethod)
      ? rawAssociation : null;

  const conversationUrl = (() => {
    try {
      const url = new URL(location.href);
      url.hash = '';
      return url.origin === 'https://claude.ai' && /^\/chat\//.test(url.pathname) ? url.href : null;
    } catch (_) { return null; }
  })();
  const openUrl = candidate.canonicalUrl;
  const sourceMethod = candidate.source === 'sidebar-card-panel' ? 'dom-sidebar-artifact-panel-link-only'
    : candidate.source === 'sidebar-card-action' ? 'dom-sidebar-artifact-action-link-only'
      : 'dom-sidebar-artifact-card-link-only';
  return {
    attempted: true,
    succeeded: true,
    method: sourceMethod,
    contentType: null,
    htmlCharacters: 0,
    titleCharacters: 0,
    elementCounts: {},
    candidateFrameCount: 0,
    messageAssociationMethod: association?.matchMethod || 'sidebar-card-supplemental',
    htmlAvailable: false,
    artifactUrlAvailable: true,
    conversationUrlAvailable: !!conversationUrl,
    linkFallbackUsed: true,
    reason: 'artifact-frame-unavailable-sidebar-target-recovered',
    linkDiscovery,
    artifactBlock: {
      kind: 'artifact_file',
      title: candidate.title || artifactCardTitle(candidate.element),
      filename: 'claude-artifact.html',
      html: null,
      openUrl,
      conversationUrl,
      messageNumber: Number.isInteger(association?.messageNumber) ? association.messageNumber : null,
      associationMethod: association?.matchMethod || 'sidebar-card-supplemental',
      captureMode: 'link-only',
      linkKind: 'artifact-card',
      routeFamily: candidate.routeFamily,
      cardActionKind: candidate.actionKind || null,
      cardLinkSource: candidate.source,
      actionLinks: discovery.actionLinks,
      requireUniqueMessageAssociation: true
    },
    bodyRouteTargets: discovery.bodyRoutes.map(route => route.canonicalUrl)
  };
}

function combineArtifactLinkFallbacks(domResult, apiResult) {
  const domBlock = domResult?.artifactBlock || null;
  const apiBlock = apiResult?.artifactBlock || null;
  const domDiscovery = domResult?.linkDiscovery || {};
  const apiDiscovery = apiResult?.linkDiscovery || {};
  const apiDiagnostics = apiResult?.artifactToolDiagnostics || null;
  const mergedDiscovery = {
    ...domDiscovery,
    schema: 'claude-artifact-link-discovery@2',
    apiArtifactToolUseCount: Number(apiDiscovery.apiArtifactToolUseCount) || 0,
    apiToolResultsMatched: Number(apiDiscovery.apiToolResultsMatched) || 0,
    apiToolResultsWithArtifactRoute: Number(apiDiscovery.apiToolResultsWithArtifactRoute) || 0,
    apiDistinctRouteCount: Number(apiDiscovery.apiDistinctRouteCount) || 0,
    apiSourceFileMatches: Number(apiDiscovery.apiSourceFileMatches) || 0,
    apiMessageAssociationAvailable: !!apiDiscovery.apiMessageAssociationAvailable,
    apiRouteAvailable: !!apiBlock,
    apiRouteMatchesDom: null
  };
  const bodyTargets = Array.isArray(domResult?.bodyRouteTargets) ? domResult.bodyRouteTargets : [];
  if (apiBlock) mergedDiscovery.sameTargetAsMessageBody = bodyTargets.length === 1
    ? apiBlock.openUrl === bodyTargets[0] : (typeof domDiscovery.sameTargetAsMessageBody === 'boolean' ? domDiscovery.sameTargetAsMessageBody : null);

  if (domBlock && apiBlock) {
    const same = domBlock.openUrl === apiBlock.openUrl;
    mergedDiscovery.apiRouteMatchesDom = same;
    const actionLinks = [...(domBlock.actionLinks || [])];
    if (!same && !actionLinks.some(link => link.openUrl === apiBlock.openUrl)) {
      actionLinks.push({ openUrl: apiBlock.openUrl, actionKind: apiBlock.cardActionKind || 'publish', source: 'api-artifact-tool-result', routeFamily: apiBlock.routeFamily });
    }
    return {
      ...domResult,
      artifactToolDiagnostics: apiDiagnostics,
      linkDiscovery: mergedDiscovery,
      artifactBlock: { ...domBlock, actionLinks }
    };
  }
  if (domBlock) {
    return { ...domResult, artifactToolDiagnostics: apiDiagnostics, linkDiscovery: mergedDiscovery };
  }
  if (apiBlock) {
    // The API result is explicitly tied to the Artifact tool call by tool_use_id.
    // Do not override a genuinely ambiguous DOM result with an API guess.
    if (domDiscovery.status === 'ambiguous') {
      return {
        ...domResult,
        succeeded: false,
        artifactUrlAvailable: false,
        artifactToolDiagnostics: apiDiagnostics,
        linkDiscovery: { ...mergedDiscovery, reason: 'dom-ambiguous-api-route-not-selected' },
        reason: 'dom-ambiguous-api-route-not-selected'
      };
    }
    return {
      ...apiResult,
      artifactToolDiagnostics: apiDiagnostics,
      linkDiscovery: { ...mergedDiscovery, status: 'unique', source: 'api-artifact-tool-result', routeFamily: apiBlock.routeFamily, reason: 'unique-api-artifact-tool-result-route' }
    };
  }
  return { ...domResult, artifactToolDiagnostics: apiDiagnostics, linkDiscovery: mergedDiscovery };
}

async function requestArtifactHtmlFromChildFrame(iframeDiagnostics) {
  const reports = Array.isArray(iframeDiagnostics?.childFrameReports) ? iframeDiagnostics.childFrameReports : [];
  const candidates = reports.filter(report => {
    const origin = String(report?.origin || "");
    let host = "";
    try { host = new URL(origin).hostname.toLowerCase(); } catch (_) {}
    return Number(report?.frameId) > 0 && artifactFrameUuidFromHost(host) &&
      report?.artifactFrameDiagnostics?.candidateFrame === true &&
      Number(report?.artifactFrameDiagnostics?.bodyTextCharacters || 0) > 0;
  }).sort((a, b) => Number(b.artifactFrameDiagnostics?.bodyTextCharacters || 0) - Number(a.artifactFrameDiagnostics?.bodyTextCharacters || 0));
  if (!candidates.length) {
    return { attempted: true, succeeded: false, reason: "no-nonempty-artifact-frame-report", candidateFrameCount: 0, artifactBlock: null };
  }
  const candidate = candidates[0];
  try {
    const response = await browser.runtime.sendMessage({
      type: "CLAUDE_EXPORTER_CAPTURE_ARTIFACT_HTML",
      frameId: Number(candidate.frameId),
      origin: String(candidate.origin)
    });
    if (!response?.ok || typeof response.html !== "string" || !response.html.trim()) {
      return { attempted: true, succeeded: false, reason: String(response?.error || "artifact-frame-capture-not-available").slice(0, 120), candidateFrameCount: candidates.length, artifactBlock: null };
    }
    const html = response.html;
    const title = (() => {
      try { return new DOMParser().parseFromString(html, "text/html").title || "HTML Artifact"; }
      catch (_) { return "HTML Artifact"; }
    })();
    const cleanTitle = String(title).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "Claude Artifact";
    const canonicalArtifactUrl = typeof response.artifactUrl === "string" && /^https:\/\/claude\.ai\/code\/artifact\/[0-9a-f-]{36}$/i.test(response.artifactUrl) ? response.artifactUrl : null;
    const conversationUrl = (() => { try { const url = new URL(location.href); url.hash = ""; return url.href; } catch (_) { return null; } })();
    const messageAssociation = iframeDiagnostics?.topFrameIframes?.find(frame => frame?.srcOrigin === response.frameOrigin)?.messageAssociation || null;
    return {
      attempted: true, succeeded: true, method: String(response.captureMethod || "unknown"),
      contentType: String(response.responseContentType || "").slice(0, 120),
      htmlCharacters: Number(response.htmlCharacters) || html.length,
      titleCharacters: Number(response.titleCharacters) || cleanTitle.length,
      elementCounts: response.elementCounts && typeof response.elementCounts === "object" ? response.elementCounts : {},
      candidateFrameCount: candidates.length,
      messageAssociationMethod: messageAssociation?.matchMethod || null,
      htmlAvailable: true, artifactUrlAvailable: !!canonicalArtifactUrl, conversationUrlAvailable: !!conversationUrl,
      artifactBlock: {
        kind: "artifact_file", title: cleanTitle, filename: `${cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "claude-artifact"}.html`,
        html, openUrl: canonicalArtifactUrl, conversationUrl,
        messageNumber: Number.isInteger(messageAssociation?.messageNumber) ? messageAssociation.messageNumber : null,
        associationMethod: messageAssociation?.matchMethod || null
      }
    };
  } catch (error) {
    return { attempted: true, succeeded: false, reason: String(error?.message || error?.name || "artifact-frame-relay-failed").slice(0, 120), candidateFrameCount: candidates.length, artifactBlock: null };
  }
}

if (!CLAUDE_EXPORTER_IS_TOP_FRAME) {
  startArtifactHtmlCaptureResponder();
  startChildFrameDiagnosticReporter();
}

const CLAUDE_API = Object.freeze({
  organizations: "/api/organizations",
  conversation: (orgId, conversationId) =>
    `/api/organizations/${encodeURIComponent(orgId)}/chat_conversations/${encodeURIComponent(conversationId)}?tree=True&rendering_mode=messages&render_all_tools=true`
});

function cookieValue(name) {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(";")) {
    const item = part.trim();
    if (item.startsWith(prefix)) {
      try { return decodeURIComponent(item.slice(prefix.length)); }
      catch (_) { return item.slice(prefix.length); }
    }
  }
  return null;
}

function conversationIdFromPath() {
  const match = location.pathname.match(/^\/chat\/([0-9a-f-]{8,})(?:\/|$)/i);
  return match ? match[1] : null;
}

async function getJson(path) {
  const response = await fetch(path, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    headers: { Accept: "application/json" }
  });
  if (!response.ok) {
    const error = new Error(`Claude API returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function flattenMessages(messages) {
  const result = [];
  const seenObjects = new Set();
  const seenIds = new Set();
  const visit = (items) => {
    for (const message of items || []) {
      if (!message || typeof message !== "object" || seenObjects.has(message)) continue;
      seenObjects.add(message);
      const id = typeof message.uuid === "string" ? message.uuid : null;
      if (!id || !seenIds.has(id)) {
        result.push(message);
        if (id) seenIds.add(id);
      }
      if (Array.isArray(message.children)) visit(message.children);
    }
  };
  visit(messages);
  return result;
}

function selectActiveBranch(conversation, allMessages) {
  const leafId = conversation.current_leaf_message_uuid;
  if (!leafId) {
    return {
      messages: allMessages.slice().sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0)),
      method: "array-index-fallback"
    };
  }
  const byId = new Map(allMessages.filter(m => m && m.uuid).map(m => [m.uuid, m]));
  let current = byId.get(leafId);
  if (!current) return { messages: allMessages, method: "all-messages-fallback-leaf-not-found" };
  const chain = [];
  const seen = new Set();
  while (current && current.uuid && !seen.has(current.uuid)) {
    seen.add(current.uuid);
    chain.push(current);
    current = current.parent_message_uuid ? byId.get(current.parent_message_uuid) : null;
  }
  return chain.length
    ? { messages: chain.reverse(), method: "current-leaf-parent-chain" }
    : { messages: allMessages, method: "all-messages-fallback-empty-chain" };
}

function safeJson(value) {
  try { return JSON.stringify(value, null, 2); }
  catch (_) { return String(value); }
}

function safeHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value, "https://claude.ai");
    return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : null;
  } catch (_) { return null; }
}

function toDataUrl(blob, mimeType) {
  return blob.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const stride = 0x8000;
    for (let i = 0; i < bytes.length; i += stride) {
      binary += String.fromCharCode(...bytes.subarray(i, i + stride));
    }
    return `data:${mimeType || blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
  });
}

async function embedClaudeImage(url, warnings) {
  const safeUrl = safeHttpUrl(url);
  if (!safeUrl || new URL(safeUrl).origin !== location.origin) {
    warnings.push("An image reference was not embedded because it was not hosted on claude.ai.");
    return null;
  }
  try {
    const response = await fetch(safeUrl, { credentials: "include", cache: "no-store" });
    if (!response.ok) {
      warnings.push(`An image preview could not be loaded (HTTP ${response.status}).`);
      return null;
    }
    const blob = await response.blob();
    if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(blob.type.toLowerCase())) {
      warnings.push("An image preview with an unsupported media type was skipped.");
      return null;
    }
    if (blob.size > 12 * 1024 * 1024) {
      warnings.push("An image preview larger than 12 MB was skipped.");
      return null;
    }
    return await toDataUrl(blob, blob.type);
  } catch (_) {
    warnings.push("An image preview could not be embedded because the request failed.");
    return null;
  }
}

function basename(value) {
  const text = String(value || "").replace(/\\/g, "/");
  return text.slice(text.lastIndexOf("/") + 1);
}

function mergeMessageFiles(message) {
  const merged = new Map();
  for (const file of [
    ...(Array.isArray(message.files) ? message.files : []),
    ...(Array.isArray(message.files_v2) ? message.files_v2 : [])
  ]) {
    if (!file || typeof file !== "object") continue;
    const key = String(file.file_uuid || file.file_id || file.file_name || file.name || `anonymous-${merged.size}`);
    const previous = merged.get(key);
    if (!previous) merged.set(key, file);
    else {
      const score = value => [value.preview_asset?.url, value.preview_url, value.document_asset?.url, value.thumbnail_asset?.url, value.file_uuid].filter(Boolean).length;
      if (score(file) > score(previous)) merged.set(key, { ...previous, ...file });
    }
  }
  return [...merged.values()];
}

function sniffMime(bytes, fileName, declaredType) {
  const ext = String(fileName || "").match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() || "";
  const byExt = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", pdf: "application/pdf", html: "text/html", htm: "text/html"
  }[ext];
  // Claude's wiggle output listing can label generated binary files as text/plain.
  if (byExt && (!declaredType || ["text/plain", "application/octet-stream", "binary/octet-stream"].includes(String(declaredType).toLowerCase()))) return byExt;
  if (bytes?.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes?.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes?.length >= 6 && String.fromCharCode(...bytes.subarray(0, 3)) === "GIF") return "image/gif";
  if (bytes?.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (bytes?.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes?.length >= 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-") return "application/pdf";
  const declared = String(declaredType || "").split(";")[0].trim().toLowerCase();
  return declared && declared !== "application/octet-stream" ? declared : "application/octet-stream";
}

function normalizeMimeType(value, fileName) {
  const text = String(value || "").split(";")[0].trim().toLowerCase();
  if (text === "pdf" || text === "application/x-pdf") return "application/pdf";
  if (text.startsWith("image/") || text === "application/pdf") return text;
  const ext = String(fileName || "").match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() || "";
  const byExt = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", pdf: "application/pdf", html: "text/html", htm: "text/html" };
  return byExt[ext] || text || "application/octet-stream";
}

function bytesToDataUrl(buffer, mimeType) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  const stride = 0x8000;
  for (let i = 0; i < bytes.length; i += stride) binary += String.fromCharCode(...bytes.subarray(i, i + stride));
  return `data:${mimeType || "application/octet-stream"};base64,${btoa(binary)}`;
}

function utf8Base64(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function svgWidgetToDataUrl(source) {
  if (typeof source !== "string" || !/<svg\b/i.test(source)) return null;
  try {
    const parser = new DOMParser();
    let doc = parser.parseFromString(source, "image/svg+xml");
    let svg = doc.documentElement?.localName?.toLowerCase() === "svg" ? doc.documentElement : null;
    if (!svg) {
      doc = parser.parseFromString(source, "text/html");
      svg = doc.querySelector("svg");
    }
    if (!svg) return null;
    const allowed = new Set(["svg", "g", "path", "rect", "line", "polyline", "polygon", "circle", "ellipse", "text", "tspan", "defs", "marker", "clippath", "mask", "lineargradient", "radialgradient", "stop", "title", "desc", "style", "use", "pattern", "filter", "fegaussianblur", "feoffset", "feblend", "femerge", "femergenode"]);
    const hasUnsafeSvgReference = value => {
      const text = String(value || "");
      if (/javascript:|data:text\/html|expression\s*\(|@import|https?:|\bfile:/i.test(text)) return true;
      for (const match of text.matchAll(/url\(\s*(['\"]?)(.*?)\1\s*\)/gi)) {
        const target = String(match[2] || "").trim();
        if (!/^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(target)) return true;
      }
      return false;
    };
    const nodes = [svg, ...Array.from(svg.querySelectorAll("*"))];
    for (const node of nodes.slice(1)) {
      if (!allowed.has(String(node.localName || node.tagName).toLowerCase())) { node.remove(); continue; }
      for (const attr of Array.from(node.attributes || [])) {
        const name = attr.name.toLowerCase();
        const value = String(attr.value || "");
        if (name.startsWith("on") || hasUnsafeSvgReference(value)) {
          node.removeAttribute(attr.name); continue;
        }
        if ((name === "href" || name.endsWith(":href")) && !value.startsWith("#")) node.removeAttribute(attr.name);
      }
      if (String(node.localName).toLowerCase() === "style" && hasUnsafeSvgReference(node.textContent || "")) node.remove();
    }
    for (const attr of Array.from(svg.attributes || [])) {
      const name = attr.name.toLowerCase(), value = String(attr.value || "");
      if (name.startsWith("on") || hasUnsafeSvgReference(value)) svg.removeAttribute(attr.name);
    }
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    if (!svg.getAttribute("viewBox")) {
      const w = Number.parseFloat(svg.getAttribute("width")) || 680;
      const h = Number.parseFloat(svg.getAttribute("height")) || 500;
      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    }
    const viewBox = String(svg.getAttribute("viewBox") || "0 0 680 500").trim().split(/[ ,]+/).map(Number);
    const width = viewBox.length === 4 && viewBox[2] > 0 ? viewBox[2] : 680;
    const height = viewBox.length === 4 && viewBox[3] > 0 ? viewBox[3] : 500;
    if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(svg.getAttribute("width") || "")) svg.setAttribute("width", String(width));
    if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(svg.getAttribute("height") || "")) svg.setAttribute("height", String(height));
    if (!svg.querySelector("style")) {
      const style = doc.createElementNS("http://www.w3.org/2000/svg", "style");
      style.textContent = ".box{fill:#fff;stroke:#d6d9dd;stroke-width:1}.th{fill:#222;font-family:Arial,sans-serif;font-size:16px;font-weight:700}.ts{fill:#686d73;font-family:Arial,sans-serif;font-size:11px}.t{fill:#34383d;font-family:Arial,sans-serif;font-size:13px}text{font-family:Arial,sans-serif}";
      svg.insertBefore(style, svg.firstChild);
    }
    const title = svg.querySelector("title")?.textContent?.trim() || "Generated Claude diagram";
    const serialized = new XMLSerializer().serializeToString(svg);
    return { dataUrl: `data:image/svg+xml;base64,${utf8Base64(serialized)}`, width, height, title };
  } catch (_) { return null; }
}

function decodeImageDataUrlSvg(dataUrl) {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  try {
    const text = /;base64/i.test(header)
      ? new TextDecoder().decode(Uint8Array.from(atob(payload), c => c.charCodeAt(0)))
      : decodeURIComponent(payload);
    return svgWidgetToDataUrl(text)?.dataUrl || null;
  } catch (_) { return null; }
}

function decodeDataUrlText(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  try {
    if (/;base64/i.test(header)) {
      const binary = atob(payload.replace(/\s+/g, ""));
      const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }
    return decodeURIComponent(payload);
  } catch (_) { return null; }
}

function widgetImageSource(raw) {
  const src = String(raw || "").trim();
  if (!src) return null;
  const dataMatch = src.match(/^data:(image\/(?:png|jpe?g|jpg|gif|webp|bmp|svg\+xml))(?:;([^,]*))?,(.*)$/is);
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase().replace("image/jpg", "image/jpeg");
    const meta = dataMatch[2] || "";
    const payload = dataMatch[3] || "";
    if (payload.length > 24 * 1024 * 1024) return null;
    if (mime === "image/svg+xml") {
      const normalized = decodeImageDataUrlSvg(src);
      return normalized ? { dataUrl: normalized, mimeType: mime } : null;
    }
    const normalizedPayload = /base64/i.test(meta) ? payload.replace(/\s+/g, "") : payload;
    const dataUrl = `data:${mime}${meta ? `;${meta}` : ""},${normalizedPayload}`;
    return { dataUrl, mimeType: mime };
  }
  const url = safeHttpUrl(src);
  return url ? { url, mimeType: "" } : null;
}

function extractWidgetImageItems(source, title) {
  if (typeof source !== "string" || !source.trim()) return [];
  const maxItems = 16;
  const items = [];
  const visited = new Set();
  const parseHtml = (html, depth = 0) => {
    if (depth > 2 || items.length >= maxItems) return;
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const img of Array.from(doc.querySelectorAll("img"))) {
      if (items.length >= maxItems) break;
      const rawSrc = img.getAttribute("src") || img.getAttribute("data-src") || img.getAttribute("data-original") || "";
      const sourceInfo = widgetImageSource(rawSrc);
      if (!sourceInfo) continue;
      const key = sourceInfo.dataUrl || sourceInfo.url;
      if (!key || visited.has(key)) continue;
      visited.add(key);
      const figure = img.closest("figure");
      const caption = figure?.querySelector("figcaption")?.textContent?.trim()
        || img.getAttribute("alt")?.trim()
        || img.getAttribute("title")?.trim()
        || `${title || "Generated image"} ${items.length + 1}`;
      items.push({
        name: caption,
        caption,
        mimeType: sourceInfo.mimeType,
        dataUrl: sourceInfo.dataUrl || null,
        url: sourceInfo.url || null,
        width: Number(img.getAttribute("width")) || null,
        height: Number(img.getAttribute("height")) || null
      });
    }
    for (const frame of Array.from(doc.querySelectorAll("iframe[srcdoc]"))) {
      if (items.length >= maxItems) break;
      const srcdoc = frame.getAttribute("srcdoc");
      if (srcdoc) parseHtml(srcdoc, depth + 1);
    }
    if (!items.length) {
      for (const svgNode of Array.from(doc.querySelectorAll("svg"))) {
        if (items.length >= maxItems) break;
        const serialized = new XMLSerializer().serializeToString(svgNode);
        const safe = svgWidgetToDataUrl(serialized);
        if (!safe || visited.has(safe.dataUrl)) continue;
        visited.add(safe.dataUrl);
        const caption = svgNode.querySelector("title")?.textContent?.trim() || `${title || "Claude diagram"} ${items.length + 1}`;
        items.push({ name: caption, caption, mimeType: "image/svg+xml", dataUrl: safe.dataUrl, width: safe.width, height: safe.height });
      }
    }
  };
  const htmlCandidates = [source];
  const decodeEscapedHtml = value => String(value || "")
    .replace(/\\u003c/gi, "<").replace(/\\u003e/gi, ">")
    .replace(/\\u0026/gi, "&").replace(/\\u0022/gi, '"')
    .replace(/\\x3c/gi, "<").replace(/\\x3e/gi, ">");
  const decodedCandidate = decodeEscapedHtml(source);
  if (decodedCandidate !== source) htmlCandidates.push(decodedCandidate);
  for (const candidate of htmlCandidates) parseHtml(candidate);
  if (!items.length) {
    // Some widget implementations keep HTML inside JavaScript strings instead
    // of returning a standalone HTML document. Recover only explicit image
    // data URLs; never execute widget code or fetch arbitrary external URLs.
    const dataUrlRegex = /data:(image\/(?:png|jpe?g|jpg|gif|webp|bmp|svg\+xml))(?:;[^,]*)?;base64,([A-Za-z0-9+/=\r\n]+)/gi;
    let match;
    while ((match = dataUrlRegex.exec(decodedCandidate)) && items.length < maxItems) {
      const rawDataUrl = match[0].replace(/\s+/g, "");
      const sourceInfo = widgetImageSource(rawDataUrl);
      if (!sourceInfo?.dataUrl || visited.has(sourceInfo.dataUrl)) continue;
      visited.add(sourceInfo.dataUrl);
      const mime = sourceInfo.mimeType;
      const label = mime === "image/svg+xml" ? "SVG" : mime === "image/png" ? "PNG" : mime === "image/bmp" ? "BMP" : mime === "image/jpeg" ? "JPG" : mime.split("/").pop().toUpperCase();
      items.push({ name: `${title || "Generated image"} ${label}`, caption: `${label} image`, mimeType: mime, dataUrl: sourceInfo.dataUrl, width: null, height: null });
    }
  }
  if (!items.length && /<svg\b/i.test(decodedCandidate)) {
    const safe = svgWidgetToDataUrl(decodedCandidate);
    if (safe) items.push({ name: safe.title || title || "Claude diagram", caption: safe.title || title || "Claude diagram", mimeType: "image/svg+xml", dataUrl: safe.dataUrl, width: safe.width, height: safe.height });
  }
  return items;
}

function widgetBlocksFromCode(source, title, assetContext) {
  if (typeof source !== "string" || !source.trim()) return [];
  const stats = assetContext?.stats;
  if (stats) stats.visualWidgetsSeen = (stats.visualWidgetsSeen || 0) + 1;
  const allItems = extractWidgetImageItems(source, title);
  if (stats) {
    stats.widgetImagesFound = (stats.widgetImagesFound || 0) + allItems.length;
    stats.widgetImagesEmbedded = (stats.widgetImagesEmbedded || 0) + allItems.filter(item => !!item.dataUrl).length;
  }
  const items = allItems.filter(item => !(item.dataUrl && assetContext?.presentedDataUrls?.has(item.dataUrl)));
  if (stats) stats.widgetImagesDuplicateOfPresentedFiles = (stats.widgetImagesDuplicateOfPresentedFiles || 0) + Math.max(0, allItems.length - items.length);
  if (items.length > 1) {
    if (stats) stats.imageGalleriesCreated = (stats.imageGalleriesCreated || 0) + 1;
    return [{ kind: "image_gallery", title: title || "Claude visual", items, columns: 2 }];
  }
  if (items.length === 1) return [{ kind: "image", ...items[0] }];
  return [];
}

function collectReferencedSandboxFiles(messages) {
  const paths = new Set(), names = new Set(), presentedPaths = new Set();
  const addPath = (value, presented = false) => {
    if (typeof value !== "string") return;
    const p = value.trim();
    if (p.startsWith("/mnt/user-data/uploads/") || p.startsWith("/mnt/user-data/outputs/")) {
      paths.add(p);
      if (presented) presentedPaths.add(p);
    }
  };
  const addName = value => {
    if (typeof value !== "string" || !value.trim()) return;
    const n = basename(value.trim());
    if (n) names.add(n.toLocaleLowerCase());
  };
  const scanToolResult = (value, depth = 0) => {
    if (!value || depth > 6) return;
    if (Array.isArray(value)) { value.forEach(child => scanToolResult(child, depth + 1)); return; }
    if (typeof value !== "object") return;
    addPath(value.file_path || value.filePath || value.path || value.source?.file_path || value.source?.path);
    addName(value.name || value.file_name || value.filename);
    if (Array.isArray(value.content)) scanToolResult(value.content, depth + 1);
    if (Array.isArray(value.items)) scanToolResult(value.items, depth + 1);
    if (Array.isArray(value.images)) scanToolResult(value.images, depth + 1);
  };
  for (const message of messages || []) {
    const attachmentRows = Array.isArray(message.attachments) ? message.attachments : [];
    const fileRows = Array.isArray(message.files) ? message.files : [];
    const fileRowsV2 = Array.isArray(message.files_v2) ? message.files_v2 : [];
    for (const f of [...attachmentRows, ...fileRows, ...fileRowsV2]) {
      addPath(f?.path || f?.file_path);
      addName(f?.file_name || f?.name);
    }
    for (const block of message.content || []) {
      if (block?.type === "tool_use") {
        const input = block.input || {};
        const isPresentFiles = /^present_files$/i.test(String(block.name || ""));
        for (const path of Array.isArray(input.filepaths) ? input.filepaths : []) {
          if (typeof path === "string") {
            addPath(path, isPresentFiles);
            addName(path);
          } else if (path && typeof path === "object") {
            const value = path.file_path || path.path;
            addPath(value, isPresentFiles);
            addName(value || path.file_name || path.name);
          }
        }
        const directPath = input.file_path || input.path;
        addPath(directPath, isPresentFiles);
        addName(directPath);
      }
      if (block?.type === "tool_result") scanToolResult(block.content);
    }
  }
  return { paths, names, presentedPaths };
}

function galleryCaptionForFile(filename, mimeType) {
  const ext = String(filename || "").split(".").pop().toLowerCase();
  const labels = { svg: "SVG — vector image", png: "PNG — raster image", bmp: "BMP — raster image", jpg: "JPG — raster image", jpeg: "JPG — raster image", gif: "GIF image", webp: "WebP image" };
  return labels[ext] || String(mimeType || "Image");
}

function assetsForPresentedFiles(filepaths, assetContext, title) {
  const images = [], other = [], seen = new Set();
  for (const value of Array.isArray(filepaths) ? filepaths : []) {
    const asset = findSandboxAsset(assetContext, value);
    if (!asset) {
      const filename = basename(value);
      const ext = filename.match(/\.([a-z0-9]{1,10})$/i)?.[1]?.toLowerCase() || '';
      const isImage = /^(?:png|jpe?g|gif|webp|bmp|svg|tiff?)$/.test(ext);
      if (!isImage) {
        const inferredMime = ext === 'pdf' ? 'application/pdf' : /^(?:html?|htm)$/.test(ext) ? 'text/html' : 'application/octet-stream';
        other.push({
          name: filename || 'Unavailable file', mimeType: inferredMime, size: null,
          dataUrl: null, downloadUrl: null, source: 'present_files', downloadSource: null,
          downloadIsDirect: false,
          downloadUnavailableReason: assetContext.failuresByPath?.get(value) || 'Claude did not return a verified file route. No URL was generated.'
        });
      }
      continue;
    }
    const key = asset.path || asset.dataUrl || asset.filename;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    assetContext.presentedPaths?.add(asset.path);
    assetContext.presentedBasenames?.add(String(asset.filename || "").replace(/\.[^.]+$/, "").toLocaleLowerCase());
    asset.presented = true;
    if (asset.mimeType.startsWith("image/")) {
      let dataUrl = asset.dataUrl;
      if (asset.mimeType === "image/svg+xml") dataUrl = decodeImageDataUrlSvg(dataUrl) || null;
      if (dataUrl) {
        images.push({ name: asset.filename, caption: galleryCaptionForFile(asset.filename, asset.mimeType), mimeType: asset.mimeType, dataUrl, url: asset.downloadUrl || null, width: null, height: null });
        assetContext.presentedDataUrls?.add(dataUrl);
        assetContext.stats.presentFilesImagesEmbedded++;
      }
    } else {
      other.push({ name: asset.filename, mimeType: asset.mimeType, size: asset.size, dataUrl: asset.dataUrl, downloadUrl: asset.downloadUrl, downloadSource: asset.downloadSource || null, downloadIsDirect: asset.downloadIsDirect === true, source: "present_files" });
      assetContext.stats.presentFilesOtherAssets++;
    }
    assetContext.stats.presentFilesAssetsMatched++;
  }

  // Prefer the original generated HTML gallery when available. Its embedded
  // data URLs preserve all four representations even if separate file cards
  // could not be downloaded independently.
  const htmlAssets = (Array.isArray(filepaths) ? filepaths : [])
    .map(value => findSandboxAsset(assetContext, value))
    .filter(asset => asset && /\.html?$/i.test(asset.filename || "") && asset.dataUrl);
  for (const htmlAsset of htmlAssets) {
    const html = decodeDataUrlText(htmlAsset.dataUrl);
    if (!html) continue;
    const htmlImages = extractWidgetImageItems(html, title || htmlAsset.filename);
    for (const item of htmlImages) {
      const imageKey = item.dataUrl || item.url;
      if (!imageKey || images.some(existing => (existing.dataUrl || existing.url) === imageKey)) continue;
      images.push(item);
      if (item.dataUrl) assetContext.presentedDataUrls?.add(item.dataUrl);
    }
    if (htmlImages.length > 1) {
      assetContext.stats.htmlAssetGalleriesCreated++;
      break;
    }
  }

  const blocks = [];
  if (images.length > 1) {
    blocks.push({ kind: "image_gallery", title: title || "Files presented by Claude", items: images, columns: 2, source: "present_files" });
    assetContext.stats.imageGalleriesCreated++;
  } else if (images.length === 1) blocks.push({ kind: "image", ...images[0], source: "present_files" });
  if (other.length) blocks.push({ kind: "attachments", items: other });
  return blocks;
}

function findSandboxAsset(assetContext, pathOrName) {
  if (!assetContext || !pathOrName) return null;
  const value = String(pathOrName);
  return assetContext.byPath.get(value) || assetContext.byName.get(basename(value).toLocaleLowerCase()) || null;
}

function encodeClaudeVarint(value) {
  const out = [];
  let number = Math.max(0, Number(value) || 0);
  while (number >= 0x80) {
    out.push((number & 0x7f) | 0x80);
    number = Math.floor(number / 128);
  }
  out.push(number);
  return out;
}

function encodeClaudeStringField(field, value) {
  const bytes = new TextEncoder().encode(String(value));
  return [(field << 3) | 2, ...encodeClaudeVarint(bytes.length), ...bytes];
}

function buildClaudeTimelineRequestBody(conversationId, timeZone = 'UTC') {
  // Mirrors the request the Claude web app uses for ConversationService/StreamTimeline.
  const message = [
    ...encodeClaudeStringField(1, conversationId),
    0x18, 0x01,
    0x22, 0x02, 0x30, 0x01,
    ...encodeClaudeStringField(5, 'en-US'),
    0x30, 0x01,
    ...encodeClaudeStringField(8, timeZone)
  ];
  const frame = new Uint8Array(5 + message.length);
  new DataView(frame.buffer).setUint32(1, message.length);
  frame.set(message, 5);
  return frame;
}

async function readClaudeTimelineFrames(body, options = {}) {
  if (!body || typeof body.getReader !== 'function') return [];
  const idleMs = Number(options.idleMs) || 1000;
  const maxMs = Number(options.maxMs) || 12000;
  const reader = body.getReader();
  const frames = [];
  let buffer = new Uint8Array(0);
  const started = Date.now();
  let lastData = 0;
  try {
    for (;;) {
      const elapsed = Date.now() - started;
      const wait = lastData ? Math.min(idleMs, maxMs - elapsed) : maxMs - elapsed;
      if (wait <= 0) break;
      let timer;
      const chunk = await Promise.race([
        reader.read(),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), wait); })
      ]);
      clearTimeout(timer);
      if (chunk === null || chunk.done) break;
      const joined = new Uint8Array(buffer.length + chunk.value.length);
      joined.set(buffer);
      joined.set(chunk.value, buffer.length);
      buffer = joined;
      let ended = false;
      while (buffer.length >= 5) {
        const length = new DataView(buffer.buffer, buffer.byteOffset).getUint32(1);
        if (buffer.length < 5 + length) break;
        const flags = buffer[0] || 0;
        const payload = buffer.slice(5, 5 + length);
        buffer = buffer.slice(5 + length);
        if (flags & 0x02) { ended = true; break; }
        if (length > 4) {
          frames.push(payload);
          lastData = Date.now();
        }
      }
      if (ended) break;
    }
  } finally {
    try { await reader.cancel(); } catch (_) {}
  }
  return frames;
}

function claudeProtoFields(bytes) {
  const fields = [];
  let index = 0;
  const readVarint = () => {
    let result = 0, multiplier = 1;
    for (let n = 0; n < 10; n++) {
      if (index >= bytes.length) return null;
      const byte = bytes[index++];
      result += (byte & 0x7f) * multiplier;
      if (byte < 0x80) return result;
      multiplier *= 128;
    }
    return null;
  };
  while (index < bytes.length) {
    const tag = readVarint();
    if (tag === null) return null;
    const number = Math.floor(tag / 8), wire = tag % 8;
    if (!number) return null;
    if (wire === 0) {
      if (readVarint() === null) return null;
      fields.push({ number });
    } else if (wire === 1 || wire === 5) {
      index += wire === 1 ? 8 : 4;
      if (index > bytes.length) return null;
      fields.push({ number });
    } else if (wire === 2) {
      const length = readVarint();
      if (length === null || length < 0 || index + length > bytes.length) return null;
      fields.push({ number, bytes: bytes.subarray(index, index + length) });
      index += length;
    } else return null;
  }
  return fields;
}

function parseClaudeTimelineFileCopies(frames) {
  const copies = new Map();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const fileRoutePattern = /^\/api\/organizations\/[0-9a-f-]{8,}\/files\/([0-9a-f-]{8,})\/contents$/i;
  const isCleanSandboxPath = value => value.startsWith('/mnt/user-data/') && value.length > 15 && ![...value].some(ch => ch.charCodeAt(0) < 0x20);
  const walk = (fields, size, depth) => {
    const loose = { paths: [], copies: [] };
    for (const field of fields || []) {
      if (!field.bytes) continue;
      let value = null;
      if (field.bytes.length < 2048) {
        try { value = decoder.decode(field.bytes); } catch (_) {}
      }
      if (value !== null && isCleanSandboxPath(value)) {
        loose.paths.push(value);
        continue;
      }
      let match = value === null ? null : value.match(fileRoutePattern);
      if (match) {
        loose.copies.push(match[1]);
        continue;
      }
      if (value !== null && /^https:\/\/claude\.ai/i.test(value)) {
        try {
          const route = new URL(value);
          match = route.pathname.match(fileRoutePattern);
          if (route.origin === location.origin && match) {
            loose.copies.push(match[1]);
            continue;
          }
        } catch (_) {}
      }
      if (depth < 48 && field.bytes.length > 1) {
        const nested = claudeProtoFields(field.bytes);
        if (nested?.length) {
          const inner = walk(nested, field.bytes.length, depth + 1);
          loose.paths.push(...inner.paths);
          loose.copies.push(...inner.copies);
        }
      }
    }
    const paths = [...new Set(loose.paths)];
    if (size <= 4096 && paths.length === 1 && loose.copies.length) {
      const list = copies.get(paths[0]) || [];
      for (const uuid of loose.copies) if (!list.includes(uuid)) list.push(uuid);
      copies.set(paths[0], list);
      return { paths: [], copies: [] };
    }
    return loose;
  };
  for (const frame of frames || []) {
    const fields = claudeProtoFields(frame);
    if (fields) walk(fields, frame.length, 0);
  }
  return copies;
}

async function fetchClaudeTimelineFileCopies(conversationId) {
  const timeZone = (() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
    catch (_) { return 'UTC'; }
  })();
  const response = await fetch('/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/StreamTimeline', {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'content-type': 'application/connect+proto',
      'connect-protocol-version': '1'
    },
    body: buildClaudeTimelineRequestBody(conversationId, timeZone)
  });
  if (!response.ok || !response.body) throw new Error(`Claude timeline returned HTTP ${response.status || 0}`);
  const frames = await readClaudeTimelineFrames(response.body);
  return parseClaudeTimelineFileCopies(frames);
}

async function fetchWiggleAssets(orgId, conversationId, messages, warnings) {
  const stats = {
    listingAttempted: false, listingFailed: false, referencedPathCount: 0, referencedNameCount: 0,
    listedFiles: 0, referencedFiles: 0, downloadedFiles: 0, imagesDownloaded: 0, pdfsDownloaded: 0,
    otherFilesDownloaded: 0, failedDownloads: 0, failedFileExtensions: {}, failedHttpStatuses: {},
    skippedForSize: 0, imagePayloadUnavailable: 0, imageGalleryWithoutPayload: 0, visualWidgetsSeen: 0,
    widgetImagesFound: 0, widgetImagesEmbedded: 0, widgetImagesSkipped: 0, imageGalleriesCreated: 0,
    widgetImagesDuplicateOfPresentedFiles: 0, presentFilesCalls: 0, presentFilesAssetsMatched: 0,
    presentFilesImagesEmbedded: 0, presentFilesOtherAssets: 0, htmlAssetGalleriesCreated: 0,
    iframeAssetsCaptured: 0, iframeAssetsEmbedded: 0, iframeAssetsAssociated: 0,
    iframeAssetsUnassociated: 0, iframeAssetsDuplicate: 0,
    savedCopiesLookupAttempted: false, savedCopiesLookupFailed: false, savedCopiesFound: 0, savedCopyFilesRecovered: 0,
    savedCopyFailures: 0, presentFilesPathCount: 0, wiggleFallbackAttempted: 0,
    wiggleFallbackSucceeded: 0, fileLinksRecovered: 0, fileLinksUnavailable: 0
  };
  const context = {
    byPath: new Map(), byName: new Map(), presentedPaths: new Set(), presentedBasenames: new Set(),
    presentedDataUrls: new Set(), failuresByPath: new Map(), resolutionByPath: new Map(), stats
  };
  const refs = collectReferencedSandboxFiles(messages);
  stats.referencedPathCount = refs.paths.size;
  stats.referencedNameCount = refs.names.size;
  stats.presentFilesPathCount = refs.presentedPaths?.size || 0;
  if (!orgId || (!refs.paths.size && !refs.names.size)) return context;

  const pathMetadata = new Map();
  let paths = [...refs.paths];
  const coveredNames = new Set(paths.map(path => basename(path).toLocaleLowerCase()));
  const namesWithoutPaths = [...refs.names].filter(name => !coveredNames.has(name));

  // A path supplied by present_files (or another explicit file reference) is
  // authoritative. Only consult wiggle/list-files when we have names but no
  // corresponding sandbox path to resolve.
  if (namesWithoutPaths.length) {
    stats.listingAttempted = true;
    try {
      const listing = await getJson(`/api/organizations/${encodeURIComponent(orgId)}/conversations/${encodeURIComponent(conversationId)}/wiggle/list-files?prefix=`);
      const metadata = Array.isArray(listing?.files_metadata) ? listing.files_metadata : [];
      stats.listedFiles = metadata.length;
      for (const meta of metadata) {
        const path = String(meta?.path || '');
        if (!path || !namesWithoutPaths.includes(basename(path).toLocaleLowerCase())) continue;
        pathMetadata.set(path, meta);
        if (!refs.paths.has(path)) paths.push(path);
      }
    } catch (_) {
      stats.listingFailed = true;
    }
  }
  paths = [...new Set(paths)].filter(path =>
    path.startsWith('/mnt/user-data/uploads/') || path.startsWith('/mnt/user-data/outputs/'));
  stats.referencedFiles = paths.length;

  const skippedPaths = new Set();
  const processedPaths = paths.slice(0, 40);
  const errorsByPath = new Map();
  let totalBytes = 0;
  const rememberError = (path, stage, error) => {
    const list = errorsByPath.get(path) || [];
    const status = Number(error?.status) || Number(String(error?.message || '').match(/HTTP\s+(\d{3})/i)?.[1]) || null;
    list.push({ stage, status, kind: status ? `http-${status}` : (String(error?.name || '').toLowerCase() === 'typeerror' ? 'network-error' : 'request-failed') });
    errorsByPath.set(path, list);
    return status;
  };
  const reasonForPath = path => {
    const errors = errorsByPath.get(path) || [];
    const saved = errors.find(item => item.stage === 'saved-copy');
    const wiggle = errors.find(item => item.stage === 'wiggle');
    const savedCopyKnown = (savedCopies.get(path) || []).length > 0;
    if (!saved && !wiggle && !savedCopyKnown) return stats.savedCopiesLookupFailed ? 'StreamTimeline lookup failed; no saved-copy UUID was returned and no verified download route was available.' : 'No saved-copy UUID was returned and no verified download route was available.';
    const parts = [];
    if (saved) parts.push(`saved-copy route ${saved.kind}`);
    else if (!savedCopyKnown && stats.savedCopiesLookupFailed) parts.push('StreamTimeline lookup failed');
    else if (!savedCopyKnown) parts.push('saved copy not found');
    if (wiggle) parts.push(`wiggle fallback ${wiggle.kind}`);
    return `${parts.join('; ')}. No original file URL was generated.`;
  };
  const recordDownloadedAsset = (path, buffer, declaredType, downloadUrl, fromSavedCopy) => {
    const filename = basename(path);
    const bytes = new Uint8Array(buffer);
    const mimeType = sniffMime(bytes, filename, declaredType);
    const dataUrl = bytesToDataUrl(bytes, mimeType);
    const asset = {
      path, filename, size: bytes.byteLength, mimeType, dataUrl, downloadUrl,
      downloadSource: fromSavedCopy ? 'streamtimeline-saved-copy' : 'wiggle-download',
      downloadIsDirect: true
    };
    context.byPath.set(path, asset);
    context.byName.set(filename.toLocaleLowerCase(), asset);
    totalBytes += bytes.byteLength;
    stats.downloadedFiles++;
    stats.fileLinksRecovered++;
    if (mimeType.startsWith('image/')) stats.imagesDownloaded++;
    else if (mimeType === 'application/pdf') stats.pdfsDownloaded++;
    else stats.otherFilesDownloaded++;
    if (fromSavedCopy) stats.savedCopyFilesRecovered++;
  };
  const downloadRoute = async (path, route, declaredType, fromSavedCopy) => {
    const meta = pathMetadata.get(path);
    const sizeHint = Number(meta?.size) || 0;
    if (sizeHint > 25 * 1024 * 1024 || totalBytes + sizeHint > 60 * 1024 * 1024) {
      stats.skippedForSize++;
      skippedPaths.add(path);
      return { ok: false, skipped: true };
    }
    const response = await fetch(route, { method: 'GET', credentials: 'include', cache: 'no-store' });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw new Error('empty-file-response');
    if (buffer.byteLength > 25 * 1024 * 1024 || totalBytes + buffer.byteLength > 60 * 1024 * 1024) {
      stats.skippedForSize++;
      skippedPaths.add(path);
      return { ok: false, skipped: true };
    }
    const resolvedUrl = `${location.origin}${route}`;
    recordDownloadedAsset(path, buffer, response.headers?.get?.('content-type') || declaredType || meta?.content_type, resolvedUrl, fromSavedCopy);
    context.resolutionByPath.set(path, fromSavedCopy ? 'streamtimeline-saved-copy' : 'wiggle-download');
    return { ok: true };
  };

  // Priority 1: retrieve the path exactly as Claude supplied it in
  // present_files. Priority 2: resolve those paths to saved-copy UUIDs using
  // StreamTimeline. The resulting UUID route is preferred over the old wiggle
  // sandbox route whenever Claude still retains a saved copy.
  const savedCopies = new Map();
  if (paths.length) {
    stats.savedCopiesLookupAttempted = true;
    try {
      const timelineCopies = await fetchClaudeTimelineFileCopies(conversationId);
      for (const path of paths) {
        const ids = timelineCopies.get(path) || [];
        if (ids.length) {
          savedCopies.set(path, ids);
          stats.savedCopiesFound++;
        }
      }
    } catch (_) {
      stats.savedCopiesLookupFailed = true;
    }
  }

  for (const path of processedPaths) {
    if (skippedPaths.has(path)) continue;
    const ids = savedCopies.get(path) || [];
    const fileUuid = ids.length ? ids[ids.length - 1] : null;
    let savedCopySucceeded = false;
    if (fileUuid) {
      const savedRoute = `/api/organizations/${encodeURIComponent(orgId)}/files/${encodeURIComponent(fileUuid)}/contents`;
      try {
        const result = await downloadRoute(path, savedRoute, pathMetadata.get(path)?.content_type, true);
        savedCopySucceeded = result.ok === true;
      } catch (error) {
        stats.savedCopyFailures++;
        rememberError(path, 'saved-copy', error);
      }
    }
    if (savedCopySucceeded || skippedPaths.has(path) || fileUuid) continue;

    // Priority 4: only when StreamTimeline has no saved-copy UUID, fall back
    // to the legacy per-conversation wiggle download endpoint using the exact
    // original sandbox path. If a UUID route exists but fails, report that
    // route's failure rather than silently switching to a different source.
    stats.wiggleFallbackAttempted++;
    const wiggleRoute = `/api/organizations/${encodeURIComponent(orgId)}/conversations/${encodeURIComponent(conversationId)}/wiggle/download-file?path=${encodeURIComponent(path)}`;
    try {
      const result = await downloadRoute(path, wiggleRoute, pathMetadata.get(path)?.content_type, false);
      if (result.ok) stats.wiggleFallbackSucceeded++;
    } catch (error) {
      rememberError(path, 'wiggle', error);
    }
  }
  if (paths.length > 40) warnings.push('Only the first 40 referenced files were considered to protect export size.');

  const unresolved = processedPaths.filter(path => !context.byPath.has(path) && !skippedPaths.has(path));
  for (const path of unresolved) {
    stats.failedDownloads++;
    stats.fileLinksUnavailable++;
    const ext = (path.match(/\.([a-z0-9]{1,8})$/i)?.[1] || 'no_extension').toLowerCase();
    stats.failedFileExtensions[ext] = (stats.failedFileExtensions[ext] || 0) + 1;
    const errors = errorsByPath.get(path) || [];
    const lastStatus = [...errors].reverse().find(item => item.status)?.status;
    const status = lastStatus ? String(lastStatus) : errors.length ? 'not_found_or_network' : 'no_saved_copy_or_route';
    stats.failedHttpStatuses[status] = (stats.failedHttpStatuses[status] || 0) + 1;
    context.failuresByPath.set(path, reasonForPath(path));
  }
  if (unresolved.length) warnings.push('One or more referenced files could not be restored from Claude; no unverified file URL was added.');
  return context;
}

function imagePayloadToBlock(item, fallbackName, assetContext) {
  if (!item || typeof item !== "object") return null;
  const source = item.source && typeof item.source === "object" ? item.source : item;
  const name = String(item.name || item.file_name || item.alt || item.title || fallbackName || "Image from Claude tool");
  let dataUrl = null, url = null, width = null, height = null;
  const rawData = source.data || source.base64 || source.data_base64 || item.data || item.base64;
  const mime = String(source.media_type || source.mime_type || item.mime_type || item.media_type || item.content_type || "image/png").toLowerCase();
  if (typeof rawData === "string" && rawData.length < 24 * 1024 * 1024) {
    dataUrl = rawData.startsWith("data:") ? rawData : `data:${mime};base64,${rawData}`;
  }
  const candidateUrl = source.url || source.uri || source.signed_url || item.url || item.uri || item.image_url || item.preview_url || item.signed_url;
  if (!dataUrl && typeof candidateUrl === "string") url = safeHttpUrl(candidateUrl);
  width = Number(item.width || source.width || item.image_width) || null;
  height = Number(item.height || source.height || item.image_height) || null;
  const path = item.file_path || item.filePath || item.path || source.file_path || source.path;
  if (!dataUrl && !url && path) {
    const asset = findSandboxAsset(assetContext, path);
    if (asset) {
      dataUrl = asset.dataUrl;
      url = asset.downloadUrl;
    }
  }
  if (!dataUrl && !url) return { kind: "image", name, dataUrl: null, url: null, width, height, unavailable: true };
  return { kind: "image", name, dataUrl, url, mimeType: mime, width, height };
}

function extractToolResult(content, assetContext) {
  const sources = [], images = [], attachments = [], parts = [];
  const seenImages = new Set();
  const pushImage = image => {
    if (!image || (!image.dataUrl && !image.url)) return false;
    const key = image.dataUrl || image.url;
    if (seenImages.has(key)) return true;
    seenImages.add(key);
    images.push(image);
    return true;
  };
  const visit = (item, depth = 0) => {
    if (item == null || depth > 8) return;
    if (typeof item === "string") { if (item.trim()) parts.push(item); return; }
    if (Array.isArray(item)) { for (const child of item) visit(child, depth + 1); return; }
    if (typeof item !== "object") { parts.push(String(item)); return; }

    if (item.type === "knowledge" && safeHttpUrl(item.url)) {
      sources.push({ title: String(item.title || item.url), url: safeHttpUrl(item.url) });
      return;
    }
    if (["image", "image_source", "image_payload"].includes(item.type)) {
      const image = imagePayloadToBlock(item, "Image returned by tool", assetContext);
      if (!pushImage(image)) {
        if (assetContext?.stats) assetContext.stats.imagePayloadUnavailable++;
        parts.push("[Image returned by tool; no retrievable image payload was present in the conversation API response.]");
      }
      return;
    }
    if (item.type === "image_gallery" || item.type === "image_search_results") {
      const gallery = Array.isArray(item.images) ? item.images : Array.isArray(item.results) ? item.results : [];
      const before = images.length;
      gallery.forEach((entry, index) => pushImage(imagePayloadToBlock(entry, `Image search result ${index + 1}`, assetContext)));
      if (images.length === before) {
        if (assetContext?.stats) assetContext.stats.imageGalleryWithoutPayload++;
        parts.push(`[Image gallery returned by tool: ${gallery.length} image(s); no preview bytes or usable image URLs were present in the conversation API response.]`);
      }
      else parts.push(`[Image gallery: ${images.length - before} image(s) included below.]`);
      return;
    }
    if (item.type === "local_resource") {
      const asset = findSandboxAsset(assetContext, item.file_path || item.path || item.name);
      if (asset) {
        if (asset.presented || assetContext?.presentedPaths?.has(asset.path)) return;
        if (asset.mimeType.startsWith("image/")) pushImage({ kind: "image", name: item.name || asset.filename, dataUrl: asset.dataUrl, url: asset.downloadUrl, mimeType: asset.mimeType, width: null, height: null });
        else attachments.push({ name: item.name || asset.filename, mimeType: asset.mimeType, size: asset.size, dataUrl: asset.dataUrl, downloadUrl: asset.downloadUrl, source: "tool-output" });
      } else {
        const resourceName = String(item.name || basename(item.file_path || "file"));
        const resourceStem = resourceName.replace(/\.[^.]+$/, "").toLocaleLowerCase();
        if (!assetContext?.presentedBasenames?.has(resourceStem)) {
          parts.push(`[File presented by Claude: ${resourceName}; binary payload was not found in the conversation file store.]`);
        }
      }
      return;
    }
    if (typeof item.text === "string") { parts.push(item.text); return; }
    // Some tool payloads wrap blocks one or more levels down under content/items.
    if (Array.isArray(item.content)) { visit(item.content, depth + 1); return; }
    if (Array.isArray(item.items)) { visit(item.items, depth + 1); return; }
    if (Array.isArray(item.images)) { visit({ type: "image_gallery", images: item.images }, depth + 1); return; }
    parts.push(safeJson(item));
  };
  visit(content);
  return { text: parts.filter(Boolean).join("\n"), sources, images, attachments };
}
function toTurn(message, artifacts, assetContext) {
  const role = message.sender === "human" ? "user" : message.sender === "assistant" ? "assistant" : "other";
  if (role === "other") return null;
  const blocks = [];
  const files = mergeMessageFiles(message);
  const filesById = new Map(files.filter(file => file.file_uuid || file.file_id).map(file => [String(file.file_uuid || file.file_id), file]));
  const content = Array.isArray(message.content) ? message.content : [];
  const prefixImages = [];
  const attachmentItems = [];
  const imageFileIdsInContent = new Set(content.filter(b => b?.type === "image").map(b => String(b.file_uuid || b.file_id || "")).filter(Boolean));
  const seenAttachedNames = new Set();

  for (const item of (Array.isArray(message.attachments) ? message.attachments : [])) {
    const name = String(item.file_name || item.name || "unnamed attachment");
    const asset = findSandboxAsset(assetContext, name);
    const mimeType = normalizeMimeType(asset?.mimeType || item.file_type || item.mime_type, name);
    const previewUrl = item.preview_asset?.url || item.preview_url || item.thumbnail_asset?.url || null;
    if (mimeType.startsWith("image/")) {
      if (asset?.dataUrl) prefixImages.push({ kind: "image", name, dataUrl: asset.dataUrl, url: asset.downloadUrl, mimeType, width: null, height: null });
      else prefixImages.push({ kind: "image", name, dataUrl: null, url: safeHttpUrl(previewUrl), width: null, height: null });
    } else {
      attachmentItems.push({ name, mimeType, size: asset?.size || Number(item.file_size) || null, extractedText: typeof item.extracted_content === "string" ? item.extracted_content : "", dataUrl: asset?.dataUrl || null, downloadUrl: asset?.downloadUrl || null, previewUrl: safeHttpUrl(previewUrl), source: "upload" });
    }
    seenAttachedNames.add(name.toLocaleLowerCase());
  }

  for (const file of files) {
    const name = String(file.file_name || file.name || "unnamed file");
    const fileId = String(file.file_uuid || file.file_id || "");
    const asset = findSandboxAsset(assetContext, name) || (file.path ? findSandboxAsset(assetContext, file.path) : null);
    const previewUrl = file.preview_asset?.url || file.preview_url || file.thumbnail_asset?.url || file.thumbnail_url || null;
    const mimeType = normalizeMimeType(asset?.mimeType || file.mime_type || file.file_type || (file.file_kind === "pdf" ? "application/pdf" : ""), name);
    if (mimeType.startsWith("image/") && !imageFileIdsInContent.has(fileId) && !seenAttachedNames.has(name.toLocaleLowerCase())) {
      prefixImages.push({ kind: "image", name, dataUrl: asset?.dataUrl || null, url: asset?.downloadUrl || safeHttpUrl(previewUrl), width: Number(file.preview_asset?.image_width) || null, height: Number(file.preview_asset?.image_height) || null });
    } else if (!mimeType.startsWith("image/") && !seenAttachedNames.has(name.toLocaleLowerCase())) {
      attachmentItems.push({ name, mimeType, size: asset?.size || Number(file.size_bytes || file.file_size) || null, extractedText: typeof file.extracted_content === "string" ? file.extracted_content : "", dataUrl: asset?.dataUrl || null, downloadUrl: asset?.downloadUrl || safeAttachmentUrl(file.document_asset?.url || file.file_url || file.url), previewUrl: safeHttpUrl(previewUrl), source: "file" });
    }
    if (name) seenAttachedNames.add(name.toLocaleLowerCase());
  }

  if (!content.length && typeof message.text === "string" && message.text.length) {
    blocks.push({ kind: "text", text: message.text, format: role === "assistant" ? "markdown" : "plain" });
  }

  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    switch (block.type) {
      case "text":
        if (typeof block.text === "string" && block.text.length) {
          const isPlaceholder = block.text.includes("This block is not supported on your current device yet.") &&
            block.text.replace(/```\s*This block is not supported on your current device yet\.\s*```/g, "").trim() === "";
          if (!isPlaceholder) blocks.push({ kind: "text", text: block.text, format: role === "assistant" ? "markdown" : "plain" });
        }
        break;
      case "thinking": {
        const direct = typeof block.thinking === "string" ? block.thinking : typeof block.text === "string" ? block.text : "";
        const summary = Array.isArray(block.summaries)
          ? block.summaries.map(s => s && typeof s.summary === "string" ? s.summary : "").filter(Boolean).join("\n\n")
          : "";
        const value = direct || summary;
        if (value) blocks.push({ kind: "thinking", text: value, summarized: !direct && !!summary });
        break;
      }
      case "image": {
        const fileId = block.file_uuid || block.file_id;
        const file = fileId ? filesById.get(String(fileId)) : null;
        const asset = file ? findSandboxAsset(assetContext, file.file_name || file.name) : null;
        const previewPath = file?.preview_asset?.url || file?.preview_url || block.source?.url;
        const sourceMime = String(block.source?.media_type || "").toLowerCase();
        const imageData = block.source?.data && ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(sourceMime) && String(block.source.data).length <= 16 * 1024 * 1024
          ? `data:${sourceMime};base64,${block.source.data}`
          : asset?.dataUrl || null;
        blocks.push({
          kind: "image",
          name: file?.file_name || block.alt || "Claude image",
          url: safeHttpUrl(previewPath) || asset?.downloadUrl || null,
          dataUrl: imageData,
          mimeType: sourceMime || asset?.mimeType || "",
          width: Number(file?.preview_asset?.image_width || block.width) || null,
          height: Number(file?.preview_asset?.image_height || block.height) || null
        });
        break;
      }
      case "tool_use": {
        const name = String(block.name || "tool");
        if (name === "artifacts" && block.input && typeof block.input === "object") {
          const input = block.input;
          const id = input.id ? String(input.id) : null;
          const previous = id ? artifacts.get(id) : null;
          let artifactContent = typeof input.content === "string" ? input.content : "";
          let partial = false;
          if (input.command === "update") {
            const oldStr = typeof input.old_str === "string" ? input.old_str : null;
            const newStr = typeof input.new_str === "string" ? input.new_str : "";
            const at = previous && oldStr !== null ? previous.content.indexOf(oldStr) : -1;
            if (at >= 0) artifactContent = previous.content.slice(0, at) + newStr + previous.content.slice(at + oldStr.length);
            else { artifactContent = newStr; partial = true; }
          }
          if (artifactContent) {
            const artifact = { kind: "artifact", id, title: String(input.title || previous?.title || "Claude artifact"), language: String(input.language || previous?.language || ""), content: artifactContent, version: (previous?.version || 0) + 1, partial };
            if (id) artifacts.set(id, artifact);
            blocks.push(artifact);
          }
        } else if (/visualize.*show_widget|show_widget/i.test(name) && typeof block.input?.widget_code === "string") {
          const title = String(block.input.title || "Generated Claude visual");
          const foundBefore = assetContext.stats.widgetImagesFound || 0;
          const visualBlocks = widgetBlocksFromCode(block.input.widget_code, title, assetContext);
          const imageCount = Math.max(0, (assetContext.stats.widgetImagesFound || 0) - foundBefore);
          const displayInput = { title, widget: imageCount ? `${imageCount} image(s) found in the visual widget` : "Visual widget contained no safely extractable image data" };
          blocks.push({ kind: "tool_use", name, message: typeof block.message === "string" ? block.message : "", input: displayInput });
          const existingGallery = [...blocks].reverse().find(item => item.kind === "image_gallery" && item.source === "present_files");
          if (existingGallery && visualBlocks.length) {
            for (const visual of visualBlocks) {
              const extraItems = visual.kind === "image_gallery" ? visual.items || [] : visual.kind === "image" ? [visual] : [];
              for (const item of extraItems) {
                const key = item.dataUrl || item.url;
                if (key && !existingGallery.items.some(existing => (existing.dataUrl || existing.url) === key)) existingGallery.items.push(item);
              }
            }
          } else blocks.push(...visualBlocks);
          if (!imageCount) assetContext.stats.svgExtractionFailed = (assetContext.stats.svgExtractionFailed || 0) + 1;
        } else {
          let input = block.input ?? null;
          let messageText = typeof block.message === "string" ? block.message : "";
          if (/^present_files$/i.test(name) && Array.isArray(input?.filepaths)) {
            const fileNames = input.filepaths.map(basename);
            assetContext.stats.presentFilesCalls++;
            input = { files: fileNames };
            messageText = messageText || `Presented ${fileNames.length} file(s)`;
            blocks.push({ kind: "tool_use", name, message: messageText, input });
            const presentedBlocks = assetsForPresentedFiles(block.input.filepaths, assetContext, "Files presented by Claude");
            blocks.push(...presentedBlocks);
          } else {
            blocks.push({ kind: "tool_use", name, message: messageText, input });
          }
        }
        break;
      }
      case "tool_result": {
        const parsed = extractToolResult(block.content, assetContext);
        const name = typeof block.name === "string" ? block.name : "";
        const isError = block.is_error === true;
        if (name !== "artifacts" && (parsed.text || parsed.sources.length || parsed.attachments.length || isError)) {
          blocks.push({ kind: "tool_result", name, text: parsed.text, sources: parsed.sources, isError });
        }
        for (const image of parsed.images) blocks.push(image);
        if (parsed.attachments.length) blocks.push({ kind: "attachments", items: parsed.attachments });
        break;
      }
      case "server_tool_use":
        blocks.push({ kind: "tool_use", name: String(block.name || "server tool"), message: typeof block.message === "string" ? block.message : "", input: block.input ?? null });
        break;
      case "token_budget":
        break;
      default:
        blocks.push({ kind: "unknown", type: String(block.type || "unknown"), raw: block });
        break;
    }
  }

  if (prefixImages.length) blocks.unshift(...prefixImages);
  if (attachmentItems.length) blocks.unshift({ kind: "attachments", items: attachmentItems });
  return {
    id: String(message.uuid || `msg-${Math.random().toString(36).slice(2)}`),
    role,
    createdAt: message.created_at || null,
    blocks
  };
}
async function loadConversation() {
  const conversationId = conversationIdFromPath();
  if (!conversationId) throw new Error("This tab is not an open Claude conversation (/chat/…).");

  const organizations = await getJson(CLAUDE_API.organizations);
  const orgs = Array.isArray(organizations) ? organizations : Array.isArray(organizations?.organizations) ? organizations.organizations : [];
  if (!orgs.length) throw new Error("Claude returned no organizations for this account.");

  const preferredOrg = cookieValue("lastActiveOrg");
  const candidates = [];
  if (preferredOrg) candidates.push(preferredOrg);
  for (const org of orgs.slice().sort((a, b) => Number((b.capabilities || []).includes("chat")) - Number((a.capabilities || []).includes("chat")))) {
    if (org?.uuid && !candidates.includes(org.uuid)) candidates.push(org.uuid);
  }

  let conversation = null;
  let activeOrgId = null;
  let lastError = null;
  for (const orgId of candidates.slice(0, 12)) {
    try {
      conversation = await getJson(CLAUDE_API.conversation(orgId, conversationId));
      if (conversation && Array.isArray(conversation.chat_messages)) { activeOrgId = orgId; break; }
      conversation = null;
      lastError = new Error("Claude returned an unexpected conversation structure.");
    } catch (error) {
      lastError = error;
      if (![403, 404].includes(error.status)) throw error;
    }
  }
  if (!conversation) throw lastError || new Error("Conversation not found in the available Claude organizations.");

  const allMessages = flattenMessages(conversation.chat_messages);
  const selected = selectActiveBranch(conversation, allMessages);
  const warnings = [];
  const assetContext = await fetchWiggleAssets(activeOrgId || preferredOrg, conversationId, selected.messages, warnings);
  const artifactDiagnostics = {
    api: collectArtifactApiDiagnostics(selected.messages),
    dom: collectArtifactDomDiagnostics()
  };
  const artifacts = new Map();
  const messages = selected.messages.map(message => toTurn(message, artifacts, assetContext)).filter(Boolean);
  if (!messages.length) throw new Error("The API returned the conversation, but no exportable user/assistant messages were found.");

  const attachmentLinkFallback = recoverClaudeAttachmentLinksFromDom(messages);
  assetContext.stats.domFileLinkFallbackAttempted = !!attachmentLinkFallback.attempted;
  assetContext.stats.domFileLinksRecovered = Number(attachmentLinkFallback.recovered) || 0;
  assetContext.stats.domFileLinkFallbackReason = attachmentLinkFallback.reason || null;

  const widgetHydration = await activateVisualWidgetMessages(selected.messages);
  let iframeResult;
  try {
    iframeResult = await collectIframeDiagnostics(selected.messages, widgetHydration.frameAssociations);
  } finally {
    // Restore the user's original scroll position as soon as frame capture is
    // complete; unrelated Artifact capture must not keep the page displaced.
    try { widgetHydration.restore?.(); } catch (_) {}
  }
  const iframeDiagnostics = iframeResult.report;
  iframeDiagnostics.widgetHydration = widgetHydration.audit;
  let artifactCaptureResult = await requestArtifactHtmlFromChildFrame(iframeDiagnostics);
  const domLinkFallback = requestArtifactLinkFallback(selected.messages);
  const apiLinkFallback = requestArtifactApiLinkFallback(selected.messages, domLinkFallback);
  const linkFallback = combineArtifactLinkFallbacks(domLinkFallback, apiLinkFallback);
  if (!artifactCaptureResult?.artifactBlock) {
    if (linkFallback.artifactBlock) artifactCaptureResult = linkFallback;
    else artifactCaptureResult = {
      ...artifactCaptureResult,
      linkFallbackUsed: false,
      linkFallbackReason: linkFallback.reason || 'artifact-link-fallback-not-available',
      linkDiscovery: linkFallback.linkDiscovery || null
    };
  } else if (linkFallback.artifactBlock) {
    // Keep the card target separate from any Artifact frame/open URL captured
    // from the iframe; neither one replaces a message-body hyperlink.
    artifactCaptureResult.artifactBlock.cardUrl = linkFallback.artifactBlock.openUrl;
    artifactCaptureResult.artifactBlock.cardTitle = linkFallback.artifactBlock.title;
    artifactCaptureResult.artifactBlock.cardRouteFamily = linkFallback.artifactBlock.routeFamily;
    artifactCaptureResult.artifactBlock.cardLinkSource = linkFallback.artifactBlock.cardLinkSource;
    artifactCaptureResult.artifactBlock.cardActionKind = linkFallback.artifactBlock.cardActionKind;
    artifactCaptureResult.artifactBlock.actionLinks = linkFallback.artifactBlock.actionLinks || [];
    artifactCaptureResult.linkDiscovery = linkFallback.linkDiscovery;
  } else {
    artifactCaptureResult.linkDiscovery = linkFallback.linkDiscovery || null;
  }
  let artifactCaptureAudit = {
    schema: "claude-artifact-html-capture@1", attempted: !!artifactCaptureResult.attempted,
    succeeded: !!artifactCaptureResult.succeeded, method: artifactCaptureResult.method || null,
    contentType: artifactCaptureResult.contentType || null, htmlCharacters: Number(artifactCaptureResult.htmlCharacters) || 0,
    titleCharacters: Number(artifactCaptureResult.titleCharacters) || 0, elementCounts: artifactCaptureResult.elementCounts || {},
    candidateFrameCount: Number(artifactCaptureResult.candidateFrameCount) || 0,
    messageAssociationMethod: artifactCaptureResult.messageAssociationMethod || null,
    htmlAvailable: !!artifactCaptureResult.htmlAvailable,
    artifactUrlAvailable: !!(artifactCaptureResult.artifactUrlAvailable || artifactCaptureResult.artifactBlock?.linkKind === 'artifact-card' || artifactCaptureResult.artifactBlock?.cardUrl),
    conversationUrlAvailable: !!artifactCaptureResult.conversationUrlAvailable,
    linkFallbackUsed: !!artifactCaptureResult.linkFallbackUsed,
    linkRecovered: !!(artifactCaptureResult.artifactUrlAvailable || artifactCaptureResult.artifactBlock?.cardUrl),
    cardLinkAvailable: !!(artifactCaptureResult.artifactBlock?.linkKind === 'artifact-card' || artifactCaptureResult.artifactBlock?.cardUrl),
    cardLinkSource: artifactCaptureResult.artifactBlock?.cardLinkSource || artifactCaptureResult.linkDiscovery?.source || null,
    cardActionKind: artifactCaptureResult.artifactBlock?.cardActionKind || null,
    actionLinksRecovered: Array.isArray(artifactCaptureResult.artifactBlock?.actionLinks) ? artifactCaptureResult.artifactBlock.actionLinks.length : 0,
    linkDiscovery: artifactCaptureResult.linkDiscovery || null,
    reason: artifactCaptureResult.reason || artifactCaptureResult.linkFallbackReason || null,
    attachedToMessage: false, supplemental: false
  };
  if (artifactCaptureResult.artifactBlock) {
    const artifactBlock = artifactCaptureResult.artifactBlock;
    let targetTurn = Number.isInteger(artifactBlock.messageNumber) ? messages[artifactBlock.messageNumber - 1] : null;
    let associationMethod = artifactBlock.associationMethod || null;
    if (!targetTurn && !artifactBlock.requireUniqueMessageAssociation) {
      const assistantTurns = messages.filter(turn => turn.role === "assistant");
      if (assistantTurns.length === 1) {
        targetTurn = assistantTurns[0];
        associationMethod = "single-assistant-message-fallback";
      }
    }
    if (targetTurn && targetTurn.role === "assistant") {
      targetTurn.blocks.push({ ...artifactBlock, associationMethod });
      artifactCaptureAudit.attachedToMessage = true;
      artifactCaptureAudit.messageAssociationMethod = associationMethod;
    } else {
      if (!artifactBlock.associationMethod || artifactBlock.associationMethod === 'no-message-container-match') {
        artifactBlock.associationMethod = artifactBlock.requireUniqueMessageAssociation
          ? 'sidebar-card-supplemental' : 'unmatched-multiple-assistant-messages';
      }
      artifactCaptureAudit.supplemental = true;
      artifactCaptureAudit.messageAssociationMethod = artifactBlock.associationMethod;
    }
    artifactCaptureResult.supplementalArtifacts = artifactCaptureAudit.supplemental ? [artifactBlock] : [];
  }
  assetContext.stats.iframeAssetsCaptured = Number(iframeDiagnostics.frameAssetsFound) || 0;
  assetContext.stats.iframeAssetsUnassociated = Number(iframeDiagnostics.frameAssetsUnassociated) || 0;
  for (const frameGroup of iframeResult.frameAssets || []) {
    const turn = messages[frameGroup.messageNumber - 1];
    if (!turn || (turn.role !== "assistant" && frameGroup.messageRole !== "assistant")) {
      assetContext.stats.iframeAssetsUnassociated += (frameGroup.items || []).length;
      continue;
    }
    let gallery = [...turn.blocks].reverse().find(block => block.kind === "image_gallery" && (block.source === "present_files" || block.source === "iframe_widget"));
    const imageItems = [];
    for (const raw of frameGroup.items || []) {
      const dataUrl = String(raw?.dataUrl || "");
      if (!/^data:image\//i.test(dataUrl)) continue;
      const mimeType = String(raw.mimeType || dataUrl.slice(5, dataUrl.indexOf(";") > 0 ? dataUrl.indexOf(";") : dataUrl.indexOf(","))).toLowerCase();
      const duplicate = turn.blocks.some(block => {
        const existing = block.kind === "image_gallery" ? (block.items || []) : block.kind === "image" ? [block] : [];
        return existing.some(item => item.dataUrl === dataUrl);
      }) || imageItems.some(item => item.dataUrl === dataUrl);
      if (duplicate) { assetContext.stats.iframeAssetsDuplicate++; continue; }
      imageItems.push({
        name: String(raw.name || `Widget image ${imageItems.length + 1}`),
        caption: String(raw.name || `Widget image ${imageItems.length + 1}`),
        mimeType,
        dataUrl,
        url: null,
        width: Number(raw.width) || null,
        height: Number(raw.height) || null
      });
    }
    if (!imageItems.length) continue;
    if (gallery) {
      gallery.items = Array.isArray(gallery.items) ? gallery.items : [];
      for (const item of imageItems) gallery.items.push(item);
      gallery.columns = 2;
    } else if (imageItems.length > 1) {
      turn.blocks.push({ kind: "image_gallery", title: "Claude visual widget", items: imageItems, columns: 2, source: "iframe_widget" });
      assetContext.stats.imageGalleriesCreated++;
    } else {
      turn.blocks.push({ kind: "image", ...imageItems[0], source: "iframe_widget" });
    }
    assetContext.stats.iframeAssetsAssociated += imageItems.length;
    assetContext.stats.iframeAssetsEmbedded += imageItems.length;
  }

  let imageBytes = 0;
  for (const turn of messages) {
    for (const block of turn.blocks) {
      if (block.kind === "image" || block.kind === "image_gallery") {
        const galleryItems = block.kind === "image_gallery" ? (block.items || []) : [block];
        for (const image of galleryItems) {
          if (!image.dataUrl && image.url) {
            const dataUrl = await embedClaudeImage(image.url, warnings);
            if (dataUrl) {
              const estimatedBytes = Math.floor((dataUrl.length - dataUrl.indexOf(",") - 1) * 0.75);
              if (imageBytes + estimatedBytes <= 40 * 1024 * 1024) {
                image.dataUrl = dataUrl;
                imageBytes += estimatedBytes;
              } else warnings.push("Additional image previews were skipped after reaching the 40 MB total embedding limit.");
            }
          } else if (image.dataUrl) {
            const estimatedBytes = Math.floor((image.dataUrl.length - image.dataUrl.indexOf(",") - 1) * 0.75);
            imageBytes += estimatedBytes;
          }
        }
      } else if (block.kind === "attachments") {
        for (const item of block.items || []) {
          if (!item.previewDataUrl && item.previewUrl) {
            item.previewDataUrl = await embedClaudeImage(item.previewUrl, warnings);
          }
        }
      }
    }
  }
  const allImageItems = messages.flatMap(turn => turn.blocks.flatMap(block => block.kind === "image" ? [block] : block.kind === "image_gallery" ? (block.items || []) : []));
  assetContext.stats.svgDiagrams = allImageItems.filter(block => block.mimeType === "image/svg+xml").length;
  assetContext.stats.inlineImageBlocks = allImageItems.length;
  assetContext.stats.embeddedImageBlocks = allImageItems.filter(block => !!block.dataUrl).length;
  assetContext.stats.attachmentCards = messages.reduce((sum, turn) => sum + turn.blocks.filter(block => block.kind === "attachments").reduce((n, block) => n + (block.items || []).length, 0), 0);
  return {
    ok: true,
    transcript: {
      schema: "claude-exporter/transcript@1",
      conversationId: String(conversation.uuid || conversationId),
      title: String(conversation.name || document.title.replace(/\s*[|·-]\s*Claude\s*$/i, "").trim() || "Claude conversation"),
      model: String(conversation.model || ""),
      createdAt: conversation.created_at || null,
      updatedAt: conversation.updated_at || null,
      branchMethod: selected.method,
      allMessageCount: allMessages.length,
      messages,
      warnings,
      assetAudit: assetContext.stats,
      iframeDiagnostics,
      artifactDiagnostics,
      artifactCapture: artifactCaptureAudit,
      supplementalArtifacts: artifactCaptureResult.supplementalArtifacts || []
    }
  };
}
let activePagePicker = null;

function normalizePickText(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase()
    .replace(/https?:\/\/[^\s<>"']+/g, " URL ")
    .replace(/[`*_~>#\[\](){}`|]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

function removePagePicker() {
  if (!activePagePicker) return;
  const p = activePagePicker;
  document.removeEventListener("click", p.onClick, true);
  document.removeEventListener("mouseover", p.onHover, true);
  document.removeEventListener("keydown", p.onKey, true);
  if (p.highlighted) {
    p.highlighted.style.outline = p.oldOutline;
    p.highlighted.style.outlineOffset = p.oldOutlineOffset;
    p.highlighted.style.backgroundColor = p.oldBackground;
  }
  p.banner?.remove();
  p.style?.remove();
  activePagePicker = null;
}

function resolveClickedMessage(event, prepared) {
  const path = typeof event.composedPath === "function" ? event.composedPath() : (() => {
    const nodes = []; let n = event.target; while (n) { nodes.push(n); n = n.parentElement; } return nodes;
  })();
  if (path.some(node => node === prepared.banner || (node instanceof Element && node.closest?.("a,button,input,textarea,select,[contenteditable=true]")))) return null;
  for (const node of path) {
    if (!(node instanceof Element) || node === document.body || node === document.documentElement) continue;
    if (prepared.banner.contains(node)) continue;
    const raw = typeof node.innerText === "string" ? node.innerText : node.textContent;
    if (!raw || raw.length < 28 || raw.length > 14000) continue;
    const candidate = normalizePickText(raw);
    if (candidate.length < 28) continue;
    const matches = prepared.messages.filter(item => {
      if (!item.normalized) return false;
      if (candidate.length >= 28 && item.normalized.includes(candidate)) return true;
      // Ancestor containers may also include author labels and message controls. Use a long,
      // unique phrase from the API text to match the rendered body without depending on selectors.
      const n = item.normalized;
      const anchors = [];
      if (n.length >= 42) {
        anchors.push(n.slice(0, 72));
        anchors.push(n.slice(Math.max(0, Math.floor(n.length / 2) - 36), Math.floor(n.length / 2) + 36));
        anchors.push(n.slice(-72));
      }
      return anchors.some(a => a.length >= 36 && candidate.includes(a));
    });
    if (matches.length === 1) return { node, message: matches[0] };
  }
  return null;
}

function startPagePicker(message) {
  removePagePicker();
  if (!Array.isArray(message.messages) || !message.messages.length) return { ok: false, error: "Няма съобщения за съпоставяне." };
  const prepared = {
    conversationId: message.conversationId || null,
    messages: message.messages.map(item => ({
      ...item,
      normalized: normalizePickText([item.text, item.artifacts].filter(Boolean).join("\n\n"))
    })).filter(item => item.id && item.normalized.length >= 12)
  };
  if (!prepared.messages.length) return { ok: false, error: "Няма текстови съобщения, които могат да се разпознаят." };

  const style = document.createElement("style");
  style.textContent = "#claude-exporter-pick-banner{position:fixed;z-index:2147483647;top:12px;left:50%;transform:translateX(-50%);max-width:min(760px,calc(100vw - 32px));padding:12px 18px;background:#20252b;color:#fff;border:2px solid #d97757;border-radius:12px;box-shadow:0 8px 28px #0005;font:14px/1.4 system-ui,sans-serif;text-align:center;pointer-events:none}#claude-exporter-pick-banner strong{color:#ffd4c6}#claude-exporter-pick-banner small{display:block;color:#e3e7eb;margin-top:3px;font-size:11px}";
  const banner = document.createElement("div");
  banner.id = "claude-exporter-pick-banner";
  banner.innerHTML = "<strong>Claude Exporter — избор на съобщение</strong><small>Премести курсора върху текста и щракни върху желаното съобщение. Esc отменя. Ако не бъде разпознато, използвай списъка в добавката.</small>";
  document.documentElement.append(style, banner);
  const state = { ...prepared, banner, style, highlighted: null, oldOutline: "", oldOutlineOffset: "", oldBackground: "" };
  state.onHover = event => {
    const hit = resolveClickedMessage(event, state);
    if (state.highlighted && state.highlighted !== hit?.node) {
      state.highlighted.style.outline = state.oldOutline;
      state.highlighted.style.outlineOffset = state.oldOutlineOffset;
      state.highlighted.style.backgroundColor = state.oldBackground;
      state.highlighted = null;
    }
    if (hit && state.highlighted !== hit.node) {
      state.highlighted = hit.node;
      state.oldOutline = hit.node.style.outline;
      state.oldOutlineOffset = hit.node.style.outlineOffset;
      state.oldBackground = hit.node.style.backgroundColor;
      hit.node.style.outline = "2px solid #d97757";
      hit.node.style.outlineOffset = "3px";
      hit.node.style.backgroundColor = "rgba(217,119,87,.08)";
    }
  };
  state.onClick = async event => {
    if (state.banner.contains(event.target)) return;
    const hit = resolveClickedMessage(event, state);
    // While the one-shot picker is active, do not accidentally trigger a page button or link.
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (!hit) {
      state.banner.innerHTML = "<strong>Съобщението не беше разпознато.</strong><small>Щракни върху по-голям текстов абзац или натисни Esc и използвай списъка.</small>";
      return;
    }
    try {
      const saved = await browser.runtime.sendMessage({
        type: "CLAUDE_EXPORTER_PICK_RESULT",
        selection: {
          conversationId: state.conversationId,
          messageId: hit.message.id,
          messageNumber: hit.message.number,
          role: hit.message.role,
          selectedAt: new Date().toISOString()
        }
      });
      if (!saved?.ok) throw new Error("The extension background context did not save the selection.");
      state.banner.innerHTML = `<strong>Избрано е съобщение №${hit.message.number} (${hit.message.role === "user" ? "ТИ" : "CLAUDE"}).</strong><small>Отвори отново Claude Exporter — изборът ще бъде прехвърлен в полето за единичен експорт.</small>`;
      state.banner.style.borderColor = "#2f9d71";
      setTimeout(removePagePicker, 1800);
    } catch (_) {
      state.banner.innerHTML = "<strong>Не успях да запазя избора.</strong><small>Натисни Esc и използвай падащия списък.</small>";
    }
  };
  state.onKey = event => { if (event.key === "Escape") removePagePicker(); };
  activePagePicker = state;
  document.addEventListener("mouseover", state.onHover, true);
  document.addEventListener("click", state.onClick, true);
  document.addEventListener("keydown", state.onKey, true);
  return { ok: true };
}

globalThis.__claudeExporterV028TestHooks = {
  visualWidgetMessageIndexes, visualWidgetAssistantRow, activateVisualWidgetMessages,
  collectIframeDiagnostics, waitForChildFrameAssets, collectReferencedSandboxFiles, fetchWiggleAssets, assetsForPresentedFiles,
  parseClaudeTimelineFileCopies, buildClaudeTimelineRequestBody
};

if (CLAUDE_EXPORTER_IS_TOP_FRAME) {
  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "CLAUDE_EXPORTER_TOP_FRAME_ASSET_BEGIN"
      || message?.type === "CLAUDE_EXPORTER_TOP_FRAME_ASSET_CHUNK"
      || message?.type === "CLAUDE_EXPORTER_TOP_FRAME_ASSET_END") {
      // Firefox MV3: answer tabs.sendMessage explicitly through sendResponse.
      // Returning a plain object from a content-script listener is not a
      // portable response contract; Firefox may process the message but the
      // background sender can observe an empty response. This was the exact
      // signature seen in the v0.1.14 user audit (BEGIN counter increased,
      // while the iframe reported that no top-frame ACK arrived).
      let response;
      try {
        response = receiveFrameAssetTransferMessage(message);
      } catch (error) {
        response = { ok: false, error: String(error?.message || error?.name || "top-frame-transfer-handler-failed").slice(0, 120) };
      }
      try { sendResponse(response || { ok: false, error: "top-frame-empty-response" }); }
      catch (_) {}
      return false; // response was sent synchronously
    }
    if (message?.type === "CLAUDE_EXPORTER_LOAD") return loadConversation();
    if (message?.type === "CLAUDE_EXPORTER_PICK_START") return startPagePicker(message);
    if (message?.type === "CLAUDE_EXPORTER_PICK_CANCEL") { removePagePicker(); return { ok: true }; }
    return undefined;
  });
}
