"use strict";

const $ = id => document.getElementById(id);
const UI_STATE_KEY = "claudeExporterUiState";
const PICKED_MESSAGE_KEY = "claudeExporterPickedMessage";
const DIAGNOSTIC_SCHEMA = "claude-exporter-diagnostic@1";
let loadedTranscript = null;
let activeTabId = null;
let diagnosticLog = null;

function t(key, values) {
  return window.ClaudeExporterI18n?.t(key, values) ?? key;
}
function extensionVersion() {
  try { return String(browser.runtime.getManifest()?.version || window.ClaudeExporterBuild?.version || "unknown"); }
  catch (_) { return String(window.ClaudeExporterBuild?.version || "unknown"); }
}
function getOptions() {
  return {
    includeTools: $("include-tools").checked,
    includeThinking: $("include-thinking").checked,
    includeImages: $("include-images").checked,
    includeAttachments: $("include-attachments").checked,
    includeAudit: $("include-audit").checked
  };
}
function initDiagnosticLog() {
  const i18n = window.ClaudeExporterI18n;
  return {
    schema: DIAGNOSTIC_SCHEMA,
    extensionVersion: extensionVersion(),
    generatedAt: new Date().toISOString(),
    runtime: {
      platform: i18n?.platform || "unknown",
      resolvedLocale: i18n?.locale || document.documentElement.lang || "en",
      rawLanguage: i18n?.rawLanguage || "unknown",
      languageSource: i18n?.languageSource || "unknown",
      extensionUiLanguage: i18n?.extensionUiLanguage || "",
      navigatorLanguage: i18n?.navigatorLanguage || "",
      navigatorPrimaryLanguage: i18n?.navigatorPrimaryLanguage || ""
    },
    capture: { status: "waiting", messageCount: 0, userMessages: 0, assistantMessages: 0, warningCount: 0 },
    options: getOptions(),
    exports: {},
    lastOperation: { phase: "popup", status: "waiting", errorCode: null },
    privacy: {
      conversationTextIncluded: false,
      conversationIdIncluded: false,
      messageIdsIncluded: false,
      fullUrlsIncluded: false,
      filenamesIncluded: false,
      fileContentsIncluded: false
    },
    latestAuditReport: null
  };
}
function refreshDiagnosticLog() {
  if (!diagnosticLog) diagnosticLog = initDiagnosticLog();
  diagnosticLog.generatedAt = new Date().toISOString();
  diagnosticLog.extensionVersion = extensionVersion();
  diagnosticLog.options = getOptions();
  $("diagnostic-log").textContent = JSON.stringify(diagnosticLog, null, 2);
  $("copy-diagnostic").disabled = false;
  $("download-diagnostic").disabled = false;
}
function updateDiagnostic(patch = {}) {
  if (!diagnosticLog) diagnosticLog = initDiagnosticLog();
  for (const [key, value] of Object.entries(patch)) diagnosticLog[key] = value;
  refreshDiagnosticLog();
}
function recordOperation(phase, status, format = null, errorCode = null) {
  if (!diagnosticLog) diagnosticLog = initDiagnosticLog();
  diagnosticLog.lastOperation = { phase, status, format, errorCode };
  refreshDiagnosticLog();
}
function safeErrorCode(error, fallback) {
  const name = String(error?.name || fallback || "ERROR").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  return name || fallback || "ERROR";
}
function setStatus(kind, title, message) {
  const card = $("status-card");
  card.className = `state ${kind}`;
  $("status-title").textContent = title;
  $("status-text").textContent = message;
}
function safeFilename(value) {
  return String(value || "claude-conversation").normalize("NFKC").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim().slice(0, 90) || "claude-conversation";
}
function dateStamp() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}`;
  const time = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const millis = String(d.getMilliseconds()).padStart(3, "0");
  const nonce = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  return `${date}-${time}-${millis}-${nonce}`;
}
function auditFilename(base, format) {
  return `${base}-audit_${String(format || "unknown").toUpperCase()}.json`;
}
function currentMessageIndex() {
  if (!loadedTranscript) return -1;
  const id = $("message-picker").value;
  if (!id) return -1;
  return loadedTranscript.messages.findIndex(turn => String(turn.id) === id);
}
function selectedTranscript() {
  if (!loadedTranscript) throw new Error(t("errorNoConversation"));
  const originalCount = loadedTranscript.messages.length;
  if ($("scope").value === "all") {
    return { ...loadedTranscript, messages: loadedTranscript.messages.slice(), exportScope: "all", originalMessageCount: originalCount };
  }
  const index = currentMessageIndex();
  if (index < 0) throw new Error(t("errorChooseMessage"));
  const picked = loadedTranscript.messages[index];
  return {
    ...loadedTranscript, messages: [picked], exportScope: "one", originalMessageCount: originalCount,
    selectedMessageNumber: index + 1, selectedMessageRole: picked.role, supplementalArtifacts: []
  };
}
function firstText(turn) {
  for (const block of turn.blocks || []) {
    if (block.kind === "text" && block.text) return block.text.replace(/\s+/g, " ").slice(0, 76);
    if (block.kind === "artifact" && block.title) return `Artifact: ${block.title}`;
    if (block.kind === "artifact_file" && block.title) return `HTML Artifact: ${block.title}`;
  }
  return t("messageFallback");
}
function shortTimestamp(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const locale = window.ClaudeExporterI18n?.locale === "bg" ? "bg-BG" : "en-US";
  return d.toLocaleString(locale);
}
function populateMessagePicker() {
  const select = $("message-picker");
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = t("messagePickerPlaceholder");
  select.appendChild(placeholder);
  loadedTranscript.messages.forEach((turn, index) => {
    const option = document.createElement("option");
    option.value = String(turn.id || `message-index-${index}`);
    const role = turn.role === "user" ? t("roleUser") : t("roleClaude");
    const time = shortTimestamp(turn.createdAt);
    option.textContent = `${String(index + 1).padStart(2, "0")} · ${role}${time ? ` · ${time}` : ""} · ${firstText(turn)}`;
    select.appendChild(option);
  });
  select.value = "";
}
async function readUiState() {
  try {
    const stored = await browser.storage.session.get(UI_STATE_KEY);
    return stored?.[UI_STATE_KEY] || null;
  } catch (_) { return null; }
}
async function saveUiState() {
  if (!loadedTranscript) return;
  try {
    await browser.storage.session.set({ [UI_STATE_KEY]: {
      conversationId: loadedTranscript.conversationId || null,
      scope: $("scope").value,
      messageId: $("message-picker").value || null,
      options: getOptions()
    } });
  } catch (_) {
    // Export remains usable if session storage is unavailable; the popup will simply reset next time.
  }
}
async function restoreUiState() {
  const saved = await readUiState();
  if (saved && saved.conversationId === (loadedTranscript.conversationId || null)) {
    $("scope").value = saved.scope === "one" ? "one" : "all";
    if (saved.messageId && loadedTranscript.messages.some(m => String(m.id) === saved.messageId)) $("message-picker").value = saved.messageId;
    if (saved.options && typeof saved.options === "object") {
      if (typeof saved.options.includeTools === "boolean") $("include-tools").checked = saved.options.includeTools;
      if (typeof saved.options.includeThinking === "boolean") $("include-thinking").checked = saved.options.includeThinking;
      if (typeof saved.options.includeImages === "boolean") $("include-images").checked = saved.options.includeImages;
      if (typeof saved.options.includeAttachments === "boolean") $("include-attachments").checked = saved.options.includeAttachments;
      if (typeof saved.options.includeAudit === "boolean") $("include-audit").checked = saved.options.includeAudit;
    }
  } else {
    $("scope").value = "all";
    $("message-picker").value = "";
  }
  try {
    const pickedStore = await browser.storage.session.get(PICKED_MESSAGE_KEY);
    const picked = pickedStore?.[PICKED_MESSAGE_KEY];
    if (picked && picked.conversationId === (loadedTranscript.conversationId || null)) {
      const found = loadedTranscript.messages.findIndex(m => String(m.id) === String(picked.messageId));
      if (found >= 0) {
        $("scope").value = "one";
        $("message-picker").value = String(loadedTranscript.messages[found].id);
        await saveUiState();
      }
      await browser.storage.session.remove(PICKED_MESSAGE_KEY);
    } else if (picked) {
      await browser.storage.session.remove(PICKED_MESSAGE_KEY);
    }
  } catch (_) {}
  syncScopeUi();
}
function syncScopeUi() {
  const single = $("scope").value === "one";
  $("message-picker-wrap").classList.toggle("hidden", !single);
  const hasSelection = currentMessageIndex() >= 0;
  const enabled = !!loadedTranscript && (!single || hasSelection);
  ["export-html", "export-pdf", "export-docx"].forEach(id => $(id).disabled = !enabled);
  if (loadedTranscript && single && !hasSelection) {
    setStatus("loading", t("statusChooseTitle"), t("statusChooseBody"));
  } else if (loadedTranscript && single && hasSelection) {
    const selected = loadedTranscript.messages[currentMessageIndex()];
    const role = selected.role === "user" ? t("roleUserDescription") : t("roleClaudeDescription");
    setStatus("success", t("statusSelectedTitle"), t("scopeOneDescription", { number: currentMessageIndex() + 1, role }));
  }
}
function localizeWarning(warning) {
  const value = String(warning || "");
  const exact = new Map([
    ["An image reference was not embedded because it was not hosted on claude.ai.", "warningImageHost"],
    ["An image preview with an unsupported media type was skipped.", "warningImageUnsupported"],
    ["An image preview larger than 12 MB was skipped.", "warningImageTooLarge"],
    ["An image preview could not be embedded because the request failed.", "warningImageRequest"],
    ["Claude file storage could not be listed; uploaded/generated files may be omitted.", "warningFileStorage"],
    ["A referenced file was not embedded because the per-file or total attachment size limit was reached.", "warningFileSize"],
    ["A downloaded attachment exceeded the safe embedding size limit and was skipped.", "warningAttachmentTooLarge"],
    ["A referenced uploaded/generated file could not be downloaded from Claude.", "warningFileDownload"],
    ["Only the first 40 referenced files were considered to protect export size.", "warningFirst40Files"],
    ["Additional image previews were skipped after reaching the 40 MB total embedding limit.", "warningTotalImageLimit"]
  ]);
  if (exact.has(value)) return t(exact.get(value));
  const http = value.match(/^An image preview could not be loaded \(HTTP (\d{3})\)\.$/);
  if (http) return t("warningImageHttp", { status: http[1] });
  return value;
}
function showWarnings() {
  const warningBox = $("warnings");
  const warnings = loadedTranscript?.warnings || [];
  if (!warnings.length) { warningBox.classList.add("hidden"); warningBox.textContent = ""; return; }
  warningBox.classList.remove("hidden");
  const strong = document.createElement("strong"); strong.textContent = t("warningHeading");
  const list = document.createElement("ul");
  warnings.slice(0, 8).forEach(w => { const li = document.createElement("li"); li.textContent = localizeWarning(w); list.appendChild(li); });
  warningBox.replaceChildren(strong, list);
}
async function loadConversation() {
  loadedTranscript = null;
  ["export-html", "export-pdf", "export-docx"].forEach(id => $(id).disabled = true);
  $("scope").disabled = true;
  $("message-picker").disabled = true;
  $("pick-on-page").disabled = true;
  setStatus("loading", t("statusConnectingTitle"), t("statusConnectingBody"));
  $("conversation-info").classList.add("hidden");
  updateDiagnostic({ capture: { status: "loading", messageCount: 0, userMessages: 0, assistantMessages: 0, warningCount: 0 }, exports: {}, latestAuditReport: null });
  recordOperation("capture", "running");
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https:\/\/claude\.ai\/chat\//i.test(tab.url || "")) throw new Error(t("errorOpenChat"));
    activeTabId = tab.id;
    let response;
    try { response = await browser.tabs.sendMessage(tab.id, { type: "CLAUDE_EXPORTER_LOAD" }); }
    catch (_) { throw new Error(t("errorScriptNotLoaded")); }
    if (!response?.ok || !response.transcript) throw new Error(response?.error || t("errorNoApiData"));
    loadedTranscript = response.transcript;
    populateMessagePicker();
    await restoreUiState();
    $("conversation-title").textContent = loadedTranscript.title;
    const messageCount = loadedTranscript.messages.length;
    $("conversation-meta").textContent = `${loadedTranscript.model || "Claude"} · ${messageCount} · ${loadedTranscript.branchMethod}`;
    $("conversation-info").classList.remove("hidden");
    $("scope").disabled = false;
    $("message-picker").disabled = false;
    $("pick-on-page").disabled = false;
    showWarnings();
    const users = loadedTranscript.messages.filter(m => m.role === "user").length;
    const assistants = loadedTranscript.messages.filter(m => m.role !== "user").length;
    updateDiagnostic({ capture: { status: "success", messageCount, userMessages: users, assistantMessages: assistants, warningCount: (loadedTranscript.warnings || []).length } });
    recordOperation("capture", "success");
    setStatus("success", t("statusLoadedTitle"), t("statusLoadedBody", { count: messageCount }));
    syncScopeUi();
  } catch (error) {
    updateDiagnostic({ capture: { status: "error", messageCount: 0, userMessages: 0, assistantMessages: 0, warningCount: 0 } });
    recordOperation("capture", "error", null, safeErrorCode(error, "CAPTURE_FAILED"));
    setStatus("error", t("statusLoadFailedTitle"), error.message || String(error));
  }
}
async function startPagePicker() {
  if (!loadedTranscript || !activeTabId) return;
  const button = $("pick-on-page");
  button.disabled = true;
  try {
    const messages = loadedTranscript.messages.map((turn, index) => ({
      id: String(turn.id), number: index + 1, role: turn.role,
      text: (turn.blocks || []).filter(b => b.kind === "text" && b.text).map(b => b.text).join("\n\n"),
      artifacts: (turn.blocks || []).filter(b => b.kind === "artifact" && b.content).map(b => `${b.title || "Artifact"}\n${b.content}`).join("\n\n")
    }));
    const response = await browser.tabs.sendMessage(activeTabId, {
      type: "CLAUDE_EXPORTER_PICK_START", conversationId: loadedTranscript.conversationId || null, messages
    });
    if (!response?.ok) throw new Error(response?.error || t("errorPagePickFallback"));
    window.close();
  } catch (error) {
    setStatus("error", t("statusPagePickFailedTitle"), `${error.message || error} ${t("pagePickFallbackHint")}`);
    button.disabled = false;
  }
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function diagnosticText() {
  refreshDiagnosticLog();
  return JSON.stringify(diagnosticLog, null, 2);
}
async function copyDiagnostic() {
  const value = diagnosticText();
  const feedback = $("diagnostic-feedback");
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value);
        copied = true;
      } catch (_) {
        // Continue with the selection-based fallback below.
      }
    }
    if (!copied) {
      const field = document.createElement("textarea");
      field.value = value; field.setAttribute("readonly", "");
      field.style.position = "fixed"; field.style.opacity = "0";
      document.body.appendChild(field); field.select();
      try { copied = !!document.execCommand?.("copy"); } catch (_) { copied = false; }
      field.remove();
    }
    if (!copied) throw new Error(t("copyUnavailable"));
    feedback.textContent = t("diagnosticCopied");
  } catch (_) {
    feedback.textContent = t("diagnosticCopyFailed");
    try {
      const field = $("diagnostic-log");
      const selection = document.createRange();
      selection.selectNodeContents(field);
      const current = window.getSelection(); current?.removeAllRanges(); current?.addRange(selection);
    } catch (_) {}
  }
}
function downloadDiagnostic() {
  try {
    const value = diagnosticText();
    downloadBlob(new Blob([value], { type: "application/json;charset=utf-8" }), `Claude-Exporter-Diagnostic-${dateStamp()}.json`);
    $("diagnostic-feedback").textContent = t("diagnosticDownloaded");
  } catch (_) {
    $("diagnostic-feedback").textContent = t("statusLogUnavailable");
  }
}
function describeScope(transcript) {
  if (transcript.exportScope === "one") {
    const role = transcript.selectedMessageRole === "user" ? t("roleUserDescription") : t("roleClaudeDescription");
    return t("scopeOneSummary", { number: transcript.selectedMessageNumber, total: transcript.originalMessageCount, role });
  }
  return t("scopeAllSummary", { count: transcript.messages.length });
}
function prepareExportName(transcript) {
  const scopePart = transcript.exportScope === "one"
    ? `message-${String(transcript.selectedMessageNumber).padStart(2, "0")}-${transcript.selectedMessageRole === "user" ? "user" : "claude"}`
    : "conversation";
  transcript.exportFileName = `${safeFilename(transcript.title)}-${scopePart}-${dateStamp()}`;
  return transcript.exportFileName;
}
function attachAuditToDiagnostic(format, report, options) {
  if (!diagnosticLog) diagnosticLog = initDiagnosticLog();
  diagnosticLog.latestAuditReport = report;
  diagnosticLog.exports[format] = {
    status: "verified",
    includeTools: !!options.includeTools,
    includeThinking: !!options.includeThinking,
    includeImages: !!options.includeImages,
    includeAttachments: !!options.includeAttachments,
    auditSchema: report?.schema || null
  };
  refreshDiagnosticLog();
}
async function exportAs(format) {
  const buttons = ["export-html", "export-pdf", "export-docx"];
  buttons.forEach(id => $(id).disabled = true);
  let exportOptions = null;
  try {
    const transcript = selectedTranscript();
    const options = getOptions();
    exportOptions = options;
    await saveUiState();
    if (!diagnosticLog) diagnosticLog = initDiagnosticLog();
    diagnosticLog.exports[format] = { status: "running", includeThinking: !!options.includeThinking };
    diagnosticLog.latestAuditReport = null;
    diagnosticLog.options = options;
    recordOperation("export", "running", format);
    await ClaudeExportRenderers.ready();
    const base = prepareExportName(transcript);
    const scopeDescription = describeScope(transcript);
    let auditResult = null;
    let auditDownloaded = false;
    if (format === "html") {
      const html = ClaudeExportRenderers.renderHtml(transcript, options);
      if (options.includeAudit && window.ClaudeExportAudit) auditResult = await ClaudeExportAudit.verifyHtml(html, transcript, options);
      downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), `${base}.html`);
      setStatus("success", t("statusHtmlReadyTitle"), t("statusExportScope", { scope: scopeDescription }));
    } else if (format === "pdf") {
      const html = ClaudeExportRenderers.renderHtml(transcript, options);
      if (options.includeAudit && window.ClaudeExportAudit && !auditDownloaded) {
        auditResult = await ClaudeExportAudit.verifyHtml(html, transcript, options);
        const report = await ClaudeExportAudit.buildReport(transcript, options, format, auditResult);
        attachAuditToDiagnostic(format, report, options);
        downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" }), auditFilename(base, format));
        auditDownloaded = true;
      }
      const key = `claude-export-print-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await browser.storage.session.set({ [key]: html });
      const previewUrl = `${browser.runtime.getURL("print.html")}?key=${encodeURIComponent(key)}`;
      try {
        await browser.tabs.create({ url: previewUrl, active: true });
        setStatus("success", t("statusPdfOpenedTitle"), t("statusPdfOpenedBody", { scope: scopeDescription }));
      } catch (error) {
        await browser.storage.session.remove(key);
        throw error;
      }
    } else if (format === "docx") {
      setStatus("loading", t("statusDocxCreatingTitle"), t("statusDocxCreatingBody", { scope: scopeDescription }));
      const blob = await ClaudeExportRenderers.renderDocx(transcript, options);
      if (options.includeAudit && window.ClaudeExportAudit) auditResult = await ClaudeExportAudit.verifyDocx(blob, transcript, options);
      downloadBlob(blob, `${base}.docx`);
      setStatus("success", t("statusDocxReadyTitle"), t("statusExportScope", { scope: scopeDescription }));
    }
    if (options.includeAudit && window.ClaudeExportAudit) {
      if (!auditDownloaded) {
        try {
          const report = await ClaudeExportAudit.buildReport(transcript, options, format, auditResult);
          attachAuditToDiagnostic(format, report, options);
          downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" }), auditFilename(base, format));
        } catch (auditError) {
          diagnosticLog.exports[format] = { status: "exported_audit_failed", includeThinking: !!options.includeThinking, auditErrorCode: safeErrorCode(auditError, "AUDIT_FAILED") };
          refreshDiagnosticLog();
          setStatus("success", t("statusExportDoneTitle"), t("statusAuditFailed", { error: safeErrorCode(auditError, "AUDIT_FAILED") }));
        }
      }
    } else {
      diagnosticLog.exports[format] = { status: "exported", includeThinking: !!options.includeThinking, audit: options.includeAudit ? "unavailable" : "disabled" };
      refreshDiagnosticLog();
    }
    recordOperation("export", "success", format);
  } catch (error) {
    if (diagnosticLog && format) diagnosticLog.exports[format] = { status: "error", includeThinking: !!exportOptions?.includeThinking, errorCode: safeErrorCode(error, "EXPORT_FAILED") };
    recordOperation("export", "error", format, safeErrorCode(error, "EXPORT_FAILED"));
    setStatus("error", t("statusExportFailedTitle"), error.message || String(error));
  } finally {
    syncScopeUi();
  }
}

