"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveModelForProvider } = require("./.build/translate.js");

test("明确加入 Kiro 的 Sol 不会被渠道的 Astra 兜底模型覆盖", () => {
  const p = { defaultModel: "gpt-6-astra", enabledModels: ["gpt-6.2-sol"] };
  assert.equal(resolveModelForProvider(p, "gpt-6.2-sol"), "gpt-6.2-sol");
  assert.equal(resolveModelForProvider(p, "gpt-6.2-sol@p2"), "gpt-6.2-sol");
  assert.equal(resolveModelForProvider(p, "unknown"), "gpt-6-astra");
  assert.equal(resolveModelForProvider({ ...p, modelMapping: { "gpt-6.2-sol": "explicit-mapping" } }, "gpt-6.2-sol"), "explicit-mapping");
  assert.equal(resolveModelForProvider({ defaultModel: "legacy-pin" }, "unknown"), "legacy-pin");
});
