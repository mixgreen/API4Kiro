"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { runInNewContext } = require("node:vm");
const { __selectorStyleInternals: { CARD_CSS, matchers } } = require("./.build/selectorStyle.js");

// The v2 host's tagged component boundary, not a test-only copy of the injected UI.
const stock = [
  'function row(p){return J.jsx("div",{className:"chat-input-popup-option kiro-model-panel-option",children:p.item.option.name})}tag(row,"ModelOptionRow");',
  'const write=tag(id=>{id!==last&&save(id)},"writeModel");',
  'function panel({selectedModelId:s,effort:e,defaultEffortLevel:d,visibleOptions:v,query:q,onAction:a}){const id=R.useId();return J.jsxs("div",{className:"kiro-model-panel-body",children:[J.jsx("input",{className:"kiro-model-selector-search"}),J.jsx("div",{className:"kiro-model-panel-option-check"}),J.jsx("input",{className:"kiro-model-panel-slider",type:"range"})]})}tag(panel,"ModelPanel");',
].join("");

test("v2 fold button uses real expanded state, including when collapsing a filtered list", () => {
  const patched = matchers.applyModelPanelRow(stock);
  assert.ok(patched);
  let expansion;
  const jsx = (type, props) => ({ type, props });
  const panel = runInNewContext(`${patched}\npanel`, {
    R: { useId: () => "models", useState: (initial) => [expansion === undefined ? initial : expansion, (next) => { expansion = next; }] },
    J: { jsx, jsxs: jsx },
    tag: (fn) => fn,
  });
  const options = { selectedModelId: "sol", visibleOptions: [{ option: { value: "sol", name: "GPT‑6.2 Sol" } }] };
  const render = (query) => {
    const result = panel({ ...options, query });
    return { result, button: result.props.children[0].props.children };
  };
  const initiallyCollapsed = render("");
  assert.equal(initiallyCollapsed.button.type, "button");
  assert.equal(initiallyCollapsed.button.props["aria-expanded"], false);
  assert.match(initiallyCollapsed.result.props.className, /a2k-collapsed$/);
  assert.equal(render("GPT").button.props["aria-expanded"], true);
  render("GPT").button.props.onClick({});
  assert.equal(render("GPT").button.props["aria-expanded"], false, "the query must not prevent collapsing");
  render("GPT").button.props.onClick({});
  assert.equal(render("GPT").button.props["aria-expanded"], true);
  assert.equal(render("GPT").result.props.children[3].props.type, "range", "native effort remains mounted");
  assert.equal(matchers.restoreModelPanelRow(patched), stock);
});

test("v2 only decorates custom rows and retains native names, checkmark, search, and effort styles", () => {
  const css = CARD_CSS.slice(CARD_CSS.indexOf("1.2+ ModelPanel"));
  assert.doesNotMatch(css, /(?:chat-input-popup-option-name|kiro-model-panel-option-check|kiro-model-panel-slider|kiro-model-panel-effort-(?:status|default))/);
  assert.doesNotMatch(css, /#[a-f0-9]{3,8}\b|(?:text-shadow\s*:|gradient\()/i);
  assert.match(css, /\.kiro-model-panel-option\[data-a2k-mdl="1"\]/);
  assert.match(css, /--vscode-dropdown-foreground/);
  assert.match(css, /--vscode-dropdown-background/);
  assert.match(css, /:focus-visible[^}]+outline:\s*2px solid var\(--vscode-focusBorder/);
  assert.match(css, /\.kiro-model-selector-search\s*\{\s*min-height: 30px !important;\s*\}/);
  assert.match(css, /::placeholder\s*\{[^}]*color:\s*var\(--vscode-input-foreground/);
  assert.match(css, /\.kiro-model-panel-match\s*\{[^}]*color:\s*inherit[^}]*text-decoration:\s*underline/);
});
