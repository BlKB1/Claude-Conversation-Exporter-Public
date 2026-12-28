# Third-party notices

## Artifact Downloader for Claude — same-origin Artifact-frame capture approach

Repository: https://github.com/webidoo/claude-artifact-downloader
Commit inspected: ff43b5a827c8943d5e1b4f77ae3f04550b98b379
License: MIT

This exporter adapts the documented approach of capturing a Claude Artifact from a content script running inside the Artifact's own `*.frame.claudeusercontent.com` frame. In particular, the Artifact document is re-requested from its current frame URL with credentials included, with a DOM-serialization fallback. The current exporter has its own message relay, validation, transcript integration and renderers.

The repository's MIT license is reproduced below.

MIT License

Copyright (c) 2026 Webidoo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
