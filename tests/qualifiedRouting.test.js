"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, rawProvider } = require("./helpers");
const { KrsProxyServer } = require("./.build/krsServer.js");
const { providerForModel } = require("./.build/modelStore.js");

test("明确选择的渠道停用、不可用、删除后不会转给另一家", async () => {
  const settings = { providers: [
    rawProvider({ id: "p1", name: "Other provider" }),
    rawProvider({ id: "p2", name: "Initially selected provider" }),
  ] };
  const h = await boot({ settings }).init();
  const server = Object.create(KrsProxyServer.prototype);
  const model = "same-model@p2";
  assert.equal((await server.pickProvider(model)).id, "p2");
  assert.equal(providerForModel(model).id, "p2");

  const registered = [...settings.providers];
  for (const target of [
    { ...registered[1], enabled: false },
    { ...registered[1], baseUrl: "" },
    undefined,
  ]) {
    h.settings().providers = [registered[0], ...(target ? [target] : [])];
    assert.equal(await server.pickProvider(model), undefined);
    assert.equal(providerForModel(model), undefined);
    assert.equal((await server.pickProvider("unqualified-model")).id, "p1", "旧的裸 ID 兜底维持不变");
  }
  const notices = [];
  server.writeSetupMessage = (_res, _convId, message) => notices.push(message);
  server.dispatchAnthropic = () => assert.fail("不能向不同渠道派发这个对话");
  await server.handleGenerate({}, JSON.stringify({ conversationState: { conversationId: "qualified-fixture",
    currentMessage: { userInputMessage: { modelId: model, content: "synthetic" } } } }));
  assert.match(notices[0], /本次没有发送/);
});
