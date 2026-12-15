import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSubtitles,
  normalizeSegments,
  videoUrl,
  parseNotes,
  parseHighlights,
  noteMessages,
  rangesFor,
  segmentBatches,
  timedUrl,
  exportVideoNote,
  formatTime,
} from "../server/video/content.mjs";
import { srt, sampleSegments, fakeAnswer } from "./helpers/video-notes.mjs";

test("SRT/VTT/ViNote解析保留毫秒、清理标签与编号", () => {
  const expected = normalizeSegments(sampleSegments);
  assert.deepEqual(parseSubtitles(srt), expected);
  assert.deepEqual(
    parseSubtitles(
      "WEBVTT\n\n00:00:02.250 --> 00:00:06.500 align:start\n<b>采样决定空间分辨率。</b>\n",
    ),
    [expected[0]],
  );
  assert.deepEqual(
    parseSubtitles(
      "# 转录\n\n**00:02.250 - 00:06.500**\n采样决定空间分辨率。\n\n---\n转录工具",
    ),
    [expected[0]],
  );
});
test("无时间纯笔记、逆序、零时长、无效分钟以及超时长被拒绝", () => {
  for (const value of ["普通笔记正文", "00:61:00 --> 00:62:00\n错误"])
    assert.throws(() => parseSubtitles(value));
  for (const values of [
    [{ start: 2, end: 2, text: "x" }],
    [
      { start: 2, end: 3, text: "x" },
      { start: 1, end: 2, text: "y" },
    ],
    [{ start: 0, end: 43201, text: "x" }],
  ])
    assert.throws(() => normalizeSegments(values));
});
test("仅允许标准B站/YouTube单视频，不接受内网、凭据、任意短链", () => {
  assert.equal(
    videoUrl("https://www.bilibili.com/video/BV1xx411c7mD/?p=2&token=secret"),
    "https://www.bilibili.com/video/BV1xx411c7mD/?p=2",
  );
  assert.equal(
    videoUrl("https://youtu.be/dQw4w9WgXcQ?t=9"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  for (const u of [
    "file:///etc/passwd",
    "https://127.0.0.1/video/test",
    "https://bilibili.com.evil.com/video/BV1xx411c7mD",
    "https://u:p@www.bilibili.com/video/BV1xx411c7mD",
    "https://b23.tv/test",
    "http://youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/playlist?list=abc",
    "https://www.bilibili.com/video/BV1xx411c7mD/?p=-1",
  ])
    assert.throws(() => videoUrl(u));
});
test("b23.tv的BV/AV直达链接规范化，保留分P并移除分享参数", () => {
  for (const [input, expected] of [
    ["https://b23.tv/BV1xZ421M7hd", "https://www.bilibili.com/video/BV1xZ421M7hd/"],
    ["https://b23.tv/BV1xZ421M7hd/?p=3&share_source=copy_web#reply", "https://www.bilibili.com/video/BV1xZ421M7hd/?p=3"],
    ["https://b23.tv/av170001?p=2", "https://www.bilibili.com/video/av170001/?p=2"],
  ]) {
    assert.equal(videoUrl(input), expected);
    assert.equal(videoUrl(input, true), expected);
    assert.equal(timedUrl(input, 13.5), expected + (expected.includes("?") ? "&" : "?") + "t=13");
  }
  assert.equal(videoUrl("", true), "");
});
test("b23.tv仍拒绝伪造域名、凭据、非HTTPS、无效视频号与分P", () => {
  for (const input of [
    "http://b23.tv/BV1xZ421M7hd",
    "https://b23.tv.evil.invalid/BV1xZ421M7hd",
    "https://user:pass@b23.tv/BV1xZ421M7hd",
    "https://b23.tv:444/BV1xZ421M7hd",
    "https://b23.tv/BV123",
    "https://b23.tv/BV1xZ421M7hd/extra",
    "https://b23.tv/BV1xZ421M7hd?p=0",
    "https://b23.tv/BV1xZ421M7hd?p=1001",
    "https://b23.tv/BV1xZ421M7hd?p=1.5",
  ]) assert.throws(() => videoUrl(input), { status: 422 }, input);
  assert.throws(() => videoUrl("https://b23.tv/abc123"), /浏览器打开后复制视频详情页链接/);
});
test("重点只采用真实字幕ID和原文，引文与笔记双重归属，模型时间被忽略", () => {
  const source = normalizeSegments(sampleSegments),
    notes = parseNotes(
      JSON.stringify({
        summary: "摘要",
        sections: [
          { heading: "标题", content: "正文", segment_ids: ["s1", "s3"] },
        ],
      }),
      source,
    );
  const p = {
    title: "重点",
    explanation: "解释",
    importance: "core",
    section_id: "n1-1",
    segment_ids: ["s1", "s3"],
    quote: source[0].text,
    review_question: "为什么？",
    start: 999,
    end: 1000,
  };
  const points = parseHighlights(
    JSON.stringify({ points: [p] }),
    notes,
    source,
  );
  assert.deepEqual(
    points[0].ranges.map((r) => [r.start, r.end]),
    [
      [2.25, 6.5],
      [35, 41],
    ],
  );
  assert.equal(points[0].start, undefined);
  for (const extra of [
    { segment_ids: ["s999"] },
    { segment_ids: ["s2"] },
    { quote: "这是假引文" },
    { section_id: "n9" },
    { segment_ids: ["s1", "s1"] },
  ])
    assert.throws(() =>
      parseHighlights(
        JSON.stringify({ points: [{ ...p, ...extra }] }),
        notes,
        source,
      ),
    );
});
test("连续字幕合并时间区间，隔开的证据不伪装成一个长区间", () => {
  const cues = normalizeSegments([
    { start: 0, end: 2, text: "a" },
    { start: 2.5, end: 4, text: "b" },
    { start: 20, end: 25, text: "c" },
  ]);
  assert.deepEqual(
    rangesFor(cues).map((x) => [x.start, x.end]),
    [
      [0, 4],
      [20, 25],
    ],
  );
});
test("分段不丢字幕，导出含重点/笔记/原文/可跳转时间", () => {
  const source = normalizeSegments(sampleSegments);
  assert.deepEqual(segmentBatches(source).flat(), source);
  assert.match(noteMessages("测试", source)[0].content, /笔记正文是主要交付/);
  const notes = parseNotes(
    JSON.stringify({
      summary: "摘要",
      sections: [{ heading: "采样", content: "采样内容", segment_ids: ["s1"] }],
    }),
    source,
  );
  const points = parseHighlights(
    JSON.stringify(
      fakeAnswer([
        { content: "阶段 video-highlights" },
        { content: JSON.stringify({ notes, segments: source }) },
      ]),
    ),
    notes,
    source,
  );
  const output = exportVideoNote({
    title: "测试",
    source_url: "https://youtu.be/dQw4w9WgXcQ",
    result: { ...notes, points },
  });
  assert.match(output, /t=2/);
  assert.match(output, /原文：采样/);
  assert.match(output, /完整笔记/);
  assert.equal(formatTime(3661.2), "1:01:01.200");
  assert.match(
    timedUrl("https://www.bilibili.com/video/BV1xx411c7mD/?p=2", 13.5),
    /p=2&t=13/,
  );
});

test("前批AI衔接信息不能作为本批字幕证据", () => {
  const current = [{ id: "s2", start: 5, end: 8, text: "本批证据" }];
  const prior = { summary: "前批提到s1", headings: ["前批标题"] };
  const input = JSON.parse(noteMessages("课程", current, prior).at(-1).content);
  assert.deepEqual(input.previousNotes, prior);
  assert.throws(
    () =>
      parseNotes(
        JSON.stringify({
          summary: "摘要",
          sections: [
            { heading: "错误跨批引用", content: "正文", segment_ids: ["s1"] },
          ],
        }),
        input.segments,
      ),
    /不存在的字幕片段/,
  );
});

test("AI选字幕ID后服务器读取原文，ASR同音字不被悄悄改写", () => {
  const source=normalizeSegments([{start:1,end:2,text:'毛择东思想'}, {start:2,end:3,text:'是一个科学体系。'}, {start:3,end:4,text:'不属本章'}]);
  const notes=parseNotes(JSON.stringify({summary:'摘要',sections:[{heading:'概念',content:'AI自主正文',segment_ids:['s1','s2']}]}),source);
  const point={title:'概念',explanation:'AI解释',importance:'core',section_id:'n1-1',segment_ids:['s1','s2'],quote_segment_id:'s1',review_question:'如何理解？'};
  const parse=(extra={})=>parseHighlights(JSON.stringify({points:[{...point,...extra}]}),notes,source)[0];
  assert.equal(parse().quote,'毛择东思想');
  assert.equal(parse().quote_segment_id,'s1');
  assert.deepEqual(parse().ranges,[{start:1,end:3,segment_ids:['s1','s2']}]);
  for(const extra of [{quote_segment_id:'s999'},{quote_segment_id:'s3'},{quote_segment_id:null},{quote:'毛泽东思想'},{quote:'是一个科学体系。'},{quote:'毛择东思想是一个科学体系。'}]) assert.throws(()=>parse(extra),{status:422});
  assert.equal(parse({quote:'思想'}).quote,'思想','valid legacy substring still supported');
});
