"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "content.js"), "utf8") +
  "\nglobalThis.__artifactActionHooks = { canonicalClaudeArtifactOpenUrl, discoverClaudeArtifactDomLinks, requestArtifactLinkFallback, collectArtifactDomDiagnostics };\n";

const cardRoute = "https://claude.ai/artifact/ArtifactCardTarget123";
const bodyRoute = "https://claude.ai/artifact/SeparateBodyTarget456";
const panelRoute = "https://claude.ai/code/artifact/3f917407-cfb9-424a-80af-1b491b3f58be";
const panelRouteTwo = "https://claude.ai/artifact/SecondPanelArtifact789";

function selectorMatches(node, selector) {
  selector = selector.trim();
  if (!selector) return false;
  if (selector === "*") return true;
  if (selector === "a[href]") return node.tagName === "A" && node.hasAttribute("href");
  if (/^[a-z][a-z0-9-]*$/i.test(selector)) return node.tagName.toLowerCase() === selector.toLowerCase();
  const roleMatch = selector.match(/^\[role="([^"]+)"\]$/);
  if (roleMatch) return node.getAttribute("role") === roleMatch[1];
  const attrMatch = selector.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
  if (attrMatch) return node.hasAttribute(attrMatch[1]) && (attrMatch[2] === undefined || node.getAttribute(attrMatch[1]) === attrMatch[2]);
  return false;
}

function makeElement(tagName, attrs = {}, ownText = "", children = []) {
  const node = {
    tagName: tagName.toUpperCase(),
    parentElement: null,
    children,
    _attrs: { ...attrs },
    _ownText: ownText,
    get innerText() { return [this._ownText, ...this.children.map(child => child.innerText)].filter(Boolean).join(" "); },
    get textContent() { return this.innerText; },
    getAttribute(name) { return Object.hasOwn(this._attrs, name) ? this._attrs[name] : null; },
    hasAttribute(name) { return Object.hasOwn(this._attrs, name); },
    contains(other) { for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true; return false; },
    querySelectorAll(selector) {
      const selectors = selector.split(",");
      const found = [];
      const visit = parent => {
        for (const child of parent.children) {
          if (selectors.some(part => selectorMatches(child, part))) found.push(child);
          visit(child);
        }
      };
      visit(this);
      return found;
    }
  };
  for (const child of children) child.parentElement = node;
  return node;
}

function makeDocument(roots) {
  const document = {
    querySelectorAll(selector) {
      const selectors = selector.split(",");
      const found = [];
      const visit = parent => {
        for (const child of parent.children || []) {
          if (selectors.some(part => selectorMatches(child, part))) found.push(child);
          visit(child);
        }
      };
      for (const root of roots) {
        if (selectors.some(part => selectorMatches(root, part))) found.push(root);
        visit(root);
      }
      return found;
    },
    getElementById(id) {
      return this.querySelectorAll("[id]").find(node => node.getAttribute("id") === id) || null;
    }
  };
  return document;
}

function sidebarCardWith(control, extraText = "Тестов HTML файл за Conversation Exporter Artifact · Only you") {
  const card = makeElement("div", { "data-testid": "artifact-card" }, extraText, [control]);
  const nav = makeElement("nav", {}, "", [card]);
  const sideWrap = makeElement("div", { class: "sidebar" }, "", [nav]);
  const aside = makeElement("aside", { "aria-label": "sidebar" }, "", [sideWrap]);
  return { card, aside };
}

function bodyAnchor() {
  const a = makeElement("a", { href: bodyRoute }, bodyRoute);
  const span = makeElement("span", {}, "", [a]);
  const p = makeElement("p", {}, "Artifact URL", [span]);
  const row = makeElement("div", { "data-testid": "assistant-message" }, "Assistant message", [p]);
  return row;
}

function loadHooks(roots, href = "https://claude.ai/chat/abcdef12") {
  const document = makeDocument(roots);
  const windowRef = {};
  windowRef.top = windowRef;
  const sandbox = {
    window: windowRef,
    document,
    location: { href, origin: "https://claude.ai", hostname: "claude.ai", pathname: "/chat/abcdef12" },
    URL, Date, Map, Set, Array, Object, String, Number, Math, RegExp, Promise,
    browser: { runtime: { onMessage: { addListener() {} } } }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "content.js" });
  return sandbox.__artifactActionHooks;
}

