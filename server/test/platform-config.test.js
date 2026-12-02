const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const dotenv = require("dotenv");

const root = path.resolve(__dirname, "../..");
const sms = Object.fromEntries([
  "TENCENTCLOUD_SECRET_ID", "TENCENTCLOUD_SECRET_KEY", "TENCENT_SMS_SDK_APP_ID",
  "TENCENT_SMS_SIGN_NAME", "TENCENT_SMS_TEMPLATE_ID",
].map((key) => [key, "fictional-test-only"]));

function importConfig(extra = {}) {
  return spawnSync(process.execPath, [path.join(root, "scripts/platform/import-existing-config.cjs")], {
    env: { ...sms, ...extra }, encoding: "utf8",
  });
}

test("config import preserves SMS and knowledge integration settings only", () => {
  const result = importConfig({
    EXTERNAL_MODEL_API_KEY: "unsupported-model-key",
    OPENALEX_API_KEY: "fixture-knowledge-key",
    ELIANGMAT_ORIGINS: "https://custom.example",
  });
  assert.equal(result.status, 0);
  const env = dotenv.parse(result.stdout);
  assert.equal(env.OPENALEX_API_KEY, "fixture-knowledge-key");
  assert.equal(env.ELIANGMAT_ORIGINS, "https://custom.example");
  assert.equal(env.TENCENT_SMS_TEMPLATE_ID, sms.TENCENT_SMS_TEMPLATE_ID);
  assert.doesNotMatch(result.stdout, /EXTERNAL_MODEL|unsupported-model-key/);
});

test("local retrieval requires no model settings and missing SMS stops import", () => {
  const result = importConfig();
  assert.equal(result.status, 0);
  const env = dotenv.parse(result.stdout);
  assert.deepEqual(Object.keys(env).sort(), [
    ...Object.keys(sms), "ELIANGMAT_ORIGINS", "HOST", "PORT", "ELIANGMAT_STORAGE_DIR",
  ].sort());
  assert.match(env.ELIANGMAT_ORIGINS, /https:\/\/eliangai\.com/);
  assert.equal(importConfig({ TENCENTCLOUD_SECRET_KEY: "" }).status, 1);
});

function runEntry(preview) {
  const filesRead = [];
  let appOptions;
  const settings = {
    ...sms, ELIANGMAT_ORIGINS: "https://eliangai.com",
    OPENALEX_API_KEY: "fictional-server-knowledge-key", EXTERNAL_MODEL_API_KEY: "unsupported-key",
  };
  const fakeFiles = {
    ".config/platform.env": Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n"),
    ".dev/model.env": "EXTERNAL_MODEL_API_KEY=unsupported-key",
    ".dev/knowledge.env": "OPENALEX_API_KEY=fictional-preview-knowledge-key",
    ".dev/phone-auth.env": "TENCENT_SMS_TEMPLATE_ID=fixture-preview-template",
  };
  const short = (file) => path.relative(root, file);
  const mockRequire = (name) => {
    if (name === "node:fs") return {
      existsSync: (file) => Object.hasOwn(fakeFiles, short(file)),
      readFileSync: (file) => { filesRead.push(short(file)); return fakeFiles[short(file)]; },
    };
    if (name === "node:path") return path;
    if (name === "dotenv") return dotenv;
    if (name === "./src/auth/platform-auth") return { PlatformAuth: class {} };
    if (name === "./src/auth/sms-service") return {
      getSmsConfig: () => ({ secretId: "test", secretKey: "test", sdkAppId: "test", signName: "test", templateId: "test" }),
      sendLoginCode: () => { throw new Error("SMS must not run in this test"); },
    };
    if (name === "./src/platform/app") return {
      createProductApp: (options) => {
        appOptions = options;
        return { app: { listen: () => ({ on() {}, close() {} }) } };
      },
    };
    throw new Error("Unexpected import " + name);
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "server/platform.cjs"), "utf8"), {
    require: mockRequire, __dirname: path.join(root, "server"), console, URL,
    process: { argv: preview ? ["node", "platform.cjs", "--preview"] : [],
      env: { OPENALEX_API_KEY: "fictional-process-knowledge-key", EXTERNAL_MODEL_API_KEY: "unsupported-process-key" }, on() {} },
  });
  return { filesRead, appOptions };
}

test("production startup loads allowlisted integration settings without a model adapter", () => {
  const { filesRead, appOptions } = runEntry(false);
  assert.deepEqual(filesRead, [".config/platform.env"]);
  assert.equal(appOptions.env.OPENALEX_API_KEY, "fictional-process-knowledge-key");
  assert.equal(appOptions.env.EXTERNAL_MODEL_API_KEY, undefined);
  assert.equal(appOptions.gateway, undefined);
});

test("preview uses only development SMS and knowledge settings", () => {
  const { filesRead, appOptions } = runEntry(true);
  assert.deepEqual(filesRead.sort(), [".dev/knowledge.env", ".dev/phone-auth.env"]);
  assert.equal(appOptions.env.OPENALEX_API_KEY, "fictional-preview-knowledge-key");
  assert.equal(appOptions.env.TENCENT_SMS_TEMPLATE_ID, "fixture-preview-template");
  assert.equal(appOptions.gateway, undefined);
  assert.doesNotMatch(JSON.stringify(appOptions.env), /unsupported-|fictional-process-/);
});
