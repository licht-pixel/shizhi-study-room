import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const raw = readFileSync(
  new URL("./skills/teach/SKILL.md", import.meta.url),
  "utf8",
);
const source = JSON.parse(
  readFileSync(new URL("./skills/teach/source.json", import.meta.url), "utf8"),
);
export const teachingSkill = Object.freeze({
  name: "textbook-teach",
  version: source.adapted_version,
  sha256: createHash("sha256").update(raw).digest("hex"),
  upstream_commit: source.commit,
});
// Server-owned, versioned policy only. Never load a path or instructions from a request.
export const teachingInstructions = raw
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
  .trim();

// Persist the exact instructions with their provenance. Resuming a session must
// not pair its old teaching policy with the current server's version or hash.
export const teachingSnapshot = Object.freeze({
  skill: teachingSkill,
  teaching_instructions: teachingInstructions,
});
