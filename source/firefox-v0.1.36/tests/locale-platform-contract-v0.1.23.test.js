"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const rootDir = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(rootDir, "locale.js"), "utf8");

function makeI18n({ isFirefox = false, extensionUiLanguage = "", navigatorLanguage = "", navigatorPrimaryLanguage = "", acceptedLanguages = [] } = {}) {
  const documentElement = { lang: "", classList: { remove() {} } };
  const document = { readyState: "complete", documentElement, querySelectorAll: () => [] };
  const api = {
    runtime: { getManifest: () => isFirefox ? { browser_specific_settings: { gecko: { id: "test" } } } : {} },
    i18n: { getUILanguage: () => extensionUiLanguage, getAcceptLanguages: async () => acceptedLanguages }
  };
  const sandbox = {
    browser: api,
    navigator: { language: navigatorLanguage, languages: navigatorPrimaryLanguage ? [navigatorPrimaryLanguage] : [], userAgent: isFirefox ? "Firefox/140" : "Chromium/140" },
    location: { protocol: isFirefox ? "moz-extension:" : "chrome-extension:" },
    document,
    console,
    Promise,
    Object,
    String,
    Array,
    RegExp
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "locale.js" });
  return sandbox.ClaudeExporterI18n;
}

(async () => {
  const chromiumNavigatorWinsOverExtensionLocale = makeI18n({ extensionUiLanguage: "bg", navigatorLanguage: "en-US" });
  await chromiumNavigatorWinsOverExtensionLocale.ready;
  assert.equal(chromiumNavigatorWinsOverExtensionLocale.locale, "en");
  assert.equal(chromiumNavigatorWinsOverExtensionLocale.languageSource, "navigator.language");

  const chromiumBulgarianNavigatorWins = makeI18n({ extensionUiLanguage: "en-US", navigatorLanguage: "bg-BG" });
  await chromiumBulgarianNavigatorWins.ready;
  assert.equal(chromiumBulgarianNavigatorWins.locale, "bg");

  const firefoxExtensionEnglishWins = makeI18n({ isFirefox: true, extensionUiLanguage: "en-US", navigatorLanguage: "bg-BG" });
  await firefoxExtensionEnglishWins.ready;
  assert.equal(firefoxExtensionEnglishWins.locale, "en");
  assert.equal(firefoxExtensionEnglishWins.languageSource, "i18n.getUILanguage");

  const firefoxExtensionBulgarianWins = makeI18n({ isFirefox: true, extensionUiLanguage: "bg", navigatorLanguage: "en-US" });
  await firefoxExtensionBulgarianWins.ready;
  assert.equal(firefoxExtensionBulgarianWins.locale, "bg");

  const unsupportedLanguageFallsBackToEnglish = makeI18n({ navigatorLanguage: "fr-FR" });
  await unsupportedLanguageFallsBackToEnglish.ready;
  assert.equal(unsupportedLanguageFallsBackToEnglish.locale, "en");

  const chromiumPrimaryNavigatorFallback = makeI18n({ navigatorLanguage: "", navigatorPrimaryLanguage: "bg-BG", extensionUiLanguage: "en" });
  await chromiumPrimaryNavigatorFallback.ready;
  assert.equal(chromiumPrimaryNavigatorFallback.locale, "bg");

  const localeFallback = makeI18n({ navigatorLanguage: "", navigatorPrimaryLanguage: "", extensionUiLanguage: "", acceptedLanguages: ["bg-BG", "en"] });
  await localeFallback.ready;
  assert.equal(localeFallback.locale, "bg");
  assert.equal(localeFallback.languageSource, "i18n.getAcceptLanguages[0]-fallback");

  assert.equal(chromiumNavigatorWinsOverExtensionLocale.t("scopeHeading"), "Export scope");
  console.log(JSON.stringify({ test: "platform-specific BG/EN locale priority contract", status: "PASS", scenarios: 7 }));
})().catch(error => { console.error(error); process.exitCode = 1; });
