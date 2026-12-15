import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { EventEmitter } from "node:events";
import {
  relayAgentOptions,
  pinnedRelayUrl,
  relayRequest,
} from "../server/ai.mjs";

test("直连忽略隐式系统代理，保留TLS验证", () => {
  const options = relayAgentOptions({
    HTTPS_PROXY: "http://untrusted.invalid:1234",
  });
  assert.deepEqual(options.proxyEnv, {});
  assert.equal(options.rejectUnauthorized, true);
});
test("部署代理可配置HTTP/HTTPS，不固定端口或服务商", () => {
  for (const url of ["http://127.0.0.1:7890", "https://proxy.example:8443"]) {
    const options = relayAgentOptions({ AI_HTTPS_PROXY: url });
    assert.equal(options.proxyEnv.HTTPS_PROXY, new URL(url).href);
    assert.equal(options.rejectUnauthorized, true);
  }
});
test("代理无效配置不回显地址或口令", () => {
  for (const value of [
    "not-a-url",
    "socks5://u:secret@localhost:1080",
    "http://localhost/path",
    "http://localhost/?secret=value",
    "http://localhost/#secret",
  ]) {
    assert.throws(
      () => relayAgentOptions({ AI_HTTPS_PROXY: value }),
      (error) => {
        assert.doesNotMatch(error.message, /secret|value|not-a-url/);
        return error.status === 500;
      },
    );
  }
});
test("CONNECT固定已校验IPv4/IPv6，保留端口路径", () => {
  assert.equal(
    pinnedRelayUrl("https://relay.example:8443/custom/models", "8.8.8.8").href,
    "https://8.8.8.8:8443/custom/models",
  );
  assert.equal(
    pinnedRelayUrl("https://relay.example/v1/models", "2606:4700:4700::1111")
      .hostname,
    "[2606:4700:4700::1111]",
  );
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.throws(
      () => pinnedRelayUrl("https://relay.example", address),
      /已阻止/,
    );
  }
});
test(
  "真实CONNECT使用固定IP、不带用户Key、代理拒绝不回退且错误脱敏",
  { timeout: 10000 },
  async (t) => {
    const proxy = http.createServer();
    const sockets = new Set();
    proxy.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    let attempts = 0;
    proxy.on("connect", (req, socket) => {
      attempts++;
      assert.equal(req.url, "8.8.8.8:443");
      assert.equal(req.headers.authorization, undefined);
      assert.doesNotMatch(
        JSON.stringify(req.headers),
        /user-key|private-prompt/,
      );
      socket.end(
        "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 12\r\n\r\nproxy-secret",
      );
    });
    await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    });
    const old = process.env.AI_HTTPS_PROXY;
    process.env.AI_HTTPS_PROXY = `http://127.0.0.1:${proxy.address().port}`;
    t.after(() => {
      if (old === undefined) delete process.env.AI_HTTPS_PROXY;
      else process.env.AI_HTTPS_PROXY = old;
    });
    await assert.rejects(
      relayRequest(
        { base_url: "https://8.8.8.8/v1", key: "user-key" },
        "responses",
        { input: "private-prompt" },
      ),
      (error) => {
        assert.match(error.message, /未回退到直连/);
        assert.doesNotMatch(
          error.message,
          /user-key|proxy-secret|private-prompt/,
        );
        return error.status === 502;
      },
    );
    assert.equal(attempts, 1);
    await assert.rejects(
      relayRequest(
        { base_url: "https://127.0.0.1/v1", key: "user-key" },
        "models",
      ),
      /公网地址/,
    );
    await assert.rejects(
      relayRequest(
        { base_url: "http://8.8.8.8/v1", key: "user-key" },
        "models",
      ),
      /HTTPS/,
    );
    assert.equal(attempts, 1);
  },
);

for (const status of [200, 302]) {
  test(`直连响应${status}保留TLS/Host，不跟随重定向`, async (t) => {
    t.mock.method(https, "request", (url, options, respond) => {
      assert.equal(url.hostname, "8.8.8.8");
      assert.equal(options.headers.Host, "8.8.8.8");
      assert.equal(options.rejectUnauthorized, true);
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () =>
        queueMicrotask(() => {
          const res = new EventEmitter();
          res.statusCode = status;
          res.headers = { location: "https://127.0.0.1/secret" };
          respond(res);
          res.emit("data", Buffer.from('{"data":[{"id":"custom-model"}]}'));
          res.emit("end");
          req.emit("close");
        });
      return req;
    });
    const pending = relayRequest(
      { base_url: "https://8.8.8.8/v1", key: "test" },
      "models",
    );
    if (status === 200)
      assert.equal((await pending).data[0].id, "custom-model");
    else await assert.rejects(pending, /HTTP 302/);
    assert.equal(https.request.mock.callCount(), 1);
  });
}
