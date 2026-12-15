import test from "node:test";
import assert from "node:assert/strict";
import { createChatRequestGate } from "../src/components/chat-request-gate.js";

test("发送门闩同步生效：同一帧二次发送、切换和删除均被拦下", () => {
  const gate = createChatRequestGate();
  const ticket = gate.begin("send");
  assert.ok(ticket);
  for (const kind of ["send", "load", "delete"])
    assert.equal(gate.begin(kind), null);
  assert.equal(gate.reset(), false);
  assert.equal(gate.isCurrent(ticket), true);
  assert.equal(gate.finish(ticket), true);
  assert.ok(gate.begin("send"));
});

test("加载对话期间暂停发送和删除，但允许发起更新的会话选择", () => {
  const gate = createChatRequestGate();
  const first = gate.begin("load");
  assert.equal(gate.begin("send"), null);
  assert.equal(gate.begin("delete"), null);
  const second = gate.begin("load");
  assert.ok(second);
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  assert.equal(gate.finish(first), false);
  assert.equal(gate.begin("send"), null);
  assert.equal(gate.finish(second), true);
  assert.ok(gate.begin("send"));
});

test("开始新对话使仍在等待的旧请求失效，迟到消息不覆盖空白会话", async () => {
  const gate = createChatRequestGate();
  let resolve;
  const response = new Promise((r) => {
    resolve = r;
  });
  let visible = ["原会话"];
  const ticket = gate.begin("load");
  const load = (async () => {
    const items = await response;
    if (gate.isCurrent(ticket)) visible = items;
    return gate.finish(ticket);
  })();
  assert.equal(gate.reset(), true);
  visible = [];
  const send = gate.begin("send");
  resolve(["迟到历史"]);
  assert.equal(await load, false);
  assert.deepEqual(visible, []);
  assert.equal(gate.isCurrent(send), true);
});

test("先后切换两个会话时只有最新响应可提交，旧finally不会清除新请求", async () => {
  const gate = createChatRequestGate();
  let releaseOld;
  const delayed = new Promise((r) => {
    releaseOld = r;
  });
  let visible = "初始";
  const old = gate.begin("load");
  const pending = (async () => {
    await delayed;
    if (gate.isCurrent(old)) visible = "旧会话";
    assert.equal(gate.finish(old), false);
  })();
  const latest = gate.begin("load");
  assert.equal(gate.isCurrent(latest), true);
  visible = "最新会话";
  gate.finish(latest);
  releaseOld();
  await pending;
  assert.equal(visible, "最新会话");
});

test("失败释放门闩后可重试，旧完成通知不会释放重试请求", () => {
  const gate = createChatRequestGate();
  const failed = gate.begin("load");
  assert.equal(gate.finish(failed), true);
  const retry = gate.begin("load");
  assert.ok(retry);
  assert.equal(gate.finish(failed), false);
  assert.equal(gate.isCurrent(retry), true);
});

test("删除期间禁止重入，组件卸载后废弃所有迟到回调", () => {
  const gate = createChatRequestGate();
  const ticket = gate.begin("delete");
  assert.equal(gate.reset(), false);
  assert.equal(gate.begin("load"), null);
  gate.dispose();
  assert.equal(gate.isCurrent(ticket), false);
  assert.equal(gate.finish(ticket), false);
  assert.equal(gate.isCurrent(null), false);
  assert.equal(gate.finish(null), false);
  assert.ok(gate.begin("load"));
});

test("未知操作不会改变当前请求", () => {
  const gate = createChatRequestGate();
  const ticket = gate.begin("load");
  assert.throws(() => gate.begin("unknown"), TypeError);
  assert.equal(gate.isCurrent(ticket), true);
});
