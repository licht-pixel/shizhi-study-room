import { posix } from "node:path";
import { SaxesParser } from "saxes";
import { readZipEntries, safeArchivePath } from "./archive.mjs";
import { DOCUMENT_SCHEMA, storeImage } from "./edition.mjs";
import { cleanDocumentText } from "./text.mjs";
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const M = "http://schemas.openxmlformats.org/officeDocument/2006/math";
function xml(bytes) {
  if (!bytes) throw new Error("INVALID_PARSER_RESULT");
  const root = { children: [] },
    stack = [root];
  let count = 0;
  const p = new SaxesParser({ xmlns: true });
  p.on("doctype", () => {
    throw new Error("INVALID_PARSER_RESULT");
  });
  p.on("opentag", (tag) => {
    if (++count > 200000 || stack.length > 200)
      throw new Error("INVALID_PARSER_RESULT");
    const node = {
      name: tag.local,
      uri: tag.uri,
      attrs: Object.fromEntries(
        Object.values(tag.attributes).map((a) => [a.local, a.value]),
      ),
      children: [],
    };
    stack.at(-1).children.push(node);
    stack.push(node);
  });
  p.on("text", (text) => stack.at(-1).children.push(text));
  p.on("closetag", () => stack.pop());
  p.write(bytes.toString("utf8")).close();
  return root;
}
const nodes = (n) => n.children.filter((c) => typeof c !== "string");
const child = (n, key) => nodes(n).find((c) => c.name === key);
const rawText = (n) =>
  !n ? "" : typeof n === "string" ? n : n.children.map(rawText).join("");
