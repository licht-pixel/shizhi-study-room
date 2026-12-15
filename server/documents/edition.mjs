import { createHash, randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { join, dirname } from "node:path";
export const DOCUMENT_SCHEMA = 2;
export const digest = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
export function saveBytes(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, bytes, { mode: 0o600 });
  renameSync(temp, path);
}
export function imageType(bytes) {
  if (bytes.length < 12 || bytes.length > 16 * 1024 ** 2)
    throw new Error("INVALID_IMAGE_ASSET");
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    if (bytes.length < 33 || bytes.toString("ascii", 12, 16) !== "IHDR")
      throw new Error("INVALID_IMAGE_ASSET");
    const w = bytes.readUInt32BE(16),
      h = bytes.readUInt32BE(20);
    if (!w || !h || w * h > 100000000) throw new Error("INVALID_IMAGE_ASSET");
    let offset = 8,
      data = false,
      ended = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset),
        end = offset + 12 + length;
      if (
        end > bytes.length ||
        crc32(bytes.subarray(offset + 4, end - 4)) !==
          bytes.readUInt32BE(end - 4)
      )
        throw new Error("INVALID_IMAGE_ASSET");
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      if (type === "IDAT") data = true;
      if (type === "IEND") {
        if (length !== 0 || end !== bytes.length)
          throw new Error("INVALID_IMAGE_ASSET");
        ended = true;
        break;
      }
      offset = end;
    }
    if (!data || !ended) throw new Error("INVALID_IMAGE_ASSET");
    return { ext: "png", mime: "image/png" };
  }
  if (
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255 &&
    bytes[bytes.length - 2] === 255 &&
    bytes[bytes.length - 1] === 217
  )
    return { ext: "jpg", mime: "image/jpeg" };
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6)))
    return { ext: "gif", mime: "image/gif" };
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return { ext: "webp", mime: "image/webp" };
  throw new Error("UNSUPPORTED_IMAGE_FORMAT");
}
export function storeImage(output, bytes) {
  const { ext, mime } = imageType(bytes),
    id = digest(bytes);
  const file = `assets/${id}.${ext}`;
  saveBytes(join(output, file), bytes);
  return { id, file, mime, size: bytes.length, sha256: id };
}
export function verifyAssets(output, assets) {
  if (!Array.isArray(assets) || assets.length > 100000)
    throw new Error("INVALID_PARSER_RESULT");
  const seen = new Set();
  let total = 0;
  for (const a of assets) {
    if (
      !a ||
      !/^[a-f0-9]{64}$/.test(a.id) ||
      a.sha256 !== a.id ||
      !/^assets\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(a.file) ||
      !a.file.startsWith(`assets/${a.id}.`) ||
      seen.has(a.id)
    )
      throw new Error("INVALID_IMAGE_ASSET");
    seen.add(a.id);
    const file = join(output, a.file);
    let diskSize;
    try {
      diskSize = statSync(file).size;
    } catch (e) {
      if (e.code === "ENOENT") throw new Error("MISSING_IMAGE_ASSET");
      throw e;
    }
    if (
      diskSize !== a.size ||
      a.size > 16 * 1024 ** 2 ||
      (total += a.size) > 1024 ** 3
    )
      throw new Error("INVALID_IMAGE_ASSET");
    const bytes = readFileSync(file);
    if (digest(bytes) !== a.sha256 || imageType(bytes).mime !== a.mime)
      throw new Error("INVALID_IMAGE_ASSET");
  }
  return seen;
}
export function validateEdition(
  result,
  output,
  { pdf = true, maxCharacters = 5000000, startPage = pdf ? 1 : 0 } = {},
) {
  if (
    result.schema_version !== DOCUMENT_SCHEMA ||
    !Array.isArray(result.pages) ||
    !result.pages.length ||
    result.pages.length > 1000
  )
    throw new Error("INVALID_PARSER_RESULT");
  const assets = verifyAssets(output, result.assets);
  let characters = 0;
  const used = new Set();
  for (const [index, page] of result.pages.entries()) {
    if (
      page.page_number !== startPage + index ||
      typeof page.text !== "string" ||
      !Array.isArray(page.blocks) ||
      page.blocks.length > 10000
    )
      throw new Error("INVALID_PARSER_RESULT");
    characters += page.text.length;
    if (characters > maxCharacters) throw new Error("CHARACTER_LIMIT");
    for (const [order, block] of page.blocks.entries()) {
      if (
        !block ||
        block.id !== `p${page.page_number}-b${order + 1}` ||
        typeof block.text !== "string" ||
        typeof block.type !== "string"
      )
        throw new Error("INVALID_PARSER_RESULT");
      if (block.asset_id) {
        if (!assets.has(block.asset_id)) throw new Error("MISSING_IMAGE_ASSET");
        used.add(block.asset_id);
      } else if (block.type === "image") throw new Error("MISSING_IMAGE_ASSET");
    }
  }
  if (used.size !== assets.size) throw new Error("INVALID_IMAGE_ASSET");
  return { pages: result.pages.length, assets: assets.size, characters };
}
