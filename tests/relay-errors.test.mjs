import test from "node:test";
import assert from "node:assert/strict";
import { relayHttpError, normalizeBase } from "../server/ai.mjs";

test("模型目录使用用户显式提供的完整根路径，不硬编码服务商", () => {
  assert.equal(
    normalizeBase("https://relay.example/v1/models"),
    "https://relay.example/v1",
  );
  assert.equal(
    normalizeBase("https://relay.example/custom/api/"),
    "https://relay.example/custom/api",
  );
});
test("HTML Cloudflare 403与Key错误区分，且不回显上游正文", () => {
  const e = relayHttpError(
    403,
    { "content-type": "text/html", server: "cloudflare" },
    "<html>secret-token user-private-text</html>",
    "/v1/models",
  );
  assert.equal(e.status, 502);
  assert.match(e.message, /Cloudflare/);
  assert.match(e.message, /GET \/v1\/models/);
  assert.doesNotMatch(e.message, /secret-token|user-private-text/);
});
test("普通JSON 403不会误判为Cloudflare页面", () => {
  const e = relayHttpError(
    403,
    { "content-type": "application/json", server: "cloudflare" },
    '{"error":"private-token"}',
    "/v1/models",
  );
  assert.doesNotMatch(e.message, /Cloudflare|private-token/);
  assert.match(e.message, /模型列表访问失败不等于聊天接口不可用/);
});
test("根目录models请求失败提示检查版本路径", () => {
  assert.match(relayHttpError(404, {}, "", "/models").message, /缺少 \/v1/);
});
test("身份验证及限流错误分类，不转发敏感上游内容", () => {
  assert.match(
    relayHttpError(401, {}, "secret", "/v1/responses", "POST").message,
    /身份验证失败/,
  );
  assert.match(
    relayHttpError(429, {}, "secret", "/v1/responses", "POST").message,
    /额度/,
  );
  assert.doesNotMatch(
    relayHttpError(401, {}, "secret", "/v1/responses", "POST").message,
    /secret/,
  );
});
