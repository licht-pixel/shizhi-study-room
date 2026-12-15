import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { HttpError } from "../server/security.mjs";
import {
  videoFixture,
  sampleSegments,
  fakeAnswer,
  modelSettings,
} from "./helpers/video-notes.mjs";
const ok = (r) => {
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const start = (f, id, uid) =>
  f.request(`/video-notes/${id}/start`, "POST", { aiConsent: true }, uid);

test("b23.tv的BV链接可创建任务，转录、回看及附加来源统一使用标准地址", async (t) => {
  const f = await videoFixture(t);
  const canonical = "https://www.bilibili.com/video/BV1xZ421M7hd/";
  const job = await f.create({ kind: "url", url: "https://b23.tv/BV1xZ421M7hd" });
  assert.equal(job.source_url, canonical);
  assert.equal(ok(await f.request(`/video-notes/${job.id}`)).source_url, canonical);
  f.state.transcribeHook = (input) => {
    assert.equal(input.input, canonical);
  };
  ok(await f.enable());
  ok(await start(f, job.id));
  const done = await f.until(job.id);
  assert.equal(done.source_url, canonical);
  assert.equal(f.state.transcriptions, 1);
  for (const kind of ["subtitles", "local"]) {
    const attached = await f.create({
      kind,
      url: "https://b23.tv/BV1xZ421M7hd/?p=3&share_source=copy_web",
      filename: "sample.mp4",
      size: 32,
    });
    assert.equal(attached.source_url, canonical + "?p=3");
  }
});
test("字幕→AI笔记→基于笔记提炼重点→导出/保存，真实时间不取模型值", async (t) => {
  const f = await videoFixture(t);
  ok(await f.enable());
  const job = await f.create();
  ok(await start(f, job.id));
  const out = await f.until(job.id);
  assert.deepEqual(
    f.state.calls.map((x) => x.stage),
    ["notes", "highlights"],
  );
  assert.equal(out.result.points[0].ranges[0].start, 2.25);
  assert.equal(out.result.points[0].quote, sampleSegments[0].text);
  assert.equal(f.state.transcriptions, 0);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM ai_usage WHERE success=1").get().n,
    2,
  );
  assert.deepEqual(
    f.db
      .prepare("SELECT stage FROM ai_call_details ORDER BY rowid")
      .all()
      .map((x) => x.stage),
    ["video-notes", "video-highlights"],
  );
  const exported = ok(await f.request(`/video-notes/${job.id}/export`));
  assert.match(exported.toString(), /学习重点/);
  const structured = ok(
    await f.request(`/video-notes/${job.id}/export?format=json`),
  );
  assert.equal(structured.segments.length, 3);
  assert.equal(structured.user_id, undefined);
  const saved = ok(await f.request(`/video-notes/${job.id}/save`, "POST", {}));
  assert.equal(
    ok(await f.request(`/video-notes/${job.id}/save`, "POST", {})).id,
    saved.id,
  );
  assert.equal(f.db.prepare("SELECT count(*) n FROM notes").get().n, 1);
  ok(await f.request(`/video-notes/${job.id}`, "DELETE"));
  assert.ok(f.db.prepare("SELECT id FROM notes WHERE id=?").get(saved.id));
});
test("身份隔离、CSRF、来源、同意确认及无AI配置门禁", async (t) => {
  const f = await videoFixture(t),
    job = await f.create();
  assert.equal((await start(f, job.id)).status, 400);
  ok(await f.enable());
  assert.equal(
    (await f.request(`/video-notes/${job.id}/start`, "POST", {})).status,
    400,
  );
  for (const suffix of ["", "/export", "/media"])
    assert.equal(
      (
        await f.request(
          `/video-notes/${job.id}${suffix}`,
          "GET",
          undefined,
          "bob",
        )
      ).status,
      404,
    );
  for (const suffix of ["/start", "/cancel", "/save"])
    assert.equal(
      (
        await f.request(
          `/video-notes/${job.id}${suffix}`,
          "POST",
          { aiConsent: true },
          "bob",
        )
      ).status,
      404,
    );
  assert.equal(
    (await f.request(`/video-notes/${job.id}`, "DELETE", undefined, "bob"))
      .status,
    404,
  );
  assert.equal(
    (await f.request("/video-notes", "GET", undefined, "missing")).status,
    401,
  );
  assert.equal(
    (
      await f.request("/video-notes", "POST", {}, "alice", {
        "X-Study-CSRF": "",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request("/video-notes", "POST", {}, "alice", {
        Origin: "https://wrong.invalid",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request("/video-notes", "POST", {
        kind: "url",
        url: "http://127.0.0.1",
      })
    ).status,
    422,
  );
  assert.equal(ok(await f.request("/health")).videoNoteSchema, 1);
});
test("分块上传、偏移校验、取消后续传、本地Range回放及转录复用", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  const data = Buffer.from("0123456789abcdefghijklmnop"),
    job = await f.create({
      kind: "local",
      filename: "sample.mp4",
      size: data.length,
    });
  assert.equal((await start(f, job.id)).status, 409);
  assert.equal(
    (
      await f.request(
        `/video-notes/${job.id}/content?offset=1`,
        "PUT",
        data.subarray(0, 10),
      )
    ).status,
    409,
  );
  ok(
    await f.request(
      `/video-notes/${job.id}/content?offset=0`,
      "PUT",
      data.subarray(0, 10),
    ),
  );
  ok(await f.request(`/video-notes/${job.id}/cancel`, "POST", {}));
  ok(
    await f.request(
      `/video-notes/${job.id}/content?offset=10`,
      "PUT",
      data.subarray(10),
    ),
  );
  const range = await f.request(
    `/video-notes/${job.id}/media`,
    "GET",
    undefined,
    "alice",
    { Range: "bytes=3-8" },
  );
  assert.equal(range.status, 206);
  assert.equal(range.data.toString(), "345678");
  assert.equal(range.headers.get("content-range"), `bytes 3-8/${data.length}`);
  assert.equal(
    (
      await f.request(
        `/video-notes/${job.id}/media`,
        "GET",
        undefined,
        "alice",
        { Range: "bytes=99-" },
      )
    ).status,
    416,
  );
  assert.equal(
    (await f.request(`/video-notes/${job.id}/media`, "GET", undefined, "bob"))
      .status,
    404,
  );
  f.state.hook = () => "broken-json";
  ok(await start(f, job.id));
  let out = await f.until(job.id, "failed");
  assert.equal(out.segments.length, 3);
  assert.equal(f.state.transcriptions, 1);
  f.state.hook = null;
  ok(await start(f, job.id));
  out = await f.until(job.id);
  assert.equal(f.state.transcriptions, 1);
  assert.equal(out.result.points.length, 3);
});
test("取消在途AI不会被迟到结果覆盖，重复开始不重复扣用量", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let release;
  const gate = new Promise((r) => (release = r));
  f.state.hook = async () => {
    await gate;
  };
  const job = await f.create();
  ok(await start(f, job.id));
  await f.until(job.id, "notes");
  ok(await start(f, job.id));
  ok(await f.request(`/video-notes/${job.id}/cancel`, "POST", {}));
  release();
  await new Promise((r) => setTimeout(r, 80));
  const out = ok(await f.request(`/video-notes/${job.id}`));
  assert.equal(out.status, "cancelled");
  assert.equal(out.result, null);
  assert.equal(f.state.calls.length, 1);
});
test("虚构原文或时间依据导致失败，不发布似真结果；转录仍保留", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  f.state.hook = (call) =>
    call.stage === "highlights"
      ? {
          points: [
            {
              title: "伪造",
              explanation: "伪造",
              importance: "core",
              section_id: "n1-1",
              segment_ids: ["s1"],
              quote: "不存在的引文",
              review_question: "?",
            },
          ],
        }
      : undefined;
  const job = await f.create();
  await start(f, job.id);
  const out = await f.until(job.id, "failed");
  assert.equal(out.result, null);
  assert.match(out.error, /拒绝虚构/);
  assert.equal(out.segments.length, 3);
  assert.equal((await f.request(`/video-notes/${job.id}/export`)).status, 409);
});
test("重启将处理中任务标记中断并保留时间轴，可以重试", async (t) => {
  const masterKey = randomBytes(32),
    a = await videoFixture(null, { masterKey });
  await a.enable();
  const job = await a.create();
  a.db.prepare("UPDATE video_notes SET status='notes' WHERE id=?").run(job.id);
  const dir = a.dir;
  await a.close();
  const b = await videoFixture(t, { dir, masterKey });
  assert.equal(
    ok(await b.request(`/video-notes/${job.id}`)).status,
    "interrupted",
  );
  ok(await start(b, job.id));
  assert.equal((await b.until(job.id)).segments.length, 3);
});

test("已有视频任务的旧库无检查点表时可无损升级并继续分析", async (t) => {
  const masterKey = randomBytes(32);
  const a = await videoFixture(null, { masterKey });
  await a.enable();
  const job = await a.create();
  a.db.exec("DROP TABLE video_note_checkpoints");
  const dir = a.dir;
  await a.close();
  const b = await videoFixture(t, { masterKey, dir });
  assert.ok(
    b.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name='video_note_checkpoints'",
      )
      .get(),
  );
  assert.equal(
    ok(await b.request(`/video-notes/${job.id}`)).segments.length,
    3,
  );
  ok(await start(b, job.id));
  assert.equal((await b.until(job.id)).result.sections.length, 3);
});
test("重点阶段中断后只续跑重点，原笔记不重复调用或发布半成品", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let broken = true;
  f.state.hook = (call) => {
    if (call.stage === "highlights" && broken) {
      broken = false;
      return "broken-json";
    }
  };
  const job = await f.create();
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  assert.equal(failed.result, null);
  assert.equal(failed.resume.hasNotes, true);
  assert.equal(failed.resume.completedBatches, 0);
  assert.equal(failed.resume.completedNoteBatches, 1);
  assert.equal(failed.draft.complete, false);
  assert.equal(failed.draft.sections.length, 3);
  assert.equal(failed.draft.model, modelSettings.model);
  assert.equal((await f.request(`/video-notes/${job.id}/export`)).status, 409);
  ok(await start(f, job.id));
  const completed = await f.until(job.id);
  assert.deepEqual(
    f.state.calls.map((x) => x.stage),
    ["notes", "highlights", "highlights"],
  );
  assert.equal(completed.result.modelCalls, 3);
  assert.equal(completed.result.sections.length, 3);
  assert.equal(completed.resume, null);
});