function math(n) {
  if (!n) return "";
  if (typeof n === "string") return "";
  const get = (key) => math(child(n, key)),
    combine = () => n.children.map(math).join("");
  switch (n.name) {
    case "t":
      return rawText(n)
        .replace(/([{}#$%&_])/g, "\\$1")
        .replace(/∑/g, "\\sum ")
        .replace(/∫/g, "\\int ")
        .replace(/∞/g, "\\infty ");
    case "f":
      return `\\frac{${get("num")}}{${get("den")}}`;
    case "sSub":
      return `{${get("e")}}_{${get("sub")}}`;
    case "sSup":
      return `{${get("e")}}^{${get("sup")}}`;
    case "sSubSup":
      return `{${get("e")}}_{${get("sub")}}^{${get("sup")}}`;
    case "rad":
      return `\\sqrt${get("deg") ? `[${get("deg")}]` : ""}{${get("e")}}`;
    case "nary": {
      const chr =
        child(child(n, "naryPr") || { children: [] }, "chr")?.attrs.val || "∫";
      const op = { "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∮": "\\oint" }[
        chr
      ];
      if (!op) throw new Error("UNSUPPORTED_WORD_MATH");
      return `${op}_{${get("sub")}}^{${get("sup")}} ${get("e")}`;
    }
    case "d": {
      const prop = child(n, "dPr") || { children: [] };
      const left = child(prop, "begChr")?.attrs.val ?? "(",
        right = child(prop, "endChr")?.attrs.val ?? ")";
      const delimiter = (s) => ({ "{": "\\{", "}": "\\}", "": "." })[s] ?? s;
      return `\\left${delimiter(left)} ${get("e")} \\right${delimiter(right)}`;
    }
    case "m":
      return `\\begin{matrix}${nodes(n)
        .filter((c) => c.name === "mr")
        .map((r) =>
          nodes(r)
            .filter((c) => c.name === "e")
            .map(math)
            .join(" & "),
        )
        .join(" \\\\ ")}\\end{matrix}`;
    case "eqArr":
      return `\\begin{gathered}${nodes(n)
        .filter((c) => c.name === "e")
        .map(math)
        .join(" \\\\ ")}\\end{gathered}`;
    case "oMath":
    case "oMathPara":
    case "r":
    case "e":
    case "num":
    case "den":
    case "sub":
    case "sup":
    case "deg":
      return combine();
    default:
      if (/Pr$/.test(n.name) || n.uri !== M) return "";
      throw new Error("UNSUPPORTED_WORD_MATH");
  }
}
export async function parseDocx(buffer, output) {
  const entries = await readZipEntries(
    buffer,
    (n) => /^word\/(?:[^/]+\.xml|_rels\/[^/]+\.rels|media\/[^/]+)$/.test(n),
    { maxTotal: 64 * 1024 ** 2, maxEntries: 5000, maxEntry: 16 * 1024 ** 2 },
  );
  const blocks = [],
    assets = new Map(),
    seenParts = new Set();
  const emit = (type, text, extra = {}) => {
    text = cleanDocumentText(text);
    if (text || extra.asset_id)
      blocks.push({ id: `p0-b${blocks.length + 1}`, type, text, ...extra });
  };
  function part(name) {
    if (seenParts.has(name)) return;
    seenParts.add(name);
    const tree = xml(entries.get(name)),
      relationships = new Map();
    const relBytes = entries.get(`word/_rels/${posix.basename(name)}.rels`);
    if (relBytes) {
      const walkRel = (n) => {
        for (const c of nodes(n)) {
          if (c.name === "Relationship") relationships.set(c.attrs.Id, c.attrs);
          walkRel(c);
        }
      };
      walkRel(xml(relBytes));
    }
    let text = "";
    const flush = () => {
      if (text.trim()) emit("text", text);
      text = "";
    };
    function reference(id) {
      const rel = relationships.get(id);
      if (!rel || rel.TargetMode === "External")
        throw new Error("EXTERNAL_IMAGE_REFERENCE");
      const target = posix.join(posix.dirname(name), rel.Target || "");
      if (
        !safeArchivePath(target) ||
        !target.startsWith("word/") ||
        !entries.has(target)
      )
        throw new Error("MISSING_IMAGE_ASSET");
      return target;
    }
    const auxiliary = [];
    function walk(n) {
      if (typeof n === "string") return;
      if (n.uri === M && ["oMath", "oMathPara"].includes(n.name)) {
        flush();
        emit("equation", `$$\n${math(n)}\n$$`);
        return;
      }
      if (n.uri === W && n.name === "t") {
        text += rawText(n);
        return;
      }
      if (n.uri === W && ["tab", "br", "cr"].includes(n.name)) {
        text += n.name === "tab" ? "\t" : "\n";
        return;
      }
      if (
        (n.name === "blip" && (n.attrs.embed || n.attrs.link)) ||
        (n.name === "imagedata" && n.attrs.id)
      ) {
        flush();
        const target = reference(n.attrs.embed || n.attrs.link || n.attrs.id);
        const a = storeImage(output, entries.get(target));
        assets.set(a.id, a);
        emit("image", "", { asset_id: a.id });
        return;
      }
      if (
        n.uri === W &&
        ["headerReference", "footerReference"].includes(n.name)
      )
        auxiliary.push(reference(n.attrs.id));
      // An AlternateContent fallback is not a second copy of the same drawing.
      const list =
        n.name === "AlternateContent"
          ? [
              nodes(n).find((c) => c.name === "Choice") ||
                nodes(n).find((c) => c.name === "Fallback"),
            ].filter(Boolean)
          : nodes(n);
      for (const c of list) walk(c);
      if (n.uri === W && n.name === "p") flush();
    }
    walk(tree);
    flush();
    for (const target of auxiliary) part(target);
  }
  part("word/document.xml");
  return {
    schema_version: DOCUMENT_SCHEMA,
    parser: "DOCX structured/2",
    pages: [
      {
        page_number: 0,
        text: blocks
          .map((b) => b.text)
          .filter(Boolean)
          .join("\n\n"),
        blocks,
      },
    ],
    assets: [...assets.values()],
  };
}
export function parsePlainText(text) {
  const clean = cleanDocumentText(text);
  // External Markdown images are explicitly unresolved references, never silently fetched.
  const references = [...text.matchAll(/!\[([^\]]*)\]\(([^\n)]*)\)/g)].map(
    (m) => m[1] || "未附带的图片",
  );
  return {
    schema_version: DOCUMENT_SCHEMA,
    parser: "local-text/2",
    pages: [
      {
        page_number: 0,
        text: clean,
        blocks: [{ id: "p0-b1", type: "text", text: clean }],
      },
    ],
    assets: [],
    warnings: references.length
      ? [
          `此 Markdown 含 ${references.length} 处图片引用，上传文件不含对应图片资产。请上传包含图片的 PDF 或 DOCX。`,
        ]
      : [],
  };
}
