/* Hide the popup until the browser-specific locale source has been resolved. */
(() => {
  const protocol = globalThis.location?.protocol;
  if ((protocol === "chrome-extension:" || protocol === "moz-extension:") && globalThis.document?.documentElement) {
    document.documentElement.classList.add("locale-pending");
  }
})();