test("服务重启后检查点仍能从重点阶段恢复", async (t) => {
  const masterKey = randomBytes(32);
  const a = await videoFixture(null, { masterKey });
  await a.enable();
  a.state.hook = (call) =>
    call.stage === "highlights" ? "broken-json" : undefined;
  const job = await a.create();
  ok(await start(a, job.id));
  assert.equal((await a.until(job.id, "failed")).resume.hasNotes, true);
  const dir = a.dir;
  await a.close();
  const b = await videoFixture(t, { masterKey, dir });
  assert.equal(
    ok(await b.request(`/video-notes/${job.id}`)).resume.hasNotes,
    true,
  );
  ok(await start(b, job.id));
  assert.equal((await b.until(job.id)).result.modelCalls, 3);
  assert.deepEqual(
    b.state.calls.map((x) => x.stage),
    ["highlights"],
  );
});

test("中转站中途断开只自动重试一次当前步骤并逐次记录用量", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let interrupted = false;
  f.state.hook = (call) => {
    if (call.stage === "notes" && !interrupted) {
      interrupted = true;
      throw new HttpError(502, "中转站响应中断，未保存未完成的回答");
    }
  };
  const job = await f.create();
  ok(await start(f, job.id));
  const out = await f.until(job.id);
  assert.deepEqual(
    f.state.calls.map((x) => x.stage),
    ["notes", "notes", "highlights"],
  );
  assert.equal(out.result.modelCalls, 3);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM ai_usage WHERE user_id=?").get("alice")
      .n,
    3,
  );
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM ai_usage WHERE success=0").get().n,
    1,
  );
});

