import { HttpError } from "./security.mjs";

// A conversation is serialized, while different conversations of one user
// can progress independently. Drafts receive a private key for their first turn.
export function createAiConcurrency(maxPerUser = 3) {
  const active = new Map();
  return {
    has(uid, conversationId) {
      return (active.get(uid) || []).some((x) =>
        conversationId ? x.conversationId === conversationId : true,
      );
    },
    hasAttachment(uid, attachmentId) {
      return (active.get(uid) || []).some((x) => x.attachments.has(attachmentId));
    },
    acquire(uid, conversationId, attachmentIds = []) {
      const list = active.get(uid) || [];
      if (conversationId && list.some((x) => x.conversationId === conversationId))
        throw new HttpError(409, "此对话上一条 AI 请求仍在处理中");
      if (attachmentIds.some((id) => list.some((x) => x.attachments.has(id))))
        throw new HttpError(409, "此附件正在另一条请求中使用");
      if (list.length >= maxPerUser)
        throw new HttpError(429, "同时运行的 AI 对话已达上限，请等待其中一条完成");
      const token = { conversationId, attachments: new Set(attachmentIds) };
      list.push(token);
      active.set(uid, list);
      return token;
    },
    release(uid, token) {
      const list = active.get(uid);
      if (!list) return;
      const index = list.indexOf(token);
      if (index >= 0) list.splice(index, 1);
      if (!list.length) active.delete(uid);
    },
  };
}
