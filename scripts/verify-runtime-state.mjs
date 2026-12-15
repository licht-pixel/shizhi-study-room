// Read-only cutover checks. Never import app.mjs/openDatabase here: they run migrations.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { unseal } from "../server/security.mjs";

export const LEGACY_TABLES = Object.freeze([
  "users",
  "sessions",
  "events",
  "plans",
  "tasks",
  "notes",
  "checkins",
  "focus",
  "ai_settings",
  "conversations",
  "messages",
  "knowledge",
  "chunks",
  "ai_usage",
]);
export const DOCUMENT_TABLES = Object.freeze([
  "document_jobs",
  "document_files",
  "document_pages",
  "chunk_locations",
  "document_runner_lock",
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const packageVersion = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

// Hash the same JSON array as verify-upgrade.mjs without loading every document into memory.
function summarizeTable(db, name) {
  const digest = createHash("sha256");
  digest.update("[");
  let count = 0;
  for (const row of db
    .prepare(`SELECT * FROM ${name} ORDER BY rowid`)
    .iterate()) {
    if (count) digest.update(",");
    digest.update(JSON.stringify(row));
    count++;
  }
  digest.update("]");
  return { count, sha256: digest.digest("hex") };
}

export function readDatabaseState({ dataDir, masterKeyHex } = {}) {
  const root = resolve(dataDir);
  const db = new DatabaseSync(join(root, "study.db"), { readOnly: true });
  try {
    // All tables, credentials and integrity checks belong to one consistent read snapshot.
    db.exec("PRAGMA busy_timeout=5000; PRAGMA query_only=ON; BEGIN");
    const names = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name),
    );
    const missingLegacyTables = LEGACY_TABLES.filter(
      (name) => !names.has(name),
    );
    const missingDocumentTables = DOCUMENT_TABLES.filter(
      (name) => !names.has(name),
    );
    const integrityRows = db.prepare("PRAGMA integrity_check").all();
    const integrity =
      integrityRows.length === 1 && Object.values(integrityRows[0])[0] === "ok"
        ? "ok"
        : "failed";
    // Do not copy integrity/FK diagnostic row contents into evidence files.
    const foreignKeyErrors = db
      .prepare("PRAGMA foreign_key_check")
      .all().length;
    const legacyTables = Object.fromEntries(
      LEGACY_TABLES.filter((name) => names.has(name)).map((name) => [
        name,
        summarizeTable(db, name),
      ]),
    );
    const documentTableCounts = Object.fromEntries(
      DOCUMENT_TABLES.filter((name) => names.has(name)).map((name) => [
        name,
        db.prepare(`SELECT count(*) AS n FROM ${name}`).get().n,
      ]),
    );
    let aiSettingsCount = 0,
      decryptableAIKeys = 0;
    let key;
    try {
      const hex =
        masterKeyHex ?? readFileSync(join(root, "master.key"), "utf8").trim();
      if (typeof hex === "string" && /^[a-fA-F0-9]{64}$/.test(hex))
        key = Buffer.from(hex, "hex");
    } catch {
      /* Missing/invalid keys are counted as failed decryption, never printed. */
    }
    try {
      if (names.has("ai_settings")) {
        for (const row of db
          .prepare("SELECT api_key FROM ai_settings")
          .iterate()) {
          aiSettingsCount++;
          try {
            if (key && unseal(row.api_key, key).length > 0) decryptableAIKeys++;
          } catch {
            /* Keep ciphertext and crypto errors out of reports. */
          }
        }
      }
    } finally {
      key?.fill(0);
    }
    const migrations = names.has("migrations")
      ? db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((r) => r.version)
      : [];
    return {
      migrations,
      integrity,
      foreignKeyErrors,
      missingLegacyTables,
      missingDocumentTables,
      legacyTables,
      documentTableCounts,
      aiSettingsCount,
      decryptableAIKeys,
    };
  } finally {
    // A read transaction is deliberately rolled back and the read-only connection closed.
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  }
}

function readBaseline(path) {
  const bytes = readFileSync(path);
  const value = JSON.parse(bytes.toString("utf8"));
  if (
    value.phase !== "before" ||
    !Number.isFinite(Date.parse(value.verifiedAt)) ||
    value.integrity !== "ok" ||
    value.foreignKeyErrors !== 0 ||
    !Number.isSafeInteger(value.decryptableAIKeys) ||
    value.decryptableAIKeys < 0 ||
    !hashPattern.test(value.configurationSha256) ||
    !Array.isArray(value.migrations) ||
    !value.migrations.includes(1) ||
    !value.tables ||
    Object.keys(value.tables).length !== LEGACY_TABLES.length ||
    LEGACY_TABLES.some(
      (name) =>
        !Number.isSafeInteger(value.tables[name]?.count) ||
        value.tables[name].count < 0 ||
        !hashPattern.test(value.tables[name]?.sha256),
    ) ||
    value.tables.ai_settings.count !== value.decryptableAIKeys
  ) {
    throw new Error("INVALID_BASELINE");
  }
  return { value, sha256: sha256(bytes) };
}