test("连续两次中转站断开后停止自动重试，手动续跑从失败步骤开始", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let disconnects = 0;
  f.state.hook = (call) => {
    if (call.stage === "highlights" && disconnects++ < 2)
      throw new HttpError(502, "中转站响应中断，未保存未完成的回答");
  };
  const job = await f.create();
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  assert.equal(failed.result, null);
  assert.equal(failed.resume.hasNotes, true);
  assert.equal(f.state.calls.length, 3);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ai_usage").get().n, 3);
  ok(await start(f, job.id));
  const out = await f.until(job.id);
  assert.equal(out.result.modelCalls, 4);
  assert.deepEqual(
    f.state.calls.map((x) => x.stage),
    ["notes", "highlights", "highlights", "highlights"],
  );
});

test("取消重点分析时保留已校验笔记，迟到回答不写入检查点", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  f.state.hook = async (call) => {
    if (call.stage === "highlights") await gate;
  };
  const job = await f.create();
  ok(await start(f, job.id));
  await f.until(
    job.id,
    (state) =>
      state.status === "highlights" &&
      f.state.calls.some((x) => x.stage === "highlights"),
  );
  ok(await f.request(`/video-notes/${job.id}/cancel`, "POST", {}));
  release();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const cancelled = ok(await f.request(`/video-notes/${job.id}`));
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.result, null);
  assert.equal(cancelled.resume.hasNotes, true);
  assert.equal(cancelled.resume.completedHighlightGroups, 0);
  f.state.hook = null;
  ok(await start(f, job.id));
  await f.until(job.id);
  assert.deepEqual(
    f.state.calls.map((x) => x.stage),
    ["notes", "highlights", "highlights"],
  );
});

