CLAUDE CONVERSATION EXPORTER — CHROMIUM MV3 v0.1.36

Цел: автоматично откриване и хидратиране на Gallery 2 дори когато Claude е виртуализирал и временно е премахнал DOM реда на assistant съобщението.

НОВО В v0.1.36
- Ако `show_widget` редът не е монтиран в DOM, разширението открива основната видима област за превъртане и сканира разговора на ограничени стъпки, докато намери точния ред чрез уникални текстови anchors от API съобщението.
- След извличането възстановява първоначалната позиция както на conversation scroller-а, така и на прозореца. При неуспешно търсене също връща позицията и отказва да асоциира произволен ред.
- Добавя privacy-safe audit полета за сканирането: дали е имало опит, намерен scroll root, тип на root-а, брой стъпки, време и метод на откриване. Не записва текстове, message IDs, URLs или файлови имена.
- Запазва v0.1.35 fail-closed асоциацията на вече извлечените MCP assets с едно-единствено API `show_widget` съобщение.

ЗАПАЗЕНО
- Artifact card/API resolver, exact tool_use_id correlation и разделянето между Artifact URL, body URL и original file attachment.
- MV3 CSP fix: външен mathjax-config.js; без unsafe-inline.
- BG/EN локализация, Thinking настройка, attachment resolver, Math/OMML, HTML/PDF/DOCX renderer-и и DOCX pagination.
- Няма нови permissions и няма cross-origin достъп.

ТЕСТ
- Локалните regression тестове и JavaScript syntax проверките трябва да са PASS.
- Реален автоматичен HTML/PDF/DOCX тест във Vivaldi или Brave е необходим; не приемай локалния тест като потребителски PASS.
- При проблем изпрати само полетата от TEST-CHECKLIST-BG-v0.1.36.txt. Не изпращай целия audit JSON.
