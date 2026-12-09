const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { PlatformAuth } = require("../src/auth/platform-auth");
const { PlatformService } = require("../src/platform/service");
const { KnowledgeStore } = require("../src/knowledge/store");
const { createProductApp } = require("../src/platform/app");

function root(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eliangmat-product-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("public landing carries the filed company identity and domain-specific ICP link", async () => {
  const landing = fs.readFileSync(
    path.resolve(__dirname, "../../public/platform/hero.html"),
    "utf8",
  );
  assert.match(
    landing,
    /<title>杭州易量芯材科技有限公司｜EliangMat AI<\/title>/,
  );
  assert.match(landing, /https:\/\/beian\.miit\.gov\.cn\//);
  assert.match(landing, />浙ICP备2026000780号-3<\/a>/);
  const { getIcpRecordNumber, ICP_RECORD_URL } = await import(
    pathToFileURL(path.resolve(__dirname, "../../public/platform/compliance.mjs"))
  );
  const script = landing.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "landing must select the filing for its current hostname");
  assert.match(script, /from '\/platform\/compliance\.mjs'/);
  for (const [hostname, expected] of [
    ["eliangai.com", "浙ICP备2026000780号-3"],
    ["www.eliangai.com", "浙ICP备2026000780号-3"],
    ["scivisualizer.com", "浙ICP备2026000780号-2"],
    ["www.scivisualizer.com", "浙ICP备2026000780号-2"],
    ["WWW.SCIVISUALIZER.COM.", "浙ICP备2026000780号-2"],
    ["localhost", "浙ICP备2026000780号-3"],
    ["constructor", "浙ICP备2026000780号-3"],
    ["scivisualizer.com.example.invalid", "浙ICP备2026000780号-3"],
  ]) {
    assert.equal(getIcpRecordNumber(hostname), expected, hostname);
    const link = {};
    vm.runInNewContext(script.replace(/^\s*import .*?;$/m, ""), {
      document: { querySelector: () => link },
      getIcpRecordNumber: () => getIcpRecordNumber(hostname),
      ICP_RECORD_URL,
    });
    assert.equal(link.textContent, expected, hostname);
    assert.equal(link.href, "https://beian.miit.gov.cn/");
  }
});

test("product excludes fake balances/models and rejects sandbox mutations in the service", (t) => {
  const dir = root(t),
    store = new KnowledgeStore(dir);
  const sandbox = new PlatformService(store, { development: true });
  const order = sandbox.createOrder(
    "owner",
    { amount: 10000, requestId: "abcdefgh-123456" },
    "owner",
  );
  sandbox.payOrder("owner", order.id, "owner");
  const product = new PlatformService(store);
  const data = product.overview("owner");
  assert.equal(data.environment, "production");
  assert.equal(data.wallet, null);
  assert.deepEqual(data.orders, []);
  assert.deepEqual(data.usage, []);
  assert.deepEqual(
    data.models.map((m) => m.id),
    ["materials"],
  );
  assert.equal(data.models[0].name, "账号记忆检索");
  const remembered = product.memory.view("owner", null, "owner").items;
  assert.ok(
    !remembered.some((r) => /测试余额|测试充值|开发测试余额/.test(r.content)),
  );
  assert.throws(
    () =>
      product.createProject("owner", { demo: true, name: "sample" }, "owner"),
    { status: 403 },
  );
  for (const call of [
    () => product.createOrder("owner", {}, "owner"),
    () => product.payOrder("owner", order.id, "owner"),
    () => product.usage("owner", "project", {}, "owner"),
    () => product.taskAction("owner", "project", "task", "start", "owner"),
    () => product.member("owner", {}, "owner"),
  ])
    assert.throws(call, { status: 403 });
  assert.equal(sandbox.overview("owner").wallet.balance, 10000);
});
test("product HTTP serves the built app, uses OTP auth, blocks development APIs and preserves tenant isolation", async (t) => {
  const dir = root(t),
    dist = path.join(dir, "dist");
  fs.mkdirSync(dist);
  fs.writeFileSync(
    path.join(dist, "index.html"),
    "<title>杭州易量芯材科技有限公司｜EliangMat AI</title>",
  );
  fs.mkdirSync(path.join(dist, "platform"));
  for (const asset of ["hero.html", "compliance.mjs"])
    fs.copyFileSync(
      path.resolve(__dirname, "../../public/platform", asset),
      path.join(dist, "platform", asset),
    );
  let delivered;
  const auth = new PlatformAuth(path.join(dir, "auth"), {
    mode: "tencent",
    development: false,
    deliver: async (_phone, code) => {
      delivered = code;
    },
  });
  const server = require("node:http").createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const origins = ["http://127.0.0.1:" + server.address().port];
  const { app } = createProductApp({
    auth,
    root: path.join(dir, "data"),
    origins,
    dist,
    smsReady: true,
  });
  server.on("request", app);
  t.after(() => new Promise((r) => server.close(r)));
  const url = "http://127.0.0.1:" + server.address().port;
  const request = (route, body, cookie = "", extra = {}) =>
    fetch(url + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        "X-EliangMat-Client": "knowledge-v1",
        cookie,
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const home = await request("/");
  assert.equal(home.status, 200);
  const homepage = await home.text();
  assert.match(homepage, /材料构成世界。/);
  assert.match(homepage, /href="\/workspace"/);
  assert.match(
    homepage,
    /<title>杭州易量芯材科技有限公司｜EliangMat AI<\/title>/,
  );
  assert.equal((await request("/assistant")).status, 200);
  const compliance = await request("/platform/compliance.mjs");
  assert.equal(compliance.status, 200);
  assert.match(compliance.headers.get("content-type"), /javascript/);
  assert.match(await compliance.text(), /export function getIcpRecordNumber/);
  assert.equal((await request("/platform/hero.html")).status, 200);
  assert.equal((await request("/api/platform")).status, 401);
  assert.equal(
    (await request("/api/auth/development-login", { account: "A" })).status,
    404,
  );
  assert.equal((await request("/api/knowledge-dev/sample")).status, 404);
  const sent = await request("/api/auth/send-phone-code", {
    phone: "+12025550146",
  });
  const delivery = await sent.json();
  assert.equal(delivery.delivery, "tencent");
  assert.equal(delivery.developmentCode, undefined);
  const login = await request("/api/auth/login", {
    phone: "+12025550146",
    code: delivered,
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  assert.match(login.headers.get("set-cookie"), /Secure/);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await login.json()).development, false);
  const initial = await (
    await request("/api/platform", undefined, cookie)
  ).json();
  assert.deepEqual(initial.projects, []);
  assert.deepEqual(initial.inferenceUsage, []);
  for (const route of [
    "/api/platform/orders",
    "/api/platform/orders/id/pay-test",
    "/api/platform/members",
    "/api/platform/projects/id/tasks/task",
    "/api/platform/projects/id/usage",
    "/api/platform/usage/id/settle",
  ])
    assert.equal((await request(route, {}, cookie)).status, 403, route);
  const created = await request(
    "/api/platform/projects",
    { name: "合金研究", goal: "研究合金组织与性能之间的关系" },
    cookie,
  );
  assert.equal(created.status, 201);
  const project = await created.json();
  assert.equal(
    (await request("/api/platform/projects/" + project.id, undefined, cookie))
      .status,
    200,
  );
  assert.equal(
    (
      await request("/api/platform", undefined, cookie, {
        Origin: "https://untrusted.invalid",
      })
    ).status,
    403,
  );
  await request("/api/auth/send-phone-code", { phone: "+12025550147" });
  const second = await request("/api/auth/login", {
    phone: "+12025550147",
    code: delivered,
  });
  const other = second.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await request("/api/platform/projects/" + project.id, undefined, other))
      .status,
    404,
  );
});
test("product refuses local verification configuration", (t) => {
  const dir = root(t);
  assert.throws(
    () =>
      new PlatformAuth(path.join(dir, "auth"), {
        mode: "local",
        development: false,
      }),
    /development-only/,
  );
  const auth = new PlatformAuth(path.join(dir, "sandbox"), {
    mode: "local",
    development: true,
  });
  assert.throws(
    () =>
      createProductApp({
        auth,
        root: dir,
        origins: ["https://example.invalid"],
      }),
    /disable development/,
  );
});

test('production proxy keeps SMS rate limits per client and direct instances ignore spoofed forwarding', async t => {
  for (const trustProxy of [false, 1]) {
    const dir = root(t);
    const auth = new PlatformAuth(path.join(dir, 'auth'), {
      mode:'tencent', development:false, deliver:async()=>{ throw new Error('Must not send SMS in this test'); },
    });
    const server = require('node:http').createServer().listen(0, '127.0.0.1');
    await new Promise(resolve=>server.once('listening', resolve));
    t.after(()=>server.close());
    const origin = 'http://127.0.0.1:' + server.address().port;
    const {app} = createProductApp({auth,root:path.join(dir,'data'),origins:[origin],smsReady:true,trustProxy});
    server.on('request',app);
    const send = ip => fetch(origin+'/api/auth/send-phone-code', {method:'POST',headers:{'Content-Type':'application/json','X-EliangMat-Client':'knowledge-v1','X-Forwarded-For':ip},body:JSON.stringify({phone:'invalid'})});
    for(let n=0;n<10;n++) assert.equal((await send('192.0.2.1')).status,400);
    assert.equal((await send('192.0.2.1')).status,429);
    assert.equal((await send('192.0.2.2')).status,trustProxy?400:429);
  }
});
