"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const sidebar = fs.readFileSync(path.resolve(__dirname, "../src/sidebar.ts"), "utf8");
const css = sidebar.slice(sidebar.indexOf("<style>"), sidebar.indexOf("</style>"));

function rule(selector) {
  const line = css.split("\n").find((row) => row.trimStart().startsWith(selector + " {"));
  assert.ok(line, selector);
  return line;
}

function colors(block) {
  return Object.fromEntries(Array.from(block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi), (m) => [m[1], m[2]]));
}

function luminance(hex) {
  return hex.slice(1).match(/../g).map((c) => parseInt(c, 16) / 255)
    .map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}

test("侧栏亮色/暗色默认主操作与选中态文字至少 4.5:1", () => {
  const palettes = [
    css.match(/body \{([\s\S]*?)\n  \}/)?.[1],
    css.match(/body\.vscode-light, body\.vscode-high-contrast-light \{([\s\S]*?)\n  \}/)?.[1],
  ];
  for (const raw of palettes) {
    assert.ok(raw);
    const t = colors(raw);
    for (const [fg, bg] of [["accent-fg", "accent"], ["accent-fg", "accent-hover"], ["selection-fg", "selection-bg"], ["reason-fg", "reason-bg"], ["vision-fg", "vision-bg"]]) {
      const a = luminance(t[fg]), b = luminance(t[bg]);
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, `${fg}/${bg}`);
    }
  }
});

test("主按钮、标签、模型行和提示不使用半透明渐变或文字光晕", () => {
  for (const [selector, background, foreground] of [
    [".btn-connect", "accent", "accent-fg"],
    [".tab.sel", "selection-bg", "selection-fg"],
    ["#selectedList .mline.selected", "selection-bg", "selection-fg"],
    ["#selectedCard > .cardhead", "card", "fg"],
  ]) {
    const s = rule(selector);
    assert.ok(s.includes("background:var(--" + background + ")"));
    assert.ok(s.includes("color:var(--" + foreground + ")"));
  }
  assert.doesNotMatch(css, /text-shadow:|backdrop-filter:|@keyframes (sel-glow|pulse-ring)/);
  assert.match(css, /#kTip\s*\{[^}]*color:\s*var\(--tooltip-fg\);[^}]*background:\s*var\(--tooltip-bg\);/);
  assert.match(css, /:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus-border\)/);
  assert.match(css, /vscode-high-contrast-light \{[\s\S]*?--border: var\(--vscode-contrastBorder/);
});
