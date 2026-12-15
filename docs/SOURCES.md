# 源码、素材与归属记录

## 2026-12-15 当前源码与历史版本的边界

- 教材教学沿用 Matt Pocock 的 MIT 许可 teach 适配。`server/teaching-skill.mjs` 将教学正文、版本、摘要和上游提交作为同一份会话快照，供教材问答和引导式学习共用。不改变既有会话保存的指令。
- `services/vinote/bridge.py` 依赖固定版本的 [ViNote](https://github.com/zrt-ai-lab/ViNote)。项目在合并前保留时间段，分别记录字幕与语音结果，并按实际成功的来源选用。上游负责媒体接入与转录；自习室负责时间轴、笔记、证据关联和断点恢复。许可见 [第三方记录](THIRD-PARTY-NOTICES.md)。
- 早期 `src/styles/base44-tokens.css` 来自用户提供的 Base44 样式。当前 `src/styles/study-theme.css` 依据本项目已有组件实际用到的变量和本地表单、文字配色重新定义，不再引入原变量表。历史版本与旧构建中的素材许可未核实，不能从当前改造推断它们可再分发。
- [题库的参考范围](QUESTION-BANKS-OPEN-SOURCE-20261012.md) 是 Aiken 格式与导入思路。RAGNotebook 为架构调研，均不同于随产品运行的组件。

下文为各阶段的原始记录，保留当时的版本和使用方式。

## 新增来源：teach 教学规范应用适配（2026-10-05，未部署）

- 来源：`https://github.com/mattpocock/skills`；固定提交 `24fe0ef7737efae15c87225755e9f6f5965e4888`，路径 `skills/productivity/teach/SKILL.md`。
- 实际使用：将上游MISSION/RESOURCES/学习记录规范适配为本应用的目标、固定教材证据和持久化会话；中文教师身份与网页步骤/输出约束见 `server/skills/teach/SKILL.md`（textbook-teach 1.0.0）。原teach本来支持资源引导，不应称其只凭模型记忆教学。
- 本项目加载服务端指令文本，不安装全局技能、不执行上游脚本或Codex工具，也未搬入完整上游仓库作为依赖。
- MIT许可原文：Copyright (c) 2026 Matt Pocock；保留于 `server/skills/teach/LICENSE` 和 `public/licenses/mattpocock-teach-MIT.txt`，新许可页已记录归属。
- 原始文件、下载时间及逐文件SHA-256：`artifacts/grounded-teach-20261005/upstream/`；运行适配的固定来源为 `server/skills/teach/source.json`。
- 教学质量与验收边界见 `docs/GROUNDED-TEACH-20261005.md`。此处记录实际来源与保留声明，不扩大成其他材料的授权结论。以下为原有来源记录。

记录日期：2026-10-03。本文件是工程来源记录，不是完整授权审查或所有权证明。

| 材料 | 使用方式 | 状态 |
| --- | --- | --- |
| summer-checkin | 功能参考，不迁移旧账号、数据库、Key或.env | 已读LICENSE为MIT，Copyright(c)2026ruan-weibo；本项目业务独立实现 |
| Base44（用户提供的 base44-source 导出） | 用户指定 UI 参考；早期将 src/index.css 部分 tokens 适配至 src/styles/base44-tokens.css | 源根目录未发现LICENSE，授权待核实 |
| 本项目页面、服务端、测试与部署脚本 | 按学习闭环新实现，AI辅助开发 | 应依赛事规则披露开发方式 |
| 标志和装饰 | 工程内SVG/CSS新绘制；无远程字体图片 | 未做第三方相似性检索 |
| npm包 | React、Express、Vite、Lucide和文档解析等依赖 | 版本见package-lock，直接依赖声明见artifacts/dependency-inventory.json |

没有带入Base44 SDK和托管后端依赖，但复用了CSS tokens，因此不应声称整个作品所有代码和素材100%原创。重新实现业务不自动解决既有界面素材授权；参赛前需要核实来源账户/导出代码的使用条件及赛事要求。该记录描述早期版本。当前根目录 [MIT 许可](../LICENSE) 仅覆盖项目贡献者有权授权的部分，不覆盖上游组件、历史素材、模型或用户内容。

`artifacts/source-provenance.json`记录参考文件摘要；`artifacts/source-manifest.json`记录本工程源码SHA-256。摘要用于版本追溯，不证明法律作者身份。dependency-inventory仅记录直接依赖包自报元数据，并非完整传递依赖许可证审核。

不要公开.env、data、backups、用户导出或真实Key；QA截图使用虚构测试数据。

## RAGNotebook只读调研（2026-10-03）

参考仓库：`https://github.com/RMA-MUN/RAGNotebook`，master固定提交`7445eb31dba2a9d07a1a5d4b7dd477d099a476f4`（2026-09-15）。50份选取源码位于`artifacts/research/RAGNotebook/source`，完整性清单见同目录上一级`download-inventory.json`。原LICENSE随快照保留：MIT，Copyright (c) 2026 RMA-MUN。

用途为架构调研，不纳入应用运行；未安装或执行第三方代码。研究记录见`docs/RAGNOTEBOOK-REVIEW.md`。若后续复用代码/实质部分，需要保留许可和版权，并更新实际使用范围；不得以学习架构等同于复制实现，或将第三方贡献表述为本项目原创。MIT不构成比赛资格或既有UI素材授权的证明。

目标选型补充（未纳入依赖）：pgvector、PostgreSQL和Celery官方文档作为质量优先架构的设计依据，具体地址及查阅日期记于调研报告第5.6节。后续安装时另行记录锁定版本、软件许可及实际复用范围。
