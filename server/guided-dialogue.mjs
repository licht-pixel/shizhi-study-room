import { HttpError } from "./security.mjs";

// This is a narrow fail-closed check, not a semantic proof. It catches verbatim
// conclusions and numeric answers with units, including common LaTeX spellings.
const plain = (text) => String(text ?? "").normalize("NFKC")
  .replace(/\\(?:text|mathrm|operatorname)\s*\{([^{}]*)\}/g, "$1")
  .replace(/\\(?:,|;|!|quad|qquad|left|right)/g, "")
  .replace(/\\(?:Omega|ohm)\b/g, "Ω")
  .replace(/\\(?:times|cdot)\b/g, "*")
  .replace(/\\(?:dfrac|tfrac|frac)\{([^{}]+)\}\{([^{}]+)\}/g, "$1/$2")
  .replace(/\[\d+\]/g, "")
  .replace(/[\s${}\\*_`]/g, "");
const quantity = /[-+]?\d+(?:\.\d+)?(?:mA|kA|μA|uA|mV|kV|mΩ|kΩ|MΩ|ms|kHz|MHz|GHz|Hz|mW|kW|kPa|MPa|Pa|kg|cm|mm|km|mol|℃|°C|A|V|Ω|W|J|N|F|H|K|s|m|%|安培|伏特|欧姆|安|伏)(?![A-Za-z])/g;
const containsQuantity = (text, marker) => {
  let at = text.indexOf(marker);
  while (at >= 0) {
    if ((at === 0 || !/[\d.]/.test(text[at - 1])) && !/[\dA-Za-z]/.test(text[at + marker.length] || "")) return true;
    at = text.indexOf(marker, at + marker.length);
  }
  return false;
};
export function assertDialogueWithholdsAnswer({ goal, review, output, learnerInput = "", assessment, acceptedAnswers = [] }) {
  const conclusion = plain(review?.conclusion);
  const visible = plain(output);
  const original = plain(goal);
  const accepted = [...acceptedAnswers, ...(assessment === "correct" ? [learnerInput] : [])].map(plain);
  const markers = [...new Set(conclusion.match(quantity) || [])].filter((q) => !containsQuantity(original, q));
  const leakedQuantity = markers.some((q) => containsQuantity(visible, q) && !accepted.some((answer) => containsQuantity(answer, q)));
  const leakedConclusion = conclusion.length >= 12 && visible.includes(conclusion) && !original.includes(conclusion)
    && !accepted.some((answer) => answer.includes(conclusion));
  if (leakedQuantity || leakedConclusion) {
    throw new HttpError(502, "本轮引导提前包含待求结果，已拦截，未展示也未保存；进度保持不变，请重试本步。");
  }
}
