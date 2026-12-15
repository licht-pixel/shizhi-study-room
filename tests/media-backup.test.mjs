import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createBackup } from "../scripts/backup.mjs";
const root = resolve("artifacts/media-backup-20261012/tests");
mkdirSync(root, { recursive: true });
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function fixture(t, withVideo = true) {
  const dir = mkdtempSync(join(root, "backup-"));
  const db = new DatabaseSync(join(dir, "study.db"));
  db.exec("CREATE TABLE notes(id TEXT PRIMARY KEY, content TEXT)");
  if (withVideo)
    db.exec(
      `CREATE TABLE video_notes(id TEXT PRIMARY KEY,source_kind TEXT,filename TEXT,received_bytes INTEGER,expected_bytes INTEGER,segments TEXT,result TEXT)`,
    );
  t.after(() => db.close());
  function add({
    id = randomUUID(),
    kind = "local",
    filename = "合成样例.MP4",
    bytes = Buffer.from("synthetic-media"),
    received = bytes.length,
    expected = bytes.length,
    missing = false,
  } = {}) {
    db.prepare("INSERT INTO video_notes VALUES(?,?,?,?,?,?,?)").run(
      id,
      kind,
      filename,
      received,
      expected,
      '[{"start":2.25,"text":"测试字幕"}]',
      '{"summary":"测试笔记"}',
    );
    if (kind === "local" && !missing && /^[a-f0-9-]{36}$/.test(id)) {
      const folder = join(dir, "video-notes", id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(
          folder,
          "source" +
            (/\.[a-z0-9]+$/i.exec(filename)?.[0]?.toLowerCase() || ".bin"),
        ),
        bytes,
      );
    }
    return id;
  }
  const run = () =>
    createBackup({ dataDir: dir, outputRoot: join(dir, "backups") });
  function incomplete() {
    const attempts = readdirSync(join(dir, "backups"));
    assert.equal(attempts.length, 1);
    const attempt = join(dir, "backups", attempts[0]);
    assert.equal(existsSync(join(attempt, "INCOMPLETE.txt")), true);
    assert.equal(existsSync(join(attempt, "manifest.json")), false);
  }
  return { dir, db, add, run, incomplete };
}
test("备份保存本地视频已确认字节及数据库转录，忽略临时文件和在线源缓存", async (t) => {
  const f = fixture(t),
    full = f.add(),
    partial = f.add({ received: 4 }),
    empty = f.add({ received: 0 });
  f.add({ kind: "url", filename: "", received: 0, expected: 0 });
  f.add({ kind: "subtitles", filename: "", received: 0, expected: 0 });
  const work = join(f.dir, "video-notes", full, "work");
  mkdirSync(work);
  writeFileSync(join(work, "scratch.mp4"), "do not copy");
  const output = await f.run();
  const manifest = JSON.parse(
    readFileSync(join(output, "manifest.json"), "utf8"),
  );
  assert.equal(manifest.complete, true);
  assert.equal(manifest.files.length, 4);
  for (const file of manifest.files) {
    const bytes = readFileSync(join(output, file.path));
    assert.equal(bytes.length, file.size);
    assert.equal(sha(bytes), file.sha256);
  }
  assert.equal(
    readFileSync(join(output, "video-notes", full, "source.mp4"), "utf8"),
    "synthetic-media",
  );
  assert.equal(
    readFileSync(join(output, "video-notes", partial, "source.mp4"), "utf8"),
    "synt",
  );
  assert.equal(
    readFileSync(join(output, "video-notes", empty, "source.mp4")).length,
    0,
  );
  assert.equal(existsSync(join(output, "video-notes", full, "work")), false);
  assert.equal(existsSync(join(output, "INCOMPLETE.txt")), false);
  const saved = new DatabaseSync(join(output, "study.db"), { readOnly: true });
  try {
    assert.equal(
      saved.prepare("SELECT count(*) n FROM video_notes").get().n,
      5,
    );
    assert.equal(
      JSON.parse(
        saved.prepare("SELECT segments FROM video_notes WHERE id=?").get(full)
          .segments,
      )[0].start,
      2.25,
    );
  } finally {
    saved.close();
  }
});
test("视频原件缺失或短于已确认长度时不能生成成功备份清单", async (t) => {
  for (const options of [{ missing: true }, { received: 20, expected: 20 }])
    await t.test(JSON.stringify(options), async (st) => {
      const f = fixture(st);
      f.add(options);
      await assert.rejects(f.run());
      f.incomplete();
    });
});
test("非法视频路径和已确认字节数不读取外部文件", async (t) => {
  for (const options of [
    { id: "../outside", missing: true },
    { filename: "../secret.mp4", missing: true },
    { filename: "secret.exe", missing: true },
    { received: -1 },
    { received: 99, expected: 2 },
  ])
    await t.test(JSON.stringify(options), async (st) => {
      const f = fixture(st);
      f.add(options);
      await assert.rejects(f.run(), /非法视频/);
      f.incomplete();
    });
});
test("视频目录junction不穿透复制", async (t) => {
  const f = fixture(t),
    id = f.add({ missing: true });
  const foreign = join(f.dir, "unrelated");
  mkdirSync(foreign);
  writeFileSync(join(foreign, "source.mp4"), "synthetic-media");
  mkdirSync(join(f.dir, "video-notes"));
  symlinkSync(
    foreign,
    join(f.dir, "video-notes", id),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(f.run(), /链接/);
  f.incomplete();
});
test("尚无视频表的旧数据库继续支持在线备份", async (t) => {
  const f = fixture(t, false),
    output = await f.run();
  assert.deepEqual(
    JSON.parse(readFileSync(join(output, "manifest.json"), "utf8")).files.map(
      (x) => x.path,
    ),
    ["study.db"],
  );
});