// A button exposes the canonical Artifact target directly through data-artifact-url.
{
  const button = makeElement("button", { "aria-label": "Open Artifact", "data-artifact-url": "/artifact/ArtifactCardTarget123" }, "Open");
  const { aside } = sidebarCardWith(button);
  const hooks = loadHooks([aside, bodyAnchor()]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.method, "dom-sidebar-artifact-action-link-only");
  assert.equal(result.artifactBlock.openUrl, cardRoute);
  assert.equal(result.artifactBlock.cardLinkSource, "sidebar-card-action");
  assert.equal(result.artifactBlock.cardActionKind, "open");
  assert.equal(result.artifactBlock.title, "Тестов HTML файл за Conversation Exporter");
  assert.equal(result.linkDiscovery.source, "sidebar-card-action");
  assert.equal(result.linkDiscovery.sameTargetAsMessageBody, false);
  assert.equal(JSON.stringify(result.linkDiscovery).includes("ArtifactCardTarget123"), false);
}

// A View HTML button resolves only through the panel explicitly named by aria-controls.
{
  const button = makeElement("button", { "aria-label": "View HTML", "aria-controls": "artifact-preview-panel" }, "View HTML");
  const { aside } = sidebarCardWith(button);
  const panelLink = makeElement("a", { href: panelRoute }, "Open published Artifact");
  const panel = makeElement("div", { id: "artifact-preview-panel", role: "dialog" }, "Artifact preview", [panelLink]);
  const hooks = loadHooks([aside, panel, bodyAnchor()]);
  const discovered = hooks.discoverClaudeArtifactDomLinks();
  assert.equal(discovered.sidebarRoutes.length, 0, "panel-discovered action targets remain separate from direct card anchors");
  assert.equal(discovered.actionRoutes.length, 1);
  assert.equal(discovered.actionRoutes[0].source, "sidebar-card-panel");
  assert.equal(discovered.actionControlCount, 1);
  assert.equal(discovered.actionPanelCount, 1);
  assert.equal(discovered.actionRouteCount, 1);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.method, "dom-sidebar-artifact-panel-link-only");
  assert.equal(result.artifactBlock.openUrl, panelRoute);
  assert.equal(result.artifactBlock.routeFamily, "code-artifact-uuid");
  const domAudit = hooks.collectArtifactDomDiagnostics();
  const auditText = JSON.stringify(domAudit);
  assert.equal(auditText.includes("artifact-preview-panel"), false, "DOM audit must not store aria-controls IDs");
  assert.equal(auditText.includes("3f917407-cfb9-424a-80af-1b491b3f58be"), false, "DOM audit must not store Artifact UUIDs");
  assert.equal(domAudit.cardActionDiagnostics.controlsWithAssociatedPanel, 1);
  assert.equal(domAudit.cardActionDiagnostics.routesRecovered, 1);
}

// The reverse ARIA association is also supported: the panel is labelled by its opener.
{
  const button = makeElement("button", { id: "artifact-open-control", "aria-label": "View HTML", "aria-haspopup": "dialog" }, "View HTML");
  const { aside } = sidebarCardWith(button);
  const panelLink = makeElement("a", { href: panelRoute }, "Open published Artifact");
  const panel = makeElement("div", { id: "artifact-labelled-panel", role: "dialog", "aria-labelledby": "artifact-open-control" }, "Artifact preview", [panelLink]);
  const hooks = loadHooks([aside, panel]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, panelRoute);
  assert.equal(result.artifactBlock.cardLinkSource, "sidebar-card-panel");
  assert.equal(result.artifactBlock.actionLinks.length, 0);
  assert.equal(result.linkDiscovery.actionPanelCount, 1);
}

// Static inline route literals may be inspected as strings, but the handler is never executed.
{
  let clicked = false;
  const button = makeElement("button", {
    "aria-label": "View Artifact",
    onclick: "window.location='/artifact/InlineActionRoute789'; clicked=true;"
  }, "View Artifact");
  button.click = () => { clicked = true; };
  const { aside } = sidebarCardWith(button);
  const hooks = loadHooks([aside]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, "https://claude.ai/artifact/InlineActionRoute789");
  assert.equal(result.artifactBlock.cardLinkSource, "sidebar-card-action");
  assert.equal(clicked, false, "export discovery must not invoke/click page controls");
}

