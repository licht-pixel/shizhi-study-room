# Shizhi Study Room · 拾知自习室

[中文](README.md) · [Windows release](https://github.com/licht-pixel/shizhi-study-room/releases/latest) · [14-second demo](docs/media/study-review.mp4) · [Share feedback](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=feedback.yml)

**Which question would you revisit if you had 20 minutes?** Shizhi records an answer alongside your confidence, the help you used and the question version. A confident mistake and a correct answer after reading a hint call for different follow-up work.

Shizhi is a self-hosted desktop web app built with React, Node.js and SQLite. The interface is in Simplified Chinese. The steps below include the actual button labels. You can complete this example without an AI key.

[![Revision evidence grouped by confidence and help used](docs/media/evidence.png)](docs/media/study-review.mp4)

## Run locally

On Windows x64, install Node.js 24.19.0 or a later 24.x release with npm. Extract the [Windows ZIP](https://github.com/licht-pixel/shizhi-study-room/releases/latest) to a writable directory and run `start-windows.cmd`. First launch requires internet access to install dependencies. Keep the terminal open and use the local address it prints.

To run from a clean source checkout on Node.js 24.19.0 or later in the 24.x series:

```sh
npm ci
npm run build
npm start
```

In a second terminal, run `npm run setup` in the same directory. Enter the private setup code at <http://localhost:3200> to create the first administrator account. The default host is loopback. To change ports, update both `PORT` and `APP_ORIGIN` in your local `.env`. See the [example configuration](.env.example).

## A five-question walkthrough

1. Open **我的题库** (My question banks). Select **导入题目文件** (Import file) and choose the raw [memory.aiken](examples/memory.aiken) file. Keep its `.aiken` extension.
2. Enter a name and select **Aiken 单选题格式（本地规则，无模型费用）** for local parsing. Click **建立新题库**. Check each item and select **确认题目与答案，审核通过** to approve it.
3. Click **开始练习**. Answer a few questions and report your confidence and any help used. Open **学习盲区与复习** and select **有把握却答错** to find confident mistakes. Seeing a previous answer matters. A correct repeat does not establish that you can solve a different problem.
4. Pick a bank, exam date and daily time budget. Click **生成复习预览** to see a schedule. Only **确认并加入目标与任务** adds it to your task board.

| Preview a schedule | Check the saved tasks |
| --- | --- |
| [![An example 20-minute daily budget](docs/media/schedule.png)](docs/media/schedule.png) | [![Revision tasks alongside existing goals](docs/media/tasks.png)](docs/media/tasks.png) |

The screenshots and demo use the running app with synthetic answers in an isolated database. The clip combines six captured states. It is not a continuous recording or a study of learning outcomes.

## What stays on your machine?

The default deployment stores your database and local keys in `data/`. Keep it private. Notes, text retrieval, Aiken imports and revision planning work without a model provider. PDF recognition sends selected files to MinerU. AI tutoring and generated notes require a separately configured model provider. Confirm that you may share the material before using those services.

SRT and VTT files can be imported directly. Optional [ViNote transcription](services/vinote/README.md) provides time-coded segments. The app links video notes to textbook excerpts. Start with the [linking code](server/video/textbook-links.mjs), [practice evidence](server/practice-evidence.mjs) or [revision planner](server/study-insights.mjs).

## Contribute

A useful report says what you tried to learn, where you got stuck and what happened. [Report a bug](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=bug.yml) or [describe your experience](https://github.com/licht-pixel/shizhi-study-room/issues/new?template=feedback.yml) in Chinese or English. Use made-up examples rather than private coursework or account information. [CONTRIBUTING.md](CONTRIBUTING.md) lists the build, offline checks and pull request guidelines.

## License and provenance

Contributors license their own eligible code under [MIT](LICENSE). Development included AI assistance. Teaching instructions adapt Matt Pocock's teach. Optional media processing uses zrt-ai-lab's ViNote. Both retain their upstream MIT notices. An earlier theme referenced Base44 and was replaced before this source release. See [sources](docs/SOURCES.md), [third-party notices](docs/THIRD-PARTY-NOTICES.md) and [license texts](public/licenses/). This release does not grant rights to private materials, models or services.
