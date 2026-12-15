// Selection IDs are kept independently from the card opened for reading.
// Repeated `card` parameters preserve old single-card links without storing content in URLs.
export const CARD_BANK_LIMIT = 20;

export function uniqueBankCardIds(values = []) {
  return [
    ...new Set(
      values
        .filter((value) => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

export function addBankCards(selected, candidates) {
  return uniqueBankCardIds([...selected, ...candidates]).slice(
    0,
    CARD_BANK_LIMIT,
  );
}

export function toggleBankCard(selected, id) {
  return selected.includes(id)
    ? selected.filter((value) => value !== id)
    : addBankCards(selected, [id]);
}

export function retainBankCards(selected, entries) {
  const available = new Set(entries.map((entry) => entry.id));
  return uniqueBankCardIds(selected)
    .filter((id) => available.has(id))
    .slice(0, CARD_BANK_LIMIT);
}

export function cardBankHref(ids) {
  const query = new URLSearchParams();
  for (const id of addBankCards([], ids)) query.append("card", id);
  return "/question-banks" + (query.size ? "?" + query.toString() : "");
}

export function readCardBankEntry(search) {
  const all = uniqueBankCardIds(new URLSearchParams(search).getAll("card"));
  return {
    ids: all.slice(0, CARD_BANK_LIMIT),
    omitted: Math.max(0, all.length - CARD_BANK_LIMIT),
  };
}

export function shouldDeferCardEntry(busy, review) {
  return busy || review.dirty || review.saving;
}
