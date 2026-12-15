import test from "node:test";
import assert from "node:assert/strict";
import { fixture, png } from "./helpers/document-v2.mjs";
import { HttpError } from "../server/security.mjs";

const setup = async (f, protocol = "chat") => {
  const r = await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1",
    api_key: "fixture-key",
    model: "fixture-vision",
    protocol,
  });
  assert.equal(r.status, 200);
};
const image = async (f) => {
  const r = await f.request("/chat-attachments", "POST", {
    kind: "image",
    filename: "粘贴的题目.png",
    base64: png().toString("base64"),
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
};
const chatBody = (a) => ({
  question: "请引导我做这道题",
  attachment_ids: [a.id],
  imageConsent: true,
  visionConfirmed: true,
});
const answer = (_settings, path) =>
  path === "responses"
    ? {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              { type: "output_text", text: "先找出题目的已知量 [1]。" },
            ],
          },
        ],
      }
    : {
        choices: [{ message: { content: "先找出题目的已知量 [1]。" } }],
        usage: { prompt_tokens: 6, completion_tokens: 6 },
      };

test("图片上传验证实际内容、权限、CSRF，并通过私有URL预览", async (t) => {
  const f = await fixture(t);
  const a = await image(f);
  assert.equal(a.mime, "image/png");
  assert.equal(a.base64, undefined);
  assert.equal(a.bytes, undefined);
  const result = await f.request(a.url.slice(4));
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, png());
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    (await f.request(a.url.slice(4), "GET", undefined, "bob")).status,
    404,
  );
  assert.equal(
    (await f.request(a.url.slice(4), "GET", undefined, "anonymous")).status,
    401,
  );
  assert.equal(
    (await f.request(`/chat-attachments/${a.id}`, "DELETE", undefined, "bob"))
      .status,
    404,
  );
  assert.equal(
    (
      await f.request("/chat-attachments", "POST", { kind: "image" }, "alice", {
        "X-Study-CSRF": "0",
      })
    ).status,
    403,
  );
  assert.equal(
    (await f.request(`/chat-attachments/${a.id}`, "DELETE")).status,
    200,
  );
  assert.equal((await f.request(a.url.slice(4))).status, 404);
});

test("拒绝伪装图片、非法编码、过大图片和SVG/GIF", async (t) => {
  const f = await fixture(t);
  for (const base64 of [
    Buffer.from("<svg onload='bad'>test</svg>").toString("base64"),
    Buffer.from("GIF89a" + "a".repeat(20)).toString("base64"),
    png().subarray(0, 33).toString("base64"),
  ]) {
    assert.equal(
      (
        await f.request("/chat-attachments", "POST", {
          kind: "image",
          filename: "fake.png",
          base64,
        })
      ).status,
      415,
    );
  }
  assert.equal(
    (
      await f.request("/chat-attachments", "POST", {
        kind: "image",
        filename: "x.png",
        base64: "ab??",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.request("/chat-attachments", "POST", {
        kind: "image",
        filename: "x.png",
        base64: Buffer.alloc(4 * 1024 ** 2 + 1).toString("base64"),
      })
    ).status,
    413,
  );
});

test("每轮数量、跨账号和模式检查发生在模型调用之前", async (t) => {
  let calls = 0;
  const f = await fixture(t, {
    relay: (...args) => {
      calls++;
      return answer(...args);
    },
  });
  const a = await image(f);
  assert.equal(
    (await f.request("/ai/chat", "POST", chatBody(a), "bob")).status,
    404,
  );
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        attachment_ids: [a.id, a.id],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        attachment_ids: Array(6).fill(a.id),
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        attachment_ids: "not-list",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        attachment_ids: [{}],
      })
    ).status,
    400,
  );
  assert.equal(
    (await f.request("/ai/chat", "POST", { ...chatBody(a), mode: "plan" }))
      .status,
    400,
  );
  const imgs = [a, await image(f), await image(f), await image(f)];
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        attachment_ids: imgs.map((x) => x.id),
      })
    ).status,
    400,
  );
  assert.equal(calls, 0);
});

test("仅有图片也能提问，但必须显式确认图片发送及模型能力", async (t) => {
  let calls = 0;
  const f = await fixture(t, {
    relay: (...args) => {
      calls++;
      return answer(...args);
    },
  });
  await setup(f);
  const a = await image(f);
  for (const consent of [
    { imageConsent: false },
    { visionConfirmed: false },
    { imageConsent: "true" },
  ]) {
    assert.equal(
      (await f.request("/ai/chat", "POST", { ...chatBody(a), ...consent }))
        .status,
      412,
    );
  }
  assert.equal(calls, 0);
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        question: "",
        mode: "knowledge",
      })
    ).status,
    400,
  );
  const r = await f.request("/ai/chat", "POST", {
    ...chatBody(a),
    question: "",
  });
  assert.equal(r.status, 200);
  assert.equal(calls, 1);
  const history = (await f.request(`/conversations/${r.data.conversation_id}`))
    .data;
  assert.match(history[0].content, /识别所附图片/);
  assert.equal(history[0].attachments.length, 1);
});

