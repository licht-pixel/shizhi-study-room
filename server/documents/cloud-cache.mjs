import { writeFileSync, renameSync, readFileSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
export function saveJson(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  renameSync(temp, path);
}
export function loadJson(path, maxBytes = 32 * 1024 * 1024) {
  try {
    if (statSync(path).size > maxBytes) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
