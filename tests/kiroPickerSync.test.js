"use strict";

const { createServer, get } = require("node:http");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./helpers");
const vscode = require("./.build/node_modules/vscode");
const { CpsProxyServer } = require("./.build/cpsServer.js");
const { refreshSavedKiroModels, refreshKiroModelsWithFallback } = require("./.build/extension.js");
const modelStore = require("./.build/modelStore.js");
const { triggerKiroModelRefresh } = require("./.build/selectorStyle.js");
const { SidebarProvider } = require("./.build/sidebar.js");
const upstream = require("./.build/upstream.js");

const CODEX = "codex-picker-fixture";
const OLD = "gpt-6-astra";
const SOL = "gpt-6.2-sol";
const ASTRA = "gpt-6.2-astra";
const SYNC = "api2kiroDual.refreshActiveSession";

function registry(t, provider) {
  const previous = globalThis.__kiroModelConfigProvider;
  globalThis.__kiroModelConfigProvider = provider;
  t.after(() => {
    if (previous === undefined) delete globalThis.__kiroModelConfigProvider;
    else globalThis.__kiroModelConfigProvider = previous;
  });
}

async function cpsEndpoint(t) {
  const cps = new CpsProxyServer(0);
  const http = createServer((req, res) => cps.handleRequest(req, res));
  await new Promise((resolve, reject) => http.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => http.close(resolve)));
  return () => new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port: http.address().port, path: "/ListAvailableModels" }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        try {
          assert.equal(res.statusCode, 200);
          resolve(JSON.parse(body));
        } catch (e) { reject(e); }
      }).on("error", reject);
    }).on("error", reject);
  });
}

test("模型页连续添加不覆盖，手动同步读真实 CPS 并更新 Kiro 原生 registry", async (t) => {
  const h = await boot({ settings: { enabled: true, providers: [{
    id: CODEX, name: "Codex picker fixture", protocol: "openai", openaiApi: "responses",
    baseUrl: "https://chatgpt.com/backend-api/codex", oauthVendor: "codex", auth: "oauth",
    enabled: true, enabledModels: [OLD],
  }] } }).init();
  h.tokenStore.setToken(CODEX, { accessToken: "fixture-only", plan: "plus", expiresAt: Date.now() + 60000, updatedAt: Date.now() });
  t.after(() => h.tokenStore.flushTokens());
  t.mock.method(upstream, "requestUpstream", async () => {
    const body = new PassThrough();
    body.end(JSON.stringify({ models: [{ slug: "gpt-5.6-luna", visibility: "list" }] }));
    return { statusCode: 200, body };
  });
  const readCps = await cpsEndpoint(t);
  let native = { models: [{ id: OLD }] };
  let attempt = 0;
  registry(t, {
    getAvailableModels: () => native,
    async refreshWithOutcome(opts) {
      assert.equal(opts.force, true);
      assert.equal(opts.trigger, "explicit");
      attempt++;
      if (attempt === 1) return { kind: "cached", models: 1 };
      const payload = await readCps();
      native = { models: payload.models.map(({ modelId }) => ({ id: modelId })) };
      return { kind: "updated", models: native.models.length };
    },
  });
  const modelSync = [];
  const sidebar = Object.assign(Object.create(SidebarProvider.prototype), {
    modelEditQueue: Promise.resolve(),
    refresh: async () => {},
    postState: () => {},
    toast: () => {},
  });
  t.mock.method(vscode.commands, "executeCommand", async (cmd) => {
    assert.equal(cmd, SYNC);
    // 模拟 Kiro 已开的旧 picker 在本轮静默刷新遗漏。通过实际按钮消息重跑同一注册表入口。
    if (modelSync.push(cmd) <= 2) return false;
    return refreshSavedKiroModels();
  });
  await Promise.all([
    sidebar.dispatchMessage({ type: "setModelEnabled", id: CODEX, modelId: SOL, enabled: true }),
    sidebar.dispatchMessage({ type: "setModelEnabled", id: CODEX, modelId: ASTRA, enabled: true }),
  ]);
  assert.deepEqual(h.providers.getProviders()[0].enabledModels, [OLD, SOL, ASTRA]);
  assert.deepEqual(native.models, [{ id: OLD }]);
  await sidebar.dispatchMessage({ type: "syncKiroModels" });
  assert.equal(attempt, 2, "在途缓存返回旧名单后再试一次");
  assert.deepEqual(native.models.map((r) => r.id), [ASTRA, SOL, OLD]);
});

test("原生返回 updated 和同样数量，但 ID 不对时不能报成功", async (t) => {
  let attempts = 0;
  registry(t, {
    getAvailableModels: () => ({ models: [{ id: OLD }] }),
    refreshWithOutcome: async () => { attempts++; return { kind: "updated", models: 1 }; },
  });
  assert.equal(await triggerKiroModelRefresh([SOL]), false);
  assert.equal(attempts, 2);
});

test("旧 Kiro 不响应 signal 也能超时退出，不假报同步", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  registry(t, {
    getAvailableModels: () => ({ models: [{ id: OLD }] }),
    refresh: (opts) => { signal = opts.signal; return new Promise(() => {}); },
  });
  const refresh = triggerKiroModelRefresh([SOL]);
  t.mock.timers.tick(4_000);
  assert.equal(await refresh, false);
  assert.equal(signal.aborted, true);
});

test("只有仍未同步的最新名单才提示重载", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await boot({ settings: { enabled: true } }).init();
  t.mock.method(modelStore, "fetchAllModels", async () => [{id: SOL, name: "GPT-6.2 Sol", providerId: CODEX, protocol: "openai"}]);
  const notices = [];
  t.mock.method(vscode.window, "showInformationMessage", async (...args) => { notices.push(args); });
  let failed = true;
  registry(t, {
    getAvailableModels: () => ({ models: [{ id: SOL }] }),
    refreshWithOutcome: async () => ({ kind: failed ? "failed" : "updated", models: 1 }),
  });
  assert.equal(await refreshKiroModelsWithFallback(), false);
  failed = false;
  assert.equal(await refreshKiroModelsWithFallback(), true);
  t.mock.timers.tick(2_000);
  assert.equal(notices.length, 0, "上一轮失败提示应失效");
  failed = true;
  assert.equal(await refreshKiroModelsWithFallback(), false);
  t.mock.timers.tick(2_000);
  assert.equal(notices.length, 1);
  assert.match(notices[0][0], /右下角模型列表/);
  assert.equal(notices[0][1], "重新加载窗口");
});
