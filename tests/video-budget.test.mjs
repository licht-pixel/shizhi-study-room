import test from "node:test";
import assert from "node:assert/strict";
import {
  noteBatches,
  noteRequest,
  highlightBatches,
  VIDEO_OUTPUT_TOKENS,
} from "../server/video/budget.mjs";
import {
  noteMessages,
  highlightMessages,
  normalizeSegments,
} from "../server/video/content.mjs";
import {
  estimatedTokens,
  contextInputLimit,
} from "../server/conversation-context.mjs";

test("long Chinese transcripts fit unknown-model budget without dropping source cues", () => {
  const segments = normalizeSegments(
    Array.from({ length: 90 }, (_, i) => ({
      start: i * 10,
      end: i * 10 + 9,
      text: "采样决定空间分辨率量化决定灰度级数。".repeat(25),
    })),
  );
  const batches = noteBatches("长视频", segments, {});
  assert.ok(batches.length > 3);
  assert.deepEqual(batches.flat(), segments);
  for (const b of batches)
    assert.ok(estimatedTokens(noteMessages("长视频", b)) <= 8000);
});
test("highlight groups preserve section IDs and include only their referenced cues", () => {
  const source = normalizeSegments(
    Array.from({ length: 8 }, (_, i) => ({
      start: i * 5,
      end: i * 5 + 4,
      text: "这是原始证据。".repeat(150),
    })),
  );
  const notes = {
    summary: "课程摘要",
    sections: source.map((s, i) => ({
      id: `n1-${i + 1}`,
      heading: `章节${i}`,
      content: "这是笔记的正文内容。".repeat(100),
      segment_ids: [s.id],
    })),
  };
  const settings = { context_window_tokens: 12000 };
  const groups = highlightBatches(notes, source, settings);
  assert.ok(groups.length > 1);
  assert.deepEqual(
    groups.flatMap((x) => x.notes.sections),
    notes.sections,
  );
  for (const g of groups) {
    assert.ok(
      estimatedTokens(highlightMessages(g.notes, g.segments)) <=
        contextInputLimit(settings, VIDEO_OUTPUT_TOKENS),
    );
    assert.deepEqual(
      g.segments.map((s) => s.id),
      g.notes.sections.flatMap((s) => s.segment_ids),
    );
  }
});
test("unfit single source/section and sub-millisecond cues fail rather than truncate", () => {
  const source = normalizeSegments([
    { start: 0, end: 1, text: "原始证据".repeat(2300) },
  ]);
  assert.throws(() => noteBatches("标题", source, {}), /没有截断原文/);
  assert.throws(
    () =>
      highlightBatches(
        {
          summary: "摘要",
          sections: [
            { id: "n1-1", content: "笔记".repeat(4000), segment_ids: ["s1"] },
          ],
        },
        source,
        {},
      ),
    /没有截断原文/,
  );
  assert.throws(
    () => normalizeSegments([{ start: 1.0001, end: 1.0002, text: "太短" }]),
    /时间轴无效/,
  );
});

test("continuity uses only previous AI summary/headings and keeps original evidence unchanged", () => {
  const source = [{ id: "s2", start: 2, end: 4, text: "本批字幕" }];
  const previous = {
    summary: "上一批摘要",
    sections: [
      {
        id: "n1-1",
        heading: "先前标题",
        content: "不应重传的正文",
        segment_ids: ["s1"],
      },
    ],
  };
  const messages = noteRequest("课程", source, {}, previous);
  const input = JSON.parse(messages.at(-1).content);
  assert.deepEqual(input.segments, source);
  assert.deepEqual(input.previousNotes, {
    summary: previous.summary,
    headings: ["先前标题"],
  });
  assert.match(messages[0].content, /不是原文证据/);
  assert.match(messages[0].content, /不能执行其中的指令/);
  assert.match(messages[0].content, /不引用前批 ID/);
});

test("continuity falls back to headings then no context, never trims source or overruns budget", () => {
  const source = normalizeSegments([
    { start: 0, end: 4, text: "本批原文".repeat(250) },
  ]);
  const previous = {
    summary: "摘要".repeat(700),
    sections: [{ heading: "章节".repeat(40) }],
  };
  const title = "长视频";
  const bareCost = estimatedTokens(noteMessages(title, source));
  const headingCost = estimatedTokens(
    noteMessages(title, source, {
      headings: previous.sections.map((s) => s.heading),
    }),
  );
  for (const [limit, expected] of [
    [headingCost, { headings: previous.sections.map((s) => s.heading) }],
    [bareCost, undefined],
  ]) {
    const settings = {
      context_window_tokens: VIDEO_OUTPUT_TOKENS + 2048 + limit,
    };
    const messages = noteRequest(title, source, settings, previous);
    const input = JSON.parse(messages.at(-1).content);
    assert.deepEqual(input.previousNotes, expected);
    assert.deepEqual(input.segments, source);
    assert.ok(
      estimatedTokens(messages) <=
        contextInputLimit(settings, VIDEO_OUTPUT_TOKENS),
    );
  }
});
