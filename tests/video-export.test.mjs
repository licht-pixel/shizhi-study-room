import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  exportVideoNote,
  videoNoteFilename,
  formatTime,
} from "../server/video/content.mjs";
import { videoFixture } from "./helpers/video-notes.mjs";

function filename(response) {
  const header = response.headers.get("content-disposition");
  assert.match(header, /^attachment;/);
  const match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  assert.ok(match, "中文文件名必须使用 UTF-8 filename*");
  return decodeURIComponent(match[1]);
}

test("视频笔记文件名保留中文，防路径/控制字符，并保持可用的md扩展名", () => {
  assert.equal(videoNoteFilename("采样与量化"), "视频笔记-采样与量化.md");
  assert.equal(
    videoNoteFilename("采样与量化", "json"),
    "视频笔记-采样与量化.json",
  );
  const unsafe = videoNoteFilename('../CON:<课>\\第二集|?*"\r\n');
  assert.doesNotMatch(unsafe, /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/);
  assert.match(unsafe, /^视频笔记-.*\.md$/);
  assert.equal(videoNoteFilename(" "), "视频笔记-未命名视频.md");
  assert.equal(
    videoNoteFilename("🎬".repeat(100)),
    "视频笔记-" + "🎬".repeat(80) + ".md",
  );
});

test("本地md是完整离线笔记，保留毫秒、多段时间、Markdown正文和多行原文", () => {
  const ranges = [
    { start: 2.25, end: 6.5 },
    { start: 3661.2, end: 3664 },
  ];
  const content =
    "**定义**\n\n- 概念一\n- 概念二\n\n| 参数 | 值 |\n| --- | --- |\n| 位深 | 8 |\n\n公式：$L=2^b$";
  const output = exportVideoNote({
    title: "合成导出验收",
    source_kind: "local",
    filename: "lesson.mp4",
    result: {
      summary: "完整摘要",
      sections: [{ id: "n1", heading: "完整章节", content, ranges }],
      points: [
        {
          title: "重点",
          importance: "core",
          explanation: "重点分析",
          ranges,
          quote: "第一行\n第二行",
          review_question: "如何解释？",
        },
      ],
    },
  });
  for (const text of [
    "# 合成导出验收",
    "## 内容摘要",
    "## 学习重点",
    "## 完整笔记",
    content,
    "**视频位置：00:02.250–00:06.500、1:01:01.200–1:01:04**",
    "重点分析",
    "> 原文：第一行\n> 第二行",
    "自测：如何解释？",
    "lesson.mp4",
    "本文件不包含视频",
  ])
    assert.ok(output.includes(text), text);
  assert.doesNotMatch(
    output,
    /localhost|127\.0\.0\.1|\/api\/video-notes|00:02.250–1:01:04/,
  );
});

test("HTTP附件真实落盘为UTF-8 md：完整正文/时间、中文文件名、重复导出与用户隔离", async (t) => {
  const f = await videoFixture(t);
  assert.equal((await f.enable()).status, 200);
  const job = await f.create({
    title: '导出验证：采样/量化 "第二课" 🎬',
    url: "https://youtu.be/dQw4w9WgXcQ",
  });
  assert.equal(
    (
      await f.request("/video-notes/" + job.id + "/start", "POST", {
        aiConsent: true,
      })
    ).status,
    200,
  );
  const done = await f.until(job.id);
  const path = "/video-notes/" + job.id + "/export";
  const response = await f.request(path);
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type"),
    /^text\/markdown;\s*charset=utf-8$/i,
  );
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(filename(response), videoNoteFilename(job.title));
  const md = new TextDecoder("utf-8", { fatal: true }).decode(response.data);
  assert.equal(md, exportVideoNote(done));
  assert.ok(md.indexOf("## 完整笔记") < md.indexOf("## 学习重点"));
  assert.ok(md.includes(done.result.summary));
  assert.match(md, /导入带时间字幕/);
  assert.doesNotMatch(md, /ViNote 转录/);
  for (const s of done.result.sections) {
    assert.ok(md.includes(s.content));
    assert.ok(md.includes(s.heading));
  }
  for (const p of done.result.points) {
    for (const text of [p.title, p.explanation, p.quote, p.review_question])
      assert.ok(md.includes(text));
    for (const range of p.ranges) {
      assert.ok(
        md.includes(formatTime(range.start) + "–" + formatTime(range.end)),
      );
      assert.ok(md.includes("&t=" + Math.floor(range.start)));
    }
  }
  assert.doesNotMatch(md, /99999|user_id|api_key|study_session/);
  const file = join(f.dir, filename(response));
  writeFileSync(file, response.data);
  assert.equal(readFileSync(file, "utf8"), md);
  assert.deepEqual((await f.request(path)).data, response.data);
  const json = await f.request(path + "?format=json");
  assert.equal(json.status, 200);
  assert.match(json.headers.get("content-type"), /^application\/json/);
  assert.equal(filename(json), videoNoteFilename(job.title, "json"));
  assert.equal(json.data.segments.length, 3);
  assert.equal((await f.request(path, "GET", undefined, "bob")).status, 404);
  assert.equal((await fetch(f.base + "/api" + path)).status, 401);
});

test("未完成笔记不会下载伪装成md的错误文件", async (t) => {
  const f = await videoFixture(t),
    job = await f.create();
  const response = await f.request("/video-notes/" + job.id + "/export");
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("content-disposition"), null);
  assert.match(response.headers.get("content-type"), /^application\/json/);
});
