// Sources belong only to the open conversation. Card citation numbers are local
// to each card, so retain their origin instead of assigning new global numbers.
export function learningSources(state, messages = []) {
  const found = new Map();
  function add(source, origin) {
    if (!source || typeof source !== "object") return;
    const key = JSON.stringify([
      source.doc_id || "", source.edition_id || "",
      source.chunk_id ?? source.chunk ?? "", source.asset_id || source.asset_url || "",
      source.page_number ?? source.page ?? source.page_start ?? "",
      source.content || "", source.title || "",
    ]);
    const label = `${origin}${source.index != null ? ` [${source.index}]` : ""}`;
    if (!found.has(key)) found.set(key, { key, source, references: [] });
    const entry = found.get(key);
    if (!entry.references.includes(label)) entry.references.push(label);
  }
  let turn = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    turn++;
    for (const source of message.sources || []) add(source, `第 ${turn} 次回复`);
  }
  for (const card of state?.cards || [])
    for (const source of card.sources || []) add(source, `卡片「${card.title}」`);
  return [...found.values()];
}
