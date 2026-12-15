import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { png } from "./helpers/document-v2.mjs";
import { readCloudPackage } from "../server/documents/cloud-zip.mjs";
import {
  readZipEntries,
  safeArchivePath,
} from "../server/documents/archive.mjs";
import {
  validateEdition,
  storeImage,
  imageType,
} from "../server/documents/edition.mjs";
import { contentListPages } from "../server/documents/text.mjs";
import { parseDocx, parsePlainText } from "../server/documents/docx.mjs";
const output = () => {
  mkdirSync(resolve("artifacts/document-v2/tests"), { recursive: true });
  return mkdtempSync(resolve("artifacts/document-v2/tests/assets-"));
};
const zip = (files) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([k, v]) => [
          k,
          typeof v === "string" ? strToU8(v) : v,
        ]),
      ),
    ),
  );
const list = [
  {
    type: "text",
    page_idx: 0,
    text: "图前正文 欧姆定律",
    bbox: [0, 0, 200, 30],
  },
  {
    type: "image",
    page_idx: 0,
    img_path: "images/circuit.png",
    image_caption: [],
  },
  { type: "equation", page_idx: 0, text: "V=IR" },
  { type: "ref_text", page_idx: 1, text: "参考文献说明" },
];
test("完整云包保留无图注图片/顺序/公式/原页码，丢图、缺路径和不支持格式均拒绝", async () => {
  const dir = output(),
    {
      list: raw,
      assetMap,
      assets,
    } = await readCloudPackage(
      zip({
        "root/book_content_list.json": JSON.stringify(list),
        "root/images/circuit.png": png(),
      }),
      dir,
    );
  const pages = contentListPages(
    raw,
    { start: 201, end: 202 },
    5000000,
    assetMap,
  );
  assert.equal(pages[0].blocks[1].type, "image");
  assert.equal(pages[0].blocks[1].text, "");
  assert.equal(pages[0].blocks[2].type, "equation");
  assert.equal(pages[0].blocks[1].source_index, 1);
  assert.deepEqual(pages[0].blocks[0].bbox, [0, 0, 200, 30]);
  assert.equal(
    validateEdition({ schema_version: 2, pages, assets }, dir, {
      startPage: 201,
    }).assets,
    1,
  );
  for (const [blocks, files, code] of [
    [list, {}, /MISSING_IMAGE_ASSET/],
    [[{ type: "image", page_idx: 0 }], {}, /MISSING_IMAGE_ASSET/],
    [
      list,
      { "images/circuit.png": Buffer.from("<svg>untrusted</svg>") },
      /UNSUPPORTED_IMAGE_FORMAT/,
    ],
  ])
    await assert.rejects(
      readCloudPackage(
        zip({ "content_list.json": JSON.stringify(blocks), ...files }),
        output(),
      ),
      code,
    );
  const a = assets[0];
  writeFileSync(join(dir, a.file), Buffer.from("corruption"));
  assert.throws(
    () =>
      validateEdition({ schema_version: 2, pages, assets }, dir, {
        startPage: 201,
      }),
    /INVALID_IMAGE_ASSET/,
  );
  const bad = {
    schema_version: 2,
    pages: [
      {
        page_number: 1,
        text: "x",
        blocks: [
          { id: "p1-b1", type: "image", text: "", asset_id: "0".repeat(64) },
        ],
      },
    ],
    assets: [],
  };
  assert.throws(() => validateEdition(bad, output()), /MISSING_IMAGE_ASSET/);
});
test("ZIP边界：路径穿越、重复文件名、CRC损坏和解压额度", async () => {
  for (const name of ["../bad", "/absolute", "C:/bad", "x\\y", "a/./b"])
    assert.equal(safeArchivePath(name), false);
  const bytes = zip({ "word/a.xml": "aaaaa", "word/b.xml": "bbbbb" });
  const duplicate = Buffer.from(bytes);
  let offset = 0;
  while ((offset = duplicate.indexOf("word/b.xml", offset)) >= 0) {
    duplicate.write("word/a.xml", offset);
    offset += 10;
  }
  await assert.rejects(
    readZipEntries(duplicate, () => true),
    /INVALID_PARSER_RESULT/,
  );
  await assert.rejects(
    readZipEntries(bytes, () => true, { maxTotal: 3 }),
    /CLOUD_RESULT_TOO_LARGE/,
  );
  const stored = Buffer.from(
    zipSync({ "a.txt": strToU8("hello-archive") }, { level: 0 }),
  );
  stored[stored.indexOf("hello-archive")] = 88;
  await assert.rejects(
    readZipEntries(stored, () => true),
    /INVALID_PARSER_RESULT/,
  );
  const image = png();
  assert.equal(imageType(image).mime, "image/png");
  assert.throws(() => imageType(image.subarray(0, 33)), /INVALID_IMAGE_ASSET/);
  const damaged = Buffer.from(image);
  damaged[damaged.length - 1] ^= 1;
  assert.throws(() => imageType(damaged), /INVALID_IMAGE_ASSET/);
});
const docXml = (body) =>
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>${body}</w:body></w:document>`;
const rel = (attrs) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" ${attrs}/></Relationships>`;
const body =
  '<w:p><w:r><w:t>图片前的正文内容</w:t></w:r><w:r><w:drawing><a:blip r:embed="r1"/></w:drawing></w:r><w:r><w:t>图片后的正文内容</w:t></w:r></w:p><w:p><m:oMath><m:f><m:num><m:r><m:t>V</m:t></m:r></m:num><m:den><m:r><m:t>I</m:t></m:r></m:den></m:f></m:oMath></w:p>';