// An unresolved action is recorded; a body URL cannot be used to fill the missing card target.
{
  const button = makeElement("button", { "aria-label": "View HTML", "aria-controls": "not-present-yet" }, "View HTML");
  const { aside } = sidebarCardWith(button);
  const hooks = loadHooks([aside, bodyAnchor()]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, false);
  assert.equal(result.reason, "card-action-target-not-exposed");
  assert.equal(result.linkDiscovery.status, "missing");
  assert.equal(result.linkDiscovery.unresolvedActionCount, 1);
  assert.equal(result.linkDiscovery.bodyRouteCount, 1);
  assert.equal(result.artifactBlock, undefined);
}

// Multiple routes inside one associated panel are ambiguous and fail closed.
{
  const button = makeElement("button", { "aria-label": "View HTML", "aria-controls": "ambiguous-panel" }, "View HTML");
  const { aside } = sidebarCardWith(button);
  const a1 = makeElement("a", { href: panelRoute }, "Artifact A");
  const a2 = makeElement("a", { href: panelRouteTwo }, "Artifact B");
  const panel = makeElement("div", { id: "ambiguous-panel", role: "dialog" }, "", [a1, a2]);
  const hooks = loadHooks([aside, panel, bodyAnchor()]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, false);
  assert.equal(result.linkDiscovery.status, "ambiguous");
  assert.equal(result.linkDiscovery.sidebarRouteCount, 0);
  assert.equal(result.linkDiscovery.actionRouteCount, 0);
  assert.equal(result.linkDiscovery.ambiguousActionCount, 1);
  assert.equal(result.artifactBlock, undefined);
}


// A direct Artifact card href and a distinct View HTML panel action are both
// retained. The different targets are not conflated into one ambiguous card.
{
  const cardAnchor = makeElement("a", { href: cardRoute }, "Тестов HTML файл за Conversation Exporter");
  const button = makeElement("button", { "aria-label": "View HTML", "aria-controls": "artifact-view-panel" }, "View HTML");
  const card = makeElement("div", { "data-testid": "artifact-card" }, "Тестов HTML файл за Conversation Exporter Artifact · Only you", [cardAnchor, button]);
  const nav = makeElement("nav", {}, "", [card]);
  const aside = makeElement("aside", { "aria-label": "sidebar" }, "", [nav]);
  const viewLink = makeElement("a", { href: panelRoute }, "Open HTML view");
  const panel = makeElement("div", { id: "artifact-view-panel", role: "dialog" }, "HTML preview", [viewLink]);
  const hooks = loadHooks([aside, panel, bodyAnchor()]);
  const discovered = hooks.discoverClaudeArtifactDomLinks();
  assert.equal(discovered.sidebarRoutes.length, 1);
  assert.equal(discovered.actionRoutes.length, 1);
  assert.equal(discovered.actionLinks.length, 1);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, cardRoute, "the card href remains the primary Artifact card target");
  assert.equal(result.artifactBlock.cardLinkSource, "sidebar-card");
  assert.equal(result.artifactBlock.actionLinks.length, 1);
  assert.equal(result.artifactBlock.actionLinks[0].openUrl, panelRoute);
  assert.equal(result.artifactBlock.actionLinks[0].actionKind, "view");
  assert.equal(result.linkDiscovery.status, "unique");
  assert.equal(result.linkDiscovery.actionLinkCount, 1);
  assert.equal(result.linkDiscovery.sameTargetAsMessageBody, false);
}

// When a card action resolves to the same route as its direct href, it is
// deduplicated rather than emitted twice.
{
  const cardAnchor = makeElement("a", { href: cardRoute }, "Artifact card");
  const button = makeElement("button", { "aria-label": "Open Artifact", "data-artifact-url": cardRoute }, "Open");
  const card = makeElement("div", { "data-testid": "artifact-card" }, "Artifact · Only you", [cardAnchor, button]);
  const aside = makeElement("aside", { "aria-label": "sidebar" }, "", [makeElement("nav", {}, "", [card])]);
  const hooks = loadHooks([aside]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, cardRoute);
  assert.equal(result.artifactBlock.actionLinks.length, 0);
  assert.equal(result.linkDiscovery.status, "unique");
}