test("180 次视频调用上限在发出额外请求前阻止续跑", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  const job = await f.create();
  const usage = f.db.prepare("INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?)");
  const detail = f.db.prepare(
    "INSERT INTO ai_call_details VALUES(?,?,?,?,?,?,?,?)",
  );
  f.db.exec("BEGIN");
  try {
    for (let i = 0; i < 180; i++) {
      const id = `prior-video-usage-${i}`;
      usage.run(
        id,
        "alice",
        "fixture-model",
        null,
        null,
        0,
        "2020-01-01T00:00:00.000Z",
      );
      detail.run(
        id,
        "alice",
        job.id,
        "video-notes",
        "chat",
        "failed",
        null,
        "2020-01-01T00:00:00.000Z",
      );
    }
    f.db.exec("COMMIT");
  } catch (error) {
    f.db.exec("ROLLBACK");
    throw error;
  }
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  assert.match(failed.error, /180次模型调用上限/);
  assert.equal(failed.segments.length, 3);
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ai_usage").get().n, 180);
});
test("修改模型配置时作废旧检查点，不混合两个模型的笔记", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let broken = true;
  f.state.hook = (call) => {
    if (call.stage === "highlights" && broken) {
      broken = false;
      return "broken-json";
    }
  };
  const job = await f.create();
  ok(await start(f, job.id));
  await f.until(job.id, "failed");
  ok(
    await f.request("/ai/settings", "PUT", {
      base_url: "https://example.com/v1",
      model: "different-fixture-model",
      protocol: "chat",
      api_key: "synthetic-not-real",
    }),
  );
  ok(await start(f, job.id));
  const out = await f.until(job.id);
  assert.equal(out.result.model, "different-fixture-model");
  assert.deepEqual(
    f.state.calls.map((x) => x.stage),
    ["notes", "highlights", "notes", "highlights"],
  );
});

