import test from "node:test";
import assert from "node:assert/strict";
import {
  learningMaterials,
  parseLearningAnalysis,
  publicLearning,
} from "../server/learning.mjs";
import { MODEL_LED_FLOW, parseMixedAnswer } from "../server/answer-policy.mjs";
import { learningResult, sourceAnswerResult } from "./helpers/learning.mjs";

function context(edition = "edition-20261005", page = 49) {
  const candidates = [
    {
      index: 1,
      doc_id: "circuit-book",
      edition_id: edition,
      chunk_id: "chunk-49",
      page_number: page,
      title: "电路合成教材",
      content: "欧姆定律 U=IR。电压单位为 V，电阻单位为 Ω。",
    },
  ];
  const analysis = parseLearningAnalysis(
    JSON.stringify(learningResult({ candidates })),
    candidates,
  );
  return {
    ...analysis,
    id: "fixed-analysis",
    flow: MODEL_LED_FLOW,
    answer_mode: "mixed",
    model: "MODEL_FIXTURE",
    question: "已知 U=6 V、R=3 Ω，如何求电流？",
    snapshots: [{ id: "circuit-book", edition_id: edition }],
    skill: { name: "textbook-teach" },
    source_sections: parseMixedAnswer(
      JSON.stringify(sourceAnswerResult({ mixed: true })),
      analysis.evidence,
    ).sections,
  };
}

test("材料出处是实际精筛原文及版本，不编造外部材料；卡片种子复用相同教材知识点", () => {
  const data = context();
  const {
    material_sources: materials,
    source_trace: trace,
    card_seeds: seeds,
  } = publicLearning(data);
  const evidence = data.evidence[0];
  assert.equal(materials.length, 1);
  assert.deepEqual(materials[0], {
    id: evidence.evidence_id,
    index: 1,
    type: "knowledge",
    doc_id: "circuit-book",
    edition_id: "edition-20261005",
    page_number: 49,
    title: "电路合成教材",
    excerpt: evidence.content,
    role: "direct",
    relevance: "提供电量单位及欧姆定律，支撑题目计算。",
    concept_ids: data.concepts.map((p) => p.id),
  });
  assert.deepEqual(trace, {
    model_name: "MODEL_FIXTURE",
    external_search_performed: false,
    external_materials: [],
    has_model_supplement: true,
    model_materials_verified: false,
  });
  assert.equal(seeds.length, 2);
  assert.deepEqual(seeds[1].prerequisite_ids, [seeds[0].concept_id]);
  for (const seed of seeds) {
    assert.deepEqual(seed.evidence_ids, [evidence.evidence_id]);
    assert.deepEqual(seed.material_source_ids, seed.evidence_ids);
    assert.deepEqual(seed.related_section_indices, [1, 2, 3]);
    assert.equal(seed.section_relation, "shared_evidence");
    assert.equal(seed.source_scope, "knowledge_only");
    assert.equal(seed.status, "seed_only");
    assert.equal(seed.mastery, "not_assessed");
    assert.equal(seed.question, data.question);
    assert.deepEqual(seed.conditions, data.conditions);
  }
});

test("历史材料与卡片种子投影确定且只读；更换版本后证据及种子身份改变", () => {
  const data = context();
  const before = structuredClone(data);
  const first = learningMaterials(data);
  assert.deepEqual(learningMaterials(JSON.parse(JSON.stringify(data))), first);
  assert.deepEqual(data, before);
  const changed = learningMaterials(context("edition-next"));
  assert.notEqual(changed.material_sources[0].id, first.material_sources[0].id);
  assert.notEqual(
    changed.card_seeds[0].concept_id,
    first.card_seeds[0].concept_id,
  );
  assert.notEqual(changed.card_seeds[0].id, first.card_seeds[0].id);
  assert.equal(
    learningMaterials(context("edition-20261005", 0)).material_sources[0]
      .page_number,
    0,
  );
});

test("空教材结果不制造出处或卡片；旧流程保留原协议", () => {
  const data = context();
  const empty = publicLearning({
    ...data,
    evidence: [],
    concepts: [],
    snapshots: [],
    coverage: "insufficient",
    source_sections: [
      { origin: "model", text: "模型知识", source_indices: [] },
    ],
  });
  assert.deepEqual(empty.material_sources, []);
  assert.deepEqual(empty.card_seeds, []);
  assert.equal(empty.can_tutor, false);
  assert.equal(empty.source_trace.external_search_performed, false);
  assert.equal(empty.source_trace.has_model_supplement, true);
  const legacy = publicLearning({ ...data, flow: "grounded-v1" });
  for (const key of ["material_sources", "source_trace", "card_seeds"])
    assert.equal(Object.hasOwn(legacy, key), false);
});
