# Claude Conversation Exporter

<!-- PUBLIC-RELEASE-LINK -->

## Source and downloads

This repository contains the curated, browsable source. Versioned packages and release notes are available on the [GitHub Releases page](https://github.com/BlKB1/Claude-Conversation-Exporter-Public/releases).

Независимо браузърно разширение с AI-assisted разработка за експортиране на разговори от Claude и поддържано Artifact съдържание в HTML, PDF и DOCX.

> Неофициален community проект. Не е свързан с Anthropic и не е одобрен или спонсориран от Anthropic.

## Версии

| Браузър | Версия | Канал |
|---|---:|---|
| Firefox | 0.1.36 | Mozilla Add-ons (AMO) |
| Chromium-базирани браузъри | 0.1.36 | Chrome Web Store (CWS) |

Пакетите са отделни за двете платформи.

## Възможности

- Експорт в HTML, PDF и редактиируем DOCX.
- Интерфейс на български и английски.
- Поддръжка на разговори, прикачени файлове и поддържано Artifact съдържание.
- Chromium Gallery 2: откриване на виртуализирани редове, изчакване на widget hydration, извличане на изображения от поддържан вложен sandbox контекст и точно свързване с API съобщението.
- Локална обработка и поверителна диагностика.

## Разработка с AI (vibe coding)

ChatGPT е извършил значителна част от имплементацията, debug работата, тестовите и документационните чернови. Човешкият поддържащ е определял целите, преглеждал е промените, докладвал е проблеми, провеждал е реалните браузърни тестове и е приемал версиите. Не твърдим, че целият код е писан ръчно от човек.

## Благодарности и произход на кода

Благодарим на [webidoo/claude-artifact-downloader](https://github.com/webidoo/claude-artifact-downloader) за публикувания MIT-лицензиран подход за работа от same-origin Artifact frame. Конкретният commit и адаптацията са описани в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Там са описани и JSZip, Pako и MathJax с отделните им лицензи. Другите посочени проекти са технически препратки, а не твърдение за копиран код.

## Поверителност

Извличането и генерирането на документи се извършват локално в браузъра. Не качвайте лични разговори, cookies, токени, подписани URL адреси или поверителни diagnostics в Issues.

## Лиценз

Curated source tree-ът в this public repository е под **GPL-3.0-or-later**. Историческият v0.1.36 архив остава непроменен и съдържа стара непотвърдена линия `Copyright (c) 2026 OpenAI`; тя не е доказателство, че OpenAI притежава проекта. Отделните лицензи на Webidoo, JSZip, Pako и MathJax се запазват. Вижте [LICENSE](LICENSE), [LICENSE-STATUS.md](LICENSE-STATUS.md) и [LICENSE-HISTORY.md](LICENSE-HISTORY.md).
