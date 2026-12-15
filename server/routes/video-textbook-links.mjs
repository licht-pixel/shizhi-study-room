import { createVideoTextbookLinkService } from "../video/textbook-links.mjs";

export function registerVideoTextbookLinkRoutes(context) {
  const { app } = context, service = createVideoTextbookLinkService(context);
  const base = "/api/video-notes/:videoId/textbook-links";
  app.get(base, (req, res) => {
    res.set("Cache-Control", "private, no-store");
    res.json(service.list(req.user.id, req.params.videoId));
  });
  app.post(base, async (req, res) => {
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    if (req.aborted || res.destroyed) controller.abort();
    try {
      const link = await service.generate(req.user.id, req.params.videoId, req.body, { signal: controller.signal });
      controller.signal.throwIfAborted();
      res.set("Cache-Control", "private, no-store").status(link.replayed ? 200 : 201).json(link);
    } finally { res.removeListener("close", close); }
  });
  app.put(`${base}/:linkId/review`, (req, res) => {
    res.set("Cache-Control", "private, no-store");
    res.json(service.review(req.user.id, req.params.videoId, req.params.linkId, req.body));
  });
  return service;
}