// More than one direct sidebar card href remains ambiguous even when one
// action also resolves; no unrelated candidate is selected.
{
  const a1 = makeElement("a", { href: cardRoute }, "Artifact one");
  const a2 = makeElement("a", { href: panelRoute }, "Artifact two");
  const button = makeElement("button", { "aria-label": "View HTML", "data-artifact-url": panelRouteTwo }, "View HTML");
  const card = makeElement("div", { "data-testid": "artifact-card" }, "Artifact · Only you", [a1, a2, button]);
  const aside = makeElement("aside", { "aria-label": "sidebar" }, "", [makeElement("nav", {}, "", [card])]);
  const hooks = loadHooks([aside]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, false);
  assert.equal(result.linkDiscovery.status, "ambiguous");
  assert.equal(result.linkDiscovery.reason, "multiple-sidebar-artifact-routes");
  assert.equal(result.artifactBlock, undefined);
}

// With no direct card href, one exposed action target can serve as the
// supplemental card target; a different body URL remains independent.
{
  const button = makeElement("button", { "aria-label": "View HTML", "data-artifact-url": cardRoute }, "View HTML");
  const { aside } = sidebarCardWith(button);
  const hooks = loadHooks([aside, bodyAnchor()]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, cardRoute);
  assert.equal(result.artifactBlock.cardLinkSource, "sidebar-card-action");
  assert.equal(result.artifactBlock.actionLinks.length, 0);
  assert.equal(result.linkDiscovery.bodyRouteCount, 1);
  assert.equal(result.linkDiscovery.sameTargetAsMessageBody, false);
}


// A generic data-url control in a sidebar is not promoted unless it belongs to
// an identifiable Artifact card or uses the explicit data-artifact-url field.
{
  const button = makeElement("button", { "aria-label": "Navigate", "data-url": cardRoute }, "Navigate");
  const nav = makeElement("nav", {}, "", [button]);
  const aside = makeElement("aside", { "aria-label": "sidebar" }, "", [nav]);
  const hooks = loadHooks([aside]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, false);
  assert.equal(result.linkDiscovery.actionControlCount, 0);
}

// A unique direct card href remains exportable even if a separate action has
// no exposed target; only that action is marked unresolved.
{
  const cardAnchor = makeElement("a", { href: cardRoute }, "Artifact card");
  const button = makeElement("button", { "aria-label": "View HTML", "aria-controls": "not-resolved" }, "View HTML");
  const card = makeElement("div", { "data-testid": "artifact-card" }, "Тестов HTML файл за Conversation Exporter Artifact · Only you", [cardAnchor, button]);
  const aside = makeElement("aside", { "aria-label": "sidebar" }, "", [makeElement("nav", {}, "", [card])]);
  const hooks = loadHooks([aside]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, true);
  assert.equal(result.artifactBlock.openUrl, cardRoute);
  assert.equal(result.artifactBlock.actionLinks.length, 0);
  assert.equal(result.linkDiscovery.status, "unique");
  assert.equal(result.linkDiscovery.unresolvedActionCount, 1);
}

// A regular View HTML control in the chat body is not a sidebar Artifact card action.
{
  const button = makeElement("button", { "aria-label": "View HTML" }, "View HTML");
  const row = makeElement("div", { "data-testid": "assistant-message" }, "HTML Artifact", [button]);
  const hooks = loadHooks([row]);
  const result = hooks.requestArtifactLinkFallback([]);
  assert.equal(result.succeeded, false);
  assert.equal(result.linkDiscovery.actionControlCount, 0);
}

console.log(JSON.stringify({
  test: "Claude Artifact card action and associated-panel discovery",
  status: "PASS",
  directDataAttributeRoute: true,
  associatedAriaControlsPanel: true,
  inlineRouteLiteralInspectedInertly: true,
  unresolvedActionFailsClosed: true,
  multiplePanelTargetsFailClosed: true,
  directCardHrefAndDistinctActionBothPreserved: true,
  duplicateCardAndActionTargetDeduplicated: true,
  multipleDirectCardTargetsFailClosed: true,
  actionOnlyTargetCanServeAsCardFallback: true,
  genericSidebarRouteControlNotPromoted: true,
  uniqueCardHrefSurvivesUnresolvedSecondaryAction: true,
  bodyControlsNotPromotedToSidebarCard: true,
  privacySafeActionAudit: true
}));
