import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  bankFixture,
  extracted,
  sourceText,
  settings,
  until,
} from "./helpers/question-bank.mjs";
import {
  planLongQuestionBankVolumes,
  registerLongQuestionBankRoutes,
} from "../server/routes/question-bank-long.mjs";
import { BANK_LIMITS } from "../server/question-bank.mjs";
import { HttpError } from "../server/security.mjs";

const good = (r) => {
  assert.ok(r.status >= 200 && r.status < 300, JSON.stringify(r.data));
  return r.data;
};
const route = (id) => `/question-bank-long-runs/${id}`;
function document(f, pages = [sourceText]) {
  const id = randomUUID();
  f.db
    .prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)")
    .run(id, "alice", "合成混合页.pdf", pages.join("\n"), "fixture");
  const insert = f.db.prepare(
    "INSERT INTO document_pages(doc_id,page_number,body,blocks) VALUES(?,?,?,'[]')",
  );
  pages.forEach((text, i) => insert.run(id, i + 1, text));
  return id;
}
const create = (f, id, extra = {}) =>
  f.request("/question-bank-long-runs", "POST", {
    request_id: randomUUID(),
    name: "分段合成题库",
    format: "ai",
    document_id: id,
    ...extra,
  });
const advance = (f, run, extra = {}) =>
  f.request(`${route(run.id)}/advance`, "POST", {
    expected_part: run.completed_parts + 1,
    confirm_model: true,
    ...extra,
  });
const read = async (f, run) => good(await f.request(route(run.id)));
const bankCount = (f) =>
  f.db.prepare("SELECT count(*) n FROM question_banks").get().n;
const sample = { ...extracted, source_quote: sourceText };
const plain = "这是一段不包含题目的课程说明。";

test("长题库完成与状态重放不曝光；实际打开答案才升级活跃会话", async t => {
  const f = await bankFixture(t); good(await f.enable());
  const run = good(await advance(f, good(await create(f, document(f)))));
  const exposureCount = () => f.db.prepare("SELECT count(*) n FROM practice_answer_exposures").get().n;
  assert.equal(exposureCount(), 0);
  assert.doesNotMatch(JSON.stringify(run), /"answer"|"explanation"|"questions"/);
  await read(f, run); good(await f.request("/question-bank-long-runs"));
  assert.equal((await f.request(route(run.id), "GET", undefined, "bob")).status, 404);
  assert.equal(exposureCount(), 0);
  const bank = good(await f.request(`/question-banks/${run.bank_ids[0]}`));
  assert.ok(exposureCount() > 0);
  const q = good(await f.approve(bank.questions[0]));
  const session = good(await f.request(`/question-banks/${bank.id}/questions/${q.id}/practice-sessions`, "POST", { request_id: randomUUID(), revision: q.revision }));
  assert.equal(session.observed_assistance, "none");
  await read(f, run);
  assert.equal(good(await f.request(`/practice-sessions/${session.id}`)).observed_assistance, "none");
  assert.equal((await f.request(`/question-banks/${bank.id}`, "GET", undefined, "bob")).status, 404);
  assert.equal(good(await f.request(`/practice-sessions/${session.id}`)).observed_assistance, "none");
  good(await f.request(`/question-banks/${bank.id}`));
  const current = good(await f.request(`/practice-sessions/${session.id}`));
  assert.equal(current.observed_assistance, "answer");
  good(await f.request(`/question-banks/${bank.id}`));
  assert.equal(good(await f.request(`/practice-sessions/${session.id}`)).session_revision, current.session_revision);
});

test("117页混合资料：先预估零调用，无题段跳过，逐段保存且来源页码准确", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const pages = Array.from(
    { length: 117 },
    (_, i) => `${plain.repeat(57)}\n${i === 80 ? sourceText : "本页无习题"}`,
  );
  let run = good(await create(f, document(f, pages)));
  assert.ok(run.total_parts > 2 && run.total_parts <= 24);
  assert.equal(f.state.calls.length, 0);
  f.state.hook = ({ input }) => ({
    questions: input.text.includes(sourceText) ? [sample] : [],
    warnings: [],
  });
  for (let i = 0; i < run.total_parts; i++) {
    run = good(await advance(f, run));
    assert.equal(run.completed_parts, i + 1);
    assert.equal(f.state.calls.length, i + 1);
  }
  assert.equal(run.status, "completed");
  assert.ok(run.skipped_parts > 0);
  assert.equal(run.bank_ids.length, 1);
  const bank = good(await f.request(`/question-banks/${run.bank_ids[0]}`));
  assert.equal(bank.questions.length, 1);
  assert.equal(bank.questions[0].sources[0].page_from, 81);
  assert.equal(bank.questions[0].sources[0].page_to, 81);
  assert.ok(bank.meta.warnings.some((x) => x.includes("未识别")));
  assert.equal((await read(f, run)).completed_parts, run.total_parts);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM ai_call_details").get().n,
    run.total_parts,
  );
});