test("DOCX原件统一提取图文和OMML公式，非PDF不伪造页码", async () => {
  const dir = output(),
    result = await parseDocx(
      zip({
        "word/document.xml": docXml(body),
        "word/_rels/document.xml.rels": rel('Target="media/a.png"'),
        "word/media/a.png": png(),
      }),
      dir,
    );
  assert.equal(result.schema_version, 2);
  assert.equal(result.pages[0].page_number, 0);
  assert.deepEqual(
    result.pages[0].blocks.map((b) => b.type),
    ["text", "image", "text", "equation"],
  );
  assert.match(result.pages[0].blocks[3].text, /\\frac\{V\}\{I\}/);
  assert.equal(validateEdition(result, dir, { pdf: false }).assets, 1);
  const b = result.pages[0].blocks[1];
  assert.deepEqual(readFileSync(join(dir, result.assets[0].file)), png());
  assert.equal(b.text, "");
});
test("DOCX外部图/缺图/未知公式/DTD均明确失败，不制造伪完整版本", async () => {
  await assert.rejects(
    parseDocx(
      zip({
        "word/document.xml": docXml(body),
        "word/_rels/document.xml.rels": rel(
          'Target="https://example.invalid/a.png" TargetMode="External"',
        ),
      }),
      output(),
    ),
    /EXTERNAL_IMAGE_REFERENCE/,
  );
  await assert.rejects(
    parseDocx(
      zip({
        "word/document.xml": docXml(body),
        "word/_rels/document.xml.rels": rel('Target="media/missing.png"'),
      }),
      output(),
    ),
    /MISSING_IMAGE_ASSET/,
  );
  await assert.rejects(
    parseDocx(
      zip({
        "word/document.xml": docXml(
          "<m:oMath><m:future><m:r><m:t>x</m:t></m:r></m:future></m:oMath>",
        ),
      }),
      output(),
    ),
    /UNSUPPORTED_WORD_MATH/,
  );
  await assert.rejects(
    parseDocx(
      zip({
        "word/document.xml":
          '<!DOCTYPE x [<!ENTITY ex SYSTEM "file:///etc/passwd">]>' +
          docXml(""),
      }),
      output(),
    ),
    /INVALID_PARSER_RESULT/,
  );
  const md = parsePlainText(
    "正文含图片 ![图](https://example.invalid/a.png) 不自动请求外部资源",
  );
  assert.equal(md.assets.length, 0);
  assert.equal(md.warnings.length, 1);
  assert.ok(!md.pages[0].text.includes("https:"));
});
