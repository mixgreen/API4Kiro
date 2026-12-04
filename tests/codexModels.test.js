"use strict";

const { createServer, get } = require("node:http");
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./helpers");
const { getVendor } = require("./.build/oauth/vendors.js");
const { fetchProviderModels, providerForModel } = require("./.build/modelStore.js");
const { CpsProxyServer } = require("./.build/cpsServer.js");

const ASTRA = "gpt-6.2-astra";
const SOL = "gpt-6.2-sol";
const LEGACY = "gpt-6-astra";

test("Codex 6.2 目录保留原有 GPT-6 Astra，免费套餐不新增条目", () => {
  const vendor = getVendor("codex");
  for (const plan of ["plus", "pro", "team", "business", "enterprise", "edu"]) {
    const byId = new Map(vendor.modelsFor({ plan }).map((m) => [m.id, m]));
    assert.equal(byId.get(ASTRA)?.contextWindow, 272000, plan);
    assert.equal(byId.get(SOL)?.contextWindow, 500000, plan);
    assert.ok(byId.has(LEGACY), plan);
  }
  const free = vendor.modelsFor({ plan: "free" });
  assert.ok(free.some((m) => m.id === "gpt-5.5"));
  assert.ok(!free.some((m) => m.id === ASTRA || m.id === SOL));
});

test("Kiro 模型列表只广播勾选的 Codex 6.2 模型，并保留其渠道路由", async (t) => {
  const provider = {
    id: "codex-fixture",
    name: "Codex fixture",
    protocol: "openai",
    openaiApi: "responses",
    baseUrl: getVendor("codex").baseUrl,
    auth: "oauth",
    oauthVendor: "codex",
    enabled: true,
    enabledModels: [ASTRA, LEGACY],
  };
  const h = await boot({ settings: { enabled: true, providers: [provider] } }).init();
  h.tokenStore.setToken(provider.id, { accessToken: "synthetic-token", plan: "plus", expiresAt: Date.now() + 60000, updatedAt: Date.now() });
  t.after(() => h.tokenStore.flushTokens());

  const p = h.providers.getProviders()[0];
  const models = await fetchProviderModels(p, true);
  assert.ok(models.some((m) => m.id === SOL), "未勾选模型仍须可在渠道模型页选中");

  // 请求真正的 CPS 处理器，用系统分配的临时端口避免抢占 Kiro 的端口。
  const cps = new CpsProxyServer(0);
  const server = createServer((req, res) => cps.handleRequest(req, res));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const list = await new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port: server.address().port, path: "/ListAvailableModels" }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        try {
          assert.equal(res.statusCode, 200);
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
      res.on("error", reject);
    }).on("error", reject);
  });

  const byId = new Map(list.models.map((m) => [m.modelId, m]));
  assert.deepEqual([...byId.keys()].sort(), [ASTRA, LEGACY].sort());
  assert.equal(byId.get(ASTRA).modelName, "GPT-6.2 Astra");
  assert.equal(byId.get(ASTRA).tokenLimits.maxInputTokens, 272000);
  assert.deepEqual(byId.get(ASTRA).supportedInputTypes, ["TEXT", "IMAGE"]);
  assert.equal(providerForModel(ASTRA)?.id, provider.id);
  assert.equal(h.providers.apiFormatOf(providerForModel(ASTRA)), "responses");
});
