export const CHAT_ACCEPT = ".png,.jpg,.jpeg,.webp,.pdf,.docx,.txt,.md";
export function transferFiles(transfer) {
  const files = Array.from(transfer?.files || []);
  if (files.length) return files;
  return Array.from(transfer?.items || [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter(Boolean);
}
export function classifyChatFile(file) {
  const ext = file.name.toLowerCase().split(".").pop();
  const image =
    ["png", "jpg", "jpeg", "webp"].includes(ext) ||
    ["image/png", "image/jpeg", "image/webp"].includes(file.type);
  const limit = image ? 4 : { pdf: 200, docx: 5, txt: 8, md: 8 }[ext];
  if (!limit)
    throw new Error("支持 PNG/JPEG/WebP 图片，以及 PDF、DOCX、TXT、MD 资料。");
  if (!file.size || file.size > limit * 1024 ** 2)
    throw new Error(`${file.name} 大小需为 1 字节至 ${limit}MiB。`);
  if (file.name.length > 200)
    throw new Error("文件名过长，请缩短到 200 个字符以内。");
  return { kind: image ? "image" : "document", pdf: !image && ext === "pdf" };
}
export function canSendAttachments({
  entries,
  question,
  mode,
  guided = false,
  imageConsent,
  busy,
}) {
  if (busy || entries.some((x) => x.status !== "ready")) return false;
  if (entries.length && !["chat", "knowledge", "mixed"].includes(mode))
    return false;
  const images = entries.some((x) => x.kind === "image");
  const docs = entries.some((x) => x.kind === "document");
  if (images && !imageConsent) return false;
  if (docs && mode === "chat" && !guided) return false;
  return !!question.trim() || (images && (!docs || guided) && mode === "chat");
}
export function fileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("读取文件失败，请重新选择。"));
    reader.readAsDataURL(file);
  });
}
export function waitForPoll(signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 1400);
    signal.addEventListener("abort", abort, { once: true });
  });
}
