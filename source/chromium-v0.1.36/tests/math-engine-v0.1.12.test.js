"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

function element(localName, attrs = {}, children = [], text = "") {
  const node = {
    nodeType: 1,
    localName,
    tagName: localName,
    attrs,
    children,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : ""; }
  };
  Object.defineProperty(node, "textContent", {
    get() { return text + children.map(child => child.textContent || "").join(""); }
  });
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

// Fixture follows the MathJax Presentation MathML shape for the actual test:
// S&=double integral; continuation rows begin with an empty left cell; final
// row wraps 12π² in menclose notation="box".
const table = element("mtable", { columnalign: "right left" }, [
  tr(
    td(mi("S")),
    td(row(
      mo("="),
      subsup(mo("∫"), mn("0"), mn("2π")),
      subsup(mo("∫"), mn("0"), mn("2π")),
      row(mo("("), mn("3"), mo("+"), mi("cos"), mi("s"), mo(")")),
      mo("d"), mi("t"), mo("d"), mi("s")
    ))
  ),
  tr(td(), td(row(mo("="), mo("["), mn("2π"), row(mn("3"), mi("s"), mo("+"), mi("sin"), mi("s")), mo("]"), sub(mn("0"), mn("2π"))))),
  tr(td(), td(row(mo("="), mn("2π"), mo("("), mn("6π"), mo("+"), mn("0"), mo("−"), mn("0"), mo(")")))),
  tr(td(), td(row(mo("="), element("menclose", { notation: "box" }, [row(mn("12"), sup(mi("π"), mn("2")))]))))
]);
const math = element("math", {}, [element("semantics", {}, [row(table), element("annotation", { encoding: "application/x-tex" }, [], String.raw`\begin{aligned} S&=...\end{aligned}`)])]);

const sandbox = { console, TextEncoder, Uint8Array, Object, String, Array, Set, Math, RegExp };
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "lib", "math-engine.js"), "utf8"), sandbox, { filename: "math-engine.js" });
const omml = sandbox.ChatGPTMath.fromMathML(math, false);
assert.ok(omml, "MathML must convert to OMML");
assert.match(omml, /^<m:oMath>/, "The equation must be one OMML math object");
assert.match(omml, /<m:eqArr>/, "Aligned equations must use native OMML equation array");
assert.equal((omml.match(/<m:aln\/>/g) || []).length, 4, "Each aligned row must have one alignment point");
assert.match(omml, /<m:phant>/, "Continuation rows must use phantom label-width reservations");
assert.match(omml, /<m:borderBox>/, "The boxed final result must remain boxed");
assert.match(omml, /<m:t xml:space="preserve">S<\/m:t>/, "Initial S label must be retained");
assert.match(omml, /<m:t xml:space="preserve">=<\/m:t>/, "Equals signs must be retained");
assert.doesNotMatch(omml, /<m:m>/, "Aligned output must not fall back to a matrix");
assert.doesNotMatch(omml, /<w:tbl>/, "Aligned output must not create a WordprocessingML table");
assert.equal(sandbox.ChatGPTMath.hasAlignedTable(math), true, "Aligned table detector must find wrapped MathJax mtable");
const alignedRows = sandbox.ChatGPTMath.getAlignedRows(math);
assert.ok(Array.isArray(alignedRows) && alignedRows.length === 4, "Aligned row extractor must return all four rows");
assert.equal(alignedRows[3][3], true, "The final aligned row must expose the boxed result separately for inline final-row rendering");
assert.match(alignedRows[3][2], /<m:t xml:space="preserve">12<\/m:t>[\s\S]*?<m:sSup>/, "The final result extractor must preserve the editable OMML value inside the separate visual frame");
if (process.argv[2]) fs.writeFileSync(process.argv[2], omml, "utf8");
console.log(JSON.stringify({
  test: "MathML parsing and OMML serializer",
  status: "PASS",
  mathObjects: (omml.match(/<m:oMath>/g) || []).length,
  equationArrays: (omml.match(/<m:eqArr>/g) || []).length,
  alignmentPoints: (omml.match(/<m:aln\/>/g) || []).length,
  phantomCells: (omml.match(/<m:phant>/g) || []).length,
  boxedResults: (omml.match(/<m:borderBox>/g) || []).length,
  hasS: /preserve">S<\/m:t/.test(omml),
  hasEquals: /preserve">=<\/m:t/.test(omml),
  extractedAlignedRows: alignedRows.length,
  boxedFinalRowDetected: alignedRows[3][3] === true,
  editableFinalValueRetained: /preserve">12<\/m:t/.test(alignedRows[3][2])
}, null, 2));
