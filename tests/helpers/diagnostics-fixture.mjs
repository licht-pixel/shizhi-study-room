import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../../server/app.mjs";

export const diagnosticInput = { question: "4体交叉读取4字，T=200ns，r=50ns，含末次传送多久？", work: "4×200=800ns" };
export const diagnosisFixture = { assessment: "incorrect", first_error: "4×200=800ns", reason: "忽略了交叉启动和末次总线传送。", concept: "低位交叉存储", queries: ["低位交叉存储 存取周期 总线"], clarification: "" };
export const repairFixture = { explanation: "模型补充、待核对：逐个标出存取和总线传送时间。", hint: "分别标出每个体的启动时间和总线传送时间。", practice: "自拟：4体读4字，首字0ns启动，存取200ns，启动间隔50ns，含最后一次50ns传送共多久？", evidence_indices: [], experiment: "memory" };
export const inquiryInitialFixture = () => ({
  concept: "低位交叉存储",
  hypotheses: [
    { id: "h1", cause: "把存取周期当作连续启动间隔", status: "candidate", reason: "原算式可能采用逐字串行计时，需要追问而非直接定错。", evidence: [{ turn: 0, quote: "4×200=800ns", effect: "context" }], source_indices: [] },
    { id: "h2", cause: "题目计时范围或条件尚未表达完整", status: "uncertain", reason: "也可能是题意约定不同，原作答未必错误。", evidence: [], source_indices: [] },
  ],
  uncertainty: "尚不能确认启动方式，也不能据此判断掌握情况。",
  question: { text: "你认为第二个字应在什么时刻启动？", why: "200ns支持串行理解，50ns会使我们转而核对题目约定。", targets: ["h1", "h2"], kind: "discriminate" },
});
export const inquiryTurnFixture = (input, options = {}) => {
  const round = input.current_reply.round, finish = options.finish ?? round >= 6;
  const information = options.information || "sufficient";
  return {
    updates: input.hypotheses.map((h, i) => ({ id: h.id,
      status: information !== "sufficient" ? h.status : i === 0 ? "supported" : "ruled_out",
      reason: information !== "sufficient" ? "回答尚不足以改变候选解释，先澄清。" : "根据本轮学生原话暂时调整解释，不是客观确诊。",
      evidence: [{ turn: round, quote: input.current_reply.reply, effect: information !== "sufficient" ? "context" : i === 0 ? "supports" : "refutes" }], source_indices: [] })),
    information, uncertainty: "仍需核对完整题目约定，不能推断长期掌握。", finish,
    question: finish ? null : { text: "若题目允许每隔50ns启动一个字，你会改变哪个时间点？", why: "区分启动规则理解与题目条件遗漏。", targets: ["h1", "h2"], kind: information === "sufficient" ? "discriminate" : "clarify" },
    summary: { conclusion: "当前解释只得到原话的暂时支持，未做客观评分。", uncertainty: "完整计时约定仍待核对。", next_step: "画出第二个字的启动与传送时间。", remediation: "模型补充、待核对：先分别标出启动与传送，不把两个间隔混为一谈。", source_indices: [] },
  };
};
export function gate() { let release; const wait = new Promise(r => { release = r; }); return { wait, release }; }
export async function until(predicate) {
  for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error("test condition timeout");
}
export async function diagnosticService(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shumei-diagnostics-"));
  const state = { calls: [], hook: null };
  const fixture = async (_settings, _path, body, options) => {
    const prompt = body.messages[0].content, input = JSON.parse(body.messages.at(-1).content);
    const stage = prompt.includes("多错因鉴别助教") ? input.current_reply ? "inquiry-turn" : "inquiry-start"
      : prompt.includes("错因诊断老师") ? "diagnosis" : prompt.includes("补救教师") ? "repair" : "attempt";
    state.calls.push({ stage, input, signal: options.signal });
    const replacement = await state.hook?.({ stage, input, signal: options.signal });
    const output = replacement === undefined
      ? stage === "inquiry-start" ? inquiryInitialFixture() : stage === "inquiry-turn" ? inquiryTurnFixture(input)
        : stage === "diagnosis" ? diagnosisFixture : stage === "repair" ? { ...repairFixture, evidence_indices: input.sources.length ? [1] : [] } : { assessment: "correct", feedback: "400ns符合当前计时约定，仅表示本次作答正确。" }
      : replacement;
    return { choices: [{ message: { content: typeof output === "string" ? output : JSON.stringify(output) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 100 } };
  };
  const service = createApp({ dbPath: join(dir, "study.db"), documentsDir: join(dir, "docs"), masterKey: randomBytes(32), setupToken: "diagnostic-test-only", origins: [], registrationOpen: true, relayRequest: fixture, distPath: join(dir, "no-dist"), ...extra });
  const server = service.app.listen(0, "127.0.0.1"); await new Promise(r => server.once("listening", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  async function req(path, method = "GET", body, cookie = state.cookie) {
    const response = await fetch(url + "/api" + path, { method, headers: { "Content-Type": "application/json", "X-Study-CSRF": "1", Cookie: cookie || "" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  async function stop() {
    server.closeAllConnections(); await new Promise(r => server.close(r));
    await service.documents.stop(); await service.vectors.stop(); service.db.close();
    const target = resolve(dir), parent = resolve(tmpdir()) + sep;
    if (!target.startsWith(parent)) throw new Error("Unexpected test cleanup path");
    rmSync(target, { recursive: true, force: true });
  }
  t?.after(stop);
  const setup = await req("/setup", "POST", { setupToken: "diagnostic-test-only", name: "诊断验收账号", email: "diagnostics@example.invalid", password: "test-password-only-123", consent: true });
  if (setup.status !== 201) throw new Error(JSON.stringify(setup));
  state.cookie = setup.cookie;
  state.uid = service.db.prepare("SELECT id FROM users WHERE email=?").get("diagnostics@example.invalid").id;
  await req("/ai/settings", "PUT", { base_url: "https://example.com/v1", protocol: "chat", model: "diagnostic-fixture", api_key: "synthetic-not-a-real-key" });
  function seed(count = 1, attempts = 0) {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID(); ids.push(id);
      service.db.prepare("INSERT INTO learning_diagnostics(id,user_id,question,work,report,sources,created_at) VALUES(?,?,?,?,?,?,?)")
        .run(id, state.uid, diagnosticInput.question + ` #${i}`, diagnosticInput.work, JSON.stringify({ ...diagnosisFixture, ...repairFixture, evidence_status: "missing" }), "[]", new Date().toISOString());
      for (let j = 0; j < attempts; j++) service.db.prepare("INSERT INTO diagnostic_attempts(id,diagnostic_id,user_id,answer,feedback,created_at) VALUES(?,?,?,?,?,?)")
        .run(randomUUID(), id, state.uid, `400ns #${j}`, JSON.stringify({ assessment: "correct", feedback: "合成测试反馈" }), new Date().toISOString());
    }
    return ids;
  }
  return { ...service, state, req, url, dir, server, seed, stop, options: { dbPath: join(dir, "study.db"), documentsDir: join(dir, "docs"), distPath: join(dir, "no-dist") } };
}
