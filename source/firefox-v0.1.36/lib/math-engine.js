/*
 * KaTeX MathML -> Office Math (OMML) adapter for ChatGPT Conversation Exporter.
 *
 * The source of truth is KaTeX's MathML presentation tree. The original TeX is
 * kept in the annotation for diagnostics/source fidelity, but is not reparsed
 * for DOCX when MathML is present. This avoids duplicate KaTeX branches and
 * avoids losing structures that KaTeX has already resolved (aligned tables,
 * delimiters, accents, limits and boxed expressions).
 */
(() => {
  "use strict";

  const MATH_NS = "http://www.w3.org/1998/Math/MathML";
  const INVISIBLE_FUNCTION_APPLICATION = "\u2061";

  function nameOf(node) {
    return String(node?.localName || node?.tagName || node?.name || "")
      .replace(/^.*:/, "").toLowerCase();
  }

  function elementChildren(node) {
    if (!node) return [];
    const source = node.children || node.childNodes || [];
    return Array.from(source).filter((child) => {
      if (child.nodeType != null) return child.nodeType === 1;
      return Boolean(child && (child.localName || child.tagName || child.name));
    });
  }

  function attribute(node, name) {
    if (!node) return "";
    if (typeof node.getAttribute === "function") return node.getAttribute(name) || "";
    return node.attrs?.[name] ?? node.attributes?.[name] ?? "";
  }

  function nodeText(node) {
    if (!node) return "";
    if (typeof node.textContent === "string") return node.textContent;
    const own = String(node.text || "");
    return own + elementChildren(node).map((child) => nodeText(child) + String(child.tail || "")).join("");
  }

  function xml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
    })[ch]);
  }

  function row(children) {
    const filtered = (children || []).filter(Boolean);
    if (!filtered.length) return { type: "empty" };
    return filtered.length === 1 ? filtered[0] : { type: "row", children: filtered };
  }

  function matchingFencePair(first, last) {
    const pairs = {
      "(": ")", "[": "]", "{": "}", "|": "|", "∥": "∥",
      "‖": "‖", "⟨": "⟩", "⌈": "⌉", "⌊": "⌋"
    };
    return pairs[first] === last;
  }

  function bindNaryOperands(children) {
    const nodes = (children || []).filter(Boolean);
    const output = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const current = nodes[i];
      if (current.type === "nary") {
        // In Presentation MathML an integral/sum and its operand are sibling
        // nodes. OMML's m:nary requires that operand inside m:e. Bind the
        // remaining expression to the current operator; a following n-ary is
        // recursively nested, so double integrals become nested operators.
        const rest = nodes.slice(i + 1);
        output.push({ ...current, body: rest.length ? bindNaryOperands(rest) : { type: "empty" } });
        break;
      }
      output.push(current);
    }
    return row(output);
  }

  function parseRow(node) {
    const sourceChildren = elementChildren(node);
    const children = [];
    for (let index = 0; index < sourceChildren.length; index += 1) {
      const child = sourceChildren[index];

      // U+2061 is MathML's invisible function-application operator. It must
      // not disappear when a function is followed by an unparenthesized
      // argument (for example, cos s), or Word merges the two runs as "coss".
      // Parenthesized calls (cos(s)) and punctuation (sin, cos) need no gap.
      if (nameOf(child) === "mo" && nodeText(child) === INVISIBLE_FUNCTION_APPLICATION) {
        const next = sourceChildren[index + 1];
        const nextName = nameOf(next);
        if (["mi", "mn", "mrow", "mfrac", "msub", "msup", "msubsup", "msqrt", "mroot"].includes(nextName)) {
          children.push({ type: "run", text: " ", normal: true });
        }
        continue;
      }

      const parsed = parseNode(child);
      if (parsed) children.push(parsed);
    }

    // KaTeX marks scalable delimiters with fence="true". Ordinary paired
    // parentheses are also grouped when they are the first and last tokens.
    if (children.length >= 3 && children[0].type === "run" && children.at(-1).type === "run") {
      const begin = children[0].text;
      const end = children.at(-1).text;
      const firstFence = children[0].fence;
      const lastFence = children.at(-1).fence;
      if ((firstFence || lastFence) && matchingFencePair(begin, end)) {
        return { type: "delimiter", begin, end, body: bindNaryOperands(children.slice(1, -1)) };
      }
    }
    return bindNaryOperands(children);
  }

  const NARY = new Set(["∫", "∬", "∭", "∮", "∯", "∰", "∑", "∏", "⋃", "⋂", "⨆", "⨀"]);

  function parseScript(node, kind) {
    const children = elementChildren(node);
    const base = parseNode(children[0]);
    const sub = kind === "msub" || kind === "msubsup" ? parseNode(children[1]) : null;
    const sup = kind === "msup" ? parseNode(children[1]) : kind === "msubsup" ? parseNode(children[2]) : null;
    if (base?.type === "run" && NARY.has(base.text)) {
      return { type: "nary", char: base.text, sub, sup, body: { type: "empty" } };
    }
    if (kind === "msup") return { type: "sup", base, sup };
    if (kind === "msub") return { type: "sub", base, sub };
    return { type: "subsup", base, sub, sup };
  }

  function parseNode(node) {
    if (!node) return null;
    const name = nameOf(node);
    const children = elementChildren(node);

    switch (name) {
      case "math":
        // MathJax's Presentation MathML root may contain several direct
        // siblings (for example S = integral...). Treat the root as a row,
        // not as a single-child wrapper, or everything after the first token
        // would be silently lost in DOCX.
        return parseRow(node);
      case "semantics": {
        const presentation = children.find((child) => nameOf(child) !== "annotation" && nameOf(child) !== "annotation-xml");
        return parseNode(presentation);
      }
      case "annotation":
      case "annotation-xml":
      case "none":
        return null;
      case "mrow":
        return parseRow(node);
      case "mi":
      case "mn":
      case "mo":
      case "mtext": {
        const value = nodeText(node);
        if (name === "mo" && value === INVISIBLE_FUNCTION_APPLICATION) return null;
        if (!value) return null;
        return {
          type: "run",
          text: value,
          normal: name === "mtext" || (name === "mo" && value === "=") || attribute(node, "mathvariant") === "normal",
          fence: attribute(node, "fence") === "true"
        };
      }
      case "mspace": {
        const width = attribute(node, "width");
        // Use a regular preserved space for cross-editor compatibility.
        // U+2009 thin space renders as a missing-glyph square in LibreOffice
        // Math for some system fonts, even though Word displays it.
        return width && width !== "0em" && width !== "0ex" ? { type: "run", text: " ", normal: true } : null;
      }
      case "mfrac":
        return { type: "frac", numerator: parseNode(children[0]), denominator: parseNode(children[1]) };
      case "msqrt":
        return { type: "radical", degree: null, body: row(children.map(parseNode)) };
      case "mroot":
        return { type: "radical", degree: parseNode(children[1]), body: parseNode(children[0]) };
      case "msup":
      case "msub":
      case "msubsup":
        return parseScript(node, name);
      case "mover": {
        const base = parseNode(children[0]);
        const over = parseNode(children[1]);
        if (attribute(node, "accent") === "true") {
          const mark = over?.text || "ˆ";
          return { type: "accent", mark, body: base };
        }
        return { type: "limit-upper", base, limit: over };
      }
      case "munder": {
        const base = parseNode(children[0]);
        const under = parseNode(children[1]);
        if (base?.type === "run" && NARY.has(base.text)) return { type: "nary", char: base.text, sub: under, sup: null, body: { type: "empty" } };
        return { type: "limit-lower", base, limit: under };
      }
      case "munderover": {
        const base = parseNode(children[0]);
        const under = parseNode(children[1]);
        const over = parseNode(children[2]);
        if (base?.type === "run" && NARY.has(base.text)) return { type: "nary", char: base.text, sub: under, sup: over, body: { type: "empty" } };
        return { type: "subsup", base, sub: under, sup: over };
      }
      case "mtable": {
        const rows = children.filter((child) => nameOf(child) === "mtr" || nameOf(child) === "mlabeledtr").map((tr) =>
          elementChildren(tr).filter((child) => nameOf(child) === "mtd").map((td) => row(elementChildren(td).map(parseNode)))
        );
        const align = attribute(node, "columnalign").trim().split(/\s+/).filter(Boolean);
        const isAligned = rows.length > 1 && rows.every((r) => r.length === 2) && align[0] === "right" && align[1] === "left";
        // MathJax represents TeX aligned/alignat blocks as a two-column
        // Presentation MathML table. Serialize these as one native OMML
        // equation array (m:eqArr), not as a WordprocessingML table. The
        // phantom left cell on continuation rows reserves the label width
        // without producing visible empty-cell placeholders in LibreOffice.
        return isAligned ? { type: "eqArr", rows } : { type: "matrix", rows, align, aligned: false };
      }
      case "menclose": {
        const notation = attribute(node, "notation").toLowerCase();
        const body = row(children.map(parseNode));
        return notation.includes("box") ? { type: "box", body } : body;
      }
      case "mstyle":
      case "mphantom":
      case "mpadded":
      case "merror":
      case "mtd":
        // MathJax places invisible function-application operators directly
        // inside mtd cells; use parseRow so cos s does not become "coss".
        return parseRow(node);
      case "mtr":
        return row(children.map(parseNode));
      default:
        return row(children.map(parseNode));
    }
  }

  function runXml(text, normal = false) {
    if (text == null || text === "") return "";
    const props = normal ? "<m:rPr><m:nor/></m:rPr>" : "";
    return `<m:r>${props}<m:t xml:space="preserve">${xml(text)}</m:t></m:r>`;
  }

  function omml(node) {
    if (!node || node.type === "empty") return "";
    switch (node.type) {
      case "row":
        return node.children.map(omml).join("");
      case "run":
        return runXml(node.text, node.normal);
      case "frac":
        return `<m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num>${omml(node.numerator)}</m:num><m:den>${omml(node.denominator)}</m:den></m:f>`;
      case "radical":
        return `<m:rad><m:radPr><m:degHide m:val="${node.degree ? "0" : "1"}"/></m:radPr><m:deg>${omml(node.degree)}</m:deg><m:e>${omml(node.body)}</m:e></m:rad>`;
      case "sup":
        return `<m:sSup><m:e>${omml(node.base)}</m:e><m:sup>${omml(node.sup)}</m:sup></m:sSup>`;
      case "sub":
        return `<m:sSub><m:e>${omml(node.base)}</m:e><m:sub>${omml(node.sub)}</m:sub></m:sSub>`;
      case "subsup":
        return `<m:sSubSup><m:e>${omml(node.base)}</m:e><m:sub>${omml(node.sub)}</m:sub><m:sup>${omml(node.sup)}</m:sup></m:sSubSup>`;
      case "accent":
        return `<m:acc><m:accPr><m:chr m:val="${xml(node.mark)}"/></m:accPr><m:e>${omml(node.body)}</m:e></m:acc>`;
      case "delimiter":
        return `<m:d><m:dPr><m:begChr m:val="${xml(node.begin)}"/><m:endChr m:val="${xml(node.end)}"/><m:grow m:val="1"/></m:dPr><m:e>${omml(node.body)}</m:e></m:d>`;
      case "nary":
        return `<m:nary><m:naryPr><m:chr m:val="${xml(node.char)}"/><m:limLoc m:val="undOvr"/><m:grow m:val="1"/><m:subHide m:val="${node.sub ? "0" : "1"}"/><m:supHide m:val="${node.sup ? "0" : "1"}"/></m:naryPr><m:sub>${omml(node.sub)}</m:sub><m:sup>${omml(node.sup)}</m:sup><m:e>${omml(node.body)}</m:e></m:nary>`;
      case "limit-upper":
        return `<m:limUpp><m:e>${omml(node.base)}</m:e><m:lim>${omml(node.limit)}</m:lim></m:limUpp>`;
      case "limit-lower":
        return `<m:limLow><m:e>${omml(node.base)}</m:e><m:lim>${omml(node.limit)}</m:lim></m:limLow>`;
      case "eqArr": {
        const firstLeft = node.rows.map((cells) => cells[0]).find((cell) => omml(cell));
        const phantomLeft = firstLeft
          ? `<m:phant><m:phantPr><m:show m:val="0"/><m:zeroAsc m:val="0"/><m:zeroDesc m:val="0"/><m:zeroWid m:val="0"/></m:phantPr><m:e>${omml(firstLeft)}</m:e></m:phant>`
          : "";
        const rows = node.rows.map((cells) => {
          const left = omml(cells[0]) || phantomLeft;
          const right = omml(cells[1]);
          // m:aln is the OMML alignment point corresponding to TeX's '&'.
          // For rows with an empty left cell, a phantom of the first cell
          // reserves its width and prevents a visible empty-slot marker.
          return `<m:e>${left}<m:aln/>${right}</m:e>`;
        }).join("");
        return `<m:eqArr><m:eqArrPr><m:baseJc m:val="center"/><m:maxDist m:val="1"/><m:objDist m:val="1"/></m:eqArrPr>${rows}</m:eqArr>`;
      }
      case "matrix": {
        const columns = Math.max(1, ...node.rows.map((r) => r.length));
        const alignment = Array.from({ length: columns }, (_, i) => {
          const value = String(node.align[i] || "center").toLowerCase();
          return value === "right" ? "right" : value === "left" ? "left" : "center";
        });
        const mcs = alignment.map((jc) => `<m:mc><m:mcPr><m:count m:val="${node.rows.length}"/><m:mcJc m:val="${jc}"/></m:mcPr></m:mc>`).join("");
        const firstColumnSeed = node.aligned
          ? node.rows.map((r) => r[0]).find((cell) => omml(cell))
          : null;
        const phantomSeed = firstColumnSeed
          ? `<m:phant><m:phantPr><m:show m:val="0"/><m:zeroAsc m:val="0"/><m:zeroDesc m:val="0"/><m:zeroWid m:val="0"/></m:phantPr><m:e>${omml(firstColumnSeed)}</m:e></m:phant>`
          : "";
        const rows = node.rows.map((r) => {
          const cells = Array.from({ length: columns }, (_, i) => {
            const content = omml(r[i]);
            // For aligned equations, an empty first column reserves the width
            // of the first-row label invisibly. This keeps '=' aligned without
            // an empty-cell marker in LibreOffice.
            const fallback = node.aligned && i === 0 ? phantomSeed : runXml(" ", true);
            return `<m:e>${content || fallback}</m:e>`;
          }).join("");
          return `<m:mr>${cells}</m:mr>`;
        }).join("");
        return `<m:m><m:mPr><m:baseJc m:val="center"/><m:plcHide m:val="1"/><m:mcs>${mcs}</m:mcs></m:mPr>${rows}</m:m>`;
      }
      case "box":
        return `<m:borderBox><m:borderBoxPr><m:hideTop m:val="0"/><m:hideBot m:val="0"/><m:hideLeft m:val="0"/><m:hideRight m:val="0"/><m:strikeH m:val="0"/><m:strikeV m:val="0"/><m:strikeBLTR m:val="0"/><m:strikeTLBR m:val="0"/></m:borderBoxPr><m:e>${omml(node.body)}</m:e></m:borderBox>`;
      default:
        return "";
    }
  }

  function fromMathML(mathElement, display = false) {
    if (!mathElement || nameOf(mathElement) !== "math") return null;
    const ast = parseNode(mathElement);
    const body = omml(ast);
    if (!body) return null;
    return display
      ? `<m:oMathPara><m:oMath>${body}</m:oMath></m:oMathPara>`
      : `<m:oMath>${body}</m:oMath>`;
  }

  function findAlignedTable(mathElement) {
    const visit = (node) => {
      if (!node) return null;
      if (nameOf(node) === "mtable") {
        const alignment = attribute(node, "columnalign").trim().split(/\s+/);
        const rows = elementChildren(node).filter((child) => nameOf(child) === "mtr" || nameOf(child) === "mlabeledtr");
        const valid = alignment[0] === "right" && alignment[1] === "left" && rows.length > 1 && rows.every((tr) =>
          elementChildren(tr).filter((child) => nameOf(child) === "mtd").length === 2
        );
        if (valid) return node;
      }
      for (const child of elementChildren(node)) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(mathElement);
  }

  function getAlignedRows(mathElement) {
    if (!mathElement || nameOf(mathElement) !== "math") return null;
    const table = findAlignedTable(mathElement);
    if (!table) return null;
    const rows = elementChildren(table).filter((child) => nameOf(child) === "mtr" || nameOf(child) === "mlabeledtr");
    const converted = rows.map((tr) => {
      const cells = elementChildren(tr).filter((child) => nameOf(child) === "mtd");
      const leftAst = parseRow(cells[0]);
      const rightAst = parseRow(cells[1]);
      const rightChildren = rightAst?.type === "row" ? rightAst.children : [rightAst];
      const boxIndex = rightChildren.findIndex((item) => item?.type === "box");
      if (boxIndex >= 0) {
        const before = row(rightChildren.slice(0, boxIndex));
        const after = row(rightChildren.slice(boxIndex + 1));
        const box = rightChildren[boxIndex];
        return [omml(leftAst), omml(before) + omml(after), omml(box.body), true];
      }
      return [omml(leftAst), omml(rightAst), "", false];
    });
    return converted.some((rowCells) => !rowCells) ? null : converted;
  }

  function hasAlignedTable(mathElement) {
    return !!(mathElement && nameOf(mathElement) === "math" && findAlignedTable(mathElement));
  }

  function getTexAnnotation(mathElement) {
    if (!mathElement?.querySelector) return "";
    const annotation = mathElement.querySelector('semantics > annotation[encoding="application/x-tex"], semantics > annotation[encoding="application/tex"]');
    return String(annotation?.textContent || "").trim();
  }

  globalThis.ChatGPTMath = Object.freeze({
    fromMathML,
    getAlignedRows,
    hasAlignedTable,
    getTexAnnotation,
    parseMathML: parseNode
  });
})();
