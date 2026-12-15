import { experimentFor, experimentNames } from "./experiment-engine.js";
import { useApp } from "../state/AppContext.jsx";
import { Markup } from "./ui.jsx";

const fields = [
  ["meaning", "这个知识点是什么"],
  ["rule", "公式或规律怎么理解"],
  ["conditions", "什么时候可以用"],
  ["application", "本题这一步怎样用"],
];

export function TeachingExplanation({ teaching }) {
  const app = useApp();
  if (!teaching) return null;
  const experiment = experimentFor(Object.values(teaching).filter(x => typeof x === "string").join(" "));
  return (
    <dl className="teaching-explanation">
      {fields.map(([key, label]) =>
        teaching[key] ? (
          <div key={key}>
            <dt>{label}</dt>
            <dd>
              <Markup links={false}>{teaching[key]}</Markup>
            </dd>
          </div>
        ) : null,
      )}
      {experiment && <div><dt>动手验证原理</dt><dd><a href={`/experiments?kind=${experiment}`} onClick={e => { if (app?.go && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) { e.preventDefault(); app.go(`/experiments?kind=${experiment}`); } }}>打开{experimentNames[experiment]}实验</a></dd></div>}
    </dl>
  );
}
