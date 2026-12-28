# Changelog

## v0.1.36 — Firefox and Chromium platform builds
- HTML, PDF and DOCX conversation export.
- Bulgarian and English interface localization.
- Preserves the Artifact card/API resolver and exact tool-use association.
- Chromium Gallery 2: bounded search for virtualized assistant rows, widget hydration, nested-frame image capture and fail-closed association to the exact API `show_widget` message.
- Restores conversation and window scroll positions after the capture attempt.
- Retains the MV3 external MathJax configuration/CSP approach.

### Platform verification notes
- Chromium v0.1.36 was user-tested in Vivaldi and Brave, with the user's confirmed PASS for the checked workflows.
- Firefox v0.1.36 AMO revision 1 had validator results of 0 errors and 13 warnings and was accepted for signing in the retained project notes. A signed-install runtime smoke test is not asserted here.
