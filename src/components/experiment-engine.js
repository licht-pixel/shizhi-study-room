export const experimentNames = { sort: "冒泡排序", "round-robin": "时间片轮转", memory: "低位交叉存储" };
export function experimentFor(text = "") {
  if (/冒泡|bubble/i.test(text)) return "sort";
  if (/轮转|round.robin|时间片/i.test(text)) return "round-robin";
  if (/交叉存储|多体|存储体|interleav/i.test(text)) return "memory";
  return null;
}
function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError(`${name}需要是 ${min}—${max} 的整数`);
}
export function parseBubbleInput(text) {
  const parts = text.trim().split(/[,，\s]+/).filter(Boolean);
  if (parts.length < 2 || parts.length > 8 || parts.some(x => !/^\d+$/.test(x)))
    throw new RangeError("请输入 2—8 个 1—100 的整数，用逗号或空格分隔。");
  const values = parts.map(Number);
  for (const x of values) integer(x, 1, 100, "数组元素");
  return values;
}
export function bubbleFrames(input) {
  if (!Array.isArray(input)) throw new TypeError("数组格式无效");
  integer(input.length, 2, 8, "数组长度");
  for (const x of input) integer(x, 1, 100, "数组元素");
  const a = [...input], frames = [{ values: [...a], pair: [], message: "初始数组。相邻两个数比较，大的向右移动。" }];
  for (let end = a.length - 1; end > 0; end--) {
    let changed = false;
    for (let i = 0; i < end; i++) {
      frames.push({ values: [...a], pair: [i, i + 1], message: `比较 ${a[i]} 和 ${a[i + 1]}。` });
      if (a[i] > a[i + 1]) {
        [a[i], a[i + 1]] = [a[i + 1], a[i]]; changed = true;
        frames.push({ values: [...a], pair: [i, i + 1], message: "左边更大，交换相邻元素。" });
      }
    }
    frames.push({ values: [...a], pair: [], message: `本轮最大值 ${a[end]} 已到位置 ${end + 1}。` });
    if (!changed) break;
  }
  frames.push({ values: [...a], pair: [], message: "排序完成。注意：比较次数与交换次数并不相同。" });
  return frames;
}
export function roundRobin(durations, quantum) {
  if (!Array.isArray(durations)) throw new TypeError("进程参数格式无效");
  integer(durations.length, 1, 10, "进程数量");
  for (const x of durations) integer(x, 1, 1000, "CPU 需求");
  integer(quantum, 1, 1000, "时间片");
  if (durations.reduce((sum, n) => sum + Math.ceil(n / quantum), 0) > 1000) throw new RangeError("演示步数过多，最多 1000 步");
  const remaining = [...durations], queue = durations.map((_, i) => i), segments = [], completion = durations.map(() => 0);
  let time = 0;
  while (queue.length) {
    const p = queue.shift(), used = Math.min(quantum, remaining[p]);
    segments.push({ p, start: time, end: time + used }); time += used; remaining[p] -= used;
    if (remaining[p] > 0) queue.push(p); else completion[p] = time;
  }
  return { segments, completion, total: time };
}
// First bank starts at t=0; access latency is T. Starts are separated by r.
// After data is ready a transfer occupies the bus for r; the bank is reusable at start+T.
export function memorySchedule(words, banks, T, r, interleaved = true) {
  integer(words, 1, 64, "读取字数"); integer(banks, 1, 16, "存储体数");
  integer(T, 1, 1000000, "存取周期"); integer(r, 1, 1000000, "总线周期");
  if (typeof interleaved !== "boolean") throw new TypeError("交叉存储参数必须为布尔值");
  const bankFree = Array(banks).fill(0), segments = []; let lastStart = -r, busFree = 0;
  for (let i = 0; i < words; i++) {
    const bank = interleaved ? i % banks : 0;
    const start = Math.max(lastStart + r, bankFree[bank]), ready = start + T;
    const transfer = Math.max(ready, busFree), end = transfer + r;
    segments.push({ word: i, bank, start, ready, transfer, end });
    bankFree[bank] = start + T; lastStart = start; busFree = end;
  }
  return { segments, total: busFree };
}
