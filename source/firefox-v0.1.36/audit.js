/* Privacy-safe structural and text-integrity audit. Never serializes conversation text or IDs. */
"use strict";
(function () {
  const normalize = value => String(value ?? "").normalize("NFC").replace(/\r\n?/g, "\n");
  async function sha256(value) {
    try {
      const bytes = new TextEncoder().encode(normalize(value));
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    } catch (_) { return null; }
  }
  function expectedThinking(transcript, options) {
    const result = [];
    if (!options.includeThinking) return result;
    transcript.messages.forEach((turn, messageIndex) => {
      let withinMessage = 0;
      (turn.blocks || []).forEach(block => {
        if (block.kind !== "thinking") return;
        withinMessage++;
        result.push({ messageNumber: messageIndex + 1, blockNumberInMessage: withinMessage, text: normalize(block.text || ""), summarized: !!block.summarized });
      });
    });
    return result;
  }
  function urlsInText(value) {
    const urls = new Set();
    const regex = /https?:\/\/[^\s<>\"']+/gi;
    let match;
    while ((match = regex.exec(String(value ?? "")))) {
      let candidate = match[0];
      while (/[.,!?;:]$/.test(candidate)) candidate = candidate.slice(0, -1);
      for (const [close, open] of [[")", "("], ["]", "["], ["}", "{"]]) {
        while (candidate.endsWith(close) && (candidate.split(close).length - 1) > (candidate.split(open).length - 1)) candidate = candidate.slice(0, -1);
      }
      try { const url = new URL(candidate); if (url.protocol === "http:" || url.protocol === "https:") urls.add(url.href); } catch (_) {}
    }
    return urls;
  }
  function expectedDuplicateToolUrlInputs(transcript, options) {
    if (!options.includeTools) return [];
    const duplicates = [];
    let toolIndex = 0;
    for (const turn of transcript.messages || []) for (const block of turn.blocks || []) {
      if (block.kind !== "tool_use") continue;
      const currentIndex = toolIndex++;
      if (!block.input || typeof block.input !== "object" || Array.isArray(block.input)) continue;
      const headingUrls = urlsInText(block.message);
      for (const [key, value] of Object.entries(block.input)) {
        if (!/^(url|uri)$/i.test(key) || typeof value !== "string") continue;
        try {
          const normalized = new URL(value).href;
          if (headingUrls.has(normalized)) duplicates.push({ toolIndex: currentIndex, url: normalized });
        } catch (_) {}
      }
    }
    return duplicates;
  }
  function collectSpoilerUrls(transcript, options) {
    const urls = new Set();
    const add = value => {
      const source = String(value ?? "");
      const regex = /https?:\/\/[^\s<>\"']+/gi;
      let match;
      while ((match = regex.exec(source))) {
        let candidate = match[0];
        while (/[.,!?;:]$/.test(candidate)) candidate = candidate.slice(0, -1);
        for (const [close, open] of [[")", "("], ["]", "["], ["}", "{"]]) {
          while (candidate.endsWith(close) && (candidate.split(close).length - 1) > (candidate.split(open).length - 1)) candidate = candidate.slice(0, -1);
        }
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") urls.add(parsed.href);
        } catch (_) {}
      }
    };
    for (const turn of transcript.messages || []) for (const block of turn.blocks || []) {
      if (block.kind === "thinking" && options.includeThinking) add(block.text);
      if (block.kind === "tool_use" && options.includeTools) {
        add(block.name);
        add(block.message);
        if (block.input != null) add(JSON.stringify(block.input, null, 2));
      }
      if (block.kind === "tool_result" && options.includeTools) {
        add(block.name);
        add(block.text);
        for (const source of block.sources || []) add(source.url);
      }
      if (block.kind === "attachments" && options.includeAttachments) {
        for (const item of block.items || []) { add(item.name); add(item.extractedText); }
      }
      if (block.kind === "unknown") add(JSON.stringify(block.raw, null, 2));
    }
    return urls;
  }
  function expectedSpoilerCounts(transcript, options) {
    const counts = { thinking: 0, tool: 0, toolResult: 0, attachments: 0, unknown: 0 };
    for (const turn of transcript.messages || []) for (const block of turn.blocks || []) {
      if (block.kind === "thinking" && options.includeThinking) counts.thinking++;
      else if (block.kind === "tool_use" && options.includeTools) counts.tool++;
      else if (block.kind === "tool_result" && options.includeTools) counts.toolResult++;
      else if (block.kind === "attachments" && options.includeAttachments) counts.attachments++;
      else if (block.kind === "unknown") counts.unknown++;
    }
    return counts;
  }
  function countKinds(transcript) {
    const counts = {};
    const roles = { user: 0, assistant: 0 };
    for (const turn of transcript.messages) {
      roles[turn.role] = (roles[turn.role] || 0) + 1;
      for (const block of turn.blocks || []) counts[block.kind] = (counts[block.kind] || 0) + 1;
    }
    return { roles, blocks: counts };
  }

  function formulaSourceCounts(transcript) {
    const counts = { total: 0, display: 0, inline: 0 };
    const token = /(`+[^`]+`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)(?<!\$)\$(?!\$)(?:\\.|[^$\n])+?\$(?!\$))/g;
    for (const turn of transcript.messages || []) for (const block of turn.blocks || []) {
      if (block.kind !== "text" || block.format === "plain") continue;
      let match;
      while ((match = token.exec(String(block.text || "")))) {
        if (match[0].startsWith("`")) continue;
        counts.total++;
        if (match[0].startsWith("$$") || match[0].startsWith("\\[") ) counts.display++;
        else counts.inline++;
      }
      token.lastIndex = 0;
    }
    return counts;
  }
  function countRawMathDelimiters(text) {
    const source = String(text || "");
    const matches = source.match(/\$\$|\\\[|\\\]|\\\(|\\\)/g);
    return matches ? matches.length : 0;
  }
  async function compareTexts(expected, actual) {
    const rows = [];
    const max = Math.max(expected.length, actual.length);
    for (let i = 0; i < max; i++) {
      const exp = expected[i]?.text ?? null;
      const got = actual[i]?.text ?? null;
      const expHash = exp === null ? null : await sha256(exp);
      const gotHash = got === null ? null : await sha256(got);
      rows.push({
        index: i + 1,
        expectedCharacters: exp === null ? null : [...exp].length,
        actualCharacters: got === null ? null : [...got].length,
        sha256Match: expHash !== null && gotHash !== null ? expHash === gotHash : (exp !== null && got !== null ? exp === got : false),
        expectedSha256: expHash,
        actualSha256: gotHash
      });
    }
    return {
      expectedCount: expected.length,
      actualCount: actual.length,
      exactMatches: rows.filter(r => r.sha256Match === true).length,
      mismatches: rows.filter(r => r.sha256Match !== true).map(r => r.index),
      blocks: rows
    };
  }
  async function verifyHtml(html, transcript, options) {
    const expected = expectedThinking(transcript, options);
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const actual = Array.from(parsed.querySelectorAll("details.thinking pre"), node => ({ text: normalize(node.textContent || "") }));
    const expectedUrls = collectSpoilerUrls(transcript, options);
    const expectedBlocks = expectedSpoilerCounts(transcript, options);
    const actualBlocks = {
      thinking: parsed.querySelectorAll("details.thinking").length,
      tool: parsed.querySelectorAll("details.tool").length,
      toolResult: parsed.querySelectorAll("details.tool-result").length,
      attachments: parsed.querySelectorAll("details.attachments").length,
      unknown: parsed.querySelectorAll("details.unknown").length
    };
    const actualUrls = new Set(Array.from(parsed.querySelectorAll("details a[href]"), node => {
      try { return new URL(node.getAttribute("href"), location.href).href; } catch (_) { return null; }
    }).filter(Boolean));
    const matchedUrls = [...expectedUrls].filter(url => actualUrls.has(url)).length;
    const duplicateInputs = expectedDuplicateToolUrlInputs(transcript, options);
    const toolDetails = Array.from(parsed.querySelectorAll("details.tool"));
    const duplicateToolUrlsSuppressed = duplicateInputs.filter(item => {
      const body = toolDetails[item.toolIndex]?.querySelector("pre")?.textContent || "";
      return !urlsInText(body).has(item.url);
    }).length;
    const imageNodes = Array.from(parsed.querySelectorAll("figure.export-image img"));
    const pdfObjects = parsed.querySelectorAll("object.pdf-attachment-preview[data^='data:application/pdf']").length;
    const svgImages = imageNodes.filter(node => String(node.getAttribute("src") || "").startsWith("data:image/svg+xml")).length;
    const imageSources = imageNodes.map(node => String(node.getAttribute("src") || ""));
    const imageSourceKinds = {
      dataUrl: imageSources.filter(src => /^data:image\//i.test(src)).length,
      httpsUrl: imageSources.filter(src => /^https:\/\//i.test(src)).length,
      httpUrl: imageSources.filter(src => /^http:\/\//i.test(src)).length,
      missing: imageSources.filter(src => !src).length
    };
    const pdfAttachmentLinks = Array.from(parsed.querySelectorAll("details.attachments a[download]"))
      .filter(node => /pdf/i.test(node.textContent || "")).length;
    const expectedMath = formulaSourceCounts(transcript);
    const renderedMathNodes = Array.from(parsed.querySelectorAll(".math-rendered"));
    const mathFailures = parsed.querySelectorAll(".math-render-failed").length;
    const mathSvgNodes = parsed.querySelectorAll(".math-rendered mjx-container svg").length;
    const renderedMath = {
      expected: expectedMath.total,
      expectedDisplay: expectedMath.display,
      expectedInline: expectedMath.inline,
      rendered: renderedMathNodes.length,
      renderedDisplay: renderedMathNodes.filter(node => node.getAttribute("data-math-display") === "block").length,
      renderedInline: renderedMathNodes.filter(node => node.getAttribute("data-math-display") === "inline").length,
      svgElements: mathSvgNodes,
      failures: mathFailures,
      missing: Math.max(0, expectedMath.total - renderedMathNodes.length)
    };
    const mathTextCopy = parsed.body.cloneNode(true);
    mathTextCopy.querySelectorAll(".math-rendered,.math-render-failed,pre,code").forEach(node => node.remove());
    renderedMath.unrenderedDelimitersOutsideCode = countRawMathDelimiters(mathTextCopy.textContent || "");
    return {
      htmlThinking: await compareTexts(expected, actual),
      htmlMath: renderedMath,
      htmlArticles: parsed.querySelectorAll("article.message").length,
      htmlThinkingDetails: actual.length,
      htmlAssets: { imageElements: imageNodes.length, embeddedSvgImages: svgImages, imageSourceKinds, pdfObjects, pdfAttachmentLinks, imageGalleries: parsed.querySelectorAll(".image-gallery").length, galleryImages: parsed.querySelectorAll(".image-gallery-grid img").length },
      htmlSpoilerBlocks: { expected: expectedBlocks, actual: actualBlocks, allMatch: Object.keys(expectedBlocks).every(key => expectedBlocks[key] === actualBlocks[key]) },
      htmlSpoilerUrls: { expectedUnique: expectedUrls.size, foundUnique: actualUrls.size, matched: matchedUrls, missing: expectedUrls.size - matchedUrls },
      htmlDuplicateToolUrls: { expectedSuppressed: duplicateInputs.length, suppressed: duplicateToolUrlsSuppressed, allSuppressed: duplicateToolUrlsSuppressed === duplicateInputs.length }
    };
  }
  function paraText(paragraph) {
    let out = "";
    const walk = node => {
      for (const child of Array.from(node.childNodes || [])) {
        if (child.nodeType !== 1) continue;
        const name = child.localName;
        if (name === "t") out += child.textContent || "";
        else if (name === "br") out += "\n";
        else if (name === "tab") out += "\t";
        else walk(child);
      }
    };
    walk(paragraph);
    return normalize(out);
  }
  async function verifyDocx(blob, transcript, options) {
    const expected = expectedThinking(transcript, options);
    const zip = await JSZip.loadAsync(blob);
    const xml = await zip.file("word/document.xml").async("string");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const paragraphs = Array.from(doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "p"));
    const actual = [];
    for (let i = 0; i < paragraphs.length; i++) {
      const style = paragraphs[i].getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "pStyle")[0];
      const styleId = style?.getAttributeNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "val") || style?.getAttribute("w:val") || "";
      const label = paraText(paragraphs[i]);
      if (styleId === "Heading3" && /^Thinking block \d{2}(?: \(summary\))?$/.test(label)) {
        const content = paragraphs[i + 1] ? paraText(paragraphs[i + 1]) : "";
        actual.push({ text: content });
      }
    }
    const outlineHeadings = paragraphs.filter(p => {
      const style = p.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "pStyle")[0];
      const val = style?.getAttributeNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "val") || style?.getAttribute("w:val");
      return val === "Heading3" && /^Thinking block \d{2}(?: \(summary\))?$/.test(paraText(p));
    }).length;
    const spoilerHeadings = paragraphs.filter(p => {
      const style = p.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "pStyle")[0];
      const val = style?.getAttributeNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "val") || style?.getAttribute("w:val");
      const label = paraText(p);
      return val === "Heading3" && /^(?:Thinking block \d{2}(?: \(summary\))?|Tool call:|Tool result|Attachments \()/.test(label);
    });
    const collapsedSpoilerHeadings = spoilerHeadings.filter(p => p.getElementsByTagNameNS("http://schemas.microsoft.com/office/word/2012/wordml", "collapsed").length > 0).length;
    const mediaNames = Object.keys(zip.files).filter(name => /^word\/media\//i.test(name) && !zip.files[name].dir);
    const mediaExtensions = {};
    for (const name of mediaNames) {
      const ext = (name.split(".").pop() || "unknown").toLowerCase();
      mediaExtensions[ext] = (mediaExtensions[ext] || 0) + 1;
    }
    const drawingElements = doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "drawing").length;
    const expectedBlocks = expectedSpoilerCounts(transcript, options);
    const docxActualBlocks = {
      thinking: spoilerHeadings.filter(p => /^Thinking block \d{2}(?: \(summary\))?$/.test(paraText(p))).length,
      tool: spoilerHeadings.filter(p => /^Tool call:/.test(paraText(p))).length,
      toolResult: spoilerHeadings.filter(p => /^Tool result/.test(paraText(p))).length,
      attachments: spoilerHeadings.filter(p => /^Attachments \(/.test(paraText(p))).length,
      unknown: 0
    };
    const expectedDocxBlocks = { thinking: expectedBlocks.thinking, tool: expectedBlocks.tool, toolResult: expectedBlocks.toolResult, attachments: expectedBlocks.attachments, unknown: 0 };
    const expectedUrls = collectSpoilerUrls(transcript, options);
    const relsXml = zip.file("word/_rels/document.xml.rels") ? await zip.file("word/_rels/document.xml.rels").async("string") : "";
    const rels = relsXml ? new DOMParser().parseFromString(relsXml, "application/xml") : null;
    const relationTargets = new Set(Array.from(rels?.getElementsByTagName("Relationship") || []).filter(rel => rel.getAttribute("TargetMode") === "External" && /\/hyperlink$/.test(rel.getAttribute("Type") || "")).map(rel => {
      try { return new URL(rel.getAttribute("Target")).href; } catch (_) { return null; }
    }).filter(Boolean));
    const matchedUrls = [...expectedUrls].filter(url => relationTargets.has(url)).length;
    const duplicateInputs = expectedDuplicateToolUrlInputs(transcript, options);
    const toolHeadingIndexes = [];
    for (let i = 0; i < paragraphs.length; i++) {
      const style = paragraphs[i].getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "pStyle")[0];
      const val = style?.getAttributeNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "val") || style?.getAttribute("w:val") || "";
      if (val === "Heading3" && /^Tool call:/.test(paraText(paragraphs[i]))) toolHeadingIndexes.push(i);
    }
    const duplicateToolUrlsSuppressed = duplicateInputs.filter(item => {
      const next = paragraphs[toolHeadingIndexes[item.toolIndex] + 1];
      return !urlsInText(next ? paraText(next) : "").has(item.url);
    }).length;
    const mathNs = "http://schemas.openxmlformats.org/officeDocument/2006/math";
    const mathStats = blob.claudeMathStats || {};
    const docxMathText = Array.from(doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "t"), node => node.textContent || "").join(" ");
    const docxMath = {
      ...mathStats,
      errors: Array.isArray(mathStats.errors) ? mathStats.errors : [],
      oMathNodes: doc.getElementsByTagNameNS(mathNs, "oMath").length,
      oMathParaNodes: doc.getElementsByTagNameNS(mathNs, "oMathPara").length,
      rawFormulaDelimiters: countRawMathDelimiters(docxMathText),
      rawLatexCommandOccurrences: (docxMathText.match(/\\(?:frac|int|partial|begin|boxed|pi|vec|lVert|rVert|times|cos|sin)\b/g) || []).length
    };
    return {
      docxThinking: await compareTexts(expected, actual),
      docxMath,
      docxThinkingHeadings: outlineHeadings,
      docxParagraphs: paragraphs.length,
      docxAssets: { mediaFiles: mediaNames.length, mediaExtensions, drawingElements, tables: doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "tbl").length, imageGalleryTables: Array.from(doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "tblCaption")).filter(node => node.getAttributeNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "val") === "Claude image gallery").length, exportImageStats: blob.claudeImageStats || null },
      docxCollapsedSpoilerHeadings: { total: spoilerHeadings.length, wordCollapsedHint: collapsedSpoilerHeadings, onlyOfficeBodyCollapse: false },
      docxSpoilerBlocks: { expected: expectedDocxBlocks, actual: docxActualBlocks, allMatch: Object.keys(expectedDocxBlocks).every(key => expectedDocxBlocks[key] === docxActualBlocks[key]) },
      docxSpoilerUrls: { expectedUnique: expectedUrls.size, foundUnique: relationTargets.size, matched: matchedUrls, missing: expectedUrls.size - matchedUrls },
      docxDuplicateToolUrls: { expectedSuppressed: duplicateInputs.length, suppressed: duplicateToolUrlsSuppressed, allSuppressed: duplicateToolUrlsSuppressed === duplicateInputs.length }
    };
  }
  async function buildReport(transcript, options, format, result) {
    const expected = expectedThinking(transcript, options);
    const sourceCounts = countKinds(transcript);
    const sourceMath = formulaSourceCounts(transcript);
    const thinkingRows = [];
    for (const item of expected) {
      thinkingRows.push({
        messageNumber: item.messageNumber,
        blockNumberInMessage: item.blockNumberInMessage,
        characters: [...item.text].length,
        summarized: item.summarized,
        sha256: await sha256(item.text)
      });
    }
    const report = {
      schema: "claude-exporter-export-audit@2",
      extensionVersion: (() => {
        try { return String(browser.runtime.getManifest()?.version || "unknown"); }
        catch (_) { return "unknown"; }
      })(),
      generatedAt: new Date().toISOString(),
      privacy: {
        conversationTextIncluded: false,
        messageIdsIncluded: false,
        conversationIdIncluded: false,
        fullUrlsIncluded: false,
        note: "This report stores structural metadata, counts and character lengths only; it does not store message text, artifact content, message IDs, conversation IDs, full URLs, image bytes or filenames."
      },
      export: {
        format,
        scope: transcript.exportScope || "all",
        selectedMessageNumber: transcript.selectedMessageNumber || null,
        selectedMessageRole: transcript.selectedMessageRole || null,
        selectedMessageCount: transcript.messages.length,
        originalMessageCount: transcript.originalMessageCount || transcript.messages.length,
        options: { includeTools: !!options.includeTools, includeThinking: !!options.includeThinking, includeImages: !!options.includeImages, includeAttachments: !!options.includeAttachments }
      },
      sourceCounts,
      assets: transcript.assetAudit ? {
        listingAttempted: !!transcript.assetAudit.listingAttempted,
        listingFailed: !!transcript.assetAudit.listingFailed,
        savedCopiesLookupAttempted: !!transcript.assetAudit.savedCopiesLookupAttempted,
        savedCopiesLookupFailed: !!transcript.assetAudit.savedCopiesLookupFailed,
        savedCopiesFound: Number(transcript.assetAudit.savedCopiesFound) || 0,
        savedCopyFilesRecovered: Number(transcript.assetAudit.savedCopyFilesRecovered) || 0,
        savedCopyFailures: Number(transcript.assetAudit.savedCopyFailures) || 0,
        presentFilesPathCount: Number(transcript.assetAudit.presentFilesPathCount) || 0,
        wiggleFallbackAttempted: Number(transcript.assetAudit.wiggleFallbackAttempted) || 0,
        wiggleFallbackSucceeded: Number(transcript.assetAudit.wiggleFallbackSucceeded) || 0,
        fileLinksRecovered: Number(transcript.assetAudit.fileLinksRecovered) || 0,
        fileLinksUnavailable: Number(transcript.assetAudit.fileLinksUnavailable) || 0,
        referencedPathCount: Number(transcript.assetAudit.referencedPathCount) || 0,
        referencedNameCount: Number(transcript.assetAudit.referencedNameCount) || 0,
        listedFiles: Number(transcript.assetAudit.listedFiles) || 0,
        referencedFiles: Number(transcript.assetAudit.referencedFiles) || 0,
        downloadedFiles: Number(transcript.assetAudit.downloadedFiles) || 0,
        imagesDownloaded: Number(transcript.assetAudit.imagesDownloaded) || 0,
        pdfsDownloaded: Number(transcript.assetAudit.pdfsDownloaded) || 0,
        otherFilesDownloaded: Number(transcript.assetAudit.otherFilesDownloaded) || 0,
        failedDownloads: Number(transcript.assetAudit.failedDownloads) || 0,
        failedFileExtensions: transcript.assetAudit.failedFileExtensions || {},
        failedHttpStatuses: transcript.assetAudit.failedHttpStatuses || {},
        domFileLinkFallbackAttempted: !!transcript.assetAudit.domFileLinkFallbackAttempted,
        domFileLinksRecovered: Math.max(0, Math.min(20, Number(transcript.assetAudit.domFileLinksRecovered) || 0)),
        domFileLinkFallbackReason: /^[a-z0-9-]{1,80}$/i.test(String(transcript.assetAudit.domFileLinkFallbackReason || '')) ? transcript.assetAudit.domFileLinkFallbackReason : null,
        skippedForSize: Number(transcript.assetAudit.skippedForSize) || 0,
        visualWidgetsSeen: Number(transcript.assetAudit.visualWidgetsSeen) || 0,
        widgetImagesFound: Number(transcript.assetAudit.widgetImagesFound) || 0,
        widgetImagesEmbedded: Number(transcript.assetAudit.widgetImagesEmbedded) || 0,
        widgetImagesSkipped: Number(transcript.assetAudit.widgetImagesSkipped) || 0,
        imageGalleriesCreated: Number(transcript.assetAudit.imageGalleriesCreated) || 0,
        widgetImagesDuplicateOfPresentedFiles: Number(transcript.assetAudit.widgetImagesDuplicateOfPresentedFiles) || 0,
        presentFilesCalls: Number(transcript.assetAudit.presentFilesCalls) || 0,
        presentFilesAssetsMatched: Number(transcript.assetAudit.presentFilesAssetsMatched) || 0,
        presentFilesImagesEmbedded: Number(transcript.assetAudit.presentFilesImagesEmbedded) || 0,
        presentFilesOtherAssets: Number(transcript.assetAudit.presentFilesOtherAssets) || 0,
        htmlAssetGalleriesCreated: Number(transcript.assetAudit.htmlAssetGalleriesCreated) || 0,
        svgDiagrams: Number(transcript.assetAudit.svgDiagrams) || 0,
        svgExtractionFailed: Number(transcript.assetAudit.svgExtractionFailed) || 0,
        inlineImageBlocks: Number(transcript.assetAudit.inlineImageBlocks) || 0,
        embeddedImageBlocks: Number(transcript.assetAudit.embeddedImageBlocks) || 0,
        attachmentCards: Number(transcript.assetAudit.attachmentCards) || 0,
        imagePayloadUnavailable: Number(transcript.assetAudit.imagePayloadUnavailable) || 0,
        imageGalleryWithoutPayload: Number(transcript.assetAudit.imageGalleryWithoutPayload) || 0,
        iframeAssetsCaptured: Number(transcript.assetAudit.iframeAssetsCaptured) || 0,
        iframeAssetsEmbedded: Number(transcript.assetAudit.iframeAssetsEmbedded) || 0,
        iframeAssetsAssociated: Number(transcript.assetAudit.iframeAssetsAssociated) || 0,
        iframeAssetsUnassociated: Number(transcript.assetAudit.iframeAssetsUnassociated) || 0,
        iframeAssetsDuplicate: Number(transcript.assetAudit.iframeAssetsDuplicate) || 0
      } : null,
      artifactDiagnostics: transcript.artifactDiagnostics ? {
        api: transcript.artifactDiagnostics.api || null,
        dom: transcript.artifactDiagnostics.dom || null
      } : null,
      artifactCapture: transcript.artifactCapture ? {
        schema: transcript.artifactCapture.schema || "claude-artifact-html-capture@1",
        attempted: !!transcript.artifactCapture.attempted,
        succeeded: !!transcript.artifactCapture.succeeded,
        method: transcript.artifactCapture.method || null,
        contentType: transcript.artifactCapture.contentType || null,
        htmlCharacters: Math.max(0, Math.min(8 * 1024 * 1024, Number(transcript.artifactCapture.htmlCharacters) || 0)),
        titleCharacters: Math.max(0, Math.min(10000, Number(transcript.artifactCapture.titleCharacters) || 0)),
        elementCounts: transcript.artifactCapture.elementCounts && typeof transcript.artifactCapture.elementCounts === "object" ? transcript.artifactCapture.elementCounts : {},
        candidateFrameCount: Math.max(0, Math.min(40, Number(transcript.artifactCapture.candidateFrameCount) || 0)),
        messageAssociationMethod: transcript.artifactCapture.messageAssociationMethod || null,
        htmlAvailable: !!transcript.artifactCapture.htmlAvailable,
        artifactUrlAvailable: !!transcript.artifactCapture.artifactUrlAvailable,
        conversationUrlAvailable: !!transcript.artifactCapture.conversationUrlAvailable,
        linkFallbackUsed: !!transcript.artifactCapture.linkFallbackUsed,
        linkRecovered: !!transcript.artifactCapture.linkRecovered,
        cardLinkAvailable: !!transcript.artifactCapture.cardLinkAvailable,
        cardLinkSource: ['sidebar-card', 'sidebar-card-action', 'sidebar-card-panel', 'api-artifact-tool-result'].includes(transcript.artifactCapture.cardLinkSource) ? transcript.artifactCapture.cardLinkSource : null,
        cardActionKind: ['download', 'preview', 'view', 'open', 'publish', 'share', 'link', 'artifact-action'].includes(transcript.artifactCapture.cardActionKind) ? transcript.artifactCapture.cardActionKind : null,
        actionLinksRecovered: Math.max(0, Math.min(100, Number(transcript.artifactCapture.actionLinksRecovered) || 0)),
        linkDiscovery: transcript.artifactCapture.linkDiscovery && typeof transcript.artifactCapture.linkDiscovery === 'object' ? {
          schema: transcript.artifactCapture.linkDiscovery.schema || 'claude-artifact-link-discovery@1',
          status: ['unique', 'ambiguous', 'missing'].includes(transcript.artifactCapture.linkDiscovery.status) ? transcript.artifactCapture.linkDiscovery.status : 'unknown',
          source: ['sidebar-card', 'sidebar-card-action', 'sidebar-card-panel', 'api-artifact-tool-result'].includes(transcript.artifactCapture.linkDiscovery.source) ? transcript.artifactCapture.linkDiscovery.source : null,
          routeFamily: ['artifact-short-id', 'artifacts-plural-short-id', 'code-artifact-uuid'].includes(transcript.artifactCapture.linkDiscovery.routeFamily) ? transcript.artifactCapture.linkDiscovery.routeFamily : null,
          sidebarAnchorCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.sidebarAnchorCount) || 0)),
          sidebarRouteCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.sidebarRouteCount) || 0)),
          actionControlCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.actionControlCount) || 0)),
          actionDirectRouteCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.actionDirectRouteCount) || 0)),
          actionPanelCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.actionPanelCount) || 0)),
          actionRouteCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.actionRouteCount) || 0)),
          actionLinkCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.actionLinkCount) || 0)),
          unresolvedActionCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.unresolvedActionCount) || 0)),
          ambiguousActionCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.ambiguousActionCount) || 0)),
          bodyAnchorCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.bodyAnchorCount) || 0)),
          bodyRouteCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.bodyRouteCount) || 0)),
          sameTargetAsMessageBody: typeof transcript.artifactCapture.linkDiscovery.sameTargetAsMessageBody === 'boolean' ? transcript.artifactCapture.linkDiscovery.sameTargetAsMessageBody : null,
          apiArtifactToolUseCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.apiArtifactToolUseCount) || 0)),
          apiToolResultsMatched: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.apiToolResultsMatched) || 0)),
          apiToolResultsWithArtifactRoute: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.apiToolResultsWithArtifactRoute) || 0)),
          apiDistinctRouteCount: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.apiDistinctRouteCount) || 0)),
          apiSourceFileMatches: Math.max(0, Math.min(100, Number(transcript.artifactCapture.linkDiscovery.apiSourceFileMatches) || 0)),
          apiMessageAssociationAvailable: !!transcript.artifactCapture.linkDiscovery.apiMessageAssociationAvailable,
          apiRouteAvailable: !!transcript.artifactCapture.linkDiscovery.apiRouteAvailable,
          apiRouteMatchesDom: typeof transcript.artifactCapture.linkDiscovery.apiRouteMatchesDom === 'boolean' ? transcript.artifactCapture.linkDiscovery.apiRouteMatchesDom : null,
          reason: String(transcript.artifactCapture.linkDiscovery.reason || '').slice(0, 80) || null
        } : null,
        attachedToMessage: !!transcript.artifactCapture.attachedToMessage,
        supplemental: !!transcript.artifactCapture.supplemental,
        reason: transcript.artifactCapture.reason || null,
        note: "Metadata only; captured HTML source, rendered text, artifact IDs and full URLs are not stored in the audit."
      } : null,
      iframeDiagnostics: transcript.iframeDiagnostics ? {
        schema: transcript.iframeDiagnostics.schema,
        capturedAt: transcript.iframeDiagnostics.capturedAt,
        topFrameOrigin: transcript.iframeDiagnostics.topFrameOrigin,
        topFrameIframesDetected: transcript.iframeDiagnostics.topFrameIframesDetected,
        topFrameIframes: transcript.iframeDiagnostics.topFrameIframes || [],
        childFramesScanned: transcript.iframeDiagnostics.childFramesScanned,
        frameAssetWait: transcript.iframeDiagnostics.frameAssetWait && typeof transcript.iframeDiagnostics.frameAssetWait === 'object' ? {
          attempted: !!transcript.iframeDiagnostics.frameAssetWait.attempted,
          targetFrameCount: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.frameAssetWait.targetFrameCount) || 0)),
          targetOriginCount: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.frameAssetWait.targetOriginCount) || 0)),
          matchingFrameReports: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.frameAssetWait.matchingFrameReports) || 0)),
          polls: Math.max(0, Math.min(1000, Number(transcript.iframeDiagnostics.frameAssetWait.polls) || 0)),
          waitMs: Math.max(0, Math.min(30000, Number(transcript.iframeDiagnostics.frameAssetWait.waitMs) || 0)),
          expectedAssets: Math.max(0, Math.min(500, Number(transcript.iframeDiagnostics.frameAssetWait.expectedAssets) || 0)),
          deliveredAssets: Math.max(0, Math.min(500, Number(transcript.iframeDiagnostics.frameAssetWait.deliveredAssets) || 0)),
          completedAssets: Math.max(0, Math.min(500, Number(transcript.iframeDiagnostics.frameAssetWait.completedAssets) || 0)),
          pendingTransfers: Math.max(0, Math.min(100, Number(transcript.iframeDiagnostics.frameAssetWait.pendingTransfers) || 0)),
          completed: transcript.iframeDiagnostics.frameAssetWait.completed === true,
          timedOut: transcript.iframeDiagnostics.frameAssetWait.timedOut === true,
          errorCode: /^[a-z0-9_-]{1,60}$/i.test(String(transcript.iframeDiagnostics.frameAssetWait.errorCode || '')) ? transcript.iframeDiagnostics.frameAssetWait.errorCode : null,
          deliveryDiagnostics: transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics && typeof transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics === 'object' ? {
            reportsReceived: Math.max(0, Math.min(1000, Number(transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics.reportsReceived) || 0)),
            reportsAccepted: Math.max(0, Math.min(1000, Number(transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics.reportsAccepted) || 0)),
            reportsRejected: Math.max(0, Math.min(1000, Number(transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics.reportsRejected) || 0)),
            acceptedFromSenderOrigin: Math.max(0, Math.min(1000, Number(transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics.acceptedFromSenderOrigin) || 0)),
            senderUrlSchemes: transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics.senderUrlSchemes || {},
            rejectionReasons: transcript.iframeDiagnostics.frameAssetWait.deliveryDiagnostics.rejectionReasons || {}
          } : null
        } : null,
        nestedFrameDiagnostics: transcript.iframeDiagnostics.nestedFrameDiagnostics && typeof transcript.iframeDiagnostics.nestedFrameDiagnostics === 'object' ? {
          schema: 'claude-exporter-nested-frame-diagnostics@1',
          nestedIframesDiscovered: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedIframesDiscovered) || 0)),
          nestedEmptySrcFrames: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedEmptySrcFrames) || 0)),
          nestedSandboxedFrames: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedSandboxedFrames) || 0)),
          nestedEmptySandboxedFrames: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedEmptySandboxedFrames) || 0)),
          nestedFrameReportsReceived: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameReportsReceived) || 0)),
          nestedSandboxedFrameReportsReceived: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedSandboxedFrameReportsReceived) || 0)),
          nestedEmptySandboxedFrameReportsReceived: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedEmptySandboxedFrameReportsReceived) || 0)),
          nestedFrameReportsWithMcpOrigin: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameReportsWithMcpOrigin) || 0)),
          nestedFrameReportsWithVisuals: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameReportsWithVisuals) || 0)),
          nestedFrameImagesFound: Math.max(0, Math.min(500, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameImagesFound) || 0)),
          nestedFrameSvgElementsFound: Math.max(0, Math.min(100000, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameSvgElementsFound) || 0)),
          nestedFrameAssetsCaptured: Math.max(0, Math.min(100, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameAssetsCaptured) || 0)),
          nestedFrameAssetsAssociated: Math.max(0, Math.min(100, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameAssetsAssociated) || 0)),
          nestedFrameReportsMissing: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameReportsMissing) || 0)),
          nestedFrameDirectAccessSucceeded: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameDirectAccessSucceeded) || 0)),
          nestedFrameDirectAccessBlocked: Math.max(0, Math.min(200, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameDirectAccessBlocked) || 0)),
          nestedFrameImagesSeenByParent: Math.max(0, Math.min(500, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameImagesSeenByParent) || 0)),
          nestedFrameSvgSeenByParent: Math.max(0, Math.min(100000, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameSvgSeenByParent) || 0)),
          nestedFrameCanvasSeenByParent: Math.max(0, Math.min(100, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameCanvasSeenByParent) || 0)),
          nestedFrameAssetsCapturedByParent: Math.max(0, Math.min(12, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.nestedFrameAssetsCapturedByParent) || 0)),
          widgetMessageAssociationFallbackAttempted: transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackAttempted === true,
          widgetMessageAssociationFallbackApplied: transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackApplied === true,
          widgetMessageAssociationFallbackTargetMessages: Math.max(0, Math.min(40, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackTargetMessages) || 0)),
          widgetMessageAssociationFallbackMcpFramesWithAssets: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackMcpFramesWithAssets) || 0)),
          widgetMessageAssociationFallbackMethod: /^[a-z0-9-]{1,100}$/i.test(String(transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackMethod || '')) ? transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackMethod : null,
          widgetMessageAssociationFallbackReason: /^[a-z0-9-]{1,100}$/i.test(String(transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackReason || '')) ? transcript.iframeDiagnostics.nestedFrameDiagnostics.widgetMessageAssociationFallbackReason : null
        } : null,
        childFrameReportsMatchedToTopIframes: Number(transcript.iframeDiagnostics.childFrameReportsMatchedToTopIframes) || 0,
        childFrameReports: transcript.iframeDiagnostics.childFrameReports || [],
        frameAssetsFound: Number(transcript.iframeDiagnostics.frameAssetsFound) || 0,
        frameAssetsAssociated: Number(transcript.iframeDiagnostics.frameAssetsAssociated) || 0,
        frameAssetsUnassociated: Number(transcript.iframeDiagnostics.frameAssetsUnassociated) || 0,
        assetTransferDiagnostics: transcript.iframeDiagnostics.assetTransferDiagnostics || null,
        widgetHydration: transcript.iframeDiagnostics.widgetHydration ? {
          attempted: !!transcript.iframeDiagnostics.widgetHydration.attempted,
          targetWidgetMessages: Math.max(0, Math.min(40, Number(transcript.iframeDiagnostics.widgetHydration.targetWidgetMessages) || 0)),
          targetRowsFound: Math.max(0, Math.min(40, Number(transcript.iframeDiagnostics.widgetHydration.targetRowsFound) || 0)),
          scrollsSucceeded: Math.max(0, Math.min(40, Number(transcript.iframeDiagnostics.widgetHydration.scrollsSucceeded) || 0)),
          activationWaitMs: Math.max(0, Math.min(30000, Number(transcript.iframeDiagnostics.widgetHydration.activationWaitMs) || 0)),
          activatedFrameCount: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.widgetHydration.activatedFrameCount) || 0)),
          frameAssociations: Math.max(0, Math.min(80, Number(transcript.iframeDiagnostics.widgetHydration.frameAssociations) || 0)),
          scrollScanAttempted: transcript.iframeDiagnostics.widgetHydration.scrollScanAttempted === true,
          scrollRootFound: transcript.iframeDiagnostics.widgetHydration.scrollRootFound === true,
          scrollRootType: /^(document|element)$/.test(String(transcript.iframeDiagnostics.widgetHydration.scrollRootType || '')) ? transcript.iframeDiagnostics.widgetHydration.scrollRootType : null,
          scrollScanSteps: Math.max(0, Math.min(64, Number(transcript.iframeDiagnostics.widgetHydration.scrollScanSteps) || 0)),
          scrollScanWaitMs: Math.max(0, Math.min(30000, Number(transcript.iframeDiagnostics.widgetHydration.scrollScanWaitMs) || 0)),
          scrollScanRestored: transcript.iframeDiagnostics.widgetHydration.scrollScanRestored === true,
          rowDiscoveryMethod: /^(initial-dom|virtualized-scroll-scan|not-found)$/.test(String(transcript.iframeDiagnostics.widgetHydration.rowDiscoveryMethod || '')) ? transcript.iframeDiagnostics.widgetHydration.rowDiscoveryMethod : null,
          failureReason: /^[a-z0-9-]{1,100}$/i.test(String(transcript.iframeDiagnostics.widgetHydration.failureReason || '')) ? transcript.iframeDiagnostics.widgetHydration.failureReason : null
        } : null,
        limitation: transcript.iframeDiagnostics.limitation
      } : null,
      math: {
        source: sourceMath,
        html: result?.htmlMath || null,
        docx: result?.docxMath || null,
        note: "TeX source is counted but never stored in the audit. HTML/PDF counts locally rendered self-contained SVG formulas. DOCX reports editable OMML objects and conversion failures. PDF final bytes are still checked visually after Firefox Save as PDF."
      },
      thinking: {
        expectedBlocks: expected.length,
        totalCharacters: thinkingRows.reduce((sum, row) => sum + row.characters, 0),
        blocks: thinkingRows
      },
      verification: {
        html: result?.htmlThinking || null,
        docx: result?.docxThinking || null,
        htmlArticleCount: result?.htmlArticles ?? null,
        htmlThinkingDetails: result?.htmlThinkingDetails ?? null,
        docxThinkingHeadings: result?.docxThinkingHeadings ?? null,
        docxCollapsedSpoilerHeadings: result?.docxCollapsedSpoilerHeadings ?? null,
        docxSpoilerBlocks: result?.docxSpoilerBlocks ?? null,
        htmlSpoilerBlocks: result?.htmlSpoilerBlocks ?? null,
        docxSpoilerUrls: result?.docxSpoilerUrls ?? null,
        htmlSpoilerUrls: result?.htmlSpoilerUrls ?? null,
        docxDuplicateToolUrls: result?.docxDuplicateToolUrls ?? null,
        htmlDuplicateToolUrls: result?.htmlDuplicateToolUrls ?? null,
        htmlAssets: result?.htmlAssets ?? null,
        docxAssets: result?.docxAssets ?? null,
        docxParagraphs: result?.docxParagraphs ?? null,
        finalPdfBytesChecked: false,
        note: format === "pdf"
          ? "The extension verifies the exact HTML print source, Thinking blocks and spoiler hyperlinks before opening Firefox Print. Firefox's saved PDF bytes are not accessible to the extension, so final pagination/clipping and clickable PDF annotations must be checked from the resulting PDF. PDF output is static; spoiler bodies are expanded for completeness."
          : format === "docx"
            ? "The DOCX OOXML package is reopened and each Thinking block is compared with the source transcript by character count and SHA-256. Spoiler heading counts, embedded media part counts, drawing elements, image gallery item counts and image conversion failures are checked. SVG/BMP/WebP gallery assets are rasterized to PNG where needed. Spoiler URL targets are counted without recording the URLs."
            : "The generated HTML DOM is reopened and every Thinking block is compared with the source transcript by character count and SHA-256. Spoiler counts, ordinary image elements, extracted visual-widget galleries, embedded SVG elements, PDF objects, attachment links and spoiler URL links are checked. A visual widget without safely extractable image bytes or usable URLs is recorded as unavailable rather than fabricated."
      }
    };
    return report;
  }
  window.ClaudeExportAudit = { verifyHtml, verifyDocx, buildReport };
})();
