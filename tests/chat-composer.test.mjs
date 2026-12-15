import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  transferFiles,
  classifyChatFile,
  canSendAttachments,
} from "../src/components/chat-attachment-utils.js";

test("粘贴和拖放只提取真实文件，纯文本与本地路径保持普通文本", () => {
  const f = { name: "image.png", size: 20, type: "image/png" };
  assert.deepEqual(
    transferFiles({
      files: [f],
      items: [{ kind: "file", getAsFile: () => f }],
    }),
    [f],
  );
  assert.deepEqual(
    transferFiles({ files: [], items: [{ kind: "file", getAsFile: () => f }] }),
    [f],
  );
  assert.deepEqual(
    transferFiles({
      files: [],
      items: [
        { kind: "file", getAsFile: () => null },
        { kind: "string", getAsFile: () => null },
      ],
    }),
    [],
  );
  assert.deepEqual(
    transferFiles({ getData: () => "C:\\private\\book.pdf" }),
    [],
  );
  assert.deepEqual(transferFiles(null), []);
});

test("附件类型和大小前置检查，包括无文件名扩展的剪贴板图片", () => {
  for (const name of ["book.pdf", "book.DOCX", "book.md", "book.txt"])
    assert.equal(
      classifyChatFile({ name, size: 100, type: "" }).kind,
      "document",
    );
  for (const name of ["image.PNG", "photo.jpg", "pic.jpeg", "x.webp"])
    assert.equal(classifyChatFile({ name, size: 100, type: "" }).kind, "image");
  assert.equal(
    classifyChatFile({ name: "clipboard", size: 100, type: "image/png" }).kind,
    "image",
  );
  for (const name of ["bad.svg", "bad.exe", "bad.gif"])
    assert.throws(
      () => classifyChatFile({ name, size: 100, type: "" }),
      /支持/,
    );
  assert.throws(
    () =>
      classifyChatFile({
        name: "large.png",
        size: 4 * 1024 ** 2 + 1,
        type: "image/png",
      }),
    /4MiB/,
  );
  assert.throws(
    () => classifyChatFile({ name: "empty.txt", size: 0, type: "" }),
    /1 字节/,
  );
});

test("发送闸门：未解析/失败附件、缺少图像确认、空检索词阻止发送", () => {
  const ready = { kind: "image", status: "ready" };
  const base = {
    entries: [ready],
    question: "",
    mode: "chat",
    imageConsent: true,
    busy: false,
  };
  assert.equal(canSendAttachments(base), true);
  assert.equal(canSendAttachments({ ...base, imageConsent: false }), false);
  assert.equal(canSendAttachments({ ...base, mode: "knowledge" }), false);
  assert.equal(
    canSendAttachments({ ...base, mode: "plan", question: "test" }),
    false,
  );
  assert.equal(canSendAttachments({ ...base, busy: true }), false);
  for (const status of ["staged", "uploading", "processing", "error"])
    assert.equal(
      canSendAttachments({
        ...base,
        entries: [{ ...ready, status }],
        question: "hi",
      }),
      false,
    );
  assert.equal(
    canSendAttachments({
      ...base,
      entries: [{ kind: "document", status: "ready" }],
    }),
    false,
  );
  assert.equal(
    canSendAttachments({
      ...base,
      entries: [{ kind: "document", status: "ready" }],
      question: "欧姆定律",
      mode: "knowledge",
    }),
    true,
  );
  assert.equal(
    canSendAttachments({
      ...base,
      entries: [],
      imageConsent: false,
      question: "纯文本",
    }),
    true,
  );
});

test("真实React组件保留附件入口、历史预览及删除资料提示，文件名被转义", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { ChatComposer, MessageAttachments } = await vite.ssrLoadModule(
    "/src/components/ChatComposer.jsx",
  );
  const render = (C, p) => renderToStaticMarkup(React.createElement(C, p));
  const html = render(ChatComposer, {
    question: "",
    setQuestion() {},
    mode: "chat",
    busy: false,
    onSend() {},
  });
  assert.match(html, /Ctrl\+V/);
  assert.match(html, /type="file"/);
  assert.match(html, /multiple/);
  assert.match(html, /type="button"[^>]*><svg[^]*添加附件/);
  assert.match(html, /type="submit"[^>]*disabled/);
  const busyProps = {
    question: "保留的问题",
    setQuestion() {},
    mode: "chat",
    busy: true,
    onSend() {},
  };
  assert.match(render(ChatComposer, busyProps), /回答中…/);
  for (const busyLabel of ["切换中…", "删除中…"]) {
    const waiting = render(ChatComposer, { ...busyProps, busyLabel });
    assert.match(waiting, new RegExp(busyLabel));
    assert.doesNotMatch(waiting, /回答中…/);
    assert.match(waiting, /type="submit"[^>]*disabled/);
    assert.match(waiting, /<textarea[^>]*disabled/);
  }
  const history = render(MessageAttachments, {
    items: [
      {
        id: "a",
        filename: "<script>bad</script>.png",
        kind: "image",
        url: "/api/chat-attachments/a/content",
        available: true,
      },
      {
        id: "b",
        filename: "旧资料",
        kind: "document",
        doc_id: null,
        available: false,
      },
    ],
    onReuse() {},
  });
  assert.match(history, /再次附加/);
  assert.match(history, /资料已删除/);
  assert.ok(history.includes("&lt;script&gt;"));
  assert.ok(!history.includes("<script>"));
  assert.ok(history.includes("/api/chat-attachments/a/content"));
});
