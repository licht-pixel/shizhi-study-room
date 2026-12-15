import { createAnswerChannel } from "../ai-channel.mjs";
import { randomUUID } from "node:crypto";
import { HttpError, rateLimiter } from "../security.mjs";
import {
  recognitionMessages,
  parseRecognition,
} from "../question-recognition.mjs";

export function registerQuestionRecognition({
  app,
  db,
  now,
  owned,
  attachments,
  pendingAI,
  settingsFor,
  checkBudget,
  runLearningModel,
}) {
  app.post(
    "/api/ai/recognize-question",
    rateLimiter(15, 60000),
    async (req, res) => {
      const uid = req.user.id;
      if (req.body.image_consent !== true)
        throw new HttpError(
          400,
          "请先确认将截图发送到你配置的 AI 接口进行识题。",
        );
      const conversation = req.body.conversation_id;
      if (conversation) owned("conversations", conversation, uid);
      const images = attachments.select(
        uid,
        req.body.attachment_ids,
        conversation,
      );
      if (!images.length || images.some((x) => x.kind !== "image"))
        throw new HttpError(400, "识题只接收 1–3 张图片，请先上传截图。");
      const settings = settingsFor(uid);
      checkBudget(uid);
      const lock = pendingAI.acquire(uid, conversation, req.body.attachment_ids);
      let channel;
      try {
        channel = createAnswerChannel(req, res);
        channel.onProgress("正在识别图片中的题干、公式和图形条件…");
        const answer = await runLearningModel(
          uid, settings, recognitionMessages(images),
          { signal: channel.signal, onProgress: channel.onProgress,
            stage: "recognition", traceId: randomUUID() },
        );
        const result = parseRecognition(answer.text);
        if (conversation) owned("conversations", conversation, uid);
        attachments.select(uid, req.body.attachment_ids, conversation);
        channel.result({ ...result, recognition_schema: 1 });
      } catch (error) {
        if (channel) channel.fail(error);
        else throw error;
      } finally {
        channel?.dispose();
        pendingAI.release(uid, lock);
      }
    },
  );
}