test("混合页只收录题目；无答案保持空白，跳过目录和残题", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const id = document(f, [
    `目录 第一章\n${sourceText}\n不完整题：请选择……\n${plain}`,
  ]);
  f.state.hook = () => ({
    questions: [{ ...sample, answer: "", answer_quote: "" }],
    warnings: ["未辨认残题已跳过"],
  });
  const run = good(await advance(f, good(await create(f, id))));
  const bank = good(await f.request(`/question-banks/${run.bank_ids[0]}`));
  assert.equal(bank.questions.length, 1);
  assert.equal(bank.questions[0].answer, "");
  assert.match(bank.meta.warnings.join("\n"), /未辨认残题/);
});

test("全程无题正常结束为空，不建空库；空白页零模型调用；纯文本知识可复用", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  f.state.hook = () => ({ questions: [], warnings: [] });
  let run = good(await create(f, document(f, [plain])));
  run = good(await advance(f, run));
  assert.equal(run.status, "empty");
  assert.equal(run.skipped_parts, 1);
  assert.equal(bankCount(f), 0);
  const before = f.state.calls.length;
  const blank = good(await create(f, document(f, ["  ", "\n"])));
  assert.equal(blank.status, "empty");
  assert.equal(blank.total_parts, 0);
  assert.equal(f.state.calls.length, before);
  const text = document(f);
  f.db.prepare("DELETE FROM document_pages WHERE doc_id=?").run(text);
  f.state.hook = () => ({ questions: [sample] });
  run = good(await advance(f, good(await create(f, text))));
  assert.equal(run.status, "completed");
});

test("模型异常不是无题：坏JSON、无依据引文和超时均暂停并保留成功段", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  let run = good(
    await create(f, document(f, [sourceText + plain.repeat(600)])),
  );
  f.state.hook = () => ({ questions: [] });
  run = good(await advance(f, run));
  const checkpoints = run.completed_parts;
  for (const output of [
    '{"questions":[',
    { questions: [{ ...sample, source_quote: "并不在原文中" }] },
    new HttpError(504, "上游超时"),
  ]) {
    f.state.hook = () => {
      if (output instanceof Error) throw output;
      return output;
    };
    const result = await advance(f, run);
    assert.ok(result.status >= 400);
    run = await read(f, run);
    assert.equal(run.status, "paused");
    assert.equal(run.completed_parts, checkpoints);
    assert.equal(run.skipped_parts, 1);
    assert.equal(bankCount(f), 0);
    assert.match(run.error, /未自动重试/);
  }
  f.state.hook = () => ({ questions: [] });
  const calls = f.state.calls.length;
  run = good(await advance(f, run));
  assert.equal(run.completed_parts, checkpoints + 1);
  assert.equal(f.state.calls.length, calls + 1);
});

test("预估/段号幂等：缺少同意或段号、超前段被拒，已保存段不再付费", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const extra = { request_id: randomUUID() },
    doc = document(f, [sourceText + plain.repeat(600)]);
  let run = good(await create(f, doc, extra));
  assert.equal(good(await create(f, doc, extra)).id, run.id);
  assert.equal(
    (await create(f, doc, { ...extra, name: "别的任务" })).status,
    409,
  );
  assert.equal(
    (await advance(f, run, { expected_part: undefined })).status,
    400,
  );
  assert.equal((await advance(f, run, { confirm_model: false })).status, 400);
  assert.equal((await advance(f, run, { expected_part: 2 })).status, 409);
  assert.equal(f.state.calls.length, 0);
  f.state.hook = () => ({ questions: [] });
  run = good(await advance(f, run));
  good(await advance(f, run, { expected_part: 1 }));
  assert.equal(f.state.calls.length, 1);
});

