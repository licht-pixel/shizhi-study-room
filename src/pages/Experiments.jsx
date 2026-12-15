import { useEffect, useMemo, useState } from "react";
import { Button } from "../components/ui.jsx";
import { useApp } from "../state/AppContext.jsx";
import { experimentNames, parseBubbleInput, bubbleFrames, roundRobin, memorySchedule } from "../components/experiment-engine.js";

export function ExperimentPanel({ initialKind = "sort", onKindChange }) {
  const [kind, setKind] = useState(experimentNames[initialKind] ? initialKind : "sort");
  const [array, setArray] = useState("8,3,6,2,5");
  const [quantum, setQuantum] = useState(5), [banks, setBanks] = useState(4);
  const [T, setT] = useState(200), [r, setR] = useState(50);
  const [cursor, setCursor] = useState(0), [playing, setPlaying] = useState(false);
  const [guess, setGuess] = useState(""), [feedback, setFeedback] = useState("");
  const [revealed, setRevealed] = useState(false), [observed, setObserved] = useState(false);
  useEffect(() => { reset(); setKind(experimentNames[initialKind] ? initialKind : "sort"); }, [initialKind]);
  const simulation = useMemo(() => {
    try {
      if (kind === "sort") return { frames: bubbleFrames(parseBubbleInput(array)) };
      if (kind === "round-robin") return roundRobin([20, 15, 25], quantum);
      return { parallel: memorySchedule(8, banks, T, r), serial: memorySchedule(8, 1, T, r, false) };
    } catch (e) { return { error: e.message }; }
  }, [kind, array, quantum, banks, T, r]);
  const count = simulation.error ? 0 : kind === "sort" ? simulation.frames.length : (simulation.segments || simulation.parallel.segments).length + 1;
  const position = Math.max(0, Math.min(cursor, count - 1)), finished = count > 0 && position === count - 1;
  function reset() { setCursor(0); setPlaying(false); setGuess(""); setFeedback(""); setRevealed(false); setObserved(false); }
  // Reset in the same event as parameter changes so a new experiment never flashes an old answer.
  function changeParameter(setter, value) { reset(); setter(value); }
  useEffect(() => {
    if (!playing) return;
    if (!count || finished) { setPlaying(false); return; }
    const timer = setTimeout(() => { setCursor(c => Math.min(count - 1, c + 1)); setObserved(true); }, 650);
    return () => clearTimeout(timer);
  }, [playing, position, count, finished]);
  const frame = simulation.frames?.[position], segments = simulation.segments || simulation.parallel?.segments;
  const total = simulation.total || simulation.parallel?.total;
  const showResult = revealed || finished;
  const question = kind === "sort" ? "排序完成后第一个数是多少？" : kind === "round-robin" ? "P3 的周转时间是多少 ms？（所有进程在 0 ms 到达）" : "交叉存储读完 8 个字需要多少 ns？（含最后一次总线传送）";
  const expected = simulation.error ? null : kind === "sort" ? simulation.frames.at(-1).values[0] : kind === "round-robin" ? simulation.completion[2] : simulation.parallel.total;
  function check(e) {
    e.preventDefault();
    if (simulation.error) return;
    if (!guess.trim() || !Number.isFinite(Number(guess))) { setFeedback("请先输入一个数字，再验证预测。"); return; }
    setRevealed(true);
    setFeedback(`${observed || revealed ? "观察后的验证" : "首次预测"}：${Number(guess) === expected ? "正确。试试改一个参数，再解释为什么结果变化。" : `本次不符。按当前参数计算应为 ${expected}，请对照执行过程。`}`);
  }
  function step(delta) { setPlaying(false); setCursor(c => Math.max(0, Math.min(count - 1, c + delta))); if (delta > 0) setObserved(true); }
  return <section className="lab-panel card" aria-label="交互原理实验">
    <div className="innovation-tabs">{Object.entries(experimentNames).map(([id, label]) => <button key={id} type="button" className={kind === id ? "selected" : ""} aria-pressed={kind === id} onClick={() => { reset(); setKind(id); onKindChange?.(id); }}>{label}</button>)}</div>
    <div className="innovation-grid"><div><h3>{experimentNames[kind]} · 参数实验</h3>
      {kind === "sort" ? <label>数组（2—8 个 1—100 的整数）<input value={array} aria-label="数组（2—8 个 1—100 的整数）" aria-invalid={!!simulation.error} aria-describedby={simulation.error ? "array-error" : undefined} onChange={e => changeParameter(setArray, e.target.value)} />{simulation.error && <small id="array-error" role="alert">{simulation.error} 修正前暂停演示，不使用替代数据。</small>}</label>
        : kind === "round-robin" ? <><label>时间片：{quantum} ms<input type="range" min="1" max="10" value={quantum} onChange={e => changeParameter(setQuantum, +e.target.value)} /></label><p>三个进程在 0 ms 同时到达，初始顺序 P1 → P2 → P3；CPU 需求为 20、15、25 ms。忽略调度开销。</p></>
        : <><label>存储体：{banks}<input type="range" min="1" max="8" value={banks} onChange={e => changeParameter(setBanks, +e.target.value)} /></label><label>存取周期 T：{T} ns<input type="range" min="100" max="400" step="50" value={T} onChange={e => changeParameter(setT, +e.target.value)} /></label><label>总线周期 r：{r} ns<input type="range" min="10" max="100" step="10" value={r} onChange={e => changeParameter(setR, +e.target.value)} /></label><p>连续读取 8 个字，每次传 1 字。首体在 t=0 启动，其余启动间隔至少 r；同一体启动间隔至少 T；数据就绪后占总线 r。地址与命令时间未计入。</p><p className="fineprint">以下结果仅对应本页计时约定；不同教材对末次传送的计时口径可能不同。</p></>}
      <div className="lab-controls"><Button type="button" disabled={!count || position === 0} onClick={() => step(-1)}>上一步</Button><Button type="button" disabled={!count || finished} onClick={() => setPlaying(p => !p)}>{playing ? "暂停" : "播放"}</Button><Button type="button" disabled={!count || finished} onClick={() => step(1)}>下一步</Button><Button type="button" onClick={reset}>重置</Button></div>
      <p className="fineprint" role="status">{!count ? "等待有效参数" : finished ? "演示完成，可重置或修改参数再试。" : playing ? "正在播放，参数变化会重置本轮。" : `第 ${position + 1} / ${count} 步 · 已暂停`}</p>
    </div>
    <div className="lab-stage" aria-live={playing ? "off" : "polite"}>
      {simulation.error ? <p>请先修正左侧参数，再开始实验。</p> : kind === "sort" ? <><div className="lab-bars">{frame.values.map((n, i) => <div key={i} className={frame.pair.includes(i) ? "active" : ""} style={{ height: `${40 + n / Math.max(...frame.values) * 130}px` }}><strong>{n}</strong><small>位置 {i + 1}</small></div>)}</div><p>{frame.message}</p></>
        : <div className="lab-timeline"><p className="fineprint">{kind === "round-robin" ? "执行顺序与每段 CPU 占用时间（ms）" : "绿色：存储访问；金色：总线传送（ns）"}</p>{position === 0 && <p>尚未开始。先在下方记录预测，再单步或播放查看过程。</p>}{segments.slice(0, position).map((s, i) => <div key={i} className="lab-event"><span>{kind === "round-robin" ? `P${s.p + 1}` : `字 ${s.word + 1} · 体 ${s.bank}`}</span><div className="lab-track"><i style={{ left: `${s.start / total * 100}%`, width: `${((kind === "memory" ? s.ready : s.end) - s.start) / total * 100}%` }} />{kind === "memory" && <i className="lab-bus" style={{ left: `${s.transfer / total * 100}%`, width: `${(s.end - s.transfer) / total * 100}%` }} />}</div><small>{s.start} → {s.end} {kind === "round-robin" ? "ms" : "ns"}</small>{kind === "memory" && <small>数据就绪 {s.ready} · 总线 {s.transfer}—{s.end} ns</small>}</div>)}</div>}
      {!simulation.error && kind === "memory" && showResult && <p className="lab-result">连续存储：{simulation.serial.total} ns　交叉存储：{simulation.parallel.total} ns</p>}
      {!simulation.error && kind === "round-robin" && showResult && <p className="lab-result">P1 / P2 / P3 周转时间：{simulation.completion.join(" / ")} ms</p>}
    </div></div>
    <form className="lab-predict" onSubmit={check}><strong>先预测，再验证</strong><label>{question}<input type="number" disabled={!!simulation.error} value={guess} onChange={e => { setGuess(e.target.value); setFeedback(""); }} placeholder="输入你的预测" /></label><Button type="submit" disabled={!!simulation.error}>验证预测</Button><p role="status">{feedback}</p></form>
    <p className="fineprint">演示由固定算法计算，不调用 AI，不执行模型生成的代码。只覆盖这三个知识点；不自动记为长期掌握。</p>
  </section>;
}
export function Experiments({ entrySearch = "" }) {
  const app = useApp();
  const selected = new URLSearchParams(entrySearch).get("kind");
  return <div className="innovation-page"><div className="innovation-hero"><span>把原理变成可以操作的过程</span><h1>原理实验室</h1><p>改参数、逐步观察、先预测再验证。把“看懂了”变成能够解释发生了什么。</p></div><ExperimentPanel initialKind={selected || "sort"} onKindChange={kind => app?.go(`/experiments?kind=${kind}`)} /></div>;
}
