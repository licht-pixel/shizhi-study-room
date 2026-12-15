// Account quotas; document parsing still has independent per-file bounds.
// All upload paths and UI capabilities read the same server-owned values.
export const LIBRARY_LIMITS = Object.freeze({
  maxDocuments: 1000,
  maxCharacters: 50_000_000,
  storageBytes: 20 * 1024 * 1024 * 1024,
  maxDocumentCharacters: 5_000_000,
});
export function libraryUsage(db, uid) {
  const docs = db.prepare("SELECT count(*) AS documents,COALESCE(sum(length(body)),0) AS characters FROM knowledge WHERE user_id=?").get(uid);
  const jobs = db.prepare("SELECT COALESCE(sum(CASE WHEN doc_id IS NULL THEN 1 ELSE 0 END),0) AS pendingDocuments,COALESCE(sum(size),0) AS storageBytes FROM document_jobs WHERE user_id=?").get(uid);
  return { ...docs, ...jobs };
}
export const quotaMessage = `个人知识库限 ${LIBRARY_LIMITS.maxDocuments} 份资料与未完成任务、${LIBRARY_LIMITS.maxCharacters / 10000} 万字符`;
