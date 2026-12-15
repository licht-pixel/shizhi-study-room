# 第三方组件与许可记录

## 当前源码分发范围（2026-12-15）

自习室代码使用 AI 辅助开发。网站保留 [组件与许可](../public/licenses.html) 及 [许可原文](../public/licenses/)，第三方组件的版权不因接入或重构而转移。

| 来源 | 当前接入 | 分发说明 |
| --- | --- | --- |
| [Matt Pocock / teach](https://github.com/mattpocock/skills/blob/24fe0ef7737efae15c87225755e9f6f5965e4888/skills/productivity/teach/SKILL.md) | 教材证据与作答推进规范，应用适配版本以 `server/skills/teach/source.json` 为准 | 保留 [MIT 原文](../server/skills/teach/LICENSE) 和公开副本 |
| [zrt-ai-lab / ViNote](https://github.com/zrt-ai-lab/ViNote/tree/e8e46a144caa718eb85bf053619892fc261fc1f9) | 可选的字幕提取和转录，`services/vinote/bridge.py` 仅负责接入 | 保留 [MIT 原文](../services/vinote/LICENSE.ViNote) 和公开副本；不随源码提交上游检出目录、模型或 Python 环境 |
| npm 依赖、模型、外部 API | 版本见 `package-lock.json`，解析和向量服务见下文 | 不将各自许可、服务条款或模型权重并入项目许可 |

既往使用的 Base44 变量表已从当前源码入口移除。历史版本、旧交付物与素材仍须分别核实授权。下文保留阶段性核查记录，并不代表已完成完整的再分发审核。

## 新增：ViNote 视频转录（2026-10-12，候选待统一发布）

- 来源：<https://github.com/zrt-ai-lab/ViNote>，固定提交 `e8e46a144caa718eb85bf053619892fc261fc1f9`；未修改上游已跟踪源码，复用媒体接入、字幕提取与 faster-whisper ASR，不启用其 Web/LLM 服务。
- 上游 MIT 许可：Copyright (c) 2025 RUITAO.ZHAI，原文逐字保存在 `services/vinote/LICENSE.ViNote` 和 `public/licenses/ViNote-MIT-LICENSE.txt`，公开许可页已补归属。
- Python 环境版本记录于 `services/vinote/requirements-windows-py311.lock.txt`；系统 FFmpeg、ASR 权重及传递依赖各有许可，尚未完成其完整分发许可审计，不能把整套环境称为 MIT 或据此宣称可直接再分发。
- 安装、用途、数据边界与验收见 `services/vinote/README.md` 和 `docs/VIDEO-NOTES-20261012.md`；本条不表示已正式发布。
## 新增：mattpocock/skills 的 teach 教学规范（2026-10-05，源码待发布）

本项目对上游 `skills/productivity/teach/SKILL.md` 做了中文网页教学适配，由服务端加载为教师指令；不是网站运行Codex技能。固定仓库提交为 `24fe0ef7737efae15c87225755e9f6f5965e4888`。来源与改编用途在 `docs/SOURCES.md` 及 `server/skills/teach/source.json` 中记录。

上游LICENSE原文：MIT License，Copyright (c) 2026 Matt Pocock。全文逐字节保留在 `server/skills/teach/LICENSE`、`public/licenses/mattpocock-teach-MIT.txt` 和本轮upstream归档。公开许可页列出原作者、固定来源及全文入口；新许可页尚未切换到正式dist。不把该许可延伸为本项目其他素材或传递依赖的许可结论。

最后更新：2026-10-05。范围为当前已核对的组件来源与仍待核对的许可范围，**不是完整传递依赖/模型权重授权清单，也不是整件作品所有权证明**。

## 当前：MinerU 云端与 pdf-lib

PDF/扫描件仅调用 MinerU 官网云端 API，用户自行配置 Token。API 使用及数据处理以官网当前约定为准；以下历史本地软件许可不代表云服务条款。本站没有保留本地 OCR 运行入口或失败回退。

新增 `pdf-lib@1.17.1` 用于浏览器页数预检及 Node Worker 中的 PDF 结构拆分，非 OCR。包内 MIT 许可原文已逐字复制至 `public/licenses/pdf-lib-1.17.1-LICENSE.md` 并展示于公开许可页。早期移除了旧 PDF.js 导入接口；本轮重新引入 PDF.js 仅用于原文阅读，见下一节，不恢复本地 OCR。其他组件审核边界不变。

## 当前新增：图文版本 2 阅读组件（2026-10-04）

版本、许可字段及来源从本机安装包读取；以下只记录包自身声明及实际保留文件，不作完整授权审计结论。

| 组件               | 用途                                      | 包元数据许可及已保留材料                                                                                            |
| ------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| pdfjs-dist 6.4.299 | 原 PDF 本地画布阅读、翻页、缩放；不是 OCR | Apache-2.0；根 LICENSE 及随包 CMaps、ICC、字体、WASM 的 10 份独立声明逐字复制至 public/licenses/pdfjs-dist-6.4.299/ |
| katex 0.19.0       | 本地数学排版                              | MIT；public/licenses/katex-0.19.0-LICENSE.txt                                                                       |
| remark-gfm 4.0.1   | Markdown 表格等                           | MIT；public/licenses/remark-gfm-4.0.1-LICENSE.txt                                                                   |
| remark-math 6.0.0  | Markdown 数学语法                         | 元数据声明 MIT；安装包未附独立许可文件，本轮未补造                                                                  |
| rehype-katex 7.0.1 | 数学语法到 KaTeX                          | 元数据声明 MIT；安装包未附独立许可文件，本轮未补造                                                                  |

公开许可页链接上述保留文件；PDF worker、公式字体及 PDF 运行资源均从本站加载。逐文件 SHA-256 与原件字节比对记录：artifacts/document-v2/license-copy-verification.json。此记录未覆盖全部传递依赖，既有组件与模型的未审核范围仍保留。

## 当前新增：文本向量检索组件（2026-10-04）

PDF OCR 仍为 MinerU 云端；以下本地模型只处理已经解析的文字，不属于本地 OCR。正式教材的派生向量索引已经建立，应用新版需按 docs/DOCUMENT-V2-20261004.md 协同切换前后端；不再把这一链路统称为 PostgreSQL 演练。

| 组件                               | 固定版本与来源记录                                                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node PostgreSQL 客户端 `pg`        | 8.23.1，`package.json` / `package-lock.json`                                                                                                                          |
| `@huggingface/transformers`        | 4.3.0，`package.json` / `package-lock.json`                                                                                                                           |
| BGE 中文文本 embedding             | `Xenova/bge-base-zh-v1.5`，revision `71e50dc531959f9e04ebf190ea25b00261a0a186`，q8 ONNX；`data/models/bge-base-zh-v1.5` 与 `scripts/setup-vectors.mjs` 记录来源与摘要 |
| PostgreSQL / pgvector 派生索引服务 | `compose.vector.yaml` 固定 `pgvector/pgvector:pg16` 的镜像摘要；回环 55434，与历史演练 55433 分离                                                                     |

模型 q8 文件 SHA-256：`b665f3bba56c3119bc76ba131ebcc544d720a7408cb11581bdf354aaa0198d43`。版本/摘要核对仅证明使用的材料，不代替代码、模型、基础镜像和传递依赖的完整许可审计。本节为组件清单，不作新增授权结论；公开许可页尚未补齐本轮全部新增组件。

## 历史保留：MinerU 4.0.10（不再用于当前运行链路）

实际安装版本：`services/document-worker/requirements.txt` 固定 `mineru==4.0.10`；本机完整依赖快照为 `requirements.lock.txt`。wheel 与提取来源记录保存在 `artifacts/upgrade-20261003`。

- wheel：`mineru-4.0.10-py3-none-any.whl`
- SHA-256：`9731eb8afb9756bb2e3a8e3e6a69252786434602eeb4ff36f7e7a5f2aa8ac107`
- 原许可文件：`public/licenses/MinerU-4.0.10-LICENSE.md`
- 该文件表述为 Apache License 2.0 加附加条款，包含线上服务标识、商业门槛与终止条款；不应简写为无附加条件的 Apache 2.0。
- 登录页、应用页脚及知识库页面均提供 MinerU 标识与组件许可入口，公开静态页为 `/licenses.html`。

上列为本机包内容的记录。实际发布、参赛或再分发前仍需结合用途核对完整条款；本轮未完成所有间接依赖与所有模型权重的逐项许可审计。

## 历史保留：本地 OCR 模型（不再加载，不含上述 BGE 文本模型）

来源：ModelScope 的 `OpenDataLab/MinerU-4_models_onnx`。记录了 2026-10-03 实际下载的 13 个文件，总计 858,204,914 字节（含 ONNX 与配置）。`services/document-worker/models.manifest.json` 包含逐文件路径、大小和 SHA-256，已在本机全部校验。

下载时使用上游 master，因此本工程通过文件内容摘要锁定材料，不宣称使用了不可变的上游 revision。模型摘要验证不等于模型许可证审核。各权重来源与授权范围需要继续整理；不把 MinerU 代码许可自动套用于所有模型。

## 历史阶段：分布式演练组件

仅记录本机实际安装/执行的版本与固定位置，不在此给出未经核对的许可证结论：

| 组件                  | 实测版本 / 固定方式                                                                     |
| --------------------- | --------------------------------------------------------------------------------------- |
| PostgreSQL / pgvector | 16.15 / 0.8.6；compose.rehearsal.yaml 固定 pgvector/pgvector 镜像摘要                   |
| Redis server          | 7.4.11；compose.rehearsal.yaml 固定 redis:7.4-alpine 镜像摘要                           |
| Python 基础镜像       | 3.11.17；services/distributed-worker/Dockerfile 固定 python:3.11-slim-bookworm 镜像摘要 |
| Celery / psycopg      | 5.6.3 / 3.3.6；独立 Linux requirements.lock.txt                                         |
| redis Python 客户端   | 6.4.0；与 Redis 服务端分开记录                                                          |

`services/distributed-worker/requirements.lock.txt` 含 20 个解析后固定版本；实测版本吻合、pip check 通过。运行版本/镜像 ID 及验证日志在 `artifacts/migration-rehearsal/20261003t150800871z`。这个锁文件不是 wheel 内容哈希清单或完整 SBOM。

Redis 服务端与 Python redis 客户端是不同组件，不把客户端或历史版本的许可沿用为服务端当前版本结论。新增组件、基础镜像发行包与传递依赖的原文许可、附加条款及用途适配尚待逐项核对；不宣称全部为 BSD/MIT 或已经完成再分发审查。

## 其他依赖与素材

- npm 直接依赖及锁定版本见 `package.json` / `package-lock.json`。已有 `artifacts/dependency-inventory.json` 为旧基线的直接依赖自报信息，不是 M1 完整 SBOM。
- services/document-worker 的 Python 锁文件为 Windows OCR 实际环境快照，含平台专用依赖；distributed-worker 使用独立 Linux 锁文件。二者不是跨平台可互换安装证明或许可证报告。
- 历史 Base44 来源 UI tokens 的授权仍待核对，当前替换范围见 `docs/SOURCES.md`。
- RAGNotebook 固定提交仅用于架构研究，没有成为运行依赖。Redis/Celery 仍只用于历史独立演练；PostgreSQL/pgvector 已另建正式教材的派生索引，新 Node 检索路由待正式后端重启。业务源库仍是 SQLite，OCR 仍是 MinerU 云端。
- 本项目业务实现为 AI 辅助开发，应按实际赛事或发布要求披露来源；不以重新实现业务掩盖第三方素材贡献。

不要公开 `.env`、`data`、`backups` 或整个 `artifacts`。部分验收目录含私人数据库迁移副本；公开截图仅使用隔离的合成账号和资料。
