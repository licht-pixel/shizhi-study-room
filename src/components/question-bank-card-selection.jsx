import { X } from "lucide-react";
import { Button } from "./ui.jsx";
import { CARD_BANK_LIMIT } from "./question-bank-card-selection.js";

export function BankCardSelection({
  entries,
  onRemove,
  onClear,
  perCard,
  children,
}) {
  return (
    <section className="bank-card-selection" aria-label="已选组库卡片">
      <div className="bank-card-selection-header">
        <div>
          <strong>
            {entries.length
              ? `${entries.length} 张知识卡片 → 1 个新题库`
              : "选择多张知识卡片，合成一个题库"}
          </strong>
          <p role="status">
            已选 {entries.length} / {CARD_BANK_LIMIT} 张 ·
            搜索、筛选和翻页不会清空选择。
          </p>
        </div>
        <div className="bank-card-selection-actions">
          <Button
            type="button"
            tone="subtle"
            disabled={!entries.length}
            onClick={onClear}
          >
            清空选择
          </Button>
          {children}
        </div>
      </div>
      {entries.length > 0 && (
        <ul className="bank-card-selection-chips" aria-label="已选卡片清单">
          {entries.map((entry) => (
            <li key={entry.id}>
              <span title={entry.conversation_title}>{entry.card.title}</span>
              <button
                type="button"
                aria-label={`移除组库卡片：${entry.card.title}`}
                onClick={() => onRemove(entry.id)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {perCard && (
        <p className="bank-card-selection-target">
          每张卡片目标 {perCard} 道，共 {entries.length * perCard}{" "}
          道；重复题会合并，最终题数以生成结果为准。
        </p>
      )}
    </section>
  );
}
