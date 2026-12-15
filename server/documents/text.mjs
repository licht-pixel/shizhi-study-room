// Never store embedded image bytes as searchable text. Captions/table bodies survive.
export function cleanDocumentText(text) {
  return text
    .replace(
      /data:image\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*;base64,[a-z0-9+/=\r\n]+/gi,
      "",
    )
    .replace(/!\[([^\]]*)\]\([^\n)]*\)/g, (_, alt) =>
      alt ? `[图片：${alt}]` : "",
    )
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/\x00/g, "")
    .trim();
}
const strings = (value) =>
  Array.isArray(value)
    ? value.filter((x) => typeof x === "string").join("\n")
    : typeof value === "string"
      ? value
      : "";
function htmlText(text) {
  return text
    .replace(/<\/(?:tr|p|div)>/gi, "\n")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:td|th)>/gi, " | ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (s, n) =>
      Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : s,
    );
}
export function contentListPages(
  list,
  { start, end },
  maxCharacters = 2000000,
  assetMap,
) {
  if (!Array.isArray(list) || list.length > 100000)
    throw new Error("INVALID_PARSER_RESULT");
  const pages = Array.from({ length: end - start + 1 }, (_, i) => ({
    page_number: start + i,
    text: "",
    blocks: [],
  }));
  let chars = 0;
  for (const [sourceIndex, block] of list.entries()) {
    if (
      !block ||
      !Number.isInteger(block.page_idx) ||
      block.page_idx < 0 ||
      block.page_idx >= pages.length
    )
      throw new Error("INVALID_PARSER_RESULT");
    let text;
    switch (block.type) {
      case "text":
      case "ref_text":
      case "equation":
      case "title":
      case "header":
      case "footer":
      case "page_number":
      case "aside_text":
      case "page_footnote":
      case "phonetic":
        text = strings(block.text);
        break;
      case "list":
      case "reference":
        text = strings(block.list_items ?? block.text);
        break;
      case "seal":
        text = strings(block.text ?? block.seal_text);
        break;
      case "chart":
        text = [
          strings(block.chart_caption),
          htmlText(strings(block.chart_body)),
          strings(block.chart_footnote),
        ]
          .filter(Boolean)
          .join("\n");
        break;
      case "image":
        text = [strings(block.image_caption), strings(block.image_footnote)]
          .filter(Boolean)
          .join("\n");
        break;
      case "table":
        text = [
          strings(block.table_caption),
          htmlText(strings(block.table_body)),
          strings(block.table_footnote),
        ]
          .filter(Boolean)
          .join("\n");
        break;
      case "code":
        text = [
          strings(block.code_caption),
          strings(block.code_body),
          strings(block.code_footnote),
        ]
          .filter(Boolean)
          .join("\n");
        break;
      default:
        // Retain the raw result upstream; never silently drop an unknown block.
        throw Object.assign(new Error("INVALID_PARSER_RESULT"), {
          code: "UNSUPPORTED_PARSER_BLOCK",
          blockType: /^[a-z_]{1,40}$/.test(block.type) ? block.type : "unknown",
        });
    }
    text = cleanDocumentText(text);
    const asset_id = block.img_path && assetMap?.get(block.img_path);
    if (
      assetMap &&
      ((block.type === "image" && !asset_id) || (block.img_path && !asset_id))
    )
      throw new Error("MISSING_IMAGE_ASSET");
    if (!text && !asset_id) continue;
    const page = pages[block.page_idx];
    const append = (page.text ? "\n\n" : "") + text;
    chars += append.length;
    if (chars > maxCharacters) throw new Error("CHARACTER_LIMIT");
    page.text += append;
    if (page.blocks.length >= 10000) throw new Error("INVALID_PARSER_RESULT");
    page.blocks.push({
      id: `p${page.page_number}-b${page.blocks.length + 1}`,
      type: block.type,
      text,
      ...(asset_id ? { asset_id } : {}),
      ...(Number.isInteger(block.text_level)
        ? { level: block.text_level }
        : {}),
      source_index: sourceIndex,
      ...(Array.isArray(block.bbox) &&
      block.bbox.length === 4 &&
      block.bbox.every(Number.isFinite)
        ? { bbox: block.bbox }
        : {}),
    });
  }
  return pages;
}