test("多批正文先于重点，正文中断后草稿可读且续跑只生成缺失批次", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  const text = "讲解采样和量化。".repeat(280);
  const subtitles = Array.from(
    { length: 4 },
    (_, i) =>
      `${i + 1}\n00:00:${String(i * 10).padStart(2, "0")},000 --> 00:00:${String(i * 10 + 8).padStart(2, "0")},000\n${text}`,
  ).join("\n\n");
  const job = await f.create({ subtitles });
  let noteCalls = 0,
    breakSecond = true;
  f.state.hook = (call) => {
    if (call.stage === "notes" && ++noteCalls === 2 && breakSecond)
      return "broken-json";
    if (call.stage === "highlights") {
      const answer = fakeAnswer(call.messages);
      return {
        points: answer.points.map((p) => ({
          ...p,
          quote: p.quote.slice(0, 200),
        })),
      };
    }
  };
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  assert.ok(
    failed.resume.completedNoteBatches >= 1,
    JSON.stringify({
      error: failed.error,
      resume: failed.resume,
      stages: f.state.calls.map((x) => x.stage),
    }),
  );
  assert.equal(failed.resume.completedBatches, 0);
  assert.ok(f.state.calls.every((call) => call.stage === "notes"));
  assert.equal(failed.draft.complete, false);
  assert.ok(failed.draft.sections.length > 0);
  assert.equal(failed.result, null);
  const savedNotes = structuredClone(failed.draft.sections);
  const prior = f.state.calls.length;
  breakSecond = false;
  ok(await start(f, job.id));
  const out = await f.until(job.id);
  assert.ok(out.result.batches > 1);
  assert.equal(
    f.state.calls.slice(prior).filter((x) => x.stage === "notes").length,
    out.result.batches - failed.resume.completedNoteBatches,
  );
  assert.deepEqual(out.result.sections.slice(0, savedNotes.length), savedNotes);
  assert.equal(out.draft, null);
  const resumedInput = JSON.parse(f.state.calls[prior].messages.at(-1).content);
  assert.ok(
    resumedInput.previousNotes,
    "resumed notes retain prior AI continuity",
  );
  assert.equal(
    new Set(out.result.sections.map((x) => x.id)).size,
    out.result.sections.length,
  );
  assert.equal(
    new Set(out.result.points.map((x) => x.id)).size,
    out.result.points.length,
  );
});

const multiBatchSubtitles = Array.from(
  { length: 4 },
  (_, i) =>
    `${i + 1}\n00:00:${String(i * 10).padStart(2, "0")},000 --> 00:00:${String(i * 10 + 8).padStart(2, "0")},000\n${"讲解采样和量化。".repeat(280)}`,
).join("\n\n");
const shortQuoteAnswer = (messages) => {
  const answer = fakeAnswer(messages);
  return {
    points: answer.points.map((point) => ({
      ...point,
      quote: point.quote.slice(0, 200),
    })),
  };
};

test("长视频重点失败前已写完全部AI正文；草稿隔离且禁止保存/导出，续跑不重写正文", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  let failHighlights = true;
  f.state.hook = (call) => {
    if (call.stage === "notes") {
      const answer = fakeAnswer(call.messages);
      return {
        ...answer,
        sections: answer.sections.map((section) => ({
          ...section,
          content: "**合成 AI 撰写正文，不是规则摘句。**\n\n" + section.content,
        })),
      };
    }
    return failHighlights ? "broken-json" : shortQuoteAnswer(call.messages);
  };
  const job = await f.create({ subtitles: multiBatchSubtitles });
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  const count = failed.resume.totalBatches;
  assert.ok(count > 1);
  assert.equal(failed.resume.completedNoteBatches, count);
  assert.equal(failed.resume.completedBatches, 0);
  assert.deepEqual(
    f.state.calls.map((call) => call.stage),
    [...Array(count).fill("notes"), "highlights"],
  );
  assert.equal(failed.draft.sections.length, 4);
  assert.ok(
    failed.draft.sections.every((section) =>
      section.content.startsWith("**合成 AI"),
    ),
  );
  assert.equal(failed.draft.points, undefined);
  for (const format of ["md", "json"])
    assert.equal(
      (await f.request(`/video-notes/${job.id}/export?format=${format}`))
        .status,
      409,
    );
  assert.equal(
    (await f.request(`/video-notes/${job.id}/save`, "POST", {})).status,
    409,
  );
  assert.equal(
    (await f.request(`/video-notes/${job.id}`, "GET", undefined, "bob")).status,
    404,
  );
  assert.equal(f.db.prepare("SELECT count(*) n FROM notes").get().n, 0);
  const previous = JSON.parse(
    f.state.calls[1].messages.at(-1).content,
  ).previousNotes;
  assert.ok(previous.summary);
  assert.ok(previous.headings.length > 0);
  assert.equal(
    previous.sections,
    undefined,
    "do not resend whole AI bodies as source evidence",
  );
  const prior = f.state.calls.length;
  failHighlights = false;
  ok(await start(f, job.id));
  const completed = await f.until(job.id);
  assert.ok(
    f.state.calls.slice(prior).every((call) => call.stage === "highlights"),
  );
  assert.deepEqual(completed.result.sections, failed.draft.sections);
  assert.equal(completed.result.modelCalls, f.state.calls.length);
  assert.equal(completed.draft, null);
});

