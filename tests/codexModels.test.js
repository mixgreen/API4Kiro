"use strict";

const { createServer, get } = require("node:http");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./helpers");
const { getVendor, parseCodexAccountModels } = require("./.build/oauth/vendors.js");
const { codexModelListSource, fetchProviderModels, providerForModel } = require("./.build/modelStore.js");
const { CpsProxyServer } = require("./.build/cpsServer.js");
const { KrsProxyServer } = require("./.build/krsServer.js");
const { mapResponsesEffort } = require("./.build/responsesTranslate.js");
const { SidebarProvider } = require("./.build/sidebar.js");
const upstream = require("./.build/upstream.js");

const ASTRA = "gpt-6.2-astra";
const SOL = "gpt-6.2-sol";
const LEGACY = "gpt-6-astra";
const NEW = "gpt-future-fixture";

function codexResponse(t, { status = 200, models = [] } = {}) {
  return t.mock.method(upstream, "requestUpstream", async (method, url, headers) => {
    assert.equal(method, "GET");
    assert.match(url, /^https:\/\/chatgpt\.com\/backend-api\/codex\/models\?client_version=/);
    assert.equal(headers.Authorization, "Bearer synthetic-token");
    const body = new PassThrough();
    body.end(JSON.stringify({ models }));
    return { statusCode: status, body };
  });
}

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
  codexResponse(t, { models: [
    { slug: ASTRA, display_name: "GPT-6.2 Astra", visibility: "list", context_window: 272000, input_modalities: ["text", "image"] },
    { slug: SOL, visibility: "list" },
    { slug: LEGACY, visibility: "list" },
    { slug: NEW, display_name: "New model", visibility: "list" },
    { slug: "hidden-fixture", visibility: "hide" },
  ] });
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
  assert.ok(models.some((m) => m.id === NEW), "新模型无需在静态表登记");
  assert.ok(!models.some((m) => m.id === "hidden-fixture"));

  const sent = [];
  const sidebar = Object.assign(Object.create(SidebarProvider.prototype), {
    refreshSeq: 0,
    view: { webview: { postMessage: (msg) => sent.push(msg) } },
  });
  await sidebar.refresh(false);
  const posted = sent.find((m) => m.type === "models");
  const rows = new Map(posted.modelsByProvider[provider.id].map((m) => [m.id, m]));
  assert.equal(posted.codexSources[provider.id], "online");
  assert.equal(rows.get(ASTRA)?.enabled, true);
  assert.equal(rows.get(NEW)?.enabled, false);
  assert.equal(rows.get(SOL)?.enabled, false);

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

test("在线只返回 Luna、返回空目录或请求失败，都保留内置与已保存模型", async (t) => {
  const p = { id: "codex-empty", oauthVendor: "codex", protocol: "openai", auth: "oauth",
    openaiApi: "responses", enabled: true, baseUrl: getVendor("codex").baseUrl,
    enabledModels: [SOL, LEGACY, "previously-selected"] };
  const h = await boot({ settings: { providers: [p] } }).init();
  h.tokenStore.setToken(p.id, { accessToken: "synthetic-token", plan: "plus", expiresAt: Date.now() + 60000, updatedAt: Date.now() });
  t.after(() => h.tokenStore.flushTokens());
  const assertBaseline = (models) => {
    const ids = models.map((m) => m.id);
    for (const id of [SOL, ASTRA, LEGACY, "gpt-5.6-luna", "previously-selected"]) assert.ok(ids.includes(id), id);
    assert.equal(new Set(ids).size, ids.length);
  };
  const partial = codexResponse(t, { models: [{ slug: "gpt-5.6-luna", visibility: "list", context_window: 240000 }] });
  const merged = await fetchProviderModels(p, true);
  assertBaseline(merged);
  assert.equal(merged.find((m) => m.id === "gpt-5.6-luna")?.contextWindow, 240000, "在线元数据仍生效");
  assert.equal(merged.find((m) => m.id === SOL)?.name, "GPT-6.2 Sol");
  assert.equal(codexModelListSource(p.id), "online");
  const sent = [];
  const sidebar = Object.assign(Object.create(SidebarProvider.prototype), {
    refreshSeq: 0,
    view: { webview: { postMessage: (msg) => sent.push(msg) } },
  });
  await sidebar.refresh(false);
  const rows = sent.find((m) => m.type === "models").modelsByProvider[p.id];
  assert.deepEqual(rows.filter((m) => m.enabled).map((m) => m.id).sort(), [...p.enabledModels].sort());
  assert.ok(rows.some((m) => m.id === "gpt-5.6-luna" && !m.enabled), "在线返回不会偷偷勾选");
  partial.mock.restore();

  const empty = codexResponse(t);
  assertBaseline(await fetchProviderModels(p, true));
  assertBaseline(await fetchProviderModels(p, false));
  assert.equal(empty.mock.callCount(), 1);
  assert.equal(codexModelListSource(p.id), "online");
  empty.mock.restore();
  codexResponse(t, { status: 503 });
  assertBaseline(await fetchProviderModels(p, true));
  assert.equal(codexModelListSource(p.id), "builtin");
});