test("Chat和Responses多模态适配；历史不落Base64，追问不隐式重发图片", async (t) => {
  for (const protocol of ["chat", "responses"])
    await t.test(protocol, async (t) => {
      const calls = [];
      const f = await fixture(t, {
        relay: (...args) => {
          calls.push(args);
          return answer(...args);
        },
      });
      await setup(f, protocol);
      const a = await image(f);
      const r = await f.request("/ai/chat", "POST", chatBody(a));
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const encoded = "data:image/png;base64," + png().toString("base64");
      assert.ok(JSON.stringify(calls[0][2]).includes(encoded));
      const history = (
        await f.request(`/conversations/${r.data.conversation_id}`)
      ).data;
      assert.equal(history[0].attachments[0].id, a.id);
      assert.equal(history[1].attachments.length, 0);
      assert.ok(!JSON.stringify(history).includes("base64"));
      assert.ok(
        !JSON.stringify(f.db.prepare("SELECT * FROM messages").all()).includes(
          "base64",
        ),
      );
      const follow = await f.request("/ai/chat", "POST", {
        question: "下一步呢",
        conversation_id: r.data.conversation_id,
      });
      assert.equal(follow.status, 200);
      assert.ok(!JSON.stringify(calls[1][2]).includes("base64"));
      const again = await f.request("/ai/chat", "POST", {
        ...chatBody(a),
        conversation_id: r.data.conversation_id,
      });
      assert.equal(again.status, 200);
      assert.ok(JSON.stringify(calls[2][2]).includes(encoded));
      assert.equal(
        (await f.request("/ai/chat", "POST", chatBody(a))).status,
        409,
      );
      assert.equal(
        (await f.request(`/chat-attachments/${a.id}`, "DELETE")).status,
        409,
      );
      assert.equal(
        (await f.request(`/conversations/${r.data.conversation_id}`, "DELETE"))
          .status,
        200,
      );
      assert.equal((await f.request(a.url.slice(4))).status, 404);
      assert.equal(
        f.db.prepare("SELECT count(*) n FROM message_attachments").get().n,
        0,
      );
    });
});

test("模型失败保留待发送附件，失败请求计入额度，重试可成功", async (t) => {
  let fail = true;
  const f = await fixture(t, {
    relay: (...args) => {
      if (fail) throw new HttpError(502, "fixture relay failed");
      return answer(...args);
    },
  });
  await setup(f);
  const a = await image(f);
  assert.equal((await f.request("/ai/chat", "POST", chatBody(a))).status, 502);
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages").get().n, 0);
  assert.equal(
    f.db
      .prepare("SELECT conversation_id FROM chat_attachments WHERE id=?")
      .get(a.id).conversation_id,
    null,
  );
  assert.equal((await f.request("/ai/budget")).data.used, 1);
  fail = false;
  assert.equal((await f.request("/ai/chat", "POST", chatBody(a))).status, 200);
  assert.equal((await f.request("/ai/budget")).data.used, 2);
});

test("模型处理中阻止删除对话与附件；未选择的图片不进入请求", async (t) => {
  let release, started;
  const ready = new Promise((r) => {
    started = r;
  });
  const gate = new Promise((r) => {
    release = r;
  });
  const f = await fixture(t, {
    relay: async (...args) => {
      started();
      await gate;
      return answer(...args);
    },
  });
  await setup(f);
  const a = await image(f);
  f.db
    .prepare("INSERT INTO conversations VALUES(?,?,?,?)")
    .run("active", "alice", "active", new Date().toISOString());
  const pending = f.request("/ai/chat", "POST", {
    ...chatBody(a),
    conversation_id: "active",
  });
  await ready;
  try {
    assert.equal(
      (await f.request(`/chat-attachments/${a.id}`, "DELETE")).status,
      409,
    );
    assert.equal(
      (await f.request("/conversations/active", "DELETE")).status,
      409,
    );
    assert.equal(
      (await f.request("/ai/chat", "POST", chatBody(a))).status,
      409,
    );
  } finally {
    release();
  }
  assert.equal((await pending).status, 200);
});

const book = async (f, title, body, uid = "alice") => {
  const r = await f.request("/knowledge", "POST", { title, body }, uid);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
};
const link = async (f, doc_id, uid = "alice") => {
  const r = await f.request(
    "/chat-attachments",
    "POST",
    { kind: "document", doc_id },
    uid,
  );
  return r;
};

