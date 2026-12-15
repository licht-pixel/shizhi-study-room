import {
  estimatedTokens,
  contextInputLimit,
} from "../conversation-context.mjs";
import { HttpError } from "../security.mjs";
import {
  VIDEO_LIMITS,
  segmentBatches,
  noteMessages,
  highlightMessages,
} from "./content.mjs";

export const VIDEO_OUTPUT_TOKENS = 6000;
export const VIDEO_MAX_CALLS = 180;
const tooLarge = () =>
  new HttpError(
    413,
    "视频单段证据或笔记超过当前模型上下文容量，请缩短字幕片段或在设置中填写模型实际支持的上下文窗口；没有截断原文。",
  );
const fits = (settings, messages) =>
  estimatedTokens(messages) <= contextInputLimit(settings, VIDEO_OUTPUT_TOKENS);

// Split whole source cues, never their text or timestamps. A conservative first
// pass also bounds output size even when a provider offers a very large window.
export function noteBatches(title, segments, settings) {
  const result = [];
  function add(batch) {
    if (fits(settings, noteMessages(title, batch))) result.push(batch);
    else {
      if (batch.length === 1) throw tooLarge();
      const middle = Math.ceil(batch.length / 2);
      add(batch.slice(0, middle));
      add(batch.slice(middle));
    }
    if (result.length > VIDEO_LIMITS.batches)
      throw new HttpError(
        413,
        "视频按当前模型容量拆分后超过60批，请拆分视频或选择更大上下文模型。",
      );
  }
  for (const batch of segmentBatches(segments)) add(batch);
  return result;
}

// Continuity is optional, bounded to the previous AI batch, and is never evidence.
// Reduce only this auxiliary context; do not truncate source cues or add AI calls.
export function noteRequest(title, segments, settings, previousNotes) {
  const headings =
    previousNotes?.sections.map((section) => section.heading) || [];
  const candidates = previousNotes
    ? [{ summary: previousNotes.summary, headings }, { headings }, undefined]
    : [undefined];
  for (const previous of candidates) {
    const messages = noteMessages(title, segments, previous);
    if (fits(settings, messages)) return messages;
  }
  throw tooLarge();
}

export function highlightBatches(notes, source, settings) {
  const make = (sections) => {
    const ids = new Set(sections.flatMap((s) => s.segment_ids));
    return {
      notes: { summary: notes.summary, sections },
      segments: source.filter((s) => ids.has(s.id)),
    };
  };
  const result = [];
  let sections = [];
  for (const section of notes.sections) {
    const next = make([...sections, section]);
    if (fits(settings, highlightMessages(next.notes, next.segments)))
      sections.push(section);
    else {
      if (sections.length) result.push(make(sections));
      const single = make([section]);
      if (!fits(settings, highlightMessages(single.notes, single.segments)))
        throw tooLarge();
      sections = [section];
    }
  }
  if (sections.length) result.push(make(sections));
  return result;
}
