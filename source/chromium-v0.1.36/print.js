"use strict";
(async function () {
  try { await globalThis.ClaudeExporterI18n?.ready; } catch (_) {}
  const t = key => globalThis.ClaudeExporterI18n?.t(key) || key;
  const key = new URL(location.href).searchParams.get("key");
  if (!key || !browser.storage?.session) {
    const main = document.querySelector("main");
    const h1 = document.createElement("h1"); h1.textContent = t("printMissingTitle");
    const p = document.createElement("p"); p.textContent = t("printMissingBody");
    main.replaceChildren(h1, p);
    return;
  }

  function waitForDocumentLoad() {
    if (document.readyState === "complete") return Promise.resolve();
    return new Promise(resolve => window.addEventListener("load", resolve, { once: true }));
  }

  async function waitForImage(img, timeoutMs = 20000) {
    if (!img) return false;
    const ready = () => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0;
    if (ready()) {
      try {
        if (typeof img.decode === "function") {
          await Promise.race([img.decode(), new Promise(resolve => setTimeout(resolve, 5000))]);
        }
      } catch (_) {}
      return ready();
    }
    await new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.removeEventListener("load", finish);
        img.removeEventListener("error", finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      img.addEventListener("load", finish, { once: true });
      img.addEventListener("error", finish, { once: true });
      if (img.complete) finish();
    });
    if (ready() && typeof img.decode === "function") {
      try { await Promise.race([img.decode(), new Promise(resolve => setTimeout(resolve, 5000))]); } catch (_) {}
    }
    return ready();
  }

  async function prepareForPrint() {
    await waitForDocumentLoad();
    document.querySelectorAll("details").forEach(details => { details.open = true; });
    try { await Promise.race([document.fonts?.ready || Promise.resolve(), new Promise(resolve => setTimeout(resolve, 5000))]); } catch (_) {}
    const images = Array.from(document.images || []);
    const results = await Promise.all(images.map(img => waitForImage(img)));
    // Let layout/pagination settle after intrinsic image dimensions are known.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    document.documentElement.setAttribute("data-print-images-total", String(images.length));
    document.documentElement.setAttribute("data-print-images-loaded", String(results.filter(Boolean).length));
    window.focus();
    window.print();
  }

  try {
    const stored = await browser.storage.session.get(key);
    const html = stored[key];
    if (typeof html !== "string" || !html.toLowerCase().startsWith("<!doctype html>")) throw new Error("Temporary preview data not found.");
    await browser.storage.session.remove(key);
    document.open();
    document.write(html);
    document.close();
    await prepareForPrint();
  } catch (_) {
    const main = document.querySelector("main");
    const h1 = document.createElement("h1"); h1.textContent = t("printFailedTitle");
    const p = document.createElement("p"); p.textContent = t("printFailedBody");
    main.replaceChildren(h1, p);
  }
})();