test("Codex 在线目录读取可见 slug、实际窗口和思考档位，不读取 max_context_window", () => {
  const base = { slug: NEW, visibility: "list", context_window: 312000, max_context_window: 900000,
    supported_reasoning_levels: [{ effort: "high" }, { effort: "xhigh" }], default_reasoning_level: "high" };
  const entries = parseCodexAccountModels({ models: [base, base, { slug: "hidden", visibility: "hide" }] });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].contextWindow, 312000);
  assert.deepEqual(entries[0].effortLevels, ["high", "xhigh"]);
  assert.equal(entries[0].defaultEffortLevel, "high");
  assert.throws(() => parseCodexAccountModels({ models: [{ name: "wrong shape" }] }), /ID/);
});

test("Codex 热缓存沿用在线元数据，但立即采用最新模型勾选，并隔离换账号", async (t) => {
  const p = { id: "p27", name: "Codex test", oauthVendor: "codex", protocol: "openai", auth: "oauth",
    openaiApi: "responses", enabled: true, baseUrl: getVendor("codex").baseUrl, enabledModels: [SOL] };
  const h = await boot({ settings: { providers: [p] } }).init();
  const tok = { accessToken: "synthetic-token", plan: "plus", expiresAt: Date.now() + 60000, updatedAt: Date.now() };
  h.tokenStore.setToken(p.id, { ...tok, accountId: "fake-a" });
  t.after(() => h.tokenStore.flushTokens());
  const first = codexResponse(t, { models: [{ slug: NEW, visibility: "list" }] });
  await fetchProviderModels(p, true);
  const freshSelection = { ...p, enabledModels: [SOL, "added-while-cached"] };
  assert.ok((await fetchProviderModels(freshSelection)).some((m) => m.id === "added-while-cached"));
  const oldSelection = await fetchProviderModels(p);
  assert.ok(!oldSelection.some((m) => m.id === "added-while-cached"));
  assert.ok(oldSelection.some((m) => m.id === NEW));
  assert.equal(first.mock.callCount(), 1);
  first.mock.restore();

  // 同一 provider id 下重新登录，不能在 60s 内沿用上个账号的发现。
  h.tokenStore.setToken(p.id, { ...tok, accountId: "fake-b" });
  const second = codexResponse(t, { models: [{ slug: "second-account-model", visibility: "list" }] });
  const newAccount = await fetchProviderModels(p);
  assert.equal(second.mock.callCount(), 1);
  assert.ok(!newAccount.some((m) => m.id === NEW));
  assert.ok(newAccount.some((m) => m.id === "second-account-model"));
});

test("动态 Codex 模型的 xhigh 档位写进实际 Responses 请求体", async (t) => {
  const p = { id: "p28", name: "Codex test", oauthVendor: "codex", protocol: "openai", auth: "oauth",
    openaiApi: "responses", enabled: true, baseUrl: getVendor("codex").baseUrl, enabledModels: [NEW] };
  const h = await boot({ settings: { providers: [p] } }).init();
  h.tokenStore.setToken(p.id, { accessToken: "synthetic-token", plan: "plus", expiresAt: Date.now() + 60000, updatedAt: Date.now() });
  t.after(() => h.tokenStore.flushTokens());
  codexResponse(t, { models: [{ slug: NEW, visibility: "list",
    supported_reasoning_levels: [{ effort: "high" }, { effort: "xhigh" }] }] });
  await fetchProviderModels(p, true);
  const enrolled = h.providers.getProvider(p.id);
  const list = await Object.create(CpsProxyServer.prototype).buildModelList();
  const option = list.models.find((m) => m.modelId === NEW);
  assert.deepEqual(option.additionalModelRequestFieldsSchema.properties.output_config.properties.effort.enum, ["high", "xhigh"]);

  const routed = [];
  const server = Object.assign(Object.create(KrsProxyServer.prototype), {
    streamWithRetry: async (_res, protocol, url, _headers, body) => routed.push({ protocol, url, body: JSON.parse(body) }),
  });
  const query = { conversationState: { conversationId: "effort-fixture", currentMessage: { userInputMessage: {
    modelId: NEW, content: "synthetic input", additionalModelRequestFields: { output_config: { effort: "xhigh" } },
  } } } };
  await server.dispatchResponses({}, query, "effort-fixture", NEW, enrolled, "0.0.1",
    { credential: h.providers.credentialsOf(enrolled)[0], convId: "effort-fixture" });
  assert.equal(routed[0].body.model, NEW);
  assert.equal(routed[0].body.reasoning.effort, "xhigh");
  assert.equal(mapResponsesEffort("xhigh", "gpt-unknown-fixture"), "high", "没有渠道声明时保持通用降级");
});
