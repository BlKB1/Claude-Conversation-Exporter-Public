"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const JSZip = require("../lib/jszip.min.js");

function element(localName, attrs = {}, children = [], text = "") {
  const node = {
    nodeType: 1, localName, tagName: localName, attrs, children,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : ""; }
  };
  Object.defineProperty(node, "textContent", { get() { return text + children.map(child => child.textContent || "").join(""); } });
  return node;
}
const mi = value => element("mi", {}, [], value);
const mn = value => element("mn", {}, [], value);
const mo = value => element("mo", {}, [], value);
const row = (...children) => element("mrow", {}, children);
const td = (...children) => element("mtd", {}, children);
const tr = (...cells) => element("mtr", {}, cells);
const sup = (base, exponent) => element("msup", {}, [base, exponent]);
const sub = (base, index) => element("msub", {}, [base, index]);
const subsup = (base, index, exponent) => element("msubsup", {}, [base, index, exponent]);
const alignedTable = element("mtable", { columnalign: "right left" }, [
  tr(td(mi("S")), td(row(mo("="), subsup(mo("∫"), mn("0"), mn("2π")), subsup(mo("∫"), mn("0"), mn("2π")), row(mo("("), mn("3"), mo("+"), mi("cos"), mi("s"), mo(")")), mo("d"), mi("t"), mo("d"), mi("s")))),
  tr(td(), td(row(mo("="), mo("["), mn("2π"), row(mn("3"), mi("s"), mo("+"), mi("sin"), mi("s")), mo("]"), sub(mn("0"), mn("2π"))))),
  tr(td(), td(row(mo("="), mn("2π"), mo("("), mn("6π"), mo("+"), mn("0"), mo("−"), mn("0"), mo(")")))),
  tr(td(), td(row(mo("="), element("menclose", { notation: "box" }, [row(mn("12"), sup(mi("π"), mn("2")))]))))
]);
const semantics = element("semantics", {}, [
  row(alignedTable),
  element("annotation", { encoding: "application/x-tex" }, [], String.raw`\begin{aligned}S&=...\\&=...\\&=...\\&=\boxed{12\pi^2}\end{aligned}`)
]);
const mathTree = element("math", {}, [semantics]);

const mmlString = "<math xmlns=\"http://www.w3.org/1998/Math/MathML\"><semantics><mrow><mtable/></mrow></semantics></math>";
const mmlNode = { outerHTML: mmlString };
const dummySvgContainer = {
  cloneNode() { return { outerHTML: "<mjx-container><svg xmlns=\"http://www.w3.org/2000/svg\"></svg></mjx-container>", querySelectorAll() { return []; } }; }
};
class FakeElement {
  constructor(tag) { this.tagName = tag; this.style = {}; this.children = []; this.textContent = ""; }
  setAttribute() {}
  appendChild(child) { this.children.push(child); }
  querySelector(selector) { if (selector === "mjx-container") return dummySvgContainer; if (selector === "mjx-assistive-mml math") return mmlNode; return null; }
  querySelectorAll() { return []; }
  remove() {}
}
const fakeDocument = { body: { appendChild() {} }, createElement: tag => new FakeElement(tag) };
class FakeDOMParser {
  parseFromString() { return { documentElement: mathTree, getElementsByTagName() { return []; } }; }
}
const sandbox = {
  console, JSZip, Blob, URL, TextEncoder, Uint8Array, Array, Object, String, Set, Math, RegExp,
  setTimeout, clearTimeout, atob, btoa, document: fakeDocument, DOMParser: FakeDOMParser,
  MathJax: { typeset() {}, typesetClear() {}, startup: { promise: Promise.resolve() } }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "lib", "math-engine.js"), "utf8"), sandbox, { filename: "math-engine.js" });
sandbox.window.ChatGPTMath = sandbox.ChatGPTMath;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "exporters.js"), "utf8"), sandbox, { filename: "exporters.js" });

(async () => {
  const tex = String.raw`\begin{aligned} S&=\int_0^{2\pi}\int_0^{2\pi}(3+\cos s)\,dt\,ds\\ &=\left[2\pi(3s+\sin s)\right]_0^{2\pi}\\ &=2\pi(6\pi+0-0)\\ &=\boxed{12\pi^2}\end{aligned}`;
  const transcript = {
    title: "Aligned equation test", model: "Claude", exportScope: "one", selectedMessageNumber: 1,
    originalMessageCount: 1, selectedMessageRole: "assistant", exportFileName: "aligned-test",
    messages: [{ role: "assistant", blocks: [{ kind: "text", text: `| Етап | Формула |\n| --- | --- |\n| 3. Многострочно пресмятане | $$${tex}$$ |`, format: "markdown" }] }]
  };
  const blob = await sandbox.ClaudeExportRenderers.renderDocx(transcript, { includeImages: true, includeThinking: false, includeTools: false, includeAttachments: false });
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const xml = await zip.file("word/document.xml").async("string");
  const tables = (xml.match(/<w:tbl>/g) || []).length;
  const eqArrays = (xml.match(/<m:eqArr>/g) || []).length;
  const alignMarks = (xml.match(/<m:aln\/>/g) || []).length;
  const mathObjects = (xml.match(/<m:oMath>/g) || []).length;
  const mathNodes = xml.match(/<m:oMath>[\s\S]*?<\/m:oMath>/g) || [];
  assert.equal(eqArrays, 0, "The DOCX must not use LibreOffice-incompatible m:eqArr for this aligned case");
  assert.equal(alignMarks, 0, "No separate OMML alignment-cell markers should be emitted");
  assert.equal(mathObjects, 4, "Three editable equation rows plus one final equals-and-boxed-value math object must be present");
  assert.equal(tables, 2, "The only nested structure may be a one-cell visual border frame around the final result");
  assert.match(mathNodes[0], /<m:t xml:space="preserve">S<\/m:t>[\s\S]*?<m:t xml:space="preserve">=<\/m:t>/, "S and the first equals sign must be in the same OMML object");
  assert.match(mathNodes[1], /<m:t xml:space="preserve">\u2004\u2009<\/m:t>[\s\S]*?<m:t xml:space="preserve">=<\/m:t>/, "Continuation rows must use the calibrated same-cell indent");
  assert.match(mathNodes[3], /<m:t xml:space="preserve">=<\/m:t>[\s\S]*?<m:t xml:space="preserve">12<\/m:t>[\s\S]*?<m:sSup>/, "The final equals sign and editable 12π² must be in one OMML object");
  const nestedTables = (xml.match(/<w:tbl>/g) || []).length - 1;
  assert.equal(nestedTables, 1, "Exactly one single-cell frame must surround the final result");
  const cellCount = (xml.match(/<w:tc>/g) || []).length;
  assert.equal(cellCount, 5, "Outer table has four cells and the one-cell final frame adds exactly one cell");
  assert.equal(blob.claudeMathStats.alignedMathParagraphs, 1);
  assert.equal(blob.claudeMathStats.alignedMathArrays, 0);
  assert.equal(blob.claudeMathStats.alignedTables, 0);
  assert.equal(blob.claudeMathStats.failed, 0);
  const out = process.argv[2];
  if (out) fs.writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
  console.log(JSON.stringify({ test: "actual renderDocx aligned markdown table flow — final boxed result in same OMML object", status: "PASS", tables, eqArrays, alignmentMarks: alignMarks, ommlObjects: mathObjects, mathStats: blob.claudeMathStats, outputDocx: out || null }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
