import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createApp } from "../server/app.mjs";
import { normalizeBase, publicAddress } from "../server/ai.mjs";
import {
  HttpError,
  seal,
  unseal,
  passwordHash,
  passwordMatches,
  studyDay,
} from "../server/security.mjs";
import { chunksOf, termsOf, extractFile } from "../server/knowledge.mjs";
import { zipSync, strToU8 } from "fflate";

const masterKey = randomBytes(32);
const relayCalls = [];
let modelCatalogBlocked = false,
  inferenceBlocked = false;
const { app, db } = createApp({
  dbPath: ":memory:",
  masterKey,
  setupToken: "test-initialization-secret",
  origins: ["http://localhost:3200"],
  registrationOpen: true,
  relayRequest: async (settings, endpoint, payload) => {
    relayCalls.push({ settings, endpoint, payload });
    if (endpoint === "models" && modelCatalogBlocked)
      throw new HttpError(502, "模型目录拒绝访问");
    if (endpoint !== "models" && inferenceBlocked)
      throw new HttpError(502, "聊天接口拒绝访问");
    if (endpoint === "models")
      return { data: [{ id: "study-test" }, { id: "another-model" }] };
    if (payload?.messages?.[0].content.includes("只返回 JSON"))
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "学习研究方法",
                description: "分步实践",
                tasks: ["阅读基础概念", "完成练习"],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 30 },
      };
    if (endpoint === "responses")
      return {
        output: [
          { content: [{ type: "output_text", text: "Responses 回答" }] },
        ],
        usage: { input_tokens: 10, output_tokens: 11 },
      };
    return {
      choices: [
        { message: { content: "依据提供的资料，光合作用需要光能。[1]" } },
      ],
      usage: { prompt_tokens: 15, completion_tokens: 25 },
    };
  },
});
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let adminCookie,
  aliceCookie,
  bobCookie,
  alice,
  bob,
  planId,
  taskId,
  noteId,
  docId,
  conversationId;
async function call(
  path,
  {
    method = "GET",
    body,
    cookie,
    origin = "http://localhost:3200",
    csrf = true,
  } = {},
) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      ...(csrf ? { "X-Study-CSRF": "1" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: r.status,
    data: await r.json(),
    cookie: r.headers.get("set-cookie")?.split(";")[0],
    headers: r.headers,
  };
}
const post = (path, body, cookie) =>
  call(path, { method: "POST", body, cookie });
const credentials = (email) => ({
  name: email.split("@")[0],
  email,
  password: "test-password-long-123",
  consent: true,
});

