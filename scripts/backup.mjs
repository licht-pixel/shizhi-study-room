import { pathToFileURL } from "node:url";
import { DatabaseSync, backup } from "node:sqlite";
import { createHash } from "node:crypto";
import { resolve, join, extname } from "node:path";
import {
  mkdirSync,
  existsSync,
  writeFileSync,
  statSync,
  lstatSync,
  createReadStream,
  createWriteStream,
  unlinkSync,
} from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

// Snapshot the DB first, then copy precisely the acknowledged, immutable file prefixes
// referenced by that snapshot. A concurrent deletion invalidates this attempt, never
// produces a success manifest. Parser caches are rebuildable and intentionally excluded.
export async function createBackup({
  dataDir = process.env.DATA_DIR || "data",
  outputRoot = "backups",
} = {}) {
  const dir = resolve(dataDir);
  if (!existsSync(join(dir, "study.db")))
    throw new Error("数据库尚未创建，请先启动平台");
  const output = resolve(
    outputRoot,
    new Date().toISOString().replace(/[:.]/g, "-"),
  );
  mkdirSync(output, { recursive: true });
  const pending = join(output, "INCOMPLETE.txt");
  writeFileSync(
    pending,
    "备份未完成。仅含 manifest.json 且校验通过的备份可恢复。\n",
  );
  const source = new DatabaseSync(join(dir, "study.db"), { readOnly: true });
  try {
    await backup(source, join(output, "study.db"));
  } finally {
    source.close();
  }
  const snapshot = new DatabaseSync(join(output, "study.db"), {
    readOnly: true,
  });
  const files = [];
  // Local video uploads are append-only up to received_bytes, just like documents.
  // Remote download/transcode work is disposable; transcript and notes live in SQLite.
  async function copyVideoPrefix(row) {
    const ext = extname(row.filename).toLowerCase();
    if (
      !/^[a-f0-9-]{36}$/.test(row.id) ||
      ![
        ".mp4",
        ".webm",
        ".mov",
        ".mkv",
        ".m4v",
        ".mp3",
        ".wav",
        ".m4a",
      ].includes(ext) ||
      /[\\/\x00-\x1f]/.test(row.filename) ||
      !Number.isSafeInteger(row.received_bytes) ||
      row.received_bytes < 0 ||
      !Number.isSafeInteger(row.expected_bytes) ||
      row.received_bytes > row.expected_bytes
    ) {
      throw new Error("非法视频存储路径或已确认长度，停止备份");
    }
    const relative = join("video-notes", row.id, "source" + ext);
    const from = join(dir, relative),
      to = join(output, relative);
    for (const path of [
      join(dir, "video-notes"),
      join(dir, "video-notes", row.id),
      from,
    ]) {
      if (lstatSync(path).isSymbolicLink())
        throw new Error("视频存储路径含链接，停止备份");
    }
    if (!lstatSync(from).isFile() || statSync(from).size < row.received_bytes)
      throw new Error("视频原文件短于数据库已确认的长度，停止备份");
    mkdirSync(join(output, "video-notes", row.id), { recursive: true });
    const hash = createHash("sha256");
    let copied = 0;
    if (row.received_bytes)
      await pipeline(
        createReadStream(from, { start: 0, end: row.received_bytes - 1 }),
        new Transform({
          transform(chunk, _, done) {
            hash.update(chunk);
            copied += chunk.length;
            done(null, chunk);
          },
        }),
        createWriteStream(to, { flags: "wx", mode: 0o600 }),
      );
    else writeFileSync(to, "", { flag: "wx", mode: 0o600 });
    const digest = hash.digest("hex"),
      sourceHash = createHash("sha256");
    if (
      copied !== row.received_bytes ||
      statSync(from).size < row.received_bytes
    )
      throw new Error("视频原件在复制过程中发生变化，停止备份");
    if (row.received_bytes)
      for await (const bytes of createReadStream(from, {
        start: 0,
        end: row.received_bytes - 1,
      }))
        sourceHash.update(bytes);
    if (sourceHash.digest("hex") !== digest)
      throw new Error("视频原件复制校验失败，停止备份");
    files.push({
      path: relative.replaceAll("\\", "/"),
      size: copied,
      sha256: digest,
    });
  }
  try {
    if (
      snapshot
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='document_jobs'",
        )
        .get()
    ) {
      for (const job of snapshot
        .prepare(
          "SELECT id,filename,received,status,fingerprint FROM document_jobs ORDER BY id",
        )
        .all()) {
        if (
          !/^[a-f0-9-]{36}$/.test(job.id) ||
          ![".pdf", ".txt", ".md", ".docx"].includes(
            extname(job.filename).toLowerCase(),
          )
        )
          throw new Error("非法文档存储路径，停止备份");
        const relative = join(
          "documents",
          job.id,
          "source" + extname(job.filename).toLowerCase(),
        );
        const from = join(dir, relative),
          to = join(output, relative);
        if (statSync(from).size < job.received)
          throw new Error("原文件短于数据库已确认的长度，停止备份");
        mkdirSync(join(output, "documents", job.id), { recursive: true });
        const hash = createHash("sha256");
        let copied = 0;
        if (job.received)
          await pipeline(
            createReadStream(from, { start: 0, end: job.received - 1 }),
            new Transform({
              transform(chunk, _, done) {
                hash.update(chunk);
                copied += chunk.length;
                done(null, chunk);
              },
            }),
            createWriteStream(to, { flags: "wx", mode: 0o600 }),
          );
        else writeFileSync(to, "", { flag: "wx", mode: 0o600 });
        const digest = hash.digest("hex");
        if (
          copied !== job.received ||
          (job.status === "ready" && digest !== job.fingerprint)
        )
          throw new Error("原文件复制校验失败，停止备份");
        files.push({
          path: relative.replaceAll("\\", "/"),
          size: copied,
          sha256: digest,
        });
      }
    }
    if (
      snapshot
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='video_notes'",
        )
        .get()
    ) {
      for (const row of snapshot
        .prepare(
          "SELECT id,filename,received_bytes,expected_bytes FROM video_notes WHERE source_kind='local' ORDER BY id",
        )
        .all())
        await copyVideoPrefix(row);
    }
  } finally {
    snapshot.close();
  }
  const dbHash = createHash("sha256");
  for await (const bytes of createReadStream(join(output, "study.db")))
    dbHash.update(bytes);
  files.unshift({
    path: "study.db",
    size: statSync(join(output, "study.db")).size,
    sha256: dbHash.digest("hex"),
  });
  writeFileSync(
    join(output, "README.txt"),
    "SQLite 在线快照 + 快照所引用的文档与本地视频原文件已确认字节前缀。视频转录/笔记/在线来源保存在数据库中，下载/转码临时目录不备份。manifest.json 含各文件 SHA-256；恢复前校验。解析检查点不备份，处理中任务恢复后从原件重新解析。master.key / MASTER_KEY 必须另行离线保管。详见 docs/DOCUMENT-PIPELINE.md。\n",
  );
  writeFileSync(
    join(output, "manifest.json"),
    JSON.stringify(
      {
        schema: 1,
        createdAt: new Date().toISOString(),
        complete: true,
        files,
        excludes: [
          "master.key",
          "setup-token",
          "parser-checkpoints",
          "model-weights",
          "video-transcription-scratch",
          "vinote-python-runtime-and-model-cache",
        ],
      },
      null,
      2,
    ),
  );
  unlinkSync(pending);
  return output;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(
    `完整备份已保存：${await createBackup()}\n请另行离线保管 master.key；不要将备份目录公开。`,
  );
}
