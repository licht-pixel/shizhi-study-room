import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  learningCandidates,
  analysisMessages,
  parseLearningAnalysis,
  validateLearningAnswer,
  publicLearning,
} from "../server/learning.mjs";
import {
  teachingSkill,
  teachingInstructions,
  teachingSnapshot,
} from "../server/teaching-skill.mjs";
import { learningResult, groundedTurn } from "./helpers/learning.mjs";
import {
  tutorMessages,
  parseTutorTurn,
  publicTutorState,
  acknowledgementOnly,
} from "../server/tutor.mjs";
const sources = learningCandidates([
  {
    doc_id: "book",
    edition_id: "edition-1",
    chunk_id: "chunk-1",
    page: 2,
    content: "电压单位为 V，电阻单位为 Ω。",
  },
  {
    doc_id: "book",
    edition_id: "edition-1",
    chunk_id: "chunk-2",
    page: 3,
    content: "欧姆定律 U=IR，可变形为 I=U/R。",
  },
]);
const raw = () => learningResult({ candidates: sources });
const parse = (value, options) =>
  parseLearningAnalysis(JSON.stringify(value), sources, options);

test("证据精筛：逐字摘录、重新编号、稳定标识与前置依赖", () => {
  const value = raw();
  value.selections[0].source_index = 2;
  value.selections[0].quote = "U=IR";
  value.concepts.forEach((p) => (p.source_indices = [2]));
  const result = parse(value);
  assert.equal(result.evidence[0].chunk_id, "chunk-2");
  assert.equal(result.evidence[0].index, 1);
  assert.deepEqual(result.concepts[1].source_indices, [1]);
  assert.deepEqual(result.concepts[1].prerequisite_ids, [
    result.concepts[0].id,
  ]);
  assert.deepEqual(result, parse(value));
  const other = parseLearningAnalysis(
    JSON.stringify(value),
    sources.map((s) => ({ ...s, edition_id: "edition-2" })),
  );
  assert.notEqual(
    result.evidence[0].evidence_id,
    other.evidence[0].evidence_id,
  );
});

test("精筛结构拒绝虚构摘录、越界引用和不成立的依赖", async (t) => {
  const cases = {
    改写引文: (v) => (v.selections[0].quote = "教材没有的定义"),
    省略号拼接: (v) => (v.selections[0].quote = "电压……Ω。"),
    零编号: (v) => (v.selections[0].source_index = 0),
    越界编号: (v) => (v.selections[0].source_index = 3),
    重复选段: (v) => v.selections.push({ ...v.selections[0] }),
    未选中的概念依据: (v) => (v.concepts[0].source_indices = [2]),
    自循环: (v) => (v.concepts[0].requires = ["c1"]),
    后向依赖: (v) => (v.concepts[0].requires = ["c2"]),
    依赖不存在: (v) => (v.concepts[1].requires = ["missing"]),
    必学依赖选学: (v) => (v.concepts[0].kind = "extension"),
    重复概念名: (v) => (v.concepts[1].title = v.concepts[0].title),
    重复概念key: (v) => (v.concepts[1].key = "c1"),
    全选学: (v) => v.concepts.forEach((p) => (p.kind = "extension")),
    超过补查上限: (v) => (v.queries = ["a", "b", "c"]),
    充分但含缺口: (v) => (v.gaps = ["单位缺失"]),
    部分但无缺口: (v) => (v.coverage = "partial"),
    完全无关却有证据: (v) => {
      v.coverage = "insufficient";
      v.gaps = ["无关"];
    },
  };
  for (const [name, mutate] of Object.entries(cases))
    await t.test(name, () => {
      const v = raw();
      mutate(v);
      assert.throws(() => parse(v), /未通过/);
    });
});

test("充分、部分、无关及补查最终轮的明确边界", () => {
  const partial = parse({
    ...raw(),
    coverage: "partial",
    gaps: ["缺少适用条件"],
    queries: ["适用条件"],
  });
  assert.equal(partial.coverage, "partial");
  assert.throws(
    () => parse({ ...raw(), queries: ["继续查"] }, { final: true }),
    /补查上限/,
  );
  const none = parse({
    ...raw(),
    coverage: "insufficient",
    gaps: ["没有相关内容"],
    selections: [],
    concepts: [],
  });
  assert.deepEqual(none.evidence, []);
  assert.match(
    analysisMessages("目标", sources, { final: true })[0].content,
    /queries必须为空/,
  );
  assert.match(analysisMessages("目标", sources)[0].content, /不提前泄露/);
});

