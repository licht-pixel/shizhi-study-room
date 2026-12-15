# ViNote 视频转录适配服务

本项目调用 zrt-ai-lab/ViNote 的真实媒体接入、字幕提取与 faster-whisper ASR，不启动上游无鉴权 HTTP/WebSocket 服务。AI 笔记与重点分析由自习室现有的个人 AI 配置处理。

- 来源：https://github.com/zrt-ai-lab/ViNote
- 固定提交：`e8e46a144caa718eb85bf053619892fc261fc1f9`（不是“自动跟随最新版”）
- MIT 许可全文：`LICENSE.ViNote`；未修改 upstream 源码。分发上游源码时须保留许可。
- 适配器为 `bridge.py`；stdout 是结构化 NDJSON，stderr/敏感上游输出不发到浏览器。
- 自习室在上游合并前分别保留字幕、语音转录的时间段。若字幕处理失败后转为语音识别，只采用语音识别的时间轴。成功来源没有时间段时报告失败，不拿另一来源的片段补齐。
- 一个子进程一次只处理一个任务。本地解码限制和内嵌字幕回调只在本地任务期间生效，异常退出作用域时同样恢复；远端任务通过下载器实例取得字幕。
- Python 3.11 / CPU int8 / Whisper base 是本机验证组合。`requirements.txt` 固定直接依赖，`requirements-windows-py311.lock.txt` 记录本机全部已安装版本。

## Windows 安装

在项目根目录运行：

```powershell
pwsh -NoProfile -File scripts/setup-vinote.ps1
# 只检查现有安装
pwsh -NoProfile -File scripts/setup-vinote.ps1 -CheckOnly
```

本机使用 PowerShell 7（`pwsh`）；不要求修改系统执行策略。需要已有 Python、Git，以及 PATH 中可运行的 `ffmpeg` 和 `ffprobe`。脚本仅创建项目内的 upstream、.venv、runtime；已有上游修改时拒绝覆盖，不改全局 Git 配置，不自动安装系统级 FFmpeg。Linux 可在本目录创建 `.venv` 并安装 requirements，默认查找 `.venv/bin/python`。

## 运行与部署

- 本地开发从项目根启动时，默认定位 `services/vinote`。
- 只复制 `server` 和 `dist` 的冻结发布 **必须显式设置** `VINOTE_SERVICE_ROOT` 为包含 bridge、upstream、.venv 的绝对目录。不能只复制 Python 文件却声称转录已安装。
- 可选 `VINOTE_PYTHON` 指定 Python 可执行文件，`VINOTE_ASR_MODEL` 选择 Whisper 模型；默认 `base`，固定 CPU/int8。
- 模型与缓存保存在本服务的 `runtime/models` / `runtime/cache`，不提交版本库。首次无字幕 ASR 需要联网下载模型。
- 原视频与任务 scratch 存在 SQLite 数据库旁的 `video-notes/<uuid>`，不是本服务目录。备份需包含数据库和该媒体目录；已有 `documents` 备份不自动覆盖视频。
- 通过 Node 子进程白名单环境调用，不向 Python 传自习室主密钥、AI 密钥；上游独立 LLM 能力未启用。
- 关闭浏览器不取消服务器任务；服务器停止/重启则任务中断并保留源文件和转录，需手动重试。

## 边界与安全

仅受支持的 B站/YouTube 单视频详情 URL；不接收任意网站、内网地址或服务器文件路径。平台登录、地区、反爬与内容权限可能阻断提取，不绕过这些限制，不自动读取浏览器 cookies。失败可上传有权处理的本地媒体，或导入 SRT/VTT/ViNote 原始带时间转录。

本地支持 MP4/WebM/MOV/MKV/M4V/MP3/WAV/M4A，校验文件头和可解码时长；本地 FFmpeg 限制为 file/pipe 协议与容器白名单，不接受伪装播放列表。浏览器回放支持取决于编码，优先 H.264 MP4；MKV/音频可转录但不保证浏览器可播放。

原字幕/ASR时间是片段级，不声称逐字精确或语义正确。AI 只能引用真实片段 ID；重点的原文摘录必须匹配其片段，时间由服务器计算而不是模型生成。结构校验不替代人工核对。字幕正文经用户勾选后才发往其配置的 AI 服务；本地原视频不发给笔记模型。

每用户50任务、单文件512MiB、本地源文件总2GiB、12小时/50万字/15000片段；全局2个转录/分析任务、同用户1个运行任务。笔记最多60批、单视频最多180次AI调用，依当前模型上下文自动拆分且不截断原文，计入现有用量。remote 下载512MiB限制由 yt-dlp 执行，依平台提供的大小信息；它不是严格的全局磁盘硬配额。

## 验证

专项测试：`node --test --test-concurrency=1 tests/video-*.test.mjs`。
真实媒体验证脚本 `scripts/verify-vinote-runtime.mjs` 使用本项目 artifacts 下的合成视频，不触碰用户视频。2026-10-12 已验证嵌入字幕与中文合成语音 ASR，详见 `docs/VIDEO-NOTES-20261012.md`。探针检查固定 Git 提交、已跟踪源码未修改及依赖；ready 不表示端到端成功，只表示这些环境条件可用，不保证平台访问或 AI 服务可用。
