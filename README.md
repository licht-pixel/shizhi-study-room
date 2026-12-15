# 拾知自习室 · Shizhi Study Room

拾知自习室是一款面向电脑浏览器的自托管学习应用。它把教材原文、视频时间点、知识卡片和练习结果放在一起，帮助学习者回答两个问题：这一步依据哪段材料？哪些题还需要独立再做一次？

## 从学习材料到复习计划

1. 导入文本教材，提问后查看与当前教材版本关联的原文。引导式问答保留本次学习的教学规则快照，不因服务端规则更新改变旧会话。
2. 导入带时间轴的字幕或启用可选的 ViNote 转录。笔记引用原始片段，时间点由服务端计算，可以将某一节笔记与指定教材对照。
3. 从卡片选取知识点，生成练习后逐题审核。提交答案时记录把握程度和是否借助了提示。
4. 按作答证据区分有把握却答错、借助帮助答对和独立完成。预览复习安排，确认后再创建目标和任务。同一道题的复测不等同于掌握新题。

实现可从 [教学快照](server/teaching-skill.mjs)、[视频与教材关联](server/video/textbook-links.mjs)、[练习证据](server/practice-evidence.mjs) 和 [复习计划](server/study-insights.mjs) 开始阅读。

## 本地运行

使用 Node.js 24.19.0 或更高的 24.x 版本及 npm。在首次检出的源码目录中运行：

```sh
npm ci
npm run build
npm start
```

保留启动终端，另开终端在同一目录运行 `npm run setup`，用本机显示的一次性初始化口令在 <http://localhost:3200> 创建管理员。不要分享口令。默认只监听本机，数据库与密钥保存在 `data/`。自定义端口时请同步调整 `.env` 中的 `PORT` 和 `APP_ORIGIN`，配置项见 [环境模板](.env.example)。

普通笔记和本地文本检索不需要模型密钥。AI 辅导和笔记生成需要自行配置模型；云端 PDF 解析使用 MinerU，开启前请确认材料可以发给该服务。SRT/VTT 导入无需安装转录环境，音视频识别另见 [ViNote 安装说明](services/vinote/README.md)。

## 有针对性的离线验证

```sh
node --test --test-concurrency=1 tests/learning-contract.test.mjs tests/guided-learning.test.mjs tests/solution-teaching.test.mjs tests/video-content.test.mjs tests/video-textbook-links.test.mjs
python -B services/vinote/test_bridge.py
```

第一条检查教学与视频证据约定。第二条使用 Python 3.11 标准库检查字幕和语音的来源选择及本地任务清理，无需下载模型。它们不评价真实模型的教学质量。

## 来源与许可

拾知自习室贡献者有权授权的项目代码按 [MIT 许可证](LICENSE) 开源，业务代码使用 AI 辅助开发。第三方组件、模型、素材及用户数据不因这份许可而改变权属或使用条件。

教材教学规范改编自 Matt Pocock 的 teach；可选的媒体接入和语音识别复用 zrt-ai-lab 的 ViNote。两者保留各自的 MIT 许可。早期界面参考过 Base44，当前主题按本项目组件的实际需要重建。详见[来源记录](docs/SOURCES.md)、[第三方声明](docs/THIRD-PARTY-NOTICES.md)及[许可原文](public/licenses/)。

当前分发的是已有工程的源码快照，不包含本机提交历史、学习记录、密钥、课程素材、模型、历史录制或安装环境。随附的是应用测试，不包括仅用于本机录制和部署演练的脚本及其测试。反馈问题时请使用合成样例，并附上触发步骤、预期结果和实际结果。
