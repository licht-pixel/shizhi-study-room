// Page offsets are created from trusted database rows, never from model-reported page numbers.
export function questionPageText(pages, { markers = true } = {}) {
  let text = "";
  const ranges = [];
  for (const page of pages) {
    if (text) text += "\n\n";
    const start = text.length;
    text += (markers ? `[原文第${page.page_number}页]\n` : "") + page.body;
    ranges.push({ page: page.page_number, start, end: text.length });
  }
  return { text, ranges };
}
export function quotePageRange(
  text,
  ranges,
  quote,
  start = 0,
  end = text.length,
) {
  if (!quote || !ranges.length) return {};
  const index = text.indexOf(quote, start);
  if (index < 0 || index + quote.length > end) return {};
  const repeat = text.indexOf(quote, index + 1);
  // Repeated quotations cannot uniquely establish a page. Keep the selected range.
  if (repeat >= 0 && repeat + quote.length <= end) return {};
  const touched = ranges.filter(
    (r) => r.start < index + quote.length && r.end > index,
  );
  return touched.length
    ? { page_from: touched[0].page, page_to: touched.at(-1).page }
    : {};
}
