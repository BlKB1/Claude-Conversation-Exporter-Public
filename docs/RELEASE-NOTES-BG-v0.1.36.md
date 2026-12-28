# Claude Conversation Exporter v0.1.36 — official release packages

## Release status
- Chromium MV3 v0.1.36: real Gallery 2 export confirmed by the user in Vivaldi and Brave, in HTML/PDF/DOCX.
- Firefox MV3 v0.1.36: package prepared from the shared v0.1.36 runtime with Firefox-native background scripts and Gecko signing metadata. A fresh real Firefox run is still recommended before AMO signing.

## Browser-specific implementation
- Chromium MV3 uses `background.service_worker` and the `webextension-compat.js` bridge for the callback/Promise API differences.
- Firefox MV3 uses `background.scripts`, its native Promise-based `browser` API, a stable Gecko add-on ID, and the Gecko data-collection declaration.
- The current virtualized Gallery 2 discovery and nested MCP-frame handling are in the shared v0.1.36 content/runtime code; platform-specific differences are kept in the manifests and background bootstrap.

## Package roles
- `Claude-Conversation-Exporter-v0.1.36-Firefox-AMO-Unsigned.xpi`: unsigned package to submit to AMO for signing. Mozilla returns the signed XPI after processing.
- `Claude-Conversation-Exporter-v0.1.36-Chrome-Web-Store.zip`: ZIP to upload to Chrome Web Store. Chrome Web Store produces and distributes the CRX; do not upload a locally packed CRX for a normal first submission.

## AMO submission notes
- For a signed but unlisted XPI intended for self-distribution, choose **On your own** in Developer Hub. Choose **On this site** only for a public AMO listing.
- The extension's own source is readable and unminified. Third-party library links for reviewers are in `AMO-REVIEWER-NOTES-EN.txt`.
- A real Firefox smoke test is still pending; the automated Firefox-compatible regression suite passed 38/38.

## Firefox data collection
The extension reads the active Claude conversation and processes exports locally in the browser. The runtime does not transmit conversation contents to a developer-controlled server, so the manifest declares `required: ["none"]`. It still requests the browser API/host permissions shown in the manifest.