test("多批正文取消后保留前批草稿，不接纳迟到正文，重启后仍从缺失正文续跑", async (t) => {
  const masterKey = randomBytes(32);
  const a = await videoFixture(t, { masterKey });
  await a.enable();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  t.after(() => release());
  let notes = 0;
  a.state.hook = async (call) => {
    if (call.stage === "notes" && ++notes === 2) await gate;
  };
  const job = await a.create({ subtitles: multiBatchSubtitles });
  ok(await start(a, job.id));
  const generating = await a.until(
    job.id,
    (state) => state.status === "notes" && notes === 2 && state.draft,
  );
  assert.equal(generating.resume.completedNoteBatches, 1);
  assert.equal(generating.result, null);
  const cancelled = ok(
    await a.request(`/video-notes/${job.id}/cancel`, "POST", {}),
  );
  release();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(
    ok(await a.request(`/video-notes/${job.id}`)).draft,
    cancelled.draft,
  );
  await a.close();
  const b = await videoFixture(t, { dir: a.dir, masterKey });
  const reopened = ok(await b.request(`/video-notes/${job.id}`));
  assert.deepEqual(reopened.draft, generating.draft);
  b.state.hook = (call) =>
    call.stage === "highlights" ? shortQuoteAnswer(call.messages) : undefined;
  ok(await start(b, job.id));
  const completed = await b.until(job.id);
  assert.equal(
    b.state.calls.filter((call) => call.stage === "notes").length,
    completed.result.batches - 1,
  );
  assert.deepEqual(
    completed.result.sections.slice(0, reopened.draft.sections.length),
    reopened.draft.sections,
  );
  assert.ok(JSON.parse(b.state.calls[0].messages.at(-1).content).previousNotes);
});

