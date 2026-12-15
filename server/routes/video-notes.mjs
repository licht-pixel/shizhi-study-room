import express from "express";
import { createReadStream, statSync } from "node:fs";
import { HttpError } from "../security.mjs";
import { createVideoService } from "../video/service.mjs";
import { registerVideoTextbookLinkRoutes } from "./video-textbook-links.mjs";
import {
  VIDEO_LIMITS,
  exportVideoNote,
  videoNoteFilename,
} from "../video/content.mjs";

export function registerVideoRoutes(context) {
  const { app } = context,
    service = createVideoService(context);
  app.get("/api/video-notes/capabilities", async (req, res) =>
    res.json(await service.capabilities(req.user.id)),
  );
  app.get("/api/video-notes", (req, res) =>
    res.json(service.list(req.user.id)),
  );
  app.post("/api/video-notes", (req, res) =>
    res.status(201).json(service.create(req.user.id, req.body)),
  );
  app.get("/api/video-notes/:id", (req, res) =>
    res.json(service.get(req.user.id, req.params.id)),
  );
  app.put(
    "/api/video-notes/:id/content",
    (req, _res, next) => {
      service.get(req.user.id, req.params.id);
      next();
    },
    express.raw({
      type: "application/octet-stream",
      limit: VIDEO_LIMITS.chunkBytes,
    }),
    (req, res) => {
      const raw = req.query.offset;
      if (typeof raw !== "string" || !/^\d+$/.test(raw))
        throw new HttpError(400, "缺少有效上传位置");
      res.json(
        service.upload(req.user.id, req.params.id, Number(raw), req.body),
      );
    },
  );
  app.post("/api/video-notes/:id/start", async (req, res) =>
    res.json(
      await service.start(req.user.id, req.params.id, req.body.aiConsent),
    ),
  );
  app.post("/api/video-notes/:id/cancel", (req, res) =>
    res.json(service.cancel(req.user.id, req.params.id)),
  );
  app.delete("/api/video-notes/:id", async (req, res) => {
    await service.remove(req.user.id, req.params.id);
    res.json({ ok: true });
  });
  app.post("/api/video-notes/:id/save", (req, res) =>
    res.json(service.save(req.user.id, req.params.id)),
  );
  app.get("/api/video-notes/:id/export", (req, res) => {
    const job = service.get(req.user.id, req.params.id);
    const json = req.query.format === "json";
    if (job.status !== "completed")
      throw new HttpError(409, "请等待笔记完成，原始转录可从任务详情获取");
    res.attachment(videoNoteFilename(job.title, json ? "json" : "md"));
    res.set("Cache-Control", "private, no-store");
    if (json)
      res.json({
        title: job.title,
        source_url: job.source_url,
        provenance: job.provenance,
        segments: job.segments,
        ...job.result,
      });
    else res.type("text/markdown; charset=utf-8").send(exportVideoNote(job));
  });
  app.get("/api/video-notes/:id/media", (req, res, next) => {
    const job = service.get(req.user.id, req.params.id);
    if (
      job.source_kind !== "local" ||
      job.received_bytes !== job.expected_bytes
    )
      throw new HttpError(409, "本地文件尚未上传完整");
    const file = service.mediaPath(job.id);
    let size;
    try {
      size = statSync(file).size;
    } catch {
      throw new HttpError(404, "本地视频文件已丢失，请重新导入");
    }
    res.set({
      "Accept-Ranges": "bytes",
      "Content-Type": job.mime,
      "Cache-Control": "private, no-store",
    });
    let start = 0,
      end = size - 1;
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!match || (!match[1] && !match[2]))
        return res.status(416).set("Content-Range", `bytes */${size}`).end();
      if (match[1]) {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      } else start = Math.max(0, size - Number(match[2]));
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start >= size ||
        end < start
      )
        return res.status(416).set("Content-Range", `bytes */${size}`).end();
      res.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    res.set("Content-Length", String(end - start + 1));
    if (req.method === "HEAD") return res.end();
    const stream = createReadStream(file, { start, end });
    res.on("close", () => stream.destroy());
    stream.on("error", (error) =>
      res.headersSent ? res.destroy() : next(error),
    );
    stream.pipe(res);
  });
  registerVideoTextbookLinkRoutes({ ...context, videos: service });
  return service;
}