test("并发领取一段只调用一次，处理中不可删除；取消后保留检查点并释放锁", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  let run = good(
    await create(f, document(f, [sourceText + plain.repeat(700)])),
  );
  f.state.hook = () => ({ questions: [] });
  run = good(await advance(f, run));
  let entered = false;
  f.state.hook = ({ signal }) =>
    new Promise((resolve, reject) => {
      entered = true;
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  const controller = new AbortController();
  const waiting = fetch(f.base + "/api" + route(run.id) + "/advance", {
    method: "POST",
    signal: controller.signal,
    headers: {
      Cookie: "study_session=alice",
      "Content-Type": "application/json",
      "X-Study-CSRF": "1",
      Origin: "http://localhost:3200",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify({ expected_part: 2, confirm_model: true }),
  })
    .then((r) => r.text())
    .catch(() => null);
  await until(() => entered);
  assert.equal((await advance(f, run)).status, 409);
  assert.equal((await f.request(route(run.id), "DELETE")).status, 409);
  controller.abort();
  await waiting;
  run = await until(async () => {
    const value = await read(f, run);
    return value.status === "paused" ? value : null;
  });
  assert.equal(run.completed_parts, 1);
  assert.equal(run.skipped_parts, 1);
  assert.match(run.error, /当前段已停止/);
  assert.doesNotMatch(run.error, /草稿保留/);
  f.state.hook = () => ({ questions: [] });
  run = good(await advance(f, run));
  assert.equal(run.completed_parts, 2);
});

test("重启只恢复为暂停，已完成段不丢失也不会后台调模型", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  let run = good(
    await create(f, document(f, [sourceText + plain.repeat(600)])),
  );
  f.state.hook = () => ({ questions: [] });
  run = good(await advance(f, run));
  f.db
    .prepare("UPDATE question_bank_long_runs SET status='running' WHERE id=?")
    .run(run.id);
  // Registration is the same startup recovery used by createApp; routes are inert here.
  registerLongQuestionBankRoutes({
    app: { get() {}, post() {}, delete() {} },
    db: f.db,
    now: () => new Date().toISOString(),
  });
  const recovered = await read(f, run);
  assert.equal(recovered.status, "paused");
  assert.equal(recovered.completed_parts, 1);
  assert.equal(f.state.calls.length, 1);
});

test("资料变化/中间缺页阻止混用，不误当无题跳过", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const doc = document(f, [sourceText, plain, sourceText]);
  let run = good(await create(f, doc));
  f.db
    .prepare(
      "UPDATE document_pages SET body='变更正文' WHERE doc_id=? AND page_number=2",
    )
    .run(doc);
  assert.equal((await advance(f, run)).status, 409);
  assert.equal(f.state.calls.length, 0);
  f.db
    .prepare("DELETE FROM document_pages WHERE doc_id=? AND page_number=2")
    .run(doc);
  const missing = await create(f, doc);
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /缺页不等于/);
  const doc2 = document(f);
  run = good(await create(f, doc2));
  f.db.prepare("UPDATE knowledge SET body='已变更' WHERE id=?").run(doc2);
  assert.equal((await advance(f, run)).status, 409);
});

test("调用期间资料或账号变化，不提交该段", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const doc = document(f),
    run = good(await create(f, doc));
  f.state.hook = () => {
    f.db
      .prepare("UPDATE document_pages SET body=? WHERE doc_id=?")
      .run(sourceText + "版本变化", doc);
    return { questions: [sample] };
  };
  assert.equal((await advance(f, run)).status, 409);
  assert.equal((await read(f, run)).completed_parts, 0);
  const doc2 = document(f),
    next = good(await create(f, doc2));
  f.state.hook = () => {
    f.db.prepare("UPDATE users SET disabled=1 WHERE id='alice'").run();
    return { questions: [sample] };
  };
  assert.equal((await advance(f, next)).status, 401);
  assert.equal(bankCount(f), 0);
});

test("任务按账号隔离，成功段后切换模型被拒而不收费", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const doc = document(f, [sourceText + plain.repeat(600)]);
  let run = good(await create(f, doc));
  assert.equal(
    (await f.request(route(run.id), "GET", undefined, "bob")).status,
    404,
  );
  assert.equal(
    (await f.request(route(run.id), "DELETE", undefined, "bob")).status,
    404,
  );
  assert.equal(
    (
      await f.request(
        `${route(run.id)}/advance`,
        "POST",
        { expected_part: 1, confirm_model: true },
        "bob",
      )
    ).status,
    404,
  );
  assert.equal(
    (await f.request("/question-bank-long-runs", "GET", undefined, "bob")).data
      .length,
    0,
  );
  f.state.hook = () => ({ questions: [] });
  run = good(await advance(f, run));
  good(
    await f.request("/ai/settings", "PUT", {
      ...settings,
      model: "another-synthetic-model",
    }),
  );
  assert.equal((await advance(f, run)).status, 409);
  assert.equal(f.state.calls.length, 1);
  good(await f.enable());
  good(await advance(f, run));
  assert.equal(f.state.calls.length, 2);
});

