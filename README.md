# 拾知自习室 · Shizhi Study Room

[English](README.en.md) · [下载 Windows 版](https://github.com/licht-pixel/shizhi-study-room/releases/latest) · [14 秒演示](docs/media/study-review.mp4) · [分享试用体验](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=feedback.yml)

[![CI](https://github.com/licht-pixel/shizhi-study-room/actions/workflows/ci.yml/badge.svg)](https://github.com/licht-pixel/shizhi-study-room/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-356454)](LICENSE)

**一道题答对了，是自己想出来的，还是刚看过提示？** 拾知把作答时的把握、用过的帮助和题目版本一起记下来。考前只有 20 分钟时，你能先看哪些题最值得重做，再决定把哪些加入计划。

这是一个面向电脑浏览器的自托管学习应用。界面使用中文，后端采用 Node.js 和 SQLite，前端使用 React。导入示例题、练习和安排复习都不需要 AI 密钥。

[![拾知自习室的学习概览，示例账号今天完成了三项任务中的一项](docs/media/overview.png)](docs/media/study-review.mp4)

## 试一遍：从五道题到考前计划

1. 按下方步骤启动，在「我的题库」点「导入题目文件」，选择 [memory.aiken](examples/memory.aiken)。使用下载的原始文件，保留 `.aiken` 后缀。
2. 给题库命名，确认「导入方式」是「Aiken 单选题格式（本地规则，无模型费用）」，点「建立新题库」。逐题核对后选择「确认题目与答案，审核通过」。
3. 点「开始练习」，按实际情况记录把握和帮助。在「学习盲区与复习」中筛选「有把握却答错」，看看自己的判断偏差在哪里。
4. 选择题库、考试日期和每天的分钟数，点「生成复习预览」。只有点「确认并加入目标与任务」才会写入任务看板。

| 哪些题要回头检查？ | 每天安排多长时间？ |
| --- | --- |
| [![按信心和协助情况分类](docs/media/evidence.png)](docs/media/evidence.png) | [![按每日 20 分钟生成排程预览](docs/media/schedule.png)](docs/media/schedule.png) |

[查看确认后的任务看板](docs/media/tasks.png)。上面的截图和短片取自隔离环境中的实际界面，使用示例题和虚构作答。短片由六个操作画面剪辑而成，不是连续录屏，也不代表学生成绩。

## 从学习材料到复习计划

1. 导入文本教材，提问后查看与当前教材版本关联的原文。引导式问答保留本次学习的教学规则快照，不因服务端规则更新改变旧会话。
2. 导入带时间轴的字幕或启用可选的 ViNote 转录。笔记引用原始片段，时间点由服务端计算，可以将某一节笔记与指定教材对照。
3. 从卡片选取知识点，生成练习后逐题审核。提交答案时记录把握程度和是否借助了提示。
4. 按作答证据区分有把握却答错、借助帮助答对和独立完成。预览复习安排，确认后再创建目标和任务。同一道题的复测不等同于掌握新题。

实现可从 [教学快照](server/teaching-skill.mjs)、[视频与教材关联](server/video/textbook-links.mjs)、[练习证据](server/practice-evidence.mjs) 和 [复习计划](server/study-insights.mjs) 开始阅读。

## 本地运行

### Windows x64

从 [Releases](https://github.com/licht-pixel/shizhi-study-room/releases/latest) 下载 Windows ZIP，完整解压到可写目录，按发行说明运行 `start-windows.cmd`。首次启动需联网安装依赖，请先准备好 Node.js 24.19.0 或更高的 24.x 版本和 npm。不要在日常使用后把含 `data/` 的目录转发给别人。

### 从源码启动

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

## 参与改进

欢迎用中文或英文[报告问题](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=bug.yml)或[分享试用反馈](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=feedback.yml)。最有用的反馈是一个具体例子：你本来打算复习什么，实际先看了哪道题，在哪一步停住了？请用虚构内容替代私人数据。提交改动前请阅读[贡献指南](CONTRIBUTING.md)。

## 来源与许可

拾知自习室贡献者有权授权的项目代码按 [MIT 许可证](LICENSE) 开源，业务代码使用 AI 辅助开发。第三方组件、模型、素材及用户数据不因这份许可而改变权属或使用条件。

教材教学规范改编自 Matt Pocock 的 teach；可选的媒体接入和语音识别复用 zrt-ai-lab 的 ViNote。两者保留各自的 MIT 许可。早期界面参考过 Base44，当前主题按本项目组件的实际需要重建。详见[来源记录](docs/SOURCES.md)、[第三方声明](docs/THIRD-PARTY-NOTICES.md)及[许可原文](public/licenses/)。

当前分发的是已有工程的源码快照，不包含本机提交历史、学习记录、密钥、课程素材、模型、历史录制或安装环境。随附的是应用测试，不包括仅用于本机录制和部署演练的脚本及其测试。反馈问题时请使用合成样例，并附上触发步骤、预期结果和实际结果。
