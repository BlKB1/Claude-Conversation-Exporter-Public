# Claude Conversation Exporter

<!-- PUBLIC-RELEASE-LINK -->

## Source and downloads

This repository contains the curated, browsable source. Versioned packages and release notes are available on the [GitHub Releases page](https://github.com/BlKB1/Claude-Conversation-Exporter-Public/releases).

An independent, AI-assisted browser extension for exporting Claude conversations and supported Artifact content to HTML, PDF and DOCX.

> Unofficial community software. Not affiliated with, endorsed by, or sponsored by Anthropic.

## Release lines

| Browser | Version | Distribution |
|---|---:|---|
| Firefox | 0.1.36 | Mozilla Add-ons (AMO) |
| Chromium-based browsers | 0.1.36 | Chrome Web Store (CWS) |

These are distinct platform packages. Do not use the Firefox package in Chromium or vice versa. Store listing links will be added when their public URLs are verified.

## Features

- HTML, PDF and editable DOCX exports.
- Bulgarian and English interface.
- Conversation messages, supported attachments and Artifact content.
- Chromium Gallery 2 capture for supported MCP widgets, including virtualized rows, lazy hydration and nested-frame image capture.
- Privacy-conscious local diagnostics.

## Gallery 2 architecture

The Chromium implementation locates virtualized assistant rows using message-derived anchors, waits for widget hydration, captures supported content from the permitted nested sandbox context, relays assets in acknowledged chunks, and associates them with the exact API `show_widget` message. Ambiguous associations fail closed. Original scroll positions are restored. This Claude-specific iframe pipeline is different from Gemini's rendered-DOM/Shadow-DOM image extraction.

## Privacy

Capture and document generation are performed locally in the browser. The project does not operate a developer-controlled conversation collection or analytics backend. Review the permissions shown by your browser before installation. Never share raw conversations, cookies, tokens, signed URLs or private diagnostics in Issues.

## AI-assisted development (vibe coding)

This project was developed through AI-assisted iterative engineering, often called *vibe coding*. ChatGPT performed a substantial share of implementation, debugging, code drafting and documentation. The human maintainer set requirements and constraints, directed the work, reviewed changes, reported defects, ran real browser tests and accepted releases. This describes the actual workflow; it is not a claim that the AI is a human author or that the software is error-free.

## Acknowledgements and provenance

Thank you to the authors, maintainers and contributors whose public investigations helped guide this work.

### Adapted technical approach

- [webidoo/claude-artifact-downloader](https://github.com/webidoo/claude-artifact-downloader), inspected at commit [ff43b5a827c8943d5e1b4f77ae3f04550b98b379](https://github.com/webidoo/claude-artifact-downloader/commit/ff43b5a827c8943d5e1b4f77ae3f04550b98b379), MIT. The project adapts the documented same-origin Artifact-frame capture approach. Its MIT attribution and license are retained in `THIRD_PARTY_NOTICES.md`. The relay, validation, transcript association and export renderers here are separately implemented.

### Research references (not source-code attribution)

- [Anthropic Claude Code issue #87275](https://github.com/anthropics/claude-code/issues/87275) and [issue #87673](https://github.com/anthropics/claude-code/issues/87673): cross-origin and sandboxed Artifact-frame constraints.
- [nikolaylosev/ai-chat-exporter](https://github.com/nikolaylosev/ai-chat-exporter): Claude adapters, APIs, Artifacts and conversation timelines.
- [LumenVir/Claude_Chat_Exporter](https://github.com/LumenVir/Claude_Chat_Exporter): attachment and thumbnail discovery.

Listing a research reference does not mean its code was copied.

## Bundled dependencies

The inspected v0.1.36 source bundle includes locally bundled JSZip 3.10.1 (MIT or GPL-3.0), Pako (MIT; bundled through JSZip) and MathJax 4.0.6 (Apache-2.0). Preserve their original license files under `lib/` and the notices in `THIRD_PARTY_NOTICES.md`.

## Contributing

Bug reports, minimal reproductions, documentation and pull requests are welcome. Include browser, OS, extension version and export format. Do not attach private conversations or authentication material. Forks are welcome under the applicable license; upstream contributions are appreciated but are not represented as legally mandatory.

## License and historical package note

The curated source publication in this public repository is licensed under **GPL-3.0-or-later**. The historical v0.1.36 source/store bundle remains unchanged and contains an unverified legacy `Copyright (c) 2026 OpenAI` line; this repository does not represent OpenAI as the owner of the exporter. See [LICENSE](LICENSE), [COPYRIGHT.md](COPYRIGHT.md), [LICENSE-STATUS.md](LICENSE-STATUS.md), and [LICENSE-HISTORY.md](LICENSE-HISTORY.md).

The separate Webidoo MIT adaptation notice, JSZip, Pako, and MathJax vendor licenses remain in force for their respective components. The original historical archive has not been overwritten.

## Release integrity

Do not commit browser-profile data, signing keys, `.pem` files, store credentials or private diagnostics. The exact release packages and checksums will be recorded in versioned release notes once uploaded and verified.
