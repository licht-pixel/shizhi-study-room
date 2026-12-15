import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  mkdirSync,
  openSync,
  closeSync,
  writeSync,
  ftruncateSync,
  rmSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { HttpError, requireText } from "../security.mjs";
import { transaction } from "../db.mjs";
import {
  noteBatches,
  noteRequest,
  highlightBatches,
  VIDEO_OUTPUT_TOKENS,
  VIDEO_MAX_CALLS,
} from "./budget.mjs";
import { createVideoTranscriber } from "./transcriber.mjs";
import {
  VIDEO_LIMITS,
  VIDEO_ACTIVE,
  VIDEO_REVISION,
  videoUrl,
  parseSubtitles,
  normalizeSegments,
  segmentBatches,
  highlightMessages,
  parseNotes,
  parseHighlights,
  exportVideoNote,
} from "./content.mjs";

const CHECKPOINT_VERSION = 3;

export function createVideoService({
  db,
  now,
  options,
  settingsFor,
  runLearningModel,
  pendingAI,
}) {
  const root = resolve(
    options.videoDir || join(dirname(resolve(options.dbPath)), "video-notes"),
  );
  const transcriber =
    options.videoTranscriber ||
    createVideoTranscriber({
      serviceRoot: options.videoServiceRoot || process.env.VINOTE_SERVICE_ROOT,
    });
  const running = new Map();
  let stopped = false;
  db.exec(`CREATE TABLE IF NOT EXISTS video_notes (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, source_kind TEXT NOT NULL, source_url TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT '', expected_bytes INTEGER NOT NULL DEFAULT 0,
    received_bytes INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0,
    message TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', segments TEXT NOT NULL DEFAULT '[]',
    result TEXT, provenance TEXT NOT NULL DEFAULT '{}', saved_note_id TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS video_notes_owner ON video_notes(user_id, created_at);
  CREATE TABLE IF NOT EXISTS video_note_checkpoints (
    job_id TEXT PRIMARY KEY REFERENCES video_notes(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL, state TEXT NOT NULL, updated_at TEXT NOT NULL
  );`);
  db.prepare(
    "UPDATE video_notes SET status='interrupted', message='服务重启，已有转录保留；请点击重试', updated_at=? WHERE status IN ('queued','transcribing','notes','highlights')",
  ).run(now());
  const row = (uid, id) => {
    const found = db
      .prepare("SELECT * FROM video_notes WHERE user_id=? AND id=?")
      .get(uid, id);
    if (!found) throw new HttpError(404, "视频任务不存在");
    return found;
  };
  const emptyState = (totalBatches = 0, model = "") => ({
    version: CHECKPOINT_VERSION,
    totalBatches,
    model,
    notes: [],
    completed: [],
    current: null,
  });
  const checkpoint = (id) =>
    db.prepare("SELECT * FROM video_note_checkpoints WHERE job_id=?").get(id);
  const checkpointState = (record) => {
    try {
      const state = JSON.parse(record?.state);
      if (
        state?.version === CHECKPOINT_VERSION &&
        Number.isSafeInteger(state.totalBatches) &&
        state.totalBatches >= 0 &&
        state.totalBatches <= VIDEO_LIMITS.batches &&
        typeof state.model === "string" &&
        Array.isArray(state.notes) &&
        Array.isArray(state.completed) &&
        state.completed.length <= state.notes.length &&
        state.notes.length <= state.totalBatches &&
        state.notes.every(
          (notes) =>
            typeof notes.summary === "string" && Array.isArray(notes.sections),
        ) &&
        (!state.current ||
          (state.current.index === state.completed.length &&
            Number.isSafeInteger(state.current.nextGroup) &&
            state.current.nextGroup >= 0 &&
            Array.isArray(state.current.points)))
      )
        return state;
    } catch {}
    return emptyState();
  };
  const resumeInfo = (id, state = checkpointState(checkpoint(id))) => ({
    completedBatches: state.completed.length,
    completedNoteBatches: state.notes.length,
    totalBatches: state.totalBatches,
    hasNotes: state.notes.length > 0,
    completedHighlightGroups: state.current?.nextGroup || 0,
  });
  const decode = (r) => {
    const state =
      r.status === "completed" ? null : checkpointState(checkpoint(r.id));
    return {
      ...r,
      segments: JSON.parse(r.segments),
      result: r.result ? JSON.parse(r.result) : null,
      provenance: JSON.parse(r.provenance),
      resume: state ? resumeInfo(r.id, state) : null,
      // Only fully parsed, source-ID-checked AI notes can be previewed. A draft
      // is not a final result and never unlocks export or saving as a study note.
      draft: state?.notes.length
        ? {
            complete: false,
            summary: state.notes.map((notes) => notes.summary).join("\n\n"),
            sections: state.notes.flatMap((notes) => notes.sections),
            model: state.model,
          }
        : null,
    };
  };
  const saveCheckpoint = (id, state) =>
    db
      .prepare(
        "UPDATE video_note_checkpoints SET state=?,updated_at=? WHERE job_id=?",
      )
      .run(JSON.stringify(state), now(), id);
  const prepareCheckpoint = (id, title, segments, batches, settings) => {
    // Never store the API key in the fingerprint or in a checkpoint.
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          version: CHECKPOINT_VERSION,
          revision: VIDEO_REVISION,
          title,
          segments,
          plan: batches.map((batch) => batch.map((cue) => cue.id)),
          model: settings.model,
          protocol: settings.protocol,
          baseUrl: settings.base_url,
          window: settings.context_window_tokens,
          outputTokens: VIDEO_OUTPUT_TOKENS,
        }),
      )
      .digest("hex");
    const old = checkpoint(id);
    if (!old) {
      db.prepare("INSERT INTO video_note_checkpoints VALUES(?,?,?,?)").run(
        id,
        fingerprint,
        JSON.stringify(emptyState(batches.length, settings.model)),
        now(),
      );
    } else if (
      old.fingerprint !== fingerprint ||
      checkpointState(old).totalBatches !== batches.length
    ) {
      db.prepare(
        "UPDATE video_note_checkpoints SET fingerprint=?,state=?,updated_at=? WHERE job_id=?",
      ).run(
        fingerprint,
        JSON.stringify(emptyState(batches.length, settings.model)),
        now(),
        id,
      );
    }
    return checkpointState(checkpoint(id));
  };
  const modelCalls = (uid, id) =>
    db
      .prepare(
        "SELECT count(*) n FROM ai_call_details WHERE user_id=? AND trace_id=?",
      )
      .get(uid, id).n;
  const checkCallLimit = (uid, id) => {
    if (modelCalls(uid, id) >= VIDEO_MAX_CALLS)
      throw new HttpError(
        413,
        "本视频累计达到180次模型调用上限（含失败重试）；请拆分视频后处理，已有转录保留",
      );
  };
  const directory = (id) => join(root, id);
  const mediaPath = (
    id,
    filename = db.prepare("SELECT filename FROM video_notes WHERE id=?").get(id)
      ?.filename || "",
  ) =>
    join(
      directory(id),
      "source" + (/\.[a-z0-9]+$/i.exec(filename)?.[0]?.toLowerCase() || ".bin"),
    );
  const patch = (id, values) => {
    const entries = Object.entries({ ...values, updated_at: now() });
    db.prepare(
      `UPDATE video_notes SET ${entries.map(([key]) => `${key}=?`).join(",")} WHERE id=?`,
    ).run(...entries.map(([, v]) => v), id);
  };
  function list(uid) {
    return db
      .prepare(
        "SELECT id,title,source_kind,source_url,filename,status,progress,message,error,expected_bytes,received_bytes,saved_note_id,created_at,updated_at FROM video_notes WHERE user_id=? ORDER BY created_at DESC LIMIT 50",
      )
      .all(uid);
  }
  function create(uid, body) {
    if (stopped) throw new HttpError(503, "视频服务正在退出，请稍后重试");
    const count = db
      .prepare(
        "SELECT count(*) n, coalesce(sum(expected_bytes),0) bytes FROM video_notes WHERE user_id=?",
      )
      .get(uid);
    if (count.n >= VIDEO_LIMITS.jobs)
      throw new HttpError(
        429,
        "已保留50个视频任务，请删除不需要的任务后再新建",
      );
    const kind = body.kind;
    if (!["url", "local", "subtitles"].includes(kind))
      throw new HttpError(400, "视频来源无效");
    let filename = "",
      size = 0,
      mime = "",
      segments = [],
      source = "";
    if (kind === "url") source = videoUrl(body.url);
    if (kind === "subtitles") {
      segments = parseSubtitles(body.subtitles);
      source = videoUrl(body.url, true);
      segmentBatches(segments);
    }
    if (kind === "local") {
      source = videoUrl(body.url, true);
      filename = requireText(body.filename, "文件名", 200);
      const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
      const allowed = {
        mp4: "video/mp4",
        webm: "video/webm",
        mov: "video/quicktime",
        mkv: "video/x-matroska",
        m4v: "video/mp4",
        mp3: "audio/mpeg",
        wav: "audio/wav",
        m4a: "audio/mp4",
      };
      if (!allowed[ext] || /[\\/\x00-\x1f]/.test(filename))
        throw new HttpError(
          400,
          "支持 MP4、WebM、MOV、MKV、M4V、MP3、WAV、M4A 本地文件",
        );
      mime = allowed[ext];
      size = Number(body.size);
      if (!Number.isSafeInteger(size) || size < 1 || size > VIDEO_LIMITS.bytes)
        throw new HttpError(413, "每个文件需要为1字节至512MB");
      if (count.bytes + size > VIDEO_LIMITS.userBytes)
        throw new HttpError(413, "视频文件总空间上限2GB，请删除不需要的任务");
    }
    const title = requireText(
        body.title || filename || "未命名视频笔记",
        "视频标题",
        120,
      ),
      id = randomUUID(),
      at = now();
    if (kind === "local") {
      mkdirSync(directory(id), { recursive: true });
      closeSync(openSync(mediaPath(id, filename), "wx"));
    }
    try {
      db.prepare(
        "INSERT INTO video_notes(id,user_id,title,source_kind,source_url,filename,mime,expected_bytes,status,segments,provenance,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        uid,
        title,
        kind,
        source,
        filename,
        mime,
        size,
        kind === "local" ? "uploading" : "ready",
        JSON.stringify(segments),
        JSON.stringify(
          kind === "subtitles"
            ? {
                engine: "imported-timed-subtitles",
                timestampBasis: "source-cues",
              }
            : {},
        ),
        at,
        at,
      );
    } catch (e) {
      if (kind === "local")
        rmSync(directory(id), { recursive: true, force: true });
      throw e;
    }
    return decode(row(uid, id));
  }
  function upload(uid, id, offset, bytes) {
    const r = row(uid, id);
    if (
      !["uploading", "cancelled", "interrupted"].includes(r.status) ||
      running.has(id) ||
      r.source_kind !== "local"
    )
      throw new HttpError(409, "此任务当前不接受上传");
    if (!Number.isSafeInteger(offset) || offset !== r.received_bytes)
      throw new HttpError(
        409,
        `上传位置不一致，服务端已接收 ${r.received_bytes} 字节`,
      );
    if (
      !Buffer.isBuffer(bytes) ||
      !bytes.length ||
      bytes.length > VIDEO_LIMITS.chunkBytes ||
      offset + bytes.length > r.expected_bytes
    )
      throw new HttpError(413, "上传分块大小无效");
    const fd = openSync(mediaPath(id), "r+");
    try {
      ftruncateSync(fd, offset);
      let n = 0;
      while (n < bytes.length)
        n += writeSync(fd, bytes, n, bytes.length - n, offset + n);
    } finally {
      closeSync(fd);
    }
    const received = offset + bytes.length;
    patch(id, {
      received_bytes: received,
      status: received === r.expected_bytes ? "ready" : "uploading",
      message:
        received === r.expected_bytes ? "上传完成，等待开始分析" : "正在上传",
    });
    return {
      received_bytes: received,
      expected_bytes: r.expected_bytes,
      status: received === r.expected_bytes ? "ready" : "uploading",
    };
  }
  async function start(uid, id, consent) {
    let r = row(uid, id);
    if (stopped) throw new HttpError(503, "视频服务正在退出");
    if (VIDEO_ACTIVE.includes(r.status)) return decode(r);
    if (r.status === "completed") return decode(r);
    if (running.has(id))
      throw new HttpError(409, "上一任务正在结束，请稍后重试");
    if (consent !== true)
      throw new HttpError(400, "请确认将转录文字发送到你配置的 AI 服务");
    if (r.source_kind === "local" && r.received_bytes !== r.expected_bytes)
      throw new HttpError(409, "文件尚未上传完整，请重新选择同一文件续传");
    settingsFor(uid);
    const expectedState = r.updated_at;
    if (r.segments === "[]") {
      const state = await transcriber.status();
      if (!state.ready)
        throw new HttpError(
          503,
          `ViNote 环境尚未就绪：${state.missing.join("；")}`,
        );
    }
    // Capability probing awaits I/O: recheck state before enqueuing.
    r = row(uid, id);
    if (stopped) throw new HttpError(503, "视频服务正在退出");
    if (VIDEO_ACTIVE.includes(r.status) || r.status === "completed")
      return decode(r);
    if (running.has(id))
      throw new HttpError(409, "上一任务正在结束，请稍后重试");
    if (r.updated_at !== expectedState)
      throw new HttpError(409, "任务状态已更改，请刷新后重试");
    const active = db
      .prepare(
        "SELECT count(*) n FROM video_notes WHERE user_id=? AND status IN ('queued','transcribing','notes','highlights')",
      )
      .get(uid).n;
    if (active >= 2)
      throw new HttpError(429, "每人同时最多保留2个待处理视频任务");
    patch(id, {
      status: "queued",
      progress: r.segments === "[]" ? 0 : 35,
      error: "",
      message: "已排队；已有转录及通过校验的分析进度会保留",
    });
    setImmediate(pump);
    return decode(row(uid, id));
  }
  async function execute(r, controller) {
    const { signal } = controller;
    const alive = () => {
      signal.throwIfAborted();
      if (!VIDEO_ACTIVE.includes(row(r.user_id, r.id).status))
        throw new Error("Task no longer active");
    };
    let lock;
    try {
      let segments = JSON.parse(r.segments),
        provenance = JSON.parse(r.provenance);
      if (!segments.length) {
        alive();
        patch(r.id, {
          status: "transcribing",
          progress: 5,
          message: "ViNote 优先读取字幕；无字幕时进行本机语音识别",
        });
        const out = await transcriber.transcribe(
          {
            kind: r.source_kind,
            input: r.source_kind === "url" ? r.source_url : mediaPath(r.id),
            workdir: join(directory(r.id), "work"),
          },
          {
            signal,
            onProgress: (message) => {
              if (!signal.aborted) patch(r.id, { message });
            },
          },
        );
        alive();
        segments = normalizeSegments(out.segments);
        provenance = {
          engine: String(out.engine || "ViNote").slice(0, 120),
          revision: out.revision || VIDEO_REVISION,
          timestampBasis: "source-cues",
        };
        const title =
          r.title === "未命名视频笔记" && out.title
            ? String(out.title).slice(0, 120)
            : r.title;
        patch(r.id, {
          title,
          segments: JSON.stringify(segments),
          provenance: JSON.stringify(provenance),
          progress: 35,
        });
        r.title = title;
      }
      const settings = settingsFor(r.user_id);
      const batches = noteBatches(r.title, segments, settings);
      const state = prepareCheckpoint(
        r.id,
        r.title,
        segments,
        batches,
        settings,
      );
      const analyze = async (messages, stage) => {
        for (let attempt = 0; ; attempt++) {
          alive();
          checkCallLimit(r.user_id, r.id);
          try {
            return await runLearningModel(r.user_id, settings, messages, {
              stage,
              traceId: r.id,
              signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
              maxOutputTokens: VIDEO_OUTPUT_TOKENS,
            });
          } catch (error) {
            // One bounded retry for a broken transport, never for invalid evidence,
            // output limits, configuration, cancellation, or exhausted user budget.
            if (
              signal.aborted ||
              attempt ||
              error.status !== 502 ||
              !/^(中转站响应中断|模型响应中途断开)/.test(error.message)
            )
              throw error;
            alive();
            patch(r.id, {
              message:
                "中转站连接中断，正在重试当前步骤（额外调用计入 AI 用量）",
            });
            await delay(800, undefined, { signal });
          }
        }
      };
      lock = pendingAI.acquire(r.user_id, `video:${r.id}`);
      let pointBatch =
        state.completed.reduce((n, batch) => n + batch.groupCount, 0) +
        (state.current?.nextGroup || 0);
      // Write ALL primary AI notes before any auxiliary highlights. A failed
      // highlight must not prevent later note batches from being generated.
      for (let i = state.notes.length; i < batches.length; i++) {
        alive();
        patch(r.id, {
          status: "notes",
          progress: 35 + Math.floor((40 * i) / batches.length),
          message:
            "AI 撰写笔记 " +
            (i + 1) +
            "/" +
            batches.length +
            "；已保存的正文可先阅读",
        });
        const notesAnswer = await analyze(
          noteRequest(r.title, batches[i], settings, state.notes.at(-1)),
          "video-notes",
        );
        alive();
        state.notes.push(parseNotes(notesAnswer.text, batches[i], i));
        saveCheckpoint(r.id, state);
      }
      for (let i = state.completed.length; i < batches.length; i++) {
        alive();
        const notes = state.notes[i];
        const current =
          state.current?.index === i
            ? state.current
            : { index: i, points: [], nextGroup: 0 };
        state.current = current;
        const groups = highlightBatches(notes, batches[i], settings);
        const groupPlan = groups.map((group) => group.notes.sections.map((section) => section.id));
        // Prompt/budget changes can alter group boundaries. Keep all AI prose and
        // completed batches; never skip evidence by reusing an incompatible offset.
        if (current.nextGroup && JSON.stringify(current.groupPlan) !== JSON.stringify(groupPlan)) {
          current.points = [];
          current.nextGroup = 0;
          pointBatch = state.completed.reduce((n, batch) => n + batch.groupCount, 0);
        }
        current.groupPlan = groupPlan;
        saveCheckpoint(r.id, state);
        if (current.nextGroup > groups.length)
          throw new HttpError(500, "视频分析检查点无效，请联系管理员");
        patch(r.id, {
          status: "highlights",
          progress: 75 + Math.floor((20 * i) / batches.length),
          message: `AI 笔记已全部生成；补充学习重点 ${i + 1}/${batches.length}，校验原文与时间证据`,
        });
        for (let j = current.nextGroup; j < groups.length; j++) {
          const group = groups[j];
          const pointAnswer = await analyze(
            highlightMessages(group.notes, group.segments),
            "video-highlights",
          );
          alive();
          current.points.push(
            ...parseHighlights(
              pointAnswer.text,
              group.notes,
              group.segments,
              pointBatch++,
            ),
          );
          current.nextGroup = j + 1;
          saveCheckpoint(r.id, state);
        }
        alive();
        state.completed.push({
          points: current.points,
          groupCount: groups.length,
        });
        state.current = null;
        saveCheckpoint(r.id, state);
      }
      alive();
      patch(r.id, {
        status: "completed",
        progress: 100,
        error: "",
        message: "笔记与重点已完成，时间来自原始转录片段",
        result: JSON.stringify({
          summary: state.notes.map((x) => x.summary).join("\n\n"),
          sections: state.notes.flatMap((x) => x.sections),
          points: state.completed.flatMap((x) => x.points),
          batches: batches.length,
          modelCalls: modelCalls(r.user_id, r.id),
          model: settings.model,
          completedAt: now(),
        }),
      });
      db.prepare("DELETE FROM video_note_checkpoints WHERE job_id=?").run(r.id);
    } catch (error) {
      if (!signal.aborted)
        patch(r.id, {
          status: "failed",
          message:
            resumeInfo(r.id).completedBatches || resumeInfo(r.id).hasNotes
              ? "已保存通过校验的 AI 笔记，可先阅读；重试从中断步骤继续"
              : "已有转录保留；重试将从笔记分析开始",
          error:
            error instanceof HttpError
              ? String(error.message).slice(0, 800)
              : error.name === "TimeoutError"
                ? "AI 分析超过3分钟，请检查模型服务后重试"
                : "视频分析未完成，请检查本机转录环境或模型服务后重试",
        });
    } finally {
      if (lock) pendingAI.release(r.user_id, lock);
      // Only adapter-generated scratch is removed; original media and transcript remain.
      rmSync(join(directory(r.id), "work"), { recursive: true, force: true });
    }
  }
  function pump() {
    if (stopped) return;
    const queue = db
      .prepare(
        "SELECT * FROM video_notes WHERE status='queued' ORDER BY created_at",
      )
      .all();
    for (const r of queue) {
      if (running.size >= 2) break;
      if (
        running.has(r.id) ||
        [...running.values()].some((x) => x.uid === r.user_id)
      )
        continue;
      const controller = new AbortController();
      const state = { uid: r.user_id, controller, done: null };
      running.set(r.id, state);
      state.done = execute(r, controller)
        .catch(() => {})
        .finally(() => {
          running.delete(r.id);
          pump();
        });
    }
  }
  function cancel(uid, id) {
    const r = row(uid, id);
    if (r.status === "completed")
      throw new HttpError(409, "已完成的任务无需取消");
    patch(id, {
      status: "cancelled",
      message: "任务已取消，原文件与已有转录保留",
      error: "",
    });
    running.get(id)?.controller.abort();
    return decode(row(uid, id));
  }
  async function remove(uid, id) {
    row(uid, id);
    const active = running.get(id);
    if (active) {
      cancel(uid, id);
      await active.done;
    }
    db.prepare("DELETE FROM video_notes WHERE id=? AND user_id=?").run(id, uid);
    rmSync(directory(id), { recursive: true, force: true });
  }
  function save(uid, id) {
    const r = decode(row(uid, id));
    if (r.status !== "completed")
      throw new HttpError(409, "请等待笔记分析完成");
    if (
      r.saved_note_id &&
      db
        .prepare("SELECT id FROM notes WHERE id=? AND user_id=?")
        .get(r.saved_note_id, uid)
    )
      return { id: r.saved_note_id, reused: true };
    const body = exportVideoNote(r);
    if (body.length > 100000)
      throw new HttpError(
        422,
        "本次笔记超过学习笔记长度上限，请导出 Markdown 分段保存",
      );
    const noteId = randomUUID();
    transaction(db, () => {
      db.prepare("INSERT INTO notes VALUES(?,?,?,?,?)").run(
        noteId,
        uid,
        r.title,
        body,
        now(),
      );
      patch(id, { saved_note_id: noteId });
    });
    return { id: noteId };
  }
  return {
    list,
    create,
    upload,
    start,
    cancel,
    remove,
    save,
    mediaPath,
    get: (uid, id) => decode(row(uid, id)),
    async capabilities(uid) {
      let model = null;
      try {
        model = settingsFor(uid).model;
      } catch {}
      return {
        runtime: await transcriber.status(),
        model,
        limits: VIDEO_LIMITS,
        active: running.size,
      };
    },
    async stop() {
      stopped = true;
      for (const [id, state] of running) {
        patch(id, {
          status: "interrupted",
          message: "服务已停止，已有转录保留；请重试",
        });
        state.controller.abort();
      }
      db.prepare(
        "UPDATE video_notes SET status='interrupted',message='服务已停止，请重试' WHERE status='queued'",
      ).run();
      await Promise.all([...running.values()].map((x) => x.done));
    },
  };
}