function normalizeTarget(input) {
  const url = new URL(input);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("INVALID_TARGET");
  }
  return url.origin;
}

async function readEndpoint(baseUrl, path, maxBytes, timeoutMs) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const chunks = [];
  let bytes = 0;
  // Bound both the response duration and size, including streamed/chunked bodies.
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("RESPONSE_TOO_LARGE");
    chunks.push(chunk);
  }
  return {
    status: response.status,
    contentType: response.headers.get("content-type") || "",
    body: Buffer.concat(chunks).toString("utf8"),
  };
}

export async function verifyRuntimeState({
  baseUrl = "http://127.0.0.1:3200",
  expectedVersion = packageVersion,
  dataDir = "data",
  baselinePath = "artifacts/upgrade-20261003/preservation-before.json",
  envPath = ".env",
  masterKeyHex,
  timeoutMs = 5000,
} = {}) {
  const report = {
    schema: 1,
    checkedAt: new Date().toISOString(),
    status: "failed",
    exitCode: 1,
    target: { baseUrl: null, expectedVersion: null, dataDir: resolve(dataDir) },
    checks: {},
    runtime: {},
    database: null,
    preservation: { baselinePath: resolve(baselinePath) },
    issues: [],
    authenticatedReadOnlyCheck: "not_performed",
    notes: [
      "HTTP endpoint and selected local database are checked independently. Confirm the listening process uses this DATA_DIR; no process-to-database binding is asserted.",
      "Only GET /api/health and GET /settings are requested. No login, AI calls, migrations, setup or service restarts are performed.",
      "Legacy table comparison is exact, including sessions and events. Verify before login or other writes; never silently refresh a baseline after a mismatch.",
      "Configuration comparison covers the .env file, not the environment inherited by an already-running process.",
      "No account fields, document bodies, passwords, API key plaintext or encrypted keys are saved in this report.",
    ],
  };
  const issue = (code, message) => report.issues.push({ code, message });
  try {
    report.target.baseUrl = normalizeTarget(baseUrl);
    if (
      typeof expectedVersion !== "string" ||
      expectedVersion.length > 64 ||
      !versionPattern.test(expectedVersion) ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 30000
    )
      throw new Error("INVALID_OPTIONS");
    report.target.expectedVersion = expectedVersion;
  } catch {
    issue(
      "INVALID_TARGET",
      "Use a loopback HTTP(S) origin without credentials, path, query or fragment, a valid version and a 1–30000 ms timeout.",
    );
    return report;
  }

  try {
    const response = await readEndpoint(
      report.target.baseUrl,
      "/api/health",
      16 * 1024,
      timeoutMs,
    );
    report.runtime.healthStatus = response.status;
    const payload = JSON.parse(response.body);
    const valid =
      response.status === 200 &&
      /^application\/json\b/i.test(response.contentType) &&
      payload?.ok === true &&
      payload?.name === "shumei-study-room" &&
      typeof payload?.version === "string" &&
      payload.version.length <= 64 &&
      versionPattern.test(payload.version);
    report.checks.health = valid;
    if (valid)
      report.runtime.health = {
        ok: true,
        name: "shumei-study-room",
        version: payload.version,
      };
    else
      issue(
        "HEALTH_INVALID",
        "Health response must be HTTP 200 JSON for shumei-study-room with ok=true and a valid version.",
      );
  } catch {
    report.checks.health = false;
    issue(
      "HEALTH_READ_FAILED",
      "Health request failed, redirected, timed out, exceeded the size limit or returned invalid JSON.",
    );
  }
  report.checks.expectedVersion =
    report.checks.health === true &&
    report.runtime.health.version === expectedVersion;
  if (report.checks.health && !report.checks.expectedVersion)
    issue(
      "VERSION_MISMATCH",
      "The running service has not reached the expected version.",
    );
  try {
    const response = await readEndpoint(
      report.target.baseUrl,
      "/settings",
      256 * 1024,
      timeoutMs,
    );
    report.runtime.settingsStatus = response.status;
    report.checks.settingsPage =
      response.status === 200 &&
      /^text\/html\b/i.test(response.contentType) &&
      /<div\b[^>]*\bid=["']root["']/i.test(response.body);
    if (!report.checks.settingsPage)
      issue(
        "SETTINGS_INVALID",
        "Settings must return HTTP 200 HTML with the application root element.",
      );
  } catch {
    report.checks.settingsPage = false;
    issue(
      "SETTINGS_READ_FAILED",
      "Settings request failed, redirected, timed out or exceeded the size limit.",
    );
  }

  try {
    report.database = readDatabaseState({ dataDir, masterKeyHex });
    const state = report.database;
    report.checks.databaseIntegrity = state.integrity === "ok";
    report.checks.foreignKeys = state.foreignKeyErrors === 0;
    report.checks.legacySchema = state.missingLegacyTables.length === 0;
    report.checks.documentSchema = state.missingDocumentTables.length === 0;
    report.checks.migration2 =
      state.migrations.includes(1) && state.migrations.includes(2);
    report.checks.aiKeysDecryptable =
      state.aiSettingsCount === state.decryptableAIKeys;
    for (const [check, code] of [
      ["databaseIntegrity", "DATABASE_INTEGRITY"],
      ["foreignKeys", "FOREIGN_KEYS"],
      ["legacySchema", "LEGACY_SCHEMA"],
      ["documentSchema", "DOCUMENT_SCHEMA"],
      ["migration2", "MIGRATION_2"],
      ["aiKeysDecryptable", "AI_KEY_DECRYPTION"],
    ]) {
      if (!report.checks[check])
        issue(code, `Read-only database check failed: ${check}.`);
    }
  } catch {
    issue(
      "DATABASE_READ_FAILED",
      "The selected database could not be read. No database is created or migrated by this command.",
    );
  }

  let baseline;
  try {
    const read = readBaseline(baselinePath);
    baseline = read.value;
    Object.assign(report.preservation, {
      baselineSha256: read.sha256,
      baselineVerifiedAt: baseline.verifiedAt,
    });
  } catch {
    issue(
      "BASELINE_INVALID",
      "The preservation baseline is missing or invalid. It has not been replaced.",
    );
  }
  try {
    report.preservation.configurationSha256 = sha256(readFileSync(envPath));
    report.checks.configurationPreserved =
      !!baseline &&
      report.preservation.configurationSha256 === baseline.configurationSha256;
    if (baseline && !report.checks.configurationPreserved)
      issue(
        "CONFIGURATION_CHANGED",
        "The .env file differs from the preservation baseline.",
      );
  } catch {
    report.checks.configurationPreserved = false;
    issue("CONFIGURATION_READ_FAILED", "The .env file could not be read.");
  }
  if (baseline && report.database) {
    const changedTables = LEGACY_TABLES.filter((name) => {
      const current = report.database.legacyTables[name];
      return (
        !current ||
        current.count !== baseline.tables[name].count ||
        current.sha256 !== baseline.tables[name].sha256
      );
    });
    Object.assign(report.preservation, {
      comparedTables: LEGACY_TABLES.length,
      changedTables,
    });
    report.checks.legacyDataPreserved = changedTables.length === 0;
    report.checks.aiKeysPreserved =
      report.database.decryptableAIKeys === baseline.decryptableAIKeys;
    if (!report.checks.legacyDataPreserved)
      issue(
        "LEGACY_DATA_CHANGED",
        "One or more legacy table counts or digests differ. Review the maintenance window before attempting a new baseline.",
      );
    if (!report.checks.aiKeysPreserved)
      issue(
        "AI_KEY_COUNT_CHANGED",
        "The count of decryptable AI settings differs from the baseline.",
      );
  }

  if (report.issues.length === 0) {
    report.status = "verified";
    report.exitCode = 0;
  } else if (
    report.runtime.health?.version === "0.1.0" &&
    expectedVersion === "0.2.0" &&
    report.issues.every(({ code }) =>
      ["VERSION_MISMATCH", "DOCUMENT_SCHEMA", "MIGRATION_2"].includes(code),
    )
  ) {
    report.status = "pending_cutover";
    report.exitCode = 2;
  }
  return report;
}

// Replace the latest attempt, including failure/pending states, so an old success never lingers.
export function writeRuntimeReport(report, artifactDir) {
  const root = resolve(artifactDir);
  mkdirSync(root, { recursive: true });
  const target = join(root, "runtime-state.json");
  const temporary = join(root, `.runtime-state-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, target);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return target;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const artifactDir = resolve(
      process.env.RUNTIME_ARTIFACT_DIR || "artifacts/upgrade-20261003",
    );
    const report = await verifyRuntimeState({
      baseUrl:
        process.env.RUNTIME_BASE_URL ||
        `http://127.0.0.1:${process.env.RUNTIME_PORT || process.env.PORT || 3200}`,
      expectedVersion: process.env.EXPECTED_VERSION || packageVersion,
      dataDir: process.env.DATA_DIR || "data",
      envPath: process.env.RUNTIME_ENV_FILE || ".env",
      baselinePath:
        process.env.RUNTIME_BASELINE ||
        join(artifactDir, "preservation-before.json"),
      masterKeyHex: process.env.MASTER_KEY || undefined,
    });
    const output = writeRuntimeReport(report, artifactDir);
    console.log(
      JSON.stringify(
        {
          status: report.status,
          version: report.runtime.health?.version || null,
          expectedVersion: report.target.expectedVersion,
          migrations: report.database?.migrations || null,
          allLegacyDataPreserved: report.checks.legacyDataPreserved === true,
          decryptableAIKeys: report.database?.decryptableAIKeys ?? null,
          issues: report.issues.map(({ code }) => code),
          output,
        },
        null,
        2,
      ),
    );
    process.exitCode = report.exitCode;
  } catch {
    console.error(
      "Runtime verification did not complete; no successful verification is asserted.",
    );
    process.exitCode = 1;
  }
}
