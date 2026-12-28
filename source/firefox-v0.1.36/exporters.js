/* Local HTML / PDF-preview / DOCX renderers. No remote libraries or network calls. */
"use strict";

(function () {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const goodUrl = value => {
    try { const u = new URL(value); return ["https:", "http:", "mailto:"].includes(u.protocol) ? u.href : null; }
    catch (_) { return null; }
  };
  const artifactActionLinkLabel = kind => ({
    view: "Open HTML view in Claude",
    preview: "Open Artifact preview in Claude",
    download: "Open Artifact download action in Claude",
    open: "Open Artifact action in Claude",
    publish: "Open published Artifact action in Claude",
    share: "Open Artifact sharing action in Claude",
    link: "Open Artifact link action in Claude"
  })[String(kind || "").toLowerCase()] || "Open additional Artifact action in Claude";
  // Claude sometimes exposes the generic /downloads landing page as an
  // attachment URL. It is not a resource-specific link and must not be exported.
  const goodAttachmentUrl = value => {
    const safe = goodUrl(value);
    if (!safe) return null;
    try {
      const u = new URL(safe);
      if (u.origin === "https://claude.ai" && /^\/downloads?\/?$/i.test(u.pathname)) return null;
      return safe;
    } catch (_) { return null; }
  };
  const attr = value => esc(value).replace(/`/g, "&#96;");
  // TeX tokens must be isolated before Markdown emphasis so subscripts such
  // as \int_0 and \vert_0 are never parsed as italic Markdown.
  function mathTokenRegex() {
    return /(`+[^`]+`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\]|(?<!\\)(?<!\$)\$(?!\$)(?:\\.|[^$\n])+?\$(?!\$))/g;
  }
  function parseMathToken(raw) {
    const token = String(raw || "");
    if (token.startsWith("$$") && token.endsWith("$$")) return { tex: token.slice(2, -2).trim(), display: true };
    if (token.startsWith("\\[") && token.endsWith("\\]")) return { tex: token.slice(2, -2).trim(), display: true };
    if (token.startsWith("\\(") && token.endsWith("\\)")) return { tex: token.slice(2, -2).trim(), display: false };
    if (token.startsWith("$") && token.endsWith("$")) return { tex: token.slice(1, -1).trim(), display: false };
    return null;
  }
  function mathTokensInText(source) {
    const found = [], regex = mathTokenRegex();
    let match;
    while ((match = regex.exec(String(source ?? "")))) {
      if (match[0].startsWith("`")) continue;
      const parsed = parseMathToken(match[0]);
      if (parsed?.tex) found.push(parsed);
    }
    return found;
  }
  function onlyMathToken(source) {
    return parseMathToken(String(source ?? "").trim());
  }
  function renderMathFragment(tex, display) {
    if (!window.MathJax || typeof window.MathJax.typeset !== "function") {
      throw new Error("Локалният MathJax още не е готов");
    }
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "position:fixed!important;left:-100000px!important;top:0!important;visibility:hidden!important;pointer-events:none!important;width:920px!important;font-size:16px!important;";
    const source = document.createElement(display ? "div" : "span");
    source.textContent = display ? `\\[${tex}\\]` : `\\(${tex}\\)`;
    host.appendChild(source);
    document.body.appendChild(host);
    let svgHtml = "", mathml = "";
    try {
      window.MathJax.typeset([host]);
      const container = source.querySelector("mjx-container") || host.querySelector("mjx-container");
      if (!container) throw new Error("MathJax не създаде SVG контейнер");
      const clone = container.cloneNode(true);
      clone.querySelectorAll("mjx-assistive-mml").forEach(node => node.remove());
      svgHtml = clone.outerHTML || "";
      const mmlNode = source.querySelector("mjx-assistive-mml math") || host.querySelector("mjx-assistive-mml math");
      if (mmlNode) {
        mathml = mmlNode.outerHTML || "";
      } else {
        const mathDocument = window.MathJax.startup?.document;
        const mathItems = mathDocument?.math;
        const lastItem = mathItems && mathItems.length ? mathItems[mathItems.length - 1] : null;
        if (lastItem?.root && typeof mathDocument?.toMML === "function") mathml = mathDocument.toMML(lastItem.root);
      }
      if (!/<svg\b/i.test(svgHtml)) throw new Error("SVG резултатът е празен");
    } finally {
      try { window.MathJax.typesetClear?.([host]); } catch (_) {}
      host.remove();
    }
    return { svgHtml, mathml };
  }
  function renderMathHtml(tex, display) {
    try {
      const rendered = renderMathFragment(tex, display);
      return `<span class="math-rendered" data-math-display="${display ? "block" : "inline"}">${rendered.svgHtml}</span>`;
    } catch (error) {
      return `<span class="math-render-failed" data-math-display="${display ? "block" : "inline"}">[Формулата не може да бъде визуализирана]</span>`;
    }
  }

  function splitUrlSuffix(value) {
    let url = String(value || ""), suffix = "";
    while (/[.,!?;:]$/.test(url)) { suffix = url.slice(-1) + suffix; url = url.slice(0, -1); }
    const pairs = [[")", "("], ["]", "["], ["}", "{"]];
    for (const [close, open] of pairs) {
      while (url.endsWith(close) && (url.split(close).length - 1) > (url.split(open).length - 1)) {
        suffix = close + suffix; url = url.slice(0, -1);
      }
    }
    return { url, suffix };
  }
  function inlineHtml(source) {
    const text = String(source ?? "");
    // Code spans are protected first; TeX is captured as an atomic token
    // before links, bold/strike, or Markdown italic processing.
    const token = /(`+[^`]+`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\]|(?<!\\)(?<!\$)\$(?!\$)(?:\\.|[^$\n])+?\$(?!\$)|!?\[[^\]]*\]\([^)]+\)|https?:\/\/[^\s<>"']+|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|(?<!\*)\*[^*\n]+\*(?!\*)|(?<!_)_[^_\n]+_(?!_))/g;
    let out = "", last = 0, match;
    while ((match = token.exec(text))) {
      out += esc(text.slice(last, match.index));
      const value = match[0];
      const math = parseMathToken(value);
      if (math) {
        out += renderMathHtml(math.tex, math.display);
      } else if (/^https?:\/\//i.test(value)) {
        const parts = splitUrlSuffix(value);
        const url = goodUrl(parts.url);
        out += url ? `<a href="${attr(url)}" target="_blank" rel="noopener noreferrer">${esc(parts.url)}</a>${esc(parts.suffix)}` : esc(value);
      } else if (value.startsWith("![")) {
        const m = value.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
        const url = m && goodUrl(m[2]);
        out += url ? `<a href="${attr(url)}" rel="noopener noreferrer">[Image: ${esc(m[1] || "open image link")}]</a>` : esc(value);
      } else if (value.startsWith("[")) {
        const m = value.match(/^\[([^\]]*)\]\(([^)]+)\)$/);
        const url = m && goodUrl(m[2]);
        out += url ? `<a href="${attr(url)}" target="_blank" rel="noopener noreferrer">${inlineHtml(m[1])}</a>` : esc(value);
      } else if (value.startsWith("`")) {
        out += `<code>${esc(value.replace(/^`+|`+$/g, ""))}</code>`;
      } else if (value.startsWith("**") || value.startsWith("__")) {
        out += `<strong>${inlineHtml(value.slice(2, -2))}</strong>`;
      } else if (value.startsWith("~~")) {
        out += `<del>${inlineHtml(value.slice(2, -2))}</del>`;
      } else {
        out += `<em>${inlineHtml(value.slice(1, -1))}</em>`;
      }
      last = token.lastIndex;
    }
    out += esc(text.slice(last));
    return out.replace(/\\\n/g, "<br>");
  }

  function isTableDivider(line) {
    const parts = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
    return parts.length > 1 && parts.every(part => /^\s*:?-{3,}:?\s*$/.test(part));
  }
  function tableCells(line) { return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(s => s.trim()); }

  function markdownHtml(source, plain) {
    const text = String(source ?? "").replace(/\r/g, "");
    if (plain) return text.split("\n").map(line => `<p>${plainTextHtmlWithLinks(line) || "&nbsp;"}</p>`).join("");
    const lines = text.split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = line.match(/^\s*(```+|~~~+)\s*([\w.+-]*)\s*$/);
      if (fence) {
        const marker = fence[1].slice(0, 3), lang = fence[2] || "";
        i++;
        const code = [];
        while (i < lines.length && !new RegExp(`^\\s*${marker === "```" ? "`" : "~"}{3,}\\s*$`).test(lines[i])) code.push(lines[i++]);
        if (i < lines.length) i++;
        out.push(`<pre><code${lang ? ` class="language-${attr(lang)}"` : ""}>${esc(code.join("\n"))}</code></pre>`);
        continue;
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (heading) { const level = heading[1].length; out.push(`<h${level}>${inlineHtml(heading[2])}</h${level}>`); i++; continue; }
      if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
      if (i + 1 < lines.length && line.includes("|") && isTableDivider(lines[i + 1])) {
        const headers = tableCells(line); i += 2; const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(tableCells(lines[i++]));
        out.push(`<table><thead><tr>${headers.map(c => `<th>${inlineHtml(c)}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${headers.map((_, n) => `<td>${inlineHtml(row[n] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*> ?/, ""));
        out.push(`<blockquote>${markdownHtml(quote.join("\n"), false)}</blockquote>`); continue;
      }
      const listMatch = line.match(/^\s*([-*+] |\d+\. )(.*)$/);
      if (listMatch) {
        const ordered = /^\s*\d+\./.test(line), tag = ordered ? "ol" : "ul";
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^\s*(?:[-*+] |\d+\. )(.*)$/);
          if (!m || (/^\s*\d+\./.test(lines[i])) !== ordered) break;
          items.push(`<li>${inlineHtml(m[1])}</li>`); i++;
        }
        out.push(`<${tag}>${items.join("")}</${tag}>`); continue;
      }
      const paragraph = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|```|~~~|>|---+$|___+$|\*\*\*+$)/.test(lines[i]) &&
        !(i + 1 < lines.length && lines[i].includes("|") && isTableDivider(lines[i + 1])) &&
        !/^\s*(?:[-*+] |\d+\. )/.test(lines[i])) {
        paragraph.push(lines[i++]);
      }
      if (!paragraph.length) { paragraph.push(lines[i++]); }
      out.push(`<p>${paragraph.map(inlineHtml).join("<br>")}</p>`);
    }
    return out.join("\n");
  }

  function plainTextHtmlWithLinks(source) {
    const text = String(source ?? ""), regex = /https?:\/\/[^\s<>\"']+/gi;
    let out = "", last = 0, match;
    while ((match = regex.exec(text))) {
      out += esc(text.slice(last, match.index));
      const parts = splitUrlSuffix(match[0]), url = goodUrl(parts.url);
      out += url ? `<a href="${attr(url)}" target="_blank" rel="noopener noreferrer">${esc(parts.url)}</a>${esc(parts.suffix)}` : esc(match[0]);
      last = regex.lastIndex;
    }
    return out + esc(text.slice(last));
  }
  function urlsInText(source) {
    const urls = new Set();
    const regex = /https?:\/\/[^\s<>\"']+/gi;
    let match;
    while ((match = regex.exec(String(source ?? "")))) {
      const parts = splitUrlSuffix(match[0]);
      const normalized = goodUrl(parts.url);
      if (normalized) urls.add(normalized);
    }
    return urls;
  }
  // When Claude already repeats an input URL in the visible tool-call message
  // (for example: "Fetching: https://..."), omit that same top-level URL field
  // from the JSON body. Keep all other arguments intact.
  function toolInputForDisplay(block) {
    const input = block?.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) return input;
    const messageUrls = urlsInText(block.message);
    if (!messageUrls.size) return input;
    const filtered = { ...input };
    for (const key of Object.keys(filtered)) {
      if (!/^(url|uri)$/i.test(key) || typeof filtered[key] !== "string") continue;
      const normalized = goodUrl(filtered[key]);
      if (normalized && messageUrls.has(normalized)) delete filtered[key];
    }
    return Object.keys(filtered).length ? filtered : null;
  }
  function blockHtml(block, options) {
    switch (block.kind) {
      case "text": return `<div class="message-text">${markdownHtml(block.text, block.format === "plain")}</div>`;
      case "thinking": return options.includeThinking ? `<details class="thinking"><summary>Thinking${block.summarized ? " (summary)" : ""}</summary><pre>${plainTextHtmlWithLinks(block.text)}</pre></details>` : "";
      case "tool_use": {
        if (!options.includeTools) return "";
        const visibleInput = toolInputForDisplay(block);
        const inputHtml = visibleInput == null ? "" : `<pre>${plainTextHtmlWithLinks(JSON.stringify(visibleInput, null, 2))}</pre>`;
        return `<details class="tool"><summary>Tool call: ${plainTextHtmlWithLinks(block.name)}${block.message ? ` — ${plainTextHtmlWithLinks(block.message)}` : ""}</summary>${inputHtml}</details>`;
      }
      case "tool_result": return options.includeTools ? `<details class="tool-result${block.isError ? " error" : ""}"><summary>${block.isError ? "Tool result (error)" : "Tool result"}${block.name ? `: ${plainTextHtmlWithLinks(block.name)}` : ""}</summary>${block.text ? `<pre>${plainTextHtmlWithLinks(block.text)}</pre>` : ""}${(block.sources || []).map(s => { const url = goodUrl(s.url); return url ? `<p><a href="${attr(url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a></p>` : `<p>${esc(s.title)}</p>`; }).join("")}</details>` : "";
      case "artifact": return `<section class="artifact"><h4>${esc(block.title || "Artifact")}${block.version > 1 ? ` · v${block.version}` : ""}${block.partial ? " · partial update" : ""}</h4><pre><code>${esc(block.content)}</code></pre></section>`;
      case "artifact_file": {
        const openUrl = goodUrl(block.openUrl);
        const cardUrl = goodUrl(block.cardUrl);
        const conversationUrl = goodUrl(block.conversationUrl);
        const isCardLink = block.linkKind === "artifact-card";
        const links = [];
        if (openUrl) {
          if (isCardLink) {
            links.push(`<a href="${attr(openUrl)}" target="_blank" rel="noopener noreferrer">Open Artifact card in Claude</a>`);
          } else {
            links.push(`<a href="${attr(openUrl)}" target="_blank" rel="noopener noreferrer">Open original HTML Artifact in Claude</a>`);
            // Keep the existing preview-panel action for iframe-captured Artifacts.
            links.push(`<a href="${attr(openUrl)}" target="_blank" rel="noopener noreferrer">Open HTML preview panel in Claude</a>`);
          }
        }
        if (cardUrl && cardUrl !== openUrl) links.push(`<a href="${attr(cardUrl)}" target="_blank" rel="noopener noreferrer">Open Artifact card in Claude</a>`);
        const seenActionUrls = new Set([openUrl, cardUrl].filter(Boolean));
        for (const actionLink of Array.isArray(block.actionLinks) ? block.actionLinks : []) {
          const actionUrl = goodUrl(actionLink?.openUrl);
          if (!actionUrl || seenActionUrls.has(actionUrl)) continue;
          seenActionUrls.add(actionUrl);
          links.push(`<a href="${attr(actionUrl)}" target="_blank" rel="noopener noreferrer">${esc(artifactActionLinkLabel(actionLink.actionKind))}</a>`);
        }
        if (conversationUrl) links.push(`<a href="${attr(conversationUrl)}" target="_blank" rel="noopener noreferrer">Open original conversation</a>`);
        const capturedLocally = typeof block.html === "string" && block.html.trim().length > 0;
        const description = capturedLocally
          ? "The generated HTML was captured locally from its Claude Artifact frame."
          : isCardLink
            ? "This is the published Artifact card in Claude. The live Artifact remains hosted by Claude; its source HTML was not captured locally."
            : "The live HTML Artifact is hosted by Claude. Use the link below to open its preview.";
        const heading = isCardLink ? "Artifact card" : "HTML Artifact";
        return `<section class="artifact-file"><h4>${heading}: ${esc(block.title || "Claude Artifact")}</h4><p>${description}</p>${links.length ? `<p class="artifact-file-links">${links.join(" · ")}</p>` : "<p class=empty>Artifact link unavailable.</p>"}</section>`;
      }
      case "image": {
        if (!options.includeImages) return "";
        const src = block.dataUrl || goodUrl(block.url);
        return src
          ? `<figure class="export-image"><img src="${attr(src)}" alt="${attr(block.name || "Claude image")}"><figcaption>${esc(block.caption || block.name || "Image")}</figcaption></figure>`
          : `<p class="missing-image">[Image preview unavailable: ${esc(block.name || "image")}]</p>`;
      }
      case "image_gallery": {
        if (!options.includeImages) return "";
        const items = (block.items || []).filter(item => item && (item.dataUrl || goodUrl(item.url)));
        if (!items.length) return `<p class="missing-image">[Image gallery unavailable: ${esc(block.title || "visual widget")}]</p>`;
        const keepTogether = items.length > 0 && items.length <= 4 ? " image-gallery-keep-together" : "";
        return `<section class="image-gallery${keepTogether}"><h4>${esc(block.title || "Generated images")}</h4><div class="image-gallery-grid">${items.map(item => {
          const src = item.dataUrl || goodUrl(item.url);
          return `<figure class="export-image"><img src="${attr(src)}" alt="${attr(item.name || item.caption || "Claude image")}"><figcaption>${esc(item.caption || item.name || "Image")}</figcaption></figure>`;
        }).join("")}</div></section>`;
      }
      case "attachments": return options.includeAttachments ? `<details class="attachments"><summary>Attachments (${block.items.length})</summary>${block.items.map(item => {
        // Prefer Claude's verified original file route for the hyperlink. Keep
        // the embedded data URL separately for an offline PDF preview.
        const originalUrl = goodAttachmentUrl(item.downloadUrl);
        const download = originalUrl || item.dataUrl;
        const preview = item.previewDataUrl ? `<figure class="attachment-preview"><img src="${attr(item.previewDataUrl)}" alt="Preview: ${attr(item.name)}"></figure>` : "";
        const pdfFallbackUrl = originalUrl || item.dataUrl || "#";
        const pdfEmbed = item.mimeType === "application/pdf" && item.dataUrl ? `<object class="pdf-attachment-preview" data="${attr(item.dataUrl)}" type="application/pdf"><p>PDF preview is unavailable in this viewer. <a href="${attr(pdfFallbackUrl)}" download="${attr(item.name)}">Open/download PDF</a></p></object>` : "";
        const attachmentLinkLabel = item.downloadSource === "dom-file-route" && !item.downloadIsDirect
          ? "Open original file in Claude"
          : item.mimeType === "application/pdf" ? "Open / download original PDF" : "Download original file";
        const downloadAttribute = item.downloadSource && item.downloadIsDirect === false ? "" : ` download="${attr(item.name)}"`;
        const link = download ? `<p><a href="${attr(download)}"${downloadAttribute}>${attachmentLinkLabel}</a></p>` : "";
        const unavailable = item.downloadUnavailableReason ? `<p class="file-unavailable">Original file link unavailable: ${esc(item.downloadUnavailableReason)}</p>` : "";
        return `<section><strong>${plainTextHtmlWithLinks(item.name)}</strong>${item.mimeType ? ` <small>${esc(item.mimeType)}</small>` : ""}${item.size ? ` <small>(${Math.round(item.size / 1024)} KB)</small>` : ""}${preview}${pdfEmbed}${link}${unavailable}${item.extractedText ? `<pre>${plainTextHtmlWithLinks(item.extractedText)}</pre>` : ""}</section>`;
      }).join("")}</details>` : "";
      case "unknown": return `<details class="unknown"><summary>Unrecognized content block: ${esc(block.type)}</summary><pre>${plainTextHtmlWithLinks(JSON.stringify(block.raw, null, 2))}</pre></details>`;
      default: return "";
    }
  }

  function formatTimestamp(value) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
  }

  function exportScopeLabel(transcript) {
    if (transcript.exportScope === "one") {
      const role = transcript.selectedMessageRole === "user" ? "user" : "Claude";
      return `Selected message ${transcript.selectedMessageNumber} of ${transcript.originalMessageCount} (${role})`;
    }
    return `${transcript.messages.length} messages`;
  }
  function renderHtml(transcript, options) {
    const messages = transcript.messages.map((turn, index) => {
      const label = turn.role === "user" ? "You" : "Claude";
      const time = formatTimestamp(turn.createdAt);
      const blocks = turn.blocks.map(block => blockHtml(block, options)).filter(Boolean).join("\n");
      return `<article class="message ${turn.role}" data-index="${index}"><header><strong>${label}</strong>${time ? `<time>${esc(time)}</time>` : ""}</header>${blocks || "<p class=empty>[No visible text in this message]</p>"}</article>`;
    }).join("\n");
    const now = new Date().toLocaleString();
    const warningHtml = (transcript.warnings || []).length ? `<aside class="warnings"><strong>Export notes</strong><ul>${transcript.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul></aside>` : "";
    const supplementalArtifactHtml = (transcript.supplementalArtifacts || []).map(block => blockHtml(block, options)).join("\n");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(transcript.exportFileName || transcript.title)}</title><style>
      :root{color-scheme:light}*{box-sizing:border-box}.math-rendered{display:inline-block;max-width:100%;vertical-align:middle}.math-rendered[data-math-display="block"]{display:block;text-align:center;margin:.9em auto;overflow-x:auto;overflow-y:hidden}.math-rendered mjx-container{max-width:100%}.math-rendered mjx-container[display="true"]{display:block;text-align:center}.math-rendered mjx-container svg{max-width:100%;height:auto}.math-render-failed{color:#9A3412;font-style:italic}body{font:15px/1.58 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124;background:#f4f5f7;margin:0;padding:28px}.wrap{max-width:920px;margin:0 auto}.cover{background:#fff;border:1px solid #e0e3e7;border-radius:14px;padding:24px 28px;margin-bottom:18px}.cover h1{font-size:24px;line-height:1.25;margin:0 0 10px}.meta{color:#646b73;font-size:12px}.message{background:#fff;border:1px solid #e1e4e8;border-radius:12px;padding:18px 22px;margin:14px 0;break-inside:avoid}.message header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eceff2;padding-bottom:8px;margin-bottom:12px}.message.user header strong{color:#3c5d93}.message.assistant header strong{color:#28684e}time,small{color:#777;font-size:11px}p{margin:.55em 0}h1,h2,h3,h4{line-height:1.3;margin:1em 0 .45em}h1{font-size:1.55em}h2{font-size:1.35em}h3{font-size:1.15em}a{color:#1759a5;text-decoration:underline}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f6f8;border:1px solid #e1e4e8;padding:12px;border-radius:8px;font:13px/1.5 ui-monospace,monospace}code{font-family:ui-monospace,monospace;background:#f1f2f4;padding:1px 4px;border-radius:4px}pre code{background:none;padding:0}blockquote{border-left:3px solid #a8b3c1;margin:12px 0;padding:2px 14px;color:#555}table{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px}th,td{border:1px solid #cfd5dc;padding:7px 9px;text-align:left;vertical-align:top}th{background:#edf0f4}ul,ol{padding-left:1.7em}figure{margin:14px 0;text-align:center}figure img{max-width:100%;max-height:720px;object-fit:contain;border:1px solid #ddd;border-radius:6px}.image-gallery{margin:16px 0}.image-gallery h4{margin:8px 0 12px}.image-gallery-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}.image-gallery-grid figure{margin:0;min-width:0;break-inside:avoid}.image-gallery-grid img{width:100%;height:auto;max-height:420px;object-fit:contain;background:#fff}.image-gallery-grid figcaption{overflow-wrap:anywhere}.pdf-attachment-preview{width:100%;height:620px;border:1px solid #d7dce2;border-radius:8px;margin:10px 0}.attachment-preview{margin:8px 0}figcaption{color:#666;font-size:12px}.thinking,.tool,.tool-result,.attachments,.unknown{margin:10px 0;padding:8px 12px;border:1px solid #dce1e6;border-radius:8px;background:#fafbfc}.thinking summary,.tool summary,.tool-result summary,.attachments summary,.unknown summary{font-weight:600;cursor:pointer}.error{border-color:#d58b8b}.artifact{border:1px solid #d6dce3;padding:10px 14px;border-radius:8px;margin:12px 0}.artifact-file{border:1px solid #cbd6e2;border-left:4px solid #4777a8;padding:12px 16px;border-radius:8px;margin:14px 0;background:#f8fafc}.artifact-file-links{display:flex;flex-wrap:wrap;gap:12px}.warnings{background:#fff8e9;border:1px solid #e9d5a5;padding:10px 14px;border-radius:8px;margin:16px 0}.empty,.missing-image{color:#777;font-style:italic}@media print{body{background:#fff;padding:0}.wrap{max-width:none}.cover,.message{border:0;border-radius:0;padding:10px 0;margin:0 0 12px}.message{break-inside:auto}.message header{break-after:avoid}pre,table,figure,.pdf-attachment-preview{break-inside:avoid}.image-gallery{display:block!important;break-inside:auto!important;page-break-inside:auto!important;overflow:visible!important}.image-gallery-grid{display:block!important;break-inside:auto!important;page-break-inside:auto!important}.image-gallery-grid figure{display:inline-block!important;vertical-align:top;width:48%!important;margin:0 1% 12pt 0!important;break-inside:avoid!important;page-break-inside:avoid!important}.image-gallery-grid img{display:block;width:100%!important;height:auto!important;max-height:3.35in!important;object-fit:contain}.image-gallery.image-gallery-keep-together{break-inside:avoid!important;page-break-inside:avoid!important;overflow:visible!important}.image-gallery.image-gallery-keep-together .image-gallery-grid{break-inside:avoid!important;page-break-inside:avoid!important}.image-gallery h4{break-after:avoid;page-break-after:avoid}details{break-inside:auto}details>summary{break-after:avoid}details pre{break-inside:auto;white-space:pre-wrap;overflow-wrap:anywhere}a{color:#1759a5;text-decoration:underline}details a{color:#1759a5;text-decoration:underline}.warnings{break-inside:avoid}}
      </style></head><body><main class="wrap"><section class="cover"><h1>${esc(transcript.title)}</h1><div class="meta">Model: ${esc(transcript.model || "not recorded")} · ${esc(exportScopeLabel(transcript))} · Exported ${esc(now)}</div><div class="meta">Branch: ${esc(transcript.branchMethod || "active conversation")}</div></section>${warningHtml}${messages}${supplementalArtifactHtml}</main></body></html>`;
  }

  /* Markdown to WordprocessingML block conversion. Math is retained as visible TeX text in v0.1.0. */
  function xmlEsc(value) { return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[ch])); }
  function runXml(text, style = {}) {
    const props = [];
    if (style.bold) props.push("<w:b/>");
    if (style.italic) props.push("<w:i/>");
    if (style.strike) props.push("<w:strike/>");
    if (style.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:color w:val="333333"/>');
    if (style.math) props.push('<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>');
    if (style.color) props.push('<w:color w:val="0563C1"/><w:u w:val="single"/>');
    const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
    const chunks = String(text ?? "").split("\n");
    return chunks.map((chunk, i) => `${i ? "<w:r><w:br/></w:r>" : ""}<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(chunk)}</w:t></w:r>`).join("");
  }
  function addDocxHyperlink(label, url, links, style = {}) {
    const safe = goodUrl(url);
    if (!safe) return runXml(label, style);
    const id = `rIdLink${links.length + 1}`;
    links.push({ id, url: safe });
    return `<w:hyperlink r:id="${id}" w:history="1">${runXml(label, { ...style, color: true })}</w:hyperlink>`;
  }

  function plainDocxWithLinks(text, links, style = {}) {
    const source = String(text ?? ""), regex = /https?:\/\/[^\s<>\"']+/gi;
    let out = "", last = 0, match;
    while ((match = regex.exec(source))) {
      out += runXml(source.slice(last, match.index), style);
      const parts = splitUrlSuffix(match[0]);
      out += addDocxHyperlink(parts.url, parts.url, links, style) + runXml(parts.suffix, style);
      last = regex.lastIndex;
    }
    return out + runXml(source.slice(last), style);
  }
  function alignedEquationParagraphs(rows) {
    const usable = (rows || []).filter(Boolean);
    if (!usable.length) return "";
    // Keep the label and the first equals sign in the SAME OMML object.
    // Continuation lines use a measured 3-per-em + thin-space offset instead
    // of a Word table column. In LibreOffice this reproduces the first row's
    // equals position exactly while avoiding a separate S column/cell.
    const continuationIndent = '<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">\u2004\u2009</m:t></m:r>';
    return usable.map((cells, index) => {
      const content = index === 0 ? `${cells[0] || ""}${cells[1] || ""}` : `${continuationIndent}${cells[1] || ""}`;
      return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><m:oMath>${content}</m:oMath></w:p>`;
    }).join("");
  }
  function boxedAlignedResultFrame(prefix, boxed) {
    // LibreOffice currently drops the visual border of an inline OMML
    // m:borderBox. Use one bordered cell (not the previous two-cell layout)
    // as the visual frame, with '=' and the complete boxed result together in
    // one editable OMML object inside that single cell.
    const border = '<w:tcBorders><w:top w:val="single" w:sz="8" w:space="2" w:color="202020"/><w:left w:val="single" w:sz="8" w:space="2" w:color="202020"/><w:bottom w:val="single" w:sz="8" w:space="2" w:color="202020"/><w:right w:val="single" w:sz="8" w:space="2" w:color="202020"/></w:tcBorders>';
    const noInside = '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>';
    // The cell border supplies the visible oxed frame in LibreOffice and
    // Word; keep the underlying value as editable OMML without a second frame.
    const math = boxed || "";
    return `<w:tbl><w:tblPr><w:tblW w:w="1320" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:jc w:val="left"/>${noInside}</w:tblPr><w:tblGrid><w:gridCol w:w="1320"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="1320" w:type="dxa"/>${border}<w:tcMar><w:top w:w="40" w:type="dxa"/><w:left w:w="98" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tcMar></w:tcPr><w:p><m:oMath>${prefix || ""}${math}</m:oMath></w:p></w:tc></w:tr></w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>`;
  }
  function renderMathDocx(tex, display, stats) {
    if (stats) stats.found++;
    try {
      const rendered = renderMathFragment(tex, display);
      if (!rendered.mathml) throw new Error("MathML output is unavailable");
      const parsed = new DOMParser().parseFromString(rendered.mathml, "application/xml");
      const math = parsed.documentElement?.localName === "math" ? parsed.documentElement : parsed.getElementsByTagNameNS("http://www.w3.org/1998/Math/MathML", "math")[0];
      if (!math || parsed.getElementsByTagName("parsererror").length) throw new Error("MathML parsing failed");
      const aligned = display ? window.ChatGPTMath?.getAlignedRows?.(math) : null;
      if (aligned) {
        const boxedIndex = aligned.findIndex(cells => cells[3] && cells[2]);
        const equationRows = boxedIndex >= 0 ? aligned.slice(0, boxedIndex) : aligned;
        const equationParagraphs = alignedEquationParagraphs(equationRows);
        if (!equationParagraphs) throw new Error("Aligned MathML equation paragraphs are empty");
        let xml = equationParagraphs;
        if (boxedIndex >= 0) {
          const boxedRow = aligned[boxedIndex];
          // Use one OMML object for the final equals sign and boxed result.
          // This keeps both in the same outer Markdown-table cell and avoids
          // the nested two-cell Word table used by v0.1.11.
          const boxedIndent = '<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">\u200A</m:t></m:r>';
          const prefix = `${boxedIndent}${boxedRow[0] || ""}${boxedRow[1] || ""}`;
          xml += boxedAlignedResultFrame(prefix, boxedRow[2]);
        }
        if (stats) {
          stats.converted++; stats.displayConverted++; stats.alignedMathParagraphs++;
          stats.ommlObjects += equationRows.length + (boxedIndex >= 0 ? 1 : 0);
        }
        return { xml, block: true, aligned: true, alignedMathParagraphs: true, boxedResult: boxedIndex >= 0 };
      }
      const omml = window.ChatGPTMath?.fromMathML?.(math, false);
      if (!omml) throw new Error("MathML to OMML conversion returned no content");
      if (stats) {
        stats.converted++;
        if (display) stats.displayConverted++; else stats.inlineConverted++;
        stats.ommlObjects++;
      }
      return { xml: omml, block: false, aligned: false };
    } catch (error) {
      if (stats) {
        stats.failed++;
        if (display) stats.displayFailed++; else stats.inlineFailed++;
        stats.errors.push(String(error?.message || error).slice(0, 140));
      }
      return { xml: runXml("[Формулата не може да бъде преобразувана в Word]", { italic: true, color: "9A3412" }), block: false, aligned: false };
    }
  }
  function inlineDocx(text, links, mathStats) {
    // TeX is captured before Markdown emphasis; underscores in subscripts
    // therefore remain part of the formula rather than becoming italics.
    const regex = /(`+[^`]+`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\]|(?<!\\)(?<!\$)\$(?!\$)(?:\\.|[^$\n])+?\$(?!\$)|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s<>"']+|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|(?<!\*)\*[^*\n]+\*(?!\*)|(?<!_)_[^_\n]+_(?!_))/g;
    const source = String(text ?? "");
    let out = "", last = 0, m;
    while ((m = regex.exec(source))) {
      out += runXml(source.slice(last, m.index));
      const token = m[0], math = parseMathToken(token);
      if (math) {
        const rendered = renderMathDocx(math.tex, math.display, mathStats);
        out += rendered.aligned ? runXml("[Многострочната формула трябва да е самостоятелен блок]", { italic: true, color: "9A3412" }) : rendered.xml;
      } else if (/^https?:\/\//i.test(token)) {
        const parts = splitUrlSuffix(token);
        out += addDocxHyperlink(parts.url, parts.url, links) + runXml(parts.suffix);
      } else if (token.startsWith("[")) {
        const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/), url = link && goodUrl(link[2]);
        if (url) out += addDocxHyperlink(link[1], url, links);
        else out += runXml(token);
      } else if (token.startsWith("`")) out += runXml(token.replace(/^`+|`+$/g, ""), { code: true });
      else if (token.startsWith("**") || token.startsWith("__")) out += runXml(token.slice(2, -2), { bold: true });
      else if (token.startsWith("~~")) out += runXml(token.slice(2, -2), { strike: true });
      else out += runXml(token.slice(1, -1), { italic: true });
      last = regex.lastIndex;
    }
    return out + runXml(source.slice(last));
  }

  function paragraph(runs, options = {}) {
    const pPr = [];
    if (options.style) pPr.push(`<w:pStyle w:val="${options.style}"/>`);
    if (options.numId) pPr.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${options.numId}"/></w:numPr>`);
    if (options.quote) pPr.push('<w:ind w:left="420"/><w:pBdr><w:left w:val="single" w:sz="14" w:space="8" w:color="8A9AAF"/></w:pBdr>');
    if (options.shading) pPr.push(`<w:shd w:fill="${options.shading}"/>`);
    if (options.keepNext) pPr.push("<w:keepNext/>");
    if (options.collapsed) pPr.push("<w12:collapsed/>");
    return `<w:p>${pPr.length ? `<w:pPr>${pPr.join("")}</w:pPr>` : ""}${runs || "<w:r><w:t></w:t></w:r>"}</w:p>`;
  }
  function markdownToDocx(text, links, plain = false, mathStats = null) {
    const lines = String(text ?? "").replace(/\r/g, "").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = line.match(/^\s*(```+|~~~+)\s*([\w.+-]*)\s*$/);
      if (fence) {
        i++; const code = [];
        while (i < lines.length && !/^\s*(```+|~~~+)\s*$/.test(lines[i])) code.push(lines[i++]);
        if (i < lines.length) i++;
        out.push(paragraph(runXml(code.join("\n"), { code: true }), { shading: "F2F4F6" }));
        continue;
      }
      const h = !plain && line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (h) { const level = Math.min(h[1].length, 3); out.push(paragraph(inlineDocx(h[2], links, mathStats), { style: `Heading${level}`, keepNext: true })); i++; continue; }
      if (!plain && /^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) { out.push(paragraph(runXml("────────────────────────────────────────"))); i++; continue; }
      if (!plain && i + 1 < lines.length && line.includes("|") && isTableDivider(lines[i + 1])) {
        const headers = tableCells(line); i += 2; const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(tableCells(lines[i++]));
        const allRows = [headers, ...rows];
        // Formula benchmark tables intentionally use a compact label column
        // and a wide formula column. Equal 50/50 widths clip long vector and
        // integral equations in LibreOffice/ONLYOFFICE.
        const widths = headers.length === 2
          ? [2200, 7160]
          : headers.map(() => Math.floor(9360 / headers.length));
        const grid = widths.map(width => `<w:gridCol w:w="${width}"/>`).join("");
        const rowXml = allRows.map((row, ri) => `<w:tr>${headers.map((_, ci) => {
          const width = widths[ci] || Math.floor(9360 / headers.length);
          const cellText = row[ci] || "";
          let cellContent;
          if (ri > 0 && !plain) {
            const math = onlyMathToken(cellText);
            if (math?.display) {
              const rendered = renderMathDocx(math.tex, true, mathStats);
              // Aligned math is rendered as one editable OMML paragraph per equation
              // row. The small bordered result table is used only for the final
              // boxed value because LibreOffice does not render m:borderBox reliably.
              cellContent = rendered.aligned ? `${rendered.xml}<w:p/>` : paragraph(rendered.xml);
            } else {
              cellContent = paragraph(inlineDocx(cellText, links, mathStats));
            }
          } else {
            cellContent = paragraph(ri === 0 ? runXml(cellText, { bold: true }) : inlineDocx(cellText, links, mathStats));
          }
          const shade = ri === 0 ? '<w:shd w:fill="E8EDF3"/>' : "";
          return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shade}</w:tcPr>${cellContent}</w:tc>`;
        }).join("")}</w:tr>`).join("");
        out.push(`<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="B8C1CC"/><w:left w:val="single" w:sz="4" w:color="B8C1CC"/><w:bottom w:val="single" w:sz="4" w:color="B8C1CC"/><w:right w:val="single" w:sz="4" w:color="B8C1CC"/><w:insideH w:val="single" w:sz="4" w:color="B8C1CC"/><w:insideV w:val="single" w:sz="4" w:color="B8C1CC"/></w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rowXml}</w:tbl>`);
        continue;
      }
      if (!plain && /^\s*>/.test(line)) {
        while (i < lines.length && /^\s*>/.test(lines[i])) out.push(paragraph(inlineDocx(lines[i++].replace(/^\s*> ?/, ""), links, mathStats), { quote: true }));
        continue;
      }
      const list = !plain && line.match(/^\s*([-*+] |\d+\. )(.*)$/);
      if (list) {
        const ordered = /^\s*\d+\./.test(line);
        while (i < lines.length) {
          const m = lines[i].match(/^\s*(?:[-*+] |\d+\. )(.*)$/);
          if (!m || /^\s*\d+\./.test(lines[i]) !== ordered) break;
          out.push(paragraph(inlineDocx(m[1], links, mathStats), { numId: ordered ? 2 : 1 })); i++;
        }
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !(i + 1 < lines.length && lines[i].includes("|") && isTableDivider(lines[i + 1])) &&
        !/^\s*(#{1,6}\s|```|~~~|>|---+$|___+$|\*\*\*+)$/.test(lines[i]) && !/^\s*(?:[-*+] |\d+\. )/.test(lines[i])) para.push(lines[i++]);
      if (!para.length) para.push(lines[i++]);
      const paragraphText = para.join("\n");
      const wholeMath = plain ? null : onlyMathToken(paragraphText);
      if (wholeMath?.display) {
        const rendered = renderMathDocx(wholeMath.tex, true, mathStats);
        out.push(rendered.aligned ? rendered.xml : `<m:oMathPara>${rendered.xml}</m:oMathPara>`);
      } else {
        out.push(paragraph(plain ? plainDocxWithLinks(paragraphText, links) : inlineDocx(paragraphText, links, mathStats)));
      }
    }
    return out.join("");
  }

  function base64ToBytes(dataUrl) {
    const value = String(dataUrl || "");
    const match = value.match(/^data:([^;,]+)((?:;[^,]*)*?),(.*)$/is);
    if (!match) return null;
    const mime = match[1].toLowerCase().replace("image/jpg", "image/jpeg");
    const metadata = match[2] || "";
    const payload = match[3] || "";
    let bytes;
    if (/;base64(?:;|$)/i.test(metadata)) {
      const binary = atob(payload.replace(/\s+/g, ""));
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    } else {
      const decoded = decodeURIComponent(payload);
      bytes = new TextEncoder().encode(decoded);
    }
    return { mime, bytes };
  }
  function imageBlobToDataUrl(blob) {
    return blob.arrayBuffer().then(buffer => {
      const bytes = new Uint8Array(buffer);
      let binary = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
    });
  }
  async function fetchImageDataUrl(url) {
    const safe = goodUrl(url);
    if (!safe) return null;
    let parsed;
    try { parsed = new URL(safe); } catch (_) { return null; }
    const host = parsed.hostname.toLowerCase();
    // Respect the extension's existing host permissions; do not fetch arbitrary
    // third-party image hosts or expand permissions for this fallback.
    const allowed = host === "claude.ai" || host.endsWith(".claude.ai") || host.endsWith(".claudemcpcontent.com");
    if (!allowed) return null;
    try {
      const response = await fetch(safe, { credentials: "include", cache: "no-store", redirect: "follow" });
      if (!response.ok) return null;
      const blob = await response.blob();
      const mime = String(blob.type || "").toLowerCase().split(";")[0];
      if (!/^image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml)$/.test(mime) || blob.size > 12 * 1024 * 1024) return null;
      return await imageBlobToDataUrl(new Blob([blob], { type: mime }));
    } catch (_) { return null; }
  }
  async function rasterizeImageDataUrl(dataUrl) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      const timer = setTimeout(() => finish(null), 15000);
      try {
        const image = new Image();
        image.onload = () => {
          try {
            const naturalWidth = image.naturalWidth || 680;
            const naturalHeight = image.naturalHeight || 500;
            const scale = Math.min(1, 2400 / Math.max(naturalWidth, naturalHeight));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(naturalHeight * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) return finish(null);
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
            finish(canvas.toDataURL("image/png"));
          } catch (_) { finish(null); }
        };
        image.onerror = () => finish(null);
        image.src = dataUrl;
      } catch (_) { finish(null); }
    });
  }
  async function imageDimensionsFromDataUrl(dataUrl) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      const timer = setTimeout(() => finish({ width: null, height: null }), 12000);
      try {
        const image = new Image();
        image.onload = () => finish({ width: image.naturalWidth || null, height: image.naturalHeight || null });
        image.onerror = () => finish({ width: null, height: null });
        image.src = dataUrl;
      } catch (_) { finish({ width: null, height: null }); }
    });
  }
  function imageDrawing(dataUrl, name, width, height, relId, index, maxWidthIn = 5.8, maxHeightIn = 4.2) {
    const size = maxWidthIn * 914400;
    let cx = size, cy = size * .68;
    if (width > 0 && height > 0) { cx = Math.min(size, width / height * 914400 * maxHeightIn); cy = cx * height / width; }
    return `<w:p><w:pPr><w:jc w:val="center"/><w:keepNext/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${Math.round(cx)}" cy="${Math.round(cy)}"/><wp:docPr id="${index}" name="${xmlEsc(name || `Image ${index}`)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${index}" name="${xmlEsc(name || `Image ${index}`)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(cx)}" cy="${Math.round(cy)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }

  async function renderDocx(transcript, options) {
    const zip = new JSZip();
    const links = [];
    const imageRels = [];
    const contentTypes = new Set();
    let imageCounter = 0;
    const body = [];
    const mathStats = { found: 0, converted: 0, failed: 0, inlineConverted: 0, displayConverted: 0, inlineFailed: 0, displayFailed: 0, alignedTables: 0, alignedMathArrays: 0, alignedMathParagraphs: 0, ommlObjects: 0, errors: [] };
    const imageStats = { singleImageBlocks: 0, galleryBlocks: 0, galleryItems: 0, attemptedImages: 0, embeddedImages: 0, fetchedImages: 0, rasterizedImages: 0, failedImages: 0, bytesEmbedded: 0, sourceMimeTypes: {}, embeddedMimeTypes: {}, failureReasons: [] };
    async function appendDocxImage(dataUrl, name, width, height, maxWidthIn = 5.8, maxHeightIn = 4.2) {
      imageStats.attemptedImages++;
      const attempt = imageStats.attemptedImages;
      try {
        let payloadUrl = dataUrl;
        if (typeof payloadUrl !== "string" || !payloadUrl.startsWith("data:image/")) return false;
        if (payloadUrl && (!(Number(width) > 0) || !(Number(height) > 0))) {
          const dimensions = await imageDimensionsFromDataUrl(payloadUrl);
          width = Number(width) > 0 ? Number(width) : dimensions.width;
          height = Number(height) > 0 ? Number(height) : dimensions.height;
        }
        let parsed = base64ToBytes(payloadUrl);
        if (parsed) imageStats.sourceMimeTypes[parsed.mime] = (imageStats.sourceMimeTypes[parsed.mime] || 0) + 1;
        if (parsed && (parsed.mime === "image/svg+xml" || parsed.mime === "image/webp" || parsed.mime === "image/bmp")) {
          payloadUrl = await rasterizeImageDataUrl(payloadUrl);
          parsed = payloadUrl ? base64ToBytes(payloadUrl) : null;
          if (parsed) imageStats.rasterizedImages++;
        }
        const ext = parsed?.mime === "image/png" ? "png" : parsed?.mime === "image/jpeg" ? "jpg" : parsed?.mime === "image/gif" ? "gif" : null;
        if (!parsed || !ext) {
          imageStats.failureReasons.push({ attempt, reason: "unsupported-or-unreadable-image-data" });
          return false;
        }
        imageCounter++;
        const filename = `image${imageCounter}.${ext}`;
        const relId = `rIdImg${imageRels.length + 1}`;
        zip.file(`word/media/${filename}`, parsed.bytes);
        imageRels.push({ id: relId, target: `media/${filename}`, type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" });
        contentTypes.add(ext);
        imageStats.embeddedImages++;
        imageStats.embeddedMimeTypes[parsed.mime] = (imageStats.embeddedMimeTypes[parsed.mime] || 0) + 1;
        imageStats.bytesEmbedded += parsed.bytes.byteLength;
        body.push(imageDrawing(payloadUrl, name, width, height, relId, imageCounter, maxWidthIn, maxHeightIn));
        return true;
      } catch (error) {
        imageStats.failureReasons.push({ attempt, reason: String(error?.name || "image-processing-failed").slice(0, 60) });
        return false;
      }
    }
    async function appendDocxImageWithFallback(primaryDataUrl, sourceUrl, name, width, height, maxWidthIn = 5.8, maxHeightIn = 4.2) {
      if (primaryDataUrl && await appendDocxImage(primaryDataUrl, name, width, height, maxWidthIn, maxHeightIn)) return true;
      // If a captured preview URI is malformed or its format cannot be decoded,
      // retry via the original Claude/Claude MCP URL within existing permissions.
      if (sourceUrl && goodUrl(sourceUrl)) {
        const fetched = await fetchImageDataUrl(sourceUrl);
        if (fetched) {
          imageStats.fetchedImages++;
          if (await appendDocxImage(fetched, name, width, height, maxWidthIn, maxHeightIn)) return true;
        }
      }
      return false;
    }
    body.push(paragraph(runXml(transcript.title, { bold: true }), { style: "Title", keepNext: true }));
    const meta = [transcript.model, exportScopeLabel(transcript), `Exported ${new Date().toLocaleString()}`].filter(Boolean).join(" · ");
    body.push(paragraph(runXml(meta)));

    let thinkingBlockNumber = 0;
    for (let index = 0; index < transcript.messages.length; index++) {
      const turn = transcript.messages[index];
      if (index) body.push(paragraph(runXml("")));
      body.push(paragraph(runXml(turn.role === "user" ? "You" : "Claude", { bold: true }), { style: "Heading2", keepNext: true }));
      if (turn.createdAt) body.push(paragraph(runXml(formatTimestamp(turn.createdAt))));
      for (const block of turn.blocks) {
        if (block.kind === "text") body.push(markdownToDocx(block.text, links, block.format === "plain", mathStats));
        else if (block.kind === "thinking" && options.includeThinking) {
          thinkingBlockNumber++;
          body.push(paragraph(runXml(`Thinking block ${String(thinkingBlockNumber).padStart(2, "0")}${block.summarized ? " (summary)" : ""}`, { bold: true }), { style: "Heading3", keepNext: true, collapsed: true }));
          body.push(paragraph(plainDocxWithLinks(block.text, links)));
        } else if (block.kind === "tool_use" && options.includeTools) {
          body.push(paragraph(plainDocxWithLinks(`Tool call: ${block.name}${block.message ? ` — ${block.message}` : ""}`, links, { bold: true }), { style: "Heading3", keepNext: true, collapsed: true }));
          const visibleInput = toolInputForDisplay(block);
          if (visibleInput != null) body.push(paragraph(plainDocxWithLinks(JSON.stringify(visibleInput, null, 2), links, { code: true }), { shading: "F2F4F6" }));
        } else if (block.kind === "tool_result" && options.includeTools) {
          body.push(paragraph(plainDocxWithLinks(`Tool result${block.name ? `: ${block.name}` : ""}${block.isError ? " (error)" : ""}`, links, { bold: true }), { style: "Heading3", keepNext: true, collapsed: true }));
          if (block.text) body.push(paragraph(plainDocxWithLinks(block.text, links, { code: true }), { shading: "F2F4F6" }));
          for (const source of block.sources || []) body.push(paragraph(inlineDocx(`[${source.title}](${source.url})`, links)));
        } else if (block.kind === "artifact") {
          body.push(paragraph(runXml(`${block.title || "Artifact"}${block.version > 1 ? ` · v${block.version}` : ""}${block.partial ? " · partial update" : ""}`, { bold: true }), { style: "Heading3", keepNext: true }));
          body.push(paragraph(plainDocxWithLinks(block.content, links, { code: true }), { shading: "F2F4F6" }));
        } else if (block.kind === "artifact_file") {
          const isCardLink = block.linkKind === "artifact-card";
          body.push(paragraph(runXml(`${isCardLink ? "Artifact card" : "HTML Artifact"}: ${block.title || "Claude Artifact"}`, { bold: true }), { style: "Heading3", keepNext: true }));
          body.push(paragraph(runXml(typeof block.html === "string" && block.html.trim()
            ? "The generated HTML was captured locally from its Claude Artifact frame."
            : isCardLink
              ? "This is the published Artifact card in Claude. Its source HTML was not captured locally."
              : "The live HTML Artifact is hosted by Claude. Use the link below to open its preview.")));
          if (goodUrl(block.openUrl)) {
            if (isCardLink) body.push(paragraph(addDocxHyperlink("Open Artifact card in Claude", goodUrl(block.openUrl), links)));
            else {
              body.push(paragraph(addDocxHyperlink("Open original HTML Artifact in Claude", goodUrl(block.openUrl), links)));
              body.push(paragraph(addDocxHyperlink("Open HTML preview panel in Claude", goodUrl(block.openUrl), links)));
            }
          }
          if (goodUrl(block.cardUrl) && goodUrl(block.cardUrl) !== goodUrl(block.openUrl)) {
            body.push(paragraph(addDocxHyperlink("Open Artifact card in Claude", goodUrl(block.cardUrl), links)));
          }
          const seenActionUrls = new Set([goodUrl(block.openUrl), goodUrl(block.cardUrl)].filter(Boolean));
          for (const actionLink of Array.isArray(block.actionLinks) ? block.actionLinks : []) {
            const actionUrl = goodUrl(actionLink?.openUrl);
            if (!actionUrl || seenActionUrls.has(actionUrl)) continue;
            seenActionUrls.add(actionUrl);
            body.push(paragraph(addDocxHyperlink(artifactActionLinkLabel(actionLink.actionKind), actionUrl, links)));
          }
          if (goodUrl(block.conversationUrl)) body.push(paragraph(addDocxHyperlink("Open original conversation", goodUrl(block.conversationUrl), links)));
        } else if (block.kind === "image" && options.includeImages) {
          imageStats.singleImageBlocks++;
          if (await appendDocxImageWithFallback(block.dataUrl || null, block.url || null, block.name, block.width, block.height)) {
            // Image bytes are embedded in the DOCX package; SVG/BMP/WebP are rasterized to PNG.
          } else {
            imageStats.failedImages++;
            if (goodUrl(block.url)) body.push(paragraph(addDocxHyperlink(`Open image source: ${block.name || "image"}`, goodUrl(block.url), links)));
            else body.push(paragraph(runXml(`[Image not embedded in DOCX: ${block.name || "preview unavailable or unsupported format"}]`)));
          }
        } else if (block.kind === "image_gallery" && options.includeImages) {
          const items = (block.items || []).slice(0, 16);
          imageStats.galleryBlocks++;
          imageStats.galleryItems += items.length;
          if (items.length) {
            body.push(paragraph(runXml(block.title || "Generated images", { bold: true }), { style: "Heading3", keepNext: true }));
            const cells = [];
            for (const item of items) {
              const startLength = body.length;
              const ok = await appendDocxImageWithFallback(item.dataUrl || null, item.url || null, item.name || item.caption, item.width, item.height, 2.75, 2.0);
              if (!ok) imageStats.failedImages++;
              const fallback = !ok && goodUrl(item.url)
                ? paragraph(addDocxHyperlink("Open image source", goodUrl(item.url), links))
                : paragraph(runXml(`[Image not embedded: ${item.name || item.caption || "image"}]`));
              const drawing = ok && body.length > startLength ? body.pop() : fallback;
              const caption = paragraph(runXml(item.caption || item.name || "Image", { bold: true }));
              cells.push(`<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${caption}${drawing}</w:tc>`);
            }
            const rows = [];
            for (let i = 0; i < cells.length; i += 2) {
              const left = cells[i];
              const right = cells[i + 1] || `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${paragraph(runXml(""))}</w:tc>`;
              rows.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${left}${right}</w:tr>`);
            }
            const galleryTable = `<w:tbl><w:tblPr><w:tblCaption w:val="Claude image gallery"/><w:tblW w:w="9360" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar><w:tblBorders><w:top w:val="single" w:sz="4" w:color="C8D0D8"/><w:left w:val="single" w:sz="4" w:color="C8D0D8"/><w:bottom w:val="single" w:sz="4" w:color="C8D0D8"/><w:right w:val="single" w:sz="4" w:color="C8D0D8"/><w:insideH w:val="single" w:sz="4" w:color="C8D0D8"/><w:insideV w:val="single" w:sz="4" w:color="C8D0D8"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${rows.join("")}</w:tbl>`;
            if (items.length <= 4) {
              // Keep a compact 2x2 (or smaller) gallery as one pagination unit.
              // The inner gallery table retains its two-column geometry and row-level cantSplit;
              // the one-cell outer table prevents Word/LibreOffice from moving only one gallery
              // row to the next page. The trailing paragraph is required after a nested table.
              body.push(`<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/><w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tcMar></w:tcPr>${galleryTable}<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/></w:pPr></w:p></w:tc></w:tr></w:tbl>`);
            } else {
              // Larger galleries can span pages, but each individual row remains indivisible.
              body.push(galleryTable);
            }
          }
        } else if (block.kind === "attachments" && options.includeAttachments) {
          body.push(paragraph(runXml(`Attachments (${block.items.length})`, { bold: true }), { style: "Heading3", keepNext: true, collapsed: true }));
          for (const item of block.items) {
            const label = `${item.name}${item.mimeType ? ` — ${item.mimeType}` : ""}${item.size ? ` — ${Math.round(item.size / 1024)} KB` : ""}`;
            if (goodAttachmentUrl(item.downloadUrl)) body.push(paragraph(addDocxHyperlink(label, goodAttachmentUrl(item.downloadUrl), links)));
            else body.push(paragraph(plainDocxWithLinks(label, links)));
            if (item.previewDataUrl) await appendDocxImage(item.previewDataUrl, `Preview: ${item.name}`, null, null);
            if (item.mimeType === "application/pdf" && goodAttachmentUrl(item.downloadUrl)) body.push(paragraph(addDocxHyperlink("Open original PDF in Claude", goodAttachmentUrl(item.downloadUrl), links)));
            if (item.extractedText) body.push(paragraph(plainDocxWithLinks(item.extractedText, links)));
          }
        } else if (block.kind === "unknown") {
          body.push(paragraph(plainDocxWithLinks(`Unrecognized block (${block.type}): ${JSON.stringify(block.raw)}`, links, { code: true })));
        }
      }
    }

    for (const block of transcript.supplementalArtifacts || []) {
      if (block?.kind !== "artifact_file") continue;
      const isCardLink = block.linkKind === "artifact-card";
      body.push(paragraph(runXml(`${isCardLink ? "Artifact card" : "HTML Artifact"}: ${block.title || "Claude Artifact"}`, { bold: true }), { style: "Heading3", keepNext: true }));
      body.push(paragraph(runXml(typeof block.html === "string" && block.html.trim()
        ? "The generated HTML was captured locally from its Claude Artifact frame."
        : isCardLink
          ? "This is the published Artifact card in Claude. Its source HTML was not captured locally."
          : "The live HTML Artifact is hosted by Claude. Use the link below to open its preview.")));
      if (goodUrl(block.openUrl)) {
        if (isCardLink) body.push(paragraph(addDocxHyperlink("Open Artifact card in Claude", goodUrl(block.openUrl), links)));
        else {
          body.push(paragraph(addDocxHyperlink("Open original HTML Artifact in Claude", goodUrl(block.openUrl), links)));
          body.push(paragraph(addDocxHyperlink("Open HTML preview panel in Claude", goodUrl(block.openUrl), links)));
        }
      }
      if (goodUrl(block.cardUrl) && goodUrl(block.cardUrl) !== goodUrl(block.openUrl)) {
        body.push(paragraph(addDocxHyperlink("Open Artifact card in Claude", goodUrl(block.cardUrl), links)));
      }
      const seenActionUrls = new Set([goodUrl(block.openUrl), goodUrl(block.cardUrl)].filter(Boolean));
      for (const actionLink of Array.isArray(block.actionLinks) ? block.actionLinks : []) {
        const actionUrl = goodUrl(actionLink?.openUrl);
        if (!actionUrl || seenActionUrls.has(actionUrl)) continue;
        seenActionUrls.add(actionUrl);
        body.push(paragraph(addDocxHyperlink(artifactActionLinkLabel(actionLink.actionKind), actionUrl, links)));
      }
      if (goodUrl(block.conversationUrl)) body.push(paragraph(addDocxHyperlink("Open original conversation", goodUrl(block.conversationUrl), links)));
    }

    const hyperlinkRels = links.map(l => `<Relationship Id="${l.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEsc(l.url)}" TargetMode="External"/>`).join("");
    const imageRelXml = imageRels.map(r => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`).join("");
    const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${hyperlinkRels}${imageRelXml}</Relationships>`;
    const defaults = [`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`, `<Default Extension="xml" ContentType="application/xml"/>`];
    for (const ext of contentTypes) defaults.push(`<Default Extension="${ext}" ContentType="${ext === "jpg" ? "image/jpeg" : `image/${ext}`}"/>`);
    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.join("")}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w12="http://schemas.microsoft.com/office/word/2012/wordml" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" mc:Ignorable="w12"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="540" w:footer="540" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="280" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="34"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style></w:styles>`;
    const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

    zip.file("[Content_Types].xml", contentTypesXml);
    zip.file("_rels/.rels", rootRels);
    zip.file("word/document.xml", documentXml);
    zip.file("word/styles.xml", stylesXml);
    zip.file("word/numbering.xml", numberingXml);
    zip.file("word/_rels/document.xml.rels", rels);
    const blob = await zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", compression: "DEFLATE", compressionOptions: { level: 6 } });
    blob.claudeMathStats = { ...mathStats, errors: mathStats.errors.slice(0, 20) };
    blob.claudeImageStats = { ...imageStats, sourceMimeTypes: { ...imageStats.sourceMimeTypes }, embeddedMimeTypes: { ...imageStats.embeddedMimeTypes } };
    return blob;
  }

  async function ready() {
    if (!window.MathJax) throw new Error("Локалният MathJax пакет не е зареден");
    if (window.MathJax.startup?.promise) await window.MathJax.startup.promise;
    if (typeof window.MathJax.typeset !== "function") throw new Error("MathJax typeset API не е наличен");
    if (!window.ChatGPTMath?.fromMathML) throw new Error("MathML → Word Math конверторът не е зареден");
    return true;
  }
  window.ClaudeExportRenderers = { ready, renderHtml, renderDocx };
})();