for (const plan of ["same", "legacy", "changed"]) test(`多组重点断点计划 ${plan}：不重写正文、不跳过未校验重点`, async (t) => {
  const f = await videoFixture(t);
  ok(
    await f.request("/ai/settings", "PUT", {
      ...modelSettings,
      context_window_tokens: 16384,
    }),
  );
  let highlights = 0;
  f.state.hook = (call) => {
    if (call.stage === "notes") {
      const answer = fakeAnswer(call.messages);
      return {
        ...answer,
        sections: answer.sections.slice(0, 2).map((section) => ({
          ...section,
          content: "合成讲解正文。".repeat(300),
        })),
      };
    }
    if (++highlights === 2) return "broken-json";
    return shortQuoteAnswer(call.messages);
  };
  const job = await f.create({
    subtitles: [0, 1]
      .map(
        (i) =>
          i +
          1 +
          "\n00:00:" +
          (i === 0 ? "00" : "10") +
          ",000 --> 00:00:" +
          (i === 0 ? "08" : "18") +
          ",000\n" +
          "本批原始讲解。".repeat(320),
      )
      .join("\n\n"),
  });
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  assert.equal(failed.resume.completedHighlightGroups, 1);
  assert.equal(failed.draft.sections.length, 2);
  const checkpoint = JSON.parse(
    f.db
      .prepare("SELECT state FROM video_note_checkpoints WHERE job_id=?")
      .get(job.id).state,
  );
  const firstPoints = structuredClone(checkpoint.current.points);
  if (plan !== "same") {
    if (plan === "legacy") delete checkpoint.current.groupPlan;
    else checkpoint.current.groupPlan = [["obsolete-section"]];
    f.db.prepare("UPDATE video_note_checkpoints SET state=? WHERE job_id=?").run(JSON.stringify(checkpoint), job.id);
  }
  ok(await start(f, job.id));
  const completed = await f.until(job.id);
  assert.deepEqual(
    f.state.calls.map((call) => call.stage),
    plan === "same" ? ["notes", "highlights", "highlights", "highlights"] : ["notes", "highlights", "highlights", "highlights", "highlights"],
  );
  assert.deepEqual(completed.result.sections, failed.draft.sections);
  assert.deepEqual(
    completed.result.points.slice(0, firstPoints.length),
    firstPoints,
  );
  assert.equal(
    new Set(completed.result.points.map((point) => point.id)).size,
    completed.result.points.length,
  );
});

test("无效AI正文不作为草稿显示，也不自动降级为字幕摘录", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  f.state.hook = () => ({
    summary: "无效",
    sections: [{ heading: "伪造", content: "不能显示", segment_ids: ["s999"] }],
  });
  const job = await f.create();
  ok(await start(f, job.id));
  const failed = await f.until(job.id, "failed");
  assert.equal(failed.draft, null);
  assert.equal(failed.result, null);
  assert.equal(failed.resume.completedNoteBatches, 0);
  assert.equal(f.state.calls.length, 1);
  assert.match(failed.error, /不存在的字幕片段/);
});

test("旧版本检查点不伪装成可读草稿，新约定重新生成但保留原字幕", async (t) => {
  const f = await videoFixture(t);
  await f.enable();
  const job = await f.create();
  f.db.prepare("INSERT INTO video_note_checkpoints VALUES(?,?,?,?)").run(
    job.id,
    "old-v2",
    JSON.stringify({
      completed: [],
      current: {
        index: 0,
        notes: { summary: "旧", sections: [] },
        nextGroup: 0,
      },
    }),
    "fixture",
  );
  const old = ok(await f.request(`/video-notes/${job.id}`));
  assert.equal(old.draft, null);
  assert.equal(old.resume.hasNotes, false);
  ok(await start(f, job.id));
  const out = await f.until(job.id);
  assert.deepEqual(out.segments, old.segments);
  assert.deepEqual(
    f.state.calls.map((call) => call.stage),
    ["notes", "highlights"],
  );
});

test("重点引用失败只恢复当前重点，选ID协议不重跑ASR和完整AI正文", async(t)=>{
  const f=await videoFixture(t);await f.enable();
  let reject=true;
  f.state.hook=(call)=>{
    const result=fakeAnswer(call.messages);
    if(call.stage==='highlights') for(const point of result.points){
      point.quote_segment_id=point.segment_ids[0];
      if(reject) point.quote='伪造的原文'; else delete point.quote;
    }
    return result;
  };
  const job=await f.create();ok(await start(f,job.id));
  const failed=await f.until(job.id,'failed');
  assert.match(failed.error,/拒绝虚构引用/);assert.equal(failed.result,null);
  assert.equal(failed.resume.completedNoteBatches,1);
  reject=false;ok(await start(f,job.id));const complete=await f.until(job.id);
  assert.deepEqual(f.state.calls.map(c=>c.stage),['notes','highlights','highlights']);
  assert.equal(f.state.transcriptions,0);
  assert.deepEqual(complete.result.sections,failed.draft.sections);
  for(const point of complete.result.points) assert.equal(point.quote,complete.segments.find(s=>s.id===point.quote_segment_id).text);
});
