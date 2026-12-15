import { posix } from "node:path";
import { readZipEntries, safeArchivePath } from "./archive.mjs";
import { storeImage } from "./edition.mjs";
const listName = (name) => /(^|\/)(?:[^/]+_)?content_list\.json$/.test(name);
function contentList(entries) {
  const files = [...entries.keys()].filter(listName);
  if (files.length !== 1) throw new Error("INVALID_PARSER_RESULT");
  let list;
  try {
    list = JSON.parse(entries.get(files[0]).toString("utf8"));
  } catch {
    throw new Error("INVALID_PARSER_RESULT");
  }
  if (!Array.isArray(list) || list.length > 100000)
    throw new Error("INVALID_PARSER_RESULT");
  return { list, directory: posix.dirname(files[0]) };
}
// Read-only legacy utility; never used as a v2 completion checkpoint.
export async function readCloudContentList(buffer) {
  return contentList(await readZipEntries(buffer, listName)).list;
}
// A complete provider package, not a text-only result, is the unit of ingestion.
export async function readCloudPackage(buffer, output) {
  const entries = await readZipEntries(
    buffer,
    (name) => listName(name) || /(^|\/)images\//.test(name),
  );
  const { list, directory } = contentList(entries);
  const assetMap = new Map(),
    assets = new Map();
  for (const block of list) {
    if (block?.type === "image" && !block.img_path)
      throw new Error("MISSING_IMAGE_ASSET");
    if (!block?.img_path) continue;
    const ref = block.img_path;
    if (!safeArchivePath(ref) || !/^images\//.test(ref))
      throw new Error("INVALID_IMAGE_ASSET");
    if (assetMap.has(ref)) continue;
    const paths = [...new Set([posix.join(directory, ref), ref])].filter((p) =>
      entries.has(p),
    );
    if (paths.length !== 1) throw new Error("MISSING_IMAGE_ASSET");
    const asset = storeImage(output, entries.get(paths[0]));
    assets.set(asset.id, asset);
    assetMap.set(ref, asset.id);
  }
  return { list, assetMap, assets: [...assets.values()] };
}
