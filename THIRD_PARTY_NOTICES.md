# Third-party notices — Claude Conversation Exporter v0.1.36

This file records third-party material identified in the inspected v0.1.36 release source bundle. Preserve the corresponding upstream license notices when redistributing the source or browser packages.

## Project license

The curated project source in this public repository is licensed under GPL-3.0-or-later. This project license does not replace the separate third-party licenses below or alter any valid earlier grant.

## Adapted Artifact-frame capture approach

Project: [webidoo/claude-artifact-downloader](https://github.com/webidoo/claude-artifact-downloader)  
Inspected commit: [ff43b5a827c8943d5e1b4f77ae3f04550b98b379](https://github.com/webidoo/claude-artifact-downloader/commit/ff43b5a827c8943d5e1b4f77ae3f04550b98b379)  
License: MIT

The exporter adapts the documented approach of running a content script inside the Artifact's own `*.frame.claudeusercontent.com` frame, requesting the Artifact document with credentials from that same-origin frame, and using DOM serialization as a fallback. The current exporter has its own relay, validation, transcript association and renderers.

Copyright notice from the inspected upstream license:

`Copyright (c) 2026 Webidoo`

The upstream MIT permission and warranty terms must accompany copies or substantial portions of the adapted work. The complete MIT text is retained in the release bundle's `THIRD_PARTY_NOTICES.md`.

## Bundled libraries

| Component | Version | License | Required notice file in release bundle |
|---|---:|---|---|
| JSZip | 3.10.1 | MIT or GPL-3.0 (dual-licensed) | `lib/JSZIP-LICENSE.txt` |
| Pako | 1.0.2 (bundled through JSZip) | MIT | `lib/PAKO-LICENSE.txt` |
| MathJax | 4.0.6 | Apache-2.0 | `lib/mathjax/LICENSE-MATHJAX.txt` |

The full dependency license texts are preserved beside the bundled libraries. Apache-2.0 is compatible with GPL version 3; do not relabel MathJax as GPL.

## Research references (not code attribution)

- [Anthropic Claude Code issue #87275](https://github.com/anthropics/claude-code/issues/87275)
- [Anthropic Claude Code issue #87673](https://github.com/anthropics/claude-code/issues/87673)
- [nikolaylosev/ai-chat-exporter](https://github.com/nikolaylosev/ai-chat-exporter)
- [LumenVir/Claude_Chat_Exporter](https://github.com/LumenVir/Claude_Chat_Exporter)

These were consulted as public technical references. Listing a reference does not mean its source was copied.
