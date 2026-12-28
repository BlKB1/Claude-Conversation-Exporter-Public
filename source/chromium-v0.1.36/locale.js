/* Platform-specific automatic BG/EN selection, aligned with Gemini Exporter v0.3.16. */
(function installClaudeExporterI18n(root) {
  "use strict";
  const extensionApi = root.browser || root.chrome;
  const extensionI18n = extensionApi?.i18n || root.chrome?.i18n || root.browser?.i18n;
  let extensionUiLanguage = "";
  let manifest = {};
  try { extensionUiLanguage = String(extensionI18n?.getUILanguage?.() || "").trim(); } catch (_) {}
  try { manifest = extensionApi?.runtime?.getManifest?.() || root.chrome?.runtime?.getManifest?.() || {}; } catch (_) {}

  const navigatorLanguage = String(root.navigator?.language || "").trim();
  const navigatorPrimaryLanguage = String(root.navigator?.languages?.[0] || "").trim();
  const isFirefox = Boolean(manifest?.browser_specific_settings?.gecko) || root.location?.protocol === "moz-extension:" || /Firefox\//i.test(String(root.navigator?.userAgent || ""));
  const state = { locale: "en", rawLanguage: "en", languageSource: "fallback-en", extensionUiLanguage, navigatorLanguage, navigatorPrimaryLanguage, acceptedLanguages: [], platform: isFirefox ? "firefox" : "chromium" };
  const normalizeLanguage = value => String(value || "").trim().toLowerCase().replace(/_/g, "-");
  const localeFor = value => /^bg(?:-|$)/.test(normalizeLanguage(value)) ? "bg" : "en";

  function resolveLanguage(environment = {}) {
    const accepted = Array.isArray(environment.acceptedLanguages) ? environment.acceptedLanguages : [];
    const candidates = environment.isFirefox
      ? [[environment.extensionUiLanguage, "i18n.getUILanguage"], [environment.navigatorLanguage, "navigator.language-fallback"], [environment.navigatorPrimaryLanguage, "navigator.languages[0]-fallback"], [accepted[0], "i18n.getAcceptLanguages[0]-fallback"]]
      : [[environment.navigatorLanguage, "navigator.language"], [environment.navigatorPrimaryLanguage, "navigator.languages[0]"], [environment.extensionUiLanguage, "i18n.getUILanguage-fallback"], [accepted[0], "i18n.getAcceptLanguages[0]-fallback"]];
    const selected = candidates.find(([value]) => String(value || "").trim());
    const rawLanguage = selected ? String(selected[0]).trim() : "en";
    return { locale: localeFor(rawLanguage), rawLanguage, languageSource: selected ? selected[1] : "fallback-en" };
  }

  const messages = {"bg":{"subtitle":"Локален експорт на разговори","intro":"Експортирай текущия Claude разговор в самостоятелен HTML, PDF или Word документ. Запазват се формулите, изображенията, Artifact връзките и избраните допълнителни блокове.","noticeTitle":"Преди експорта","noticeBody":"Отвори желания разговор в Claude и зареди съобщенията, които искаш да включиш. Експортирането се извършва локално.","reloadTitle":"Презареди разговора","scopeHeading":"Обхват на експорта","scopeDescription":"Избери дали да експортираш целия разговор или едно конкретно съобщение.","scopeLabel":"Какво да се експортира","scopeAll":"Целият разговор","scopeOne":"Само едно съобщение (изисква изричен избор)","messagePickerLabel":"Избери съобщение","messagePickerPlaceholder":"— Избери конкретно съобщение —","pickOnPage":"Избери чрез щракване върху съобщението","pickHint":"Отваря режим за избор в самия разговор на Claude. Натисни Esc за отказ.","contentHeading":"Допълнително съдържание","contentDescription":"Отметни кои типове блокове да бъдат включени в експорта.","includeTools":"Tool calls и резултати","includeThinking":"Thinking блокове и налични summaries","includeImages":"Изображения, генерирани файлове и диаграми","includeAttachments":"Прикачени файлове и извлечен текст","includeAudit":"Създавай проверочен JSON отчет за всеки формат","exportHeading":"Експортирай","exportDescription":"Избери желания формат.","htmlDescription":"Самостоятелен уеб документ с оригиналните връзки","pdfDescription":"Печат / Save as PDF","docxDescription":"Редактируеми математически формули","diagnosticsHeading":"Техническа диагностика (само при проблем)","diagnosticNote":"Логът съдържа версия, езикова среда, статуси, броячи и при наличност — проверочния отчет. Не записва текста на разговора, идентификатори, пълни URL адреси, имена или съдържание на файлове.","copyDiagnostic":"Копирай лога","downloadDiagnostic":"Изтегли JSON","diagnosticEmpty":"Все още няма диагностични данни.","diagnosticCopied":"Логът е копиран.","diagnosticCopyFailed":"Копирането не беше разрешено. Маркирай и копирай текста от полето по-долу.","diagnosticDownloaded":"JSON логът е подготвен за изтегляне.","footerLocal":"Локална обработка · Без телеметрия","footerFormats":"HTML · PDF · DOCX","statusConnectingTitle":"Свързване с Claude…","statusConnectingBody":"Извличам разговора през текущата ти сесия.","errorNoConversation":"Няма зареден разговор.","errorChooseMessage":"Избери конкретно съобщение от списъка. Няма автоматично да се избира последният отговор.","messageFallback":"(съобщение без обикновен текст)","roleUser":"ТИ","roleClaude":"CLAUDE","roleUserDescription":"Твоето съобщение","roleClaudeDescription":"Отговор на Claude","statusChooseTitle":"Избери съобщение","statusChooseBody":"Посочи конкретен ред от списъка. Не се избира автоматично последният отговор.","statusSelectedTitle":"Избрано е едно съобщение","scopeOneDescription":"#{number} · {role}","warningHeading":"Бележки за експорта:","errorOpenChat":"Отвори разговор на claude.ai/chat/ и отвори добавката от тази страница.","errorScriptNotLoaded":"Скриптът още не е зареден в този раздел. Презареди Claude с Ctrl+R и опитай отново.","errorNoApiData":"Не получих данни от Claude API.","statusLoadedTitle":"Разговорът е зареден","statusLoadedBody":"{count} съобщения са прочетени от Claude API.","statusLoadFailedTitle":"Неуспешно зареждане","statusPagePickFailedTitle":"Неуспешен избор върху страницата","errorPagePickFallback":"Не успях да активирам избора върху страницата.","pagePickFallbackHint":"Използвай списъка като резервен начин.","scopeOneSummary":"съобщение #{number} от {total} ({role})","scopeAllSummary":"целия разговор ({count} съобщения)","statusHtmlReadyTitle":"HTML файлът е подготвен","statusExportScope":"Експортиран е {scope}.","statusPdfOpenedTitle":"Отворен е PDF преглед","statusPdfOpenedBody":"Подготвено е {scope}. Избери Save to PDF / Запази като PDF.","statusDocxCreatingTitle":"Създавам DOCX…","statusDocxCreatingBody":"Обработвам {scope}.","statusDocxReadyTitle":"DOCX файлът е готов","statusAuditFailed":"Файлът е създаден, но проверочният лог не успя: {error}","statusExportFailedTitle":"Експортът не успя","statusExportDoneTitle":"Експортът е готов","statusPagePickEnabled":"Изборът върху страницата е активиран.","copyUnavailable":"Clipboard API не е наличен.","statusLogUnavailable":"Неуспешно създаване на диагностичен лог.","warningImageHost":"Изображение не беше вградено, защото не се хоства в claude.ai.","warningImageHttp":"Прегледът на изображение не можа да се зареди (HTTP {status}).","warningImageUnsupported":"Пропуснат е преглед на изображение с неподдържан медиен тип.","warningImageTooLarge":"Пропуснат е преглед на изображение с размер над 12 MB.","warningImageRequest":"Изображението не можа да бъде вградено поради неуспешна заявка.","warningFileStorage":"Списъкът с файлове в Claude не можа да бъде зареден; възможно е качени/генерирани файлове да липсват.","warningFileSize":"Свързан файл не беше вграден, защото беше достигнат лимитът за размер на файл или общия размер на прикачените файлове.","warningAttachmentTooLarge":"Изтеглен прикачен файл надхвърли безопасния лимит за вграждане и беше пропуснат.","warningFileDownload":"Свързан качен или генериран файл не можа да бъде изтеглен от Claude.","warningFirst40Files":"За ограничаване на размера на експорта бяха обработени само първите 40 свързани файла.","warningTotalImageLimit":"Допълнителните прегледи на изображения бяха пропуснати след достигане на общия лимит за вграждане от 40 MB.","printLoadingTitle":"Подготвям PDF прегледа…","printLoadingBody":"Съдържанието се предава локално през временната памет на разширението.","printMissingTitle":"PDF прегледът не може да бъде отворен.","printMissingBody":"Липсва временният документ. Върни се в Claude Exporter и опитай отново.","printFailedTitle":"PDF прегледът е неуспешен.","printFailedBody":"Върни се в Claude Exporter и опитай отново. Можеш също да експортираш HTML и да го отпечаташ ръчно."},"en":{"subtitle":"Local conversation export","intro":"Export the current Claude conversation as a standalone HTML, PDF, or Word document. Formulas, images, Artifact links, and selected additional blocks are preserved.","noticeTitle":"Before exporting","noticeBody":"Open the Claude conversation you want and load the messages you want to include. Exporting is performed locally.","reloadTitle":"Reload conversation","scopeHeading":"Export scope","scopeDescription":"Choose whether to export the entire conversation or one specific message.","scopeLabel":"What to export","scopeAll":"Entire conversation","scopeOne":"One message only (explicit selection required)","messagePickerLabel":"Choose a message","messagePickerPlaceholder":"— Choose a specific message —","pickOnPage":"Select by clicking the message on the page","pickHint":"Starts selection mode in the Claude conversation. Press Esc to cancel.","contentHeading":"Additional content","contentDescription":"Choose which block types should be included in the export.","includeTools":"Tool calls and results","includeThinking":"Thinking blocks and available summaries","includeImages":"Images, generated files, and diagrams","includeAttachments":"Attachments and extracted text","includeAudit":"Create a verification JSON report for each format","exportHeading":"Export","exportDescription":"Choose an export format.","htmlDescription":"Standalone web document with original source links","pdfDescription":"Print / Save as PDF","docxDescription":"Editable mathematical equations","diagnosticsHeading":"Technical diagnostics (only if there is a problem)","diagnosticNote":"The log contains the version, language environment, statuses, counters, and the verification report when available. It does not store conversation text, identifiers, full URLs, filenames, or file contents.","copyDiagnostic":"Copy log","downloadDiagnostic":"Download JSON","diagnosticEmpty":"No diagnostic data is available yet.","diagnosticCopied":"The log was copied.","diagnosticCopyFailed":"Clipboard access was denied. Select and copy the text from the field below.","diagnosticDownloaded":"The JSON log is ready to download.","footerLocal":"Local processing · No telemetry","footerFormats":"HTML · PDF · DOCX","statusConnectingTitle":"Connecting to Claude…","statusConnectingBody":"Reading the conversation through your current session.","errorNoConversation":"No conversation is loaded.","errorChooseMessage":"Choose a specific message from the list. The last response will never be selected automatically.","messageFallback":"(message has no ordinary text)","roleUser":"YOU","roleClaude":"CLAUDE","roleUserDescription":"Your message","roleClaudeDescription":"Claude response","statusChooseTitle":"Choose a message","statusChooseBody":"Select a specific row from the list. The last response is never selected automatically.","statusSelectedTitle":"One message selected","scopeOneDescription":"#{number} · {role}","warningHeading":"Export notes:","errorOpenChat":"Open a conversation at claude.ai/chat/ and launch the extension from that page.","errorScriptNotLoaded":"The script is not loaded in this tab yet. Reload Claude with Ctrl+R and try again.","errorNoApiData":"No data was received from the Claude API.","statusLoadedTitle":"Conversation loaded","statusLoadedBody":"{count} messages were read from the Claude API.","statusLoadFailedTitle":"Could not load the conversation","statusPagePickFailedTitle":"Page selection failed","errorPagePickFallback":"Could not activate page selection.","pagePickFallbackHint":"Use the list as a fallback.","scopeOneSummary":"message #{number} of {total} ({role})","scopeAllSummary":"the entire conversation ({count} messages)","statusHtmlReadyTitle":"HTML file is ready","statusExportScope":"Exported {scope}.","statusPdfOpenedTitle":"PDF preview opened","statusPdfOpenedBody":"Prepared {scope}. Choose Save to PDF.","statusDocxCreatingTitle":"Creating DOCX…","statusDocxCreatingBody":"Processing {scope}.","statusDocxReadyTitle":"DOCX file is ready","statusAuditFailed":"The file was created, but the verification log failed: {error}","statusExportFailedTitle":"Export failed","statusExportDoneTitle":"Export is ready","statusPagePickEnabled":"Page selection is enabled.","copyUnavailable":"The Clipboard API is unavailable.","statusLogUnavailable":"Could not create the diagnostic log.","warningImageHost":"An image reference was not embedded because it was not hosted on claude.ai.","warningImageHttp":"An image preview could not be loaded (HTTP {status}).","warningImageUnsupported":"An image preview with an unsupported media type was skipped.","warningImageTooLarge":"An image preview larger than 12 MB was skipped.","warningImageRequest":"An image preview could not be embedded because the request failed.","warningFileStorage":"Claude file storage could not be listed; uploaded/generated files may be omitted.","warningFileSize":"A referenced file was not embedded because the per-file or total attachment size limit was reached.","warningAttachmentTooLarge":"A downloaded attachment exceeded the safe embedding size limit and was skipped.","warningFileDownload":"A referenced uploaded/generated file could not be downloaded from Claude.","warningFirst40Files":"Only the first 40 referenced files were considered to protect export size.","warningTotalImageLimit":"Additional image previews were skipped after reaching the 40 MB total embedding limit.","printLoadingTitle":"Preparing the PDF preview…","printLoadingBody":"The document is being transferred locally through the extension’s temporary storage.","printMissingTitle":"The PDF preview cannot be opened.","printMissingBody":"The temporary document is missing. Return to Claude Exporter and try again.","printFailedTitle":"The PDF preview failed.","printFailedBody":"Return to Claude Exporter and try again. You can also export HTML and print it manually."}};
  function t(key, values = {}) {
    const template = messages[state.locale]?.[key] ?? messages.en?.[key] ?? key;
    return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match);
  }
  function apply(target = root.document) {
    if (!target) return;
    const doc = target.nodeType === 9 ? target : target.ownerDocument;
    if (doc?.documentElement) doc.documentElement.lang = state.locale;
    const scope = target.querySelectorAll ? target : target.documentElement;
    if (!scope?.querySelectorAll) return;
    for (const element of scope.querySelectorAll("[data-i18n]")) element.textContent = t(element.getAttribute("data-i18n"));
    for (const element of scope.querySelectorAll("[data-i18n-title]")) element.setAttribute("title", t(element.getAttribute("data-i18n-title")));
    for (const element of scope.querySelectorAll("[data-i18n-aria-label]")) element.setAttribute("aria-label", t(element.getAttribute("data-i18n-aria-label")));
    for (const element of scope.querySelectorAll("[data-i18n-placeholder]")) element.setAttribute("placeholder", t(element.getAttribute("data-i18n-placeholder")));
    for (const element of scope.querySelectorAll("[data-i18n-alt]")) element.setAttribute("alt", t(element.getAttribute("data-i18n-alt")));
  }
  async function readAcceptedLanguages() {
    try {
      if (typeof extensionI18n?.getAcceptLanguages !== "function") return [];
      const result = await extensionI18n.getAcceptLanguages();
      return Array.isArray(result) ? result.map(value => String(value || "").trim()).filter(Boolean).slice(0, 8) : [];
    } catch (_) { return []; }
  }
  async function detectLanguage() {
    const acceptedLanguagesPromise = readAcceptedLanguages();
    let result = resolveLanguage({ isFirefox, extensionUiLanguage, navigatorLanguage, navigatorPrimaryLanguage });
    if (!navigatorLanguage && !navigatorPrimaryLanguage && !extensionUiLanguage) {
      state.acceptedLanguages = await acceptedLanguagesPromise;
      result = resolveLanguage({ isFirefox, extensionUiLanguage, navigatorLanguage, navigatorPrimaryLanguage, acceptedLanguages: state.acceptedLanguages });
    } else {
      acceptedLanguagesPromise.then(values => { state.acceptedLanguages = values; }).catch(() => {});
    }
    state.locale = result.locale;
    state.rawLanguage = result.rawLanguage;
    state.languageSource = result.languageSource;
    if (root.document?.documentElement) {
      root.document.documentElement.lang = state.locale;
      if (root.document.readyState === "loading") {
        root.document.addEventListener("DOMContentLoaded", () => {
          apply(root.document);
          root.document.documentElement?.classList?.remove("locale-pending");
        }, { once: true });
      } else {
        apply(root.document);
        root.document.documentElement.classList?.remove("locale-pending");
      }
    }
    return state.locale;
  }
  const ready = detectLanguage().catch(() => {
    state.locale = "en"; state.rawLanguage = "en"; state.languageSource = "fallback-en-after-error";
    if (root.document?.documentElement) {
      root.document.documentElement.lang = "en";
      apply(root.document);
      root.document.documentElement.classList?.remove("locale-pending");
    }
    return "en";
  });
  root.ClaudeExporterI18n = Object.freeze({
    get locale() { return state.locale; },
    get rawLanguage() { return state.rawLanguage; },
    get languageSource() { return state.languageSource; },
    get extensionUiLanguage() { return state.extensionUiLanguage; },
    get navigatorLanguage() { return state.navigatorLanguage; },
    get navigatorPrimaryLanguage() { return state.navigatorPrimaryLanguage; },
    get acceptedLanguages() { return [...state.acceptedLanguages]; },
    get platform() { return state.platform; },
    ready, t, apply, resolveLanguage
  });
})(globalThis);
