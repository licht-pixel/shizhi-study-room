# 参与拾知自习室 / Contributing to Shizhi Study Room

中文或英文任选，无需翻译。You can write in Chinese or English. No translation required.

## 分享一次学习经历 / Share a study session

用[试用反馈表](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=feedback.yml)描述一次亲自尝试的任务。比如，看完一段视频后，合上笔记还能否解释关键概念？写下实际用过的功能、停在哪一步，以及你如何判断有没有帮助。没有完成或暂时看不出效果也值得记录。

Use the [feedback form](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=feedback.yml) for a task you actually tried. For example, after watching a video, could you explain the main idea with your notes closed? Tell us which features you used, where you stopped and how you judged the result. Unfinished attempts and uncertain outcomes are useful too.

## 复现问题 / Reproduce a bug

先搜[已有问题](https://github.com/licht-pixel/shizhi-study-room/issues)。如果已有相同报告，请补充新的复现条件。否则用[问题表](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=bug.yml)写明版本、系统、浏览器和启动方式。从起始页面开始，列出最小输入和每一步操作，分别说明预期结果、实际结果和复现频率。

Search [existing issues](https://github.com/licht-pixel/shizhi-study-room/issues) first. Add new reproduction details to a matching issue or open a [bug report](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=bug.yml). Include the version, OS, browser and launch method. Give the starting screen, minimal input, steps, expected and actual results, and how often it happens.

**公开前检查隐私。** 用虚构的短文或题目代替真实材料。不要提交 `.env`、密钥、数据库、备份、私人对话、学习记录或无权分享的教材。请裁剪截图，检查日志中的账号、文件路径和带凭据的链接。

**Check privacy before posting.** Use a made-up paragraph or question. Never share `.env` files, keys, databases, backups, private chats, study records or materials you lack permission to distribute. Crop screenshots and remove accounts, local paths and credential-bearing links from logs.

## 提交改动 / Submit a change

1. 从公开仓库的 `main` 创建工作分支。每个 PR 聚焦一个问题。需要本地启动时按 [README](README.md) 操作。

   Create a branch from the public repository’s `main`. Keep each PR focused on one problem. Follow the [README](README.md) to run the app locally.
2. 修复缺陷时，尽量用虚构数据补一个能重现旧行为的测试。引入第三方内容时，保留许可和署名，更新[来源说明](docs/SOURCES.md)和[第三方声明](docs/THIRD-PARTY-NOTICES.md)。

   For a bug fix, add a regression test with synthetic data when possible. Preserve licenses and attribution for third-party additions. Update the [sources](docs/SOURCES.md) and [third-party notices](docs/THIRD-PARTY-NOTICES.md).
3. 向 `main` 发起 PR，说明用户可见的变化、复现步骤、实际验证结果和未验证项。纯文档修改请检查链接和示例。

   Open a PR against `main`. Describe the user-visible change, reproduction steps, checks run and anything untested. For documentation-only changes, check the links and examples.

## 在本地复现 CI / Run the CI checks locally

在干净的检出目录根部使用 Node.js 24.19.0 和 Python 3.11。`npm ci` 会重新安装锁定的依赖，通常需要联网。以下专项测试不需要真实学习数据、API 密钥、模型、FFmpeg 或运行中的服务。

Use Node.js 24.19.0 and Python 3.11 at the root of a clean checkout. `npm ci` reinstalls the locked dependencies and usually needs network access. The focused tests below require no real study data, API keys, models, FFmpeg or running services.

```sh
npm ci
npm run build
node --test --test-concurrency=1 tests/learning-contract.test.mjs tests/guided-learning.test.mjs tests/solution-teaching.test.mjs tests/video-content.test.mjs tests/video-textbook-links.test.mjs
python -B services/vinote/test_bridge.py
```

[CI](.github/workflows/ci.yml) 只覆盖前端构建、学习与视频逻辑及 ViNote 适配器。改动其他功能时，请在 PR 中补充对应的专项测试或手动验证步骤。

[CI](.github/workflows/ci.yml) covers the frontend build, selected learning and video logic, and the ViNote adapter. For changes outside that scope, include relevant tests or manual verification steps in the PR.