test("候选限额和不可信输出字段不能覆盖原文元数据", () => {
  const candidates = learningCandidates([
    ...sources,
    ...sources,
    ...Array.from({ length: 20 }, (_, i) => ({
      doc_id: "b",
      chunk_id: String(i),
      content: "a".repeat(3000),
    })),
  ]);
  assert.equal(candidates.length, 12);
  assert.equal(candidates[2].content.length, 2400);
  const v = raw();
  v.selections[0].page = 999;
  v.selections[0].doc_id = "evil";
  const r = parse(v);
  assert.equal(r.evidence[0].page, 2);
  assert.equal(r.evidence[0].doc_id, "book");
  assert.equal(
    validateLearningAnswer("依据 [1]，得出结果。", r.evidence),
    "依据 [1]，得出结果。",
  );
  for (const bad of ["没有引用", "引用[0]", "引用[2]"])
    assert.throws(() => validateLearningAnswer(bad, r.evidence), /回答引用/);
});

function seed() {
  const analysis = {
    ...parse(raw()),
    id: "analysis",
    question: "学会欧姆定律",
    snapshots: [{ id: "book" }],
    skill: teachingSkill,
    teaching_instructions: teachingInstructions,
  };
  return {
    goal: analysis.question,
    document_id: "book",
    document_title: "教材",
    evidence: analysis.evidence,
    learning: analysis,
  };
}

test("教学快照可直接持久化，规范版本及公开许可与来源一致", () => {
  const read = (path) =>
    readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const policy = read("../server/skills/teach/SKILL.md");
  const saved = JSON.parse(JSON.stringify(teachingSnapshot));
  assert.equal(saved.skill.version, policy.match(/^\s*version: "([^"]+)"/m)?.[1]);
  assert.equal(saved.skill.name, policy.match(/^name: (.+)$/m)?.[1]);
  assert.equal(saved.teaching_instructions, policy.split("\n---\n")[1].trim());
  assert.deepEqual(saved.skill, teachingSkill);
  assert.equal(
    read("../server/skills/teach/LICENSE"),
    read("../public/licenses/mattpocock-teach-MIT.txt"),
  );
});

test("项目实际加载 MIT teach 规范；公开数据不含内部指令", () => {
  assert.equal(teachingSkill.version, "1.1.0");
  assert.match(teachingSkill.sha256, /^[a-f\d]{64}$/);
  assert.equal(
    teachingSkill.upstream_commit,
    "24fe0ef7737efae15c87225755e9f6f5965e4888",
  );
  assert.match(
    readFileSync(
      new URL("../server/skills/teach/LICENSE", import.meta.url),
      "utf8",
    ),
    /MIT License/,
  );
  const s = seed();
  const messages = tutorMessages(null, s, "start", s.goal, []);
  assert.ok(messages[0].content.includes(teachingInstructions));
  assert.match(messages[0].content, /不返回 knowledge_points/);
  const published = publicLearning(s.learning);
  assert.equal(published.can_tutor, true);
  assert.equal(published.teaching_instructions, undefined);
  assert.equal(published.snapshots, undefined);
  assert.equal(
    publicLearning({ ...s.learning, snapshots: [{ id: "a" }, { id: "b" }] })
      .can_tutor,
    false,
  );
});

test("首轮知识点来自已验证分析而非第二次规划；懂了即使模型误判也不推进", () => {
  const s = seed();
  const first = groundedTurn({ state: null });
  const state = parseTutorTurn(JSON.stringify(first), null, s, "start");
  assert.deepEqual(
    state.points.map((p) => p.id),
    s.learning.concepts.map((p) => p.id),
  );
  assert.equal(state.schema_version, 2);
  assert.throws(() =>
    parseTutorTurn(
      JSON.stringify({ ...first, knowledge_points: [] }),
      null,
      s,
      "start",
    ),
  );
  const wrong = groundedTurn(
    { state },
    { assessment: "correct", step_index: 1, feedback: "全部答对了" },
  );
  const next = parseTutorTurn(
    JSON.stringify(wrong),
    state,
    null,
    "answer",
    "我懂了！",
  );
  assert.equal(next.step_index, 0);
  assert.equal(next.assessment, "uncertain");
  assert.equal(next.turn.question, state.turn.question);
  assert.doesNotMatch(next.turn.feedback, /全部答对/);
  assert.equal(publicTutorState(next).points[0].status, "current");
  assert.equal(acknowledgementOnly("2 A，懂了"), false);
  assert.equal(acknowledgementOnly("U=6V，R=3Ω"), false);
});