test("长资料提取超过200题自动分卷，各卷可导出且完成重试零调用", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const questions = Array.from({ length: 241 }, (_, i) => ({
    type: "short_answer",
    stem: `合成测试题${i + 1}：请简述存储器？`,
    options: [],
    answer: "",
    explanation: "",
    tags: [],
    source_quote: `合成测试题${i + 1}：请简述存储器？`,
    answer_quote: "",
  }));
  const text = questions
    .map((q) => q.stem + "\n" + plain.repeat(12))
    .join("\n");
  let run = good(await create(f, document(f, [text])));
  f.state.hook = ({ input }) => ({
    questions: questions.filter((q) => input.text.includes(q.stem)),
  });
  while (!["completed", "empty"].includes(run.status))
    run = good(await advance(f, run));
  assert.equal(run.bank_ids.length, 2);
  let total = 0;
  for (const id of run.bank_ids) {
    const bank = good(await f.request(`/question-banks/${id}`));
    total += bank.questions.length;
    assert.ok(bank.questions.length <= 200);
    assert.equal(bank.meta.volumes, 2);
    const exported = good(await f.request(`/question-banks/${id}/export`));
    assert.ok(
      Buffer.byteLength(JSON.stringify(exported)) <= BANK_LIMITS.payloadBytes,
    );
  }
  assert.equal(total, questions.length);
  const calls = f.state.calls.length;
  good(await advance(f, run));
  assert.equal(f.state.calls.length, calls);
});

test("跨段重复题答案冲突清空标准答案，保留来源供审核", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const quote = sourceText + "\n另一个版本答案：B";
  let run = good(
    await create(
      f,
      document(
        f,
        Array.from({ length: 10 }, () => quote + plain.repeat(50)),
      ),
    ),
  );
  f.state.hook = ({ input }) => ({
    questions: input.text.includes(quote)
      ? [
          {
            ...sample,
            source_quote: quote,
            answer: input.part % 2 ? "A" : "B",
            answer_quote: input.part % 2 ? "答案：A" : "另一个版本答案：B",
          },
        ]
      : [],
  });
  while (!["completed", "empty"].includes(run.status))
    run = good(await advance(f, run));
  const bank = good(await f.request(`/question-banks/${run.bank_ids[0]}`));
  assert.equal(bank.questions.length, 1);
  assert.equal(bank.questions[0].answer, "");
  assert.ok(bank.meta.conflicts > 0);
});

test("最终入库容量不足事务回滚，清理容量后仅重试合并不重新调模型", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const run = good(await create(f, document(f)));
  f.state.hook = () => {
    const add = f.db.prepare("INSERT INTO question_banks VALUES(?,?,?,?,?,?)");
    for (let i = 0; i < 100; i++)
      add.run(`occupied-${i}`, "alice", "占位合成库", "file", "{}", "fixture");
    return { questions: [sample] };
  };
  assert.equal((await advance(f, run)).status, 400);
  const paused = await read(f, run);
  assert.equal(paused.status, "paused");
  assert.equal(paused.completed_parts, 1);
  assert.deepEqual(paused.bank_ids, []);
  assert.equal(bankCount(f), 100);
  f.db.prepare("DELETE FROM question_banks WHERE id='occupied-0'").run();
  const result = good(await advance(f, paused, { confirm_model: false }));
  assert.equal(result.status, "completed");
  assert.equal(f.state.calls.length, 1);
  assert.equal(bankCount(f), 100);
});

test("移除任务清理检查点但不删除结果题库，删除结果不影响完成计数", async (t) => {
  const f = await bankFixture(t);
  good(await f.enable());
  const run = good(await advance(f, good(await create(f, document(f)))));
  good(await f.request(route(run.id), "DELETE"));
  assert.equal(bankCount(f), 1);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM question_bank_long_parts").get().n,
    0,
  );
  assert.equal((await f.request(route(run.id))).status, 404);
  const second = good(await advance(f, good(await create(f, document(f)))));
  good(await f.request(`/question-banks/${second.bank_ids[0]}`, "DELETE"));
  assert.equal((await read(f, second)).completed_parts, second.total_parts);
});

test("完整导出对象按2MiB切卷，题数/长名称/单题过大都受保护", () => {
  const q = {
    ...sample,
    sources: [{ kind: "file", quote: "中".repeat(3500) }],
  };
  const volumes = planLongQuestionBankVolumes(
    Array.from({ length: 210 }, () => q),
    "长名称".repeat(40),
    { warnings: [plain.repeat(500)] },
    "fixture",
  );
  assert.ok(volumes.length > 1);
  for (const bank of volumes) {
    assert.ok(bank.questions.length <= 200);
    assert.ok(bank.name.length <= 120);
    assert.ok(
      Buffer.byteLength(
        JSON.stringify({ schema: "shumei-question-bank-v1", ...bank }),
      ) <= BANK_LIMITS.payloadBytes,
    );
    assert.ok(
      bank.questions.every(
        (v, i) => v.ordinal === i + 1 && v.bank_id === bank.id,
      ),
    );
  }
  assert.throws(
    () =>
      planLongQuestionBankVolumes(
        [{ ...q, sources: [{ quote: "中".repeat(800000) }] }],
        "库",
        {},
        "fixture",
      ),
    /2MiB/,
  );
});