test("端到端 API / 账号隔离 / 学习闭环 / AI 网关 / RAG", async (t) => {
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
  });
  await t.test("独立健康检查与首次初始化状态", async () => {
    const health = (await call("/health")).data;
    assert.equal(health.ok, true);
    assert.equal(health.documentParser, "mineru-cloud");
    assert.equal(health.localOcr, false);
    assert.equal((await call("/session")).data.initialized, false);
  });
  await t.test("初始化需要本机口令和明确数据记录确认", async () => {
    assert.equal(
      (
        await post("/setup", {
          ...credentials("owner@example.test"),
          setupToken: "wrong",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await post("/setup", {
          ...credentials("owner@example.test"),
          setupToken: "test-initialization-secret",
          consent: false,
        })
      ).status,
      400,
    );
  });
  await t.test("创建一次管理员，后续禁止重复初始化", async () => {
    const r = await post("/setup", {
      ...credentials("owner@example.test"),
      setupToken: "test-initialization-secret",
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.role, "admin");
    assert.match(r.headers.get("set-cookie"), /HttpOnly/);
    adminCookie = r.cookie;
    assert.equal((await post("/setup", {})).status, 409);
  });
  await t.test("注册账号不能提交 role 提权；密码永不回显", async () => {
    const a = await post("/register", {
      ...credentials("alice@example.test"),
      role: "admin",
    });
    const b = await post("/register", credentials("bob@example.test"));
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(a.data.user.role, "user");
    assert.equal(a.data.user.password, undefined);
    alice = a.data.user;
    bob = b.data.user;
    aliceCookie = a.cookie;
    bobCookie = b.cookie;
  });
  await t.test("未登录禁止读数据，普通用户禁止读后台", async () => {
    assert.equal((await call("/workspace")).status, 401);
    assert.equal((await call("/admin", { cookie: aliceCookie })).status, 403);
  });
  await t.test("跨站请求 / 缺少 CSRF 标记均拒绝", async () => {
    assert.equal(
      (
        await call("/plans", {
          method: "POST",
          body: { title: "test" },
          cookie: aliceCookie,
          origin: "https://evil.example",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("/plans", {
          method: "POST",
          body: { title: "test" },
          cookie: aliceCookie,
          csrf: false,
        })
      ).status,
      403,
    );
  });
  await t.test("创建目标任务并验证输入", async () => {
    assert.equal(
      (
        await post(
          "/plans",
          { title: "课程学习", due_date: "2026-02-30" },
          aliceCookie,
        )
      ).status,
      400,
    );
    const p = await post(
      "/plans",
      {
        title: "完成设计课程",
        description: "了解用户研究",
        due_date: "2026-11-10",
      },
      aliceCookie,
    );
    assert.equal(p.status, 201);
    planId = p.data.id;
    const task = await post(
      "/tasks",
      { title: "整理课程提纲", plan_id: planId },
      aliceCookie,
    );
    assert.equal(task.status, 201);
    taskId = task.data.id;
  });
  await t.test("禁止跨账号关联目标和修改任务", async () => {
    assert.equal(
      (await post("/tasks", { title: "bad", plan_id: planId }, bobCookie))
        .status,
      404,
    );
    assert.equal(
      (
        await call(`/tasks/${taskId}`, {
          method: "PATCH",
          body: { status: "done" },
          cookie: bobCookie,
        })
      ).status,
      404,
    );
    assert.equal(
      (await call("/workspace", { cookie: bobCookie })).data.tasks.length,
      0,
    );
  });
  await t.test("任务状态真正持久化", async () => {
    assert.equal(
      (
        await call(`/tasks/${taskId}`, {
          method: "PATCH",
          body: { status: "done" },
          cookie: aliceCookie,
        })
      ).status,
      200,
    );
    assert.equal(
      (await call("/workspace", { cookie: aliceCookie })).data.tasks[0].status,
      "done",
    );
  });
  await t.test("笔记保存、修改、个人隔离", async () => {
    const n = await post(
      "/notes",
      { title: "课程笔记", body: "# 私人笔记内容" },
      aliceCookie,
    );
    noteId = n.data.id;
    assert.equal(
      (
        await call(`/notes/${noteId}`, {
          method: "PATCH",
          body: { title: "新标题", body: "更新正文" },
          cookie: aliceCookie,
        })
      ).status,
      200,
    );
    assert.equal(
      (await call(`/notes/${noteId}`, { method: "DELETE", cookie: bobCookie }))
        .status,
      404,
    );
  });
  await t.test("同一天只能打卡一次", async () => {
    assert.equal(
      (await post("/checkins", { text: "今天学到了设计原则" }, aliceCookie))
        .status,
      201,
    );
    assert.equal((await post("/checkins", {}, aliceCookie)).status, 409);
  });
  await t.test("专注计时以服务器为准且禁止重复开始", async () => {
    const r = await post(
      "/focus/start",
      { label: "课程阅读", seconds: 999999 },
      aliceCookie,
    );
    assert.equal(r.status, 201);
    assert.equal((await post("/focus/start", {}, aliceCookie)).status, 409);
    db.prepare("UPDATE focus SET started_at=? WHERE id=?").run(
      Date.now() - 65000,
      r.data.id,
    );
    const stopped = await post("/focus/stop", { seconds: 999999 }, aliceCookie);
    assert(stopped.data.seconds >= 65 && stopped.data.seconds < 70);
    assert.equal((await post("/focus/stop", {}, aliceCookie)).status, 409);
  });
  await t.test("AI 配置禁止 HTTP / 内网地址", async () => {
    assert.equal(
      (
        await call("/ai/settings", {
          method: "PUT",
          body: {
            base_url: "http://127.0.0.1/v1",
            api_key: "private-key",
            protocol: "chat",
          },
          cookie: aliceCookie,
        })
      ).status,
      400,
    );
  });
  await t.test("AI Key 加密存储且读取接口不泄漏", async () => {
    const r = await call("/ai/settings", {
      method: "PUT",
      body: {
        base_url: "https://relay.example/v1",
        api_key: "private-test-api-key",
        protocol: "chat",
        model: "study-test",
      },
      cookie: aliceCookie,
    });
    assert.equal(r.status, 200);
    const setting = (await call("/ai/settings", { cookie: aliceCookie })).data;
    assert.equal(setting.has_key, true);
    assert.equal(setting.api_key, undefined);
    const encrypted = db
      .prepare("SELECT api_key FROM ai_settings WHERE user_id=?")
      .get(alice.id).api_key;
    assert(!encrypted.includes("private-test-api-key"));
    assert.equal(unseal(encrypted, masterKey), "private-test-api-key");
  });
  await t.test("换站点必须重填 Key，防止旧密钥意外发送", async () => {
    assert.equal(
      (
        await call("/ai/settings", {
          method: "PUT",
          body: { base_url: "https://different.example/v1", protocol: "chat" },
          cookie: aliceCookie,
        })
      ).status,
      400,
    );
  });
  await t.test("模型自动检测使用本人设置", async () => {
    const r = await post("/ai/models", {}, aliceCookie);
    assert.deepEqual(r.data.models, ["another-model", "study-test"]);
    assert.equal(relayCalls.at(-1).settings.key, "private-test-api-key");
  });
  await t.test("聊天测试要求登录和本人已保存的配置", async () => {
    assert.equal((await post("/ai/test", {})).status, 401);
    const count = relayCalls.length;
    assert.equal((await post("/ai/test", {}, bobCookie)).status, 400);
    assert.equal(relayCalls.length, count);
  });
  await t.test(
    "模型目录失败后仍可独立测试聊天，不读取资料或写入对话",
    async () => {
      const conversations = db
        .prepare("SELECT COUNT(*) AS n FROM conversations")
        .get().n;
      const usage = db.prepare("SELECT COUNT(*) AS n FROM ai_usage").get().n;
      modelCatalogBlocked = true;
      try {
        assert.equal((await post("/ai/models", {}, aliceCookie)).status, 502);
        const r = await post(
          "/ai/test",
          {
            question: "私人资料不得发给中转站",
            base_url: "https://untrusted.example",
            model: "override",
          },
          aliceCookie,
        );
        assert.equal(r.status, 200);
        assert.equal(r.data.ok, true);
        assert.equal(r.data.model, "study-test");
        assert.equal(relayCalls.at(-1).settings.key, "private-test-api-key");
        assert.deepEqual(relayCalls.at(-1).payload.messages, [
          { role: "user", content: "Reply only OK." },
        ]);
        assert.equal(
          db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n,
          conversations,
        );
        assert.equal(
          db.prepare("SELECT COUNT(*) AS n FROM ai_usage").get().n,
          usage + 1,
        );
        assert.equal(
          db
            .prepare("SELECT success FROM ai_usage ORDER BY rowid DESC LIMIT 1")
            .get().success,
          1,
        );
      } finally {
        modelCatalogBlocked = false;
      }
    },
  );
  await t.test("聊天测试失败记失败用量且释放并发锁", async () => {
    inferenceBlocked = true;
    try {
      const r = await post("/ai/test", {}, aliceCookie);
      assert.equal(r.status, 502);
      assert.equal(
        db
          .prepare("SELECT success FROM ai_usage ORDER BY rowid DESC LIMIT 1")
          .get().success,
        0,
      );
    } finally {
      inferenceBlocked = false;
    }
    assert.equal((await post("/ai/test", {}, aliceCookie)).status, 200);
  });
  await t.test("知识库空命中不会外调 AI", async () => {
    const n = relayCalls.length;
    const r = await post(
      "/ai/chat",
      { question: "量子色动力学", mode: "knowledge" },
      bobCookie,
    );
    assert.equal(r.status, 200);
    assert.match(r.data.content, /未调用外部 AI/);
    assert.equal(relayCalls.length, n);
  });
  await t.test("文档分片检索及中文命中", async () => {
    const r = await post(
      "/knowledge",
      {
        title: "生物学.md",
        body: "光合作用是植物利用光能将二氧化碳和水转化为有机物，并释放氧气的过程。叶绿体是光合作用的主要场所。",
      },
      aliceCookie,
    );
    assert.equal(r.status, 201);
    docId = r.data.id;
    const result = await post(
      "/knowledge/search",
      { question: "光合作用" },
      aliceCookie,
    );
    assert(result.data.sources.length > 0);
    assert.equal(result.data.sources[0].title, "生物学.md");
  });
  await t.test("知识库正文、检索和删除均隔离", async () => {
    assert.equal(
      (await call(`/knowledge/${docId}`, { cookie: bobCookie })).status,
      404,
    );
    assert.equal(
      (await post("/knowledge/search", { question: "光合作用" }, bobCookie))
        .data.sources.length,
      0,
    );
    assert.equal(
      (
        await call(`/knowledge/${docId}`, {
          method: "DELETE",
          cookie: bobCookie,
        })
      ).status,
      404,
    );
  });
  await t.test("知识库问答强制先检索，响应携带原文出处", async () => {
    const r = await post(
      "/ai/chat",
      { question: "光合作用需要什么？", mode: "knowledge" },
      aliceCookie,
    );
    assert.equal(r.status, 200);
    assert(r.data.sources.length > 0);
    assert.match(relayCalls.at(-1).payload.messages.at(-1).content, /叶绿体/);
    conversationId = r.data.conversation_id;
  });
  await t.test("跨账号读取或续写对话均拒绝", async () => {
    assert.equal(
      (await call(`/conversations/${conversationId}`, { cookie: bobCookie }))
        .status,
      404,
    );
    assert.equal(
      (
        await post(
          "/ai/chat",
          { question: "继续", conversation_id: conversationId },
          bobCookie,
        )
      ).status,
      404,
    );
  });
  await t.test("Responses 协议适配及 token 统计", async () => {
    await call("/ai/settings", {
      method: "PUT",
      body: {
        base_url: "https://relay.example/v1",
        protocol: "responses",
        model: "study-test",
      },
      cookie: aliceCookie,
    });
    const r = await post("/ai/chat", { question: "你好" }, aliceCookie);
    assert.equal(r.data.content, "Responses 回答");
    assert.equal(relayCalls.at(-1).endpoint, "responses");
    assert.equal(relayCalls.at(-1).payload.store, false);
  });
  await t.test("AI 计划只生成草稿，不自动创建记录", async () => {
    await call("/ai/settings", {
      method: "PUT",
      body: {
        base_url: "https://relay.example/v1",
        protocol: "chat",
        model: "study-test",
      },
      cookie: aliceCookie,
    });
    const before = (await call("/workspace", { cookie: aliceCookie })).data
      .plans.length;
    const r = await post(
      "/ai/chat",
      { question: "帮我安排学习研究方法", mode: "plan" },
      aliceCookie,
    );
    assert.equal(
      (await call("/workspace", { cookie: aliceCookie })).data.plans.length,
      before,
    );
    const plan = JSON.parse(r.data.content);
    assert.equal((await post("/plans/import", plan, aliceCookie)).status, 201);
    assert.equal(
      (await call("/workspace", { cookie: aliceCookie })).data.plans.length,
      before + 1,
    );
  });
  await t.test("计划导入验证和原子性", async () => {
    const before = db.prepare("SELECT count(*) AS n FROM plans").get().n;
    assert.equal(
      (
        await post(
          "/plans/import",
          { title: "bad", tasks: ["valid", ""] },
          aliceCookie,
        )
      ).status,
      400,
    );
    assert.equal(db.prepare("SELECT count(*) AS n FROM plans").get().n, before);
  });
  await t.test("管理员可读使用记录但不能获取私人正文或 Key", async () => {
    const r = await call("/admin", { cookie: adminCookie });
    assert.equal(r.status, 200);
    assert(r.data.users.some((u) => u.id === alice.id));
    assert(r.data.usage.length >= 3);
    const all = JSON.stringify(r.data);
    assert(!all.includes("private-test-api-key"));
    assert(!all.includes("叶绿体"));
    assert(!all.includes("更新正文"));
    assert(r.data.plans.some((p) => p.title === "完成设计课程"));
  });
  await t.test("导出仅包含当前用户数据，不包含密钥密码", async () => {
    const r = await call("/export", { cookie: aliceCookie });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.id, alice.id);
    assert(r.data.knowledge.some((d) => d.id === docId));
    assert(!JSON.stringify(r.data).includes("private-test-api-key"));
    assert.equal(r.data.user.password, undefined);
    assert(r.data.tasks.every((t) => t.user_id === alice.id));
  });
  await t.test("删除目标不误删任务，解除关联", async () => {
    assert.equal(
      (
        await call(`/plans/${planId}`, {
          method: "DELETE",
          cookie: aliceCookie,
        })
      ).status,
      200,
    );
    assert.equal(
      db.prepare("SELECT plan_id FROM tasks WHERE id=?").get(taskId).plan_id,
      null,
    );
  });
  await t.test("删除知识文档级联清理片段", async () => {
    await call(`/knowledge/${docId}`, {
      method: "DELETE",
      cookie: aliceCookie,
    });
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM chunks WHERE doc_id=?").get(docId)
        .n,
      0,
    );
  });
  await t.test("停用用户即时撤销已有会话", async () => {
    assert.equal(
      (
        await call(`/admin/users/${bob.id}`, {
          method: "PATCH",
          body: { disabled: true },
          cookie: adminCookie,
        })
      ).status,
      200,
    );
    assert.equal((await call("/workspace", { cookie: bobCookie })).status, 401);
  });
  await t.test("退出登录使原会话无效", async () => {
    assert.equal((await post("/logout", {}, aliceCookie)).status, 200);
    assert.equal(
      (await call("/workspace", { cookie: aliceCookie })).status,
      401,
    );
  });
});

test("公网地址校验与 API 根路径规范化", () => {
  for (const value of [
    "http://example.com/v1",
    "https://localhost/v1",
    "https://127.0.0.1/v1",
    "https://10.0.0.1/v1",
    "https://[::1]/v1",
    "https://user:pass@example.com",
    "https://example.com/?key=secret",
  ])
    assert.throws(() => normalizeBase(value));
  assert.equal(
    normalizeBase("https://relay.example/custom/v1/chat/completions"),
    "https://relay.example/custom/v1",
  );
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
    "fc00::1",
  ])
    assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress("8.8.8.8"), true);
});
test("加密完整性、密码哈希及北京时间日期", async () => {
  const encrypted = seal("secret", masterKey);
  assert.equal(unseal(encrypted, masterKey), "secret");
  assert.throws(() => unseal(encrypted, randomBytes(32)));
  const p = await passwordHash("a secure password");
  assert(await passwordMatches("a secure password", p));
  assert.equal(await passwordMatches("wrong", p), false);
  assert.equal(studyDay(new Date("2026-10-02T17:00:00Z")), "2026-10-03");
});
test("分片重叠及中英文检索词", () => {
  const chunks = chunksOf("a".repeat(1600));
  assert.equal(chunks.length, 2);
  assert(termsOf("学习方法 Graph theory").includes("学习"));
  assert(termsOf("Graph theory").includes("graph"));
});
test("TXT/Markdown/DOCX 真实解析（不是文件名占位）", async () => {
  const content = "## 知识点\n光合作用需要光能和叶绿体。";
  assert.equal(
    await extractFile("课件.md", Buffer.from(content).toString("base64")),
    content,
  );
  const archive = zipSync({
    "word/document.xml": strToU8(
      '<?xml version="1.0"?><w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>DOCX 文档解析成功</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  assert.match(
    await extractFile("课件.docx", Buffer.from(archive).toString("base64")),
    /DOCX 文档解析成功/,
  );
  await assert.rejects(extractFile("malware.exe", "YWJj"));
});
function simplePDF() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = "BT /F1 16 Tf 50 700 Td (Photosynthesis uses sunlight.) Tj ET";
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((s, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${s}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}
test("旧 PDF 导入入口明确引导到云端，不再本地提取", async () => {
  await assert.rejects(
    extractFile("reference.pdf", simplePDF().toString("base64")),
    /MinerU 云端上传/,
  );
});
