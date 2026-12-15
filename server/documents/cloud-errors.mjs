export const CLOUD_MESSAGES = {
  MINERU_TOKEN_REQUIRED:
    "尚未配置 MinerU 云端 Token。请先在知识库保存自己的 Token，再重试。",
  MINERU_TOKEN_INVALID:
    "MinerU Token 无效、已过期或权限不足。请更新自己的 Token 后重试。",
  CLOUD_CONFIRM_REQUIRED:
    "这是原本的本地任务，尚未上传云端。请点击“改用云端继续”，确认发送给 MinerU 后再处理。",
  CLOUD_SPLIT_REQUIRED:
    "PDF 超过云端单文件 200 页或 200MB 限制。请开启自动拆分后重试。",
  CLOUD_PART_TOO_LARGE: "单页超过云端 200MB 限制，请压缩该页后重新上传。",
  CLOUD_QUOTA:
    "MinerU 云端额度不足或请求过于频繁。请检查官方账户额度，稍后从云端进度重试。",
  CLOUD_NETWORK: "连接 MinerU 云端失败。原文件及已完成分段保留，可稍后重试。",
  CLOUD_TIMEOUT:
    "本次云端等待达到时限。已有任务与完成分段保留，重试会继续查询进度。",
  CLOUD_FAILED: "MinerU 云端解析失败。已完成分段保留，可重试失败分段。",
  CLOUD_EXPIRED:
    "MinerU 上的任务已失效。再次重试会重新提交该分段，已完成分段不重复提交。",
  CLOUD_UPLOAD_EXPIRED:
    "云端上传地址已失效。再次重试将重新申请此分段的上传地址。",
  CLOUD_RESULT_TOO_LARGE:
    "云端结果超过本站读取上限，原件与任务已保留。请缩小文件后重试。",
  INVALID_PDF:
    "PDF 已加密、损坏或结构不受支持。请解密或另存为标准 PDF 后重试。",
  PREPARE_TIMEOUT:
    "PDF 分段准备超时，原文件已保留。请检查文件或手动拆分后上传。",
};
export function cloudCode(status, code) {
  if (status >= 500) return "CLOUD_NETWORK";
  if (
    [401, 403].includes(status) ||
    ["A0202", "A0211", "-60013"].includes(String(code))
  )
    return "MINERU_TOKEN_INVALID";
  if (status === 429 || [-60009, -60018, -60019].includes(Number(code)))
    return "CLOUD_QUOTA";
  if (Number(code) === -60012) return "CLOUD_EXPIRED";
  if (Number(code) === -60006 || Number(code) === -60005)
    return "CLOUD_SPLIT_REQUIRED";
  return "CLOUD_FAILED";
}
