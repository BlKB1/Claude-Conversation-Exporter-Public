"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const rootDir = path.join(__dirname, "..");
const popupHtml = fs.readFileSync(path.join(rootDir, "popup.html"), "utf8");
const printHtml = fs.readFileSync(path.join(rootDir, "print.html"), "utf8");
const localeSource = fs.readFileSync(path.join(rootDir, "locale.js"), "utf8");

function loadLocale(language) {
  const documentElement = { lang: "", classList: { remove() {} } };
  const document = { readyState: "complete", documentElement, querySelectorAll: () => [] };
  const sandbox = {
    browser: { runtime: { getManifest: () => ({}) }, i18n: { getUILanguage: () => "bg", getAcceptLanguages: async () => [language] } },
    navigator: { language, languages: [language], userAgent: "Chromium/140" },
    location: { protocol: "chrome-extension:" }, document, console, Promise, Object, String, Array, RegExp
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(localeSource, sandbox, { filename: "locale.js" });
  return sandbox.ClaudeExporterI18n;
}

(async () => {
  const keys = (popupHtml + "\n" + printHtml).match(/data-i18n(?:-title|-aria-label|-placeholder|-alt)?="([^"]+)"/g) || [];
  const unique = [...new Set(keys.map(value => value.match(/="([^"]+)"/)[1]))];
  const en = loadLocale("en-US");
  const bg = loadLocale("bg-BG");
  await Promise.all([en.ready, bg.ready]);
  for (const key of unique) {
    assert.notEqual(en.t(key), key, `English translation missing: ${key}`);
    assert.notEqual(bg.t(key), key, `Bulgarian translation missing: ${key}`);
  }
  for (const key of ["warningImageHost", "warningImageHttp", "warningFileStorage", "warningTotalImageLimit", "printMissingTitle", "printFailedBody"]) {
    assert.notEqual(en.t(key), key, `English translation missing: ${key}`);
    assert.notEqual(bg.t(key), key, `Bulgarian translation missing: ${key}`);
  }
  console.log(JSON.stringify({ test: "BG/EN translation coverage for popup and PDF preview UI", status: "PASS", translatedKeys: unique.length + 6 }));
})().catch(error => { console.error(error); process.exitCode = 1; });
