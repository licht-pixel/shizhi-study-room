import { api } from "../api.js";
export const CHUNK_SIZE = 1024 * 1024;
export async function fingerprint(file) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function uploadDocument(
  file,
  {
    jobId,
    tier = "auto",
    splitPolicy = "auto",
    cloudConsent = false,
    signal,
    onProgress,
  },
) {
  const ext = file.name.toLowerCase().split(".").pop();
  const limit = { pdf: 200, docx: 5, txt: 8, md: 8 }[ext];
  if (!limit || !file.size || file.size > limit * 1024 * 1024)
    throw new Error(
      "文件类型或大小不符合要求：PDF 200MiB，TXT/MD 8MiB，DOCX 5MiB。",
    );
  if (ext === "pdf") {
    const capabilities = await api("/document-capabilities");
    if (!capabilities.configured)
      throw new Error("请先配置自己的 MinerU 云端 Token");
    if (!cloudConsent) throw new Error("请先确认将 PDF 发送至 MinerU 云端");
  }
  signal.throwIfAborted();
  onProgress({ stage: "fingerprint", filename: file.name });
  const hash = await fingerprint(file);
  signal.throwIfAborted();
  let job = jobId
    ? await api(`/document-jobs/${jobId}/match`, "POST", { fingerprint: hash })
    : await api("/document-jobs", "POST", {
        filename: file.name,
        size: file.size,
        fingerprint: hash,
        tier,
        splitPolicy,
        cloudConsent,
      });
  onProgress(job);
  while (job.received < file.size) {
    signal.throwIfAborted();
    const end = Math.min(job.received + CHUNK_SIZE, file.size);
    const response = await fetch(
      `/api/document-jobs/${job.id}/content?offset=${job.received}`,
      {
        method: "PUT",
        credentials: "same-origin",
        signal,
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Study-CSRF": "1",
        },
        body: file.slice(job.received, end),
      },
    );
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 401)
        window.dispatchEvent(new Event("session-expired"));
      throw new Error(data.error || "分片上传失败，重新选择原文件即可续传");
    }
    job = data;
    onProgress(job);
  }
  signal.throwIfAborted();
  job = await api(`/document-jobs/${job.id}/complete`, "POST", {
    splitPolicy,
    cloudConsent,
  });
  onProgress(job);
  return job;
}