$("reload").addEventListener("click", loadConversation);
$("scope").addEventListener("change", async () => { syncScopeUi(); await saveUiState(); });
$("message-picker").addEventListener("change", async () => { syncScopeUi(); await saveUiState(); });
$("pick-on-page").addEventListener("click", startPagePicker);
["include-tools", "include-thinking", "include-images", "include-attachments", "include-audit"].forEach(id => {
  $(id).addEventListener("change", async () => {
    await saveUiState();
    updateDiagnostic();
  });
});
$("copy-diagnostic").addEventListener("click", copyDiagnostic);
$("download-diagnostic").addEventListener("click", downloadDiagnostic);
$("export-html").addEventListener("click", () => exportAs("html"));
$("export-pdf").addEventListener("click", () => exportAs("pdf"));
$("export-docx").addEventListener("click", () => exportAs("docx"));

(async function boot() {
  try { await window.ClaudeExporterI18n?.ready; } catch (_) {}
  try {
    const manifestVersion = extensionVersion();
    $("version").textContent = `v${manifestVersion}`;
    document.title = "Claude Conversation Exporter";
    diagnosticLog = initDiagnosticLog();
    refreshDiagnosticLog();
    await loadConversation();
  } catch (error) {
    setStatus("error", t("statusLoadFailedTitle"), error.message || String(error));
  }
})();