test("资料附件限定检索范围、保留引用；删除对话不删除知识库资料", async (t) => {
  const calls = [];
  const f = await fixture(t, {
    relay: (...args) => {
      calls.push(args);
      return answer(...args);
    },
  });
  await setup(f);
  const id = await book(
    f,
    "电路教材",
    "欧姆定律用于计算电流，公式是电流等于电压除以电阻。串联电路中电流处处相等。",
  );
  const other = await book(
    f,
    "另一份不应命中的教材",
    "欧姆定律用于计算电流，秘密哨兵OTHER_BOOK_ONLY。",
  );
  const a = (await link(f, id)).data;
  assert.equal((await link(f, id, "bob")).status, 404);
  const r = await f.request("/ai/chat", "POST", {
    question: "欧姆定律",
    mode: "chat",
    attachment_ids: [a.id],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.sources.length);
  assert.ok(r.data.sources.every((x) => x.doc_id === id));
  assert.ok(!JSON.stringify(calls).includes("OTHER_BOOK_ONLY"));
  assert.ok(!r.data.sources.some((x) => x.doc_id === other));
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        question: "欧姆定律",
        attachment_ids: [a.id],
        conversation_id: r.data.conversation_id,
        retrieval_mode: "library",
      })
    ).status,
    400,
  );
  await f.request(`/conversations/${r.data.conversation_id}`, "DELETE");
  assert.equal((await f.request(`/knowledge/${id}`)).status, 200);
});

test("资料无命中时不调用模型、不扩大到其他书；多书缺片段不生成比较", async (t) => {
  let calls = 0;
  const f = await fixture(t, {
    relay: (...args) => {
      calls++;
      return answer(...args);
    },
  });
  const id = await book(
    f,
    "电路",
    "电流和电压之间的关系由欧姆定律描述。电阻阻碍电流。",
  );
  const other = await book(
    f,
    "微积分",
    "定积分表示曲线与坐标轴之间的有向面积。定积分具有可加性。",
  );
  const a = (await link(f, id)).data;
  const b = (await link(f, other)).data;
  const r = await f.request("/ai/chat", "POST", {
    question: "定积分",
    attachment_ids: [a.id],
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.sources.length, 0);
  assert.match(r.data.content, /未调用外部 AI/);
  const compare = await f.request("/ai/chat", "POST", {
    question: "欧姆定律",
    attachment_ids: [a.id, b.id],
    conversation_id: r.data.conversation_id,
  });
  assert.equal(compare.status, 200);
  assert.match(compare.data.content, /暂不生成跨书比较/);
  assert.equal(calls, 0);
});

test("已删除资料显示失效且不再发送；导出含关联元数据而非图片字节", async (t) => {
  const f = await fixture(t, { relay: answer });
  await setup(f);
  const id = await book(
    f,
    "电流教材",
    "电流的大小由电压和电阻决定，欧姆定律给出两者关系。",
  );
  const a = (await link(f, id)).data;
  const img = await image(f);
  const r = await f.request("/ai/chat", "POST", {
    ...chatBody(img),
    question: "电流",
    attachment_ids: [a.id, img.id],
  });
  assert.equal(r.status, 200);
  await f.request(`/knowledge/${id}`, "DELETE");
  const history = (await f.request(`/conversations/${r.data.conversation_id}`))
    .data;
  assert.equal(history[0].attachments[0].available, false);
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        question: "电流",
        attachment_ids: [a.id],
        conversation_id: r.data.conversation_id,
      })
    ).status,
    410,
  );
  const exported = (await f.request("/export")).data;
  assert.equal(exported.chat_attachments.length, 2);
  assert.equal(exported.message_attachments.length, 2);
  assert.ok(!JSON.stringify(exported).includes(png().toString("base64")));
  assert.equal(
    (await f.request("/export", "GET", undefined, "bob")).data.chat_attachments
      .length,
    0,
  );
});

test("未发送附件24小时过期并懒清理，账号存储额度限制且删除账号级联清理", async (t) => {
  const f = await fixture(t);
  const old = await image(f);
  f.db
    .prepare("UPDATE chat_attachments SET created_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", old.id);
  assert.equal((await f.request(old.url.slice(4))).status, 410);
  const current = await image(f);
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM chat_attachments WHERE id=?")
      .get(old.id).n,
    0,
  );
  f.db
    .prepare("UPDATE chat_attachments SET size=? WHERE id=?")
    .run(128 * 1024 ** 2, current.id);
  assert.equal(
    (
      await f.request("/chat-attachments", "POST", {
        kind: "image",
        filename: "x.png",
        base64: png().toString("base64"),
      })
    ).status,
    413,
  );
  f.db.prepare("DELETE FROM users WHERE id='alice'").run();
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM chat_attachments").get().n,
    0,
  );
});
