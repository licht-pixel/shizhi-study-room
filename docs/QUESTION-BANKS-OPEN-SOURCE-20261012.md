# 题库功能的开源参考与独立实现边界

日期：2026-10-12。

## 1. 采用方式

先阅读可追溯的官方材料，再按当前 React / Express / SQLite 工程改造。此次没有拉入完整 Moodle 或 Anki，没有复制其产品源码，没有新增 npm 依赖；参考格式和数据组织思路，不把“参考”表述为完整集成。

| 来源 | 具体参考 | 当前实现 | 不包含的能力 |
| --- | --- | --- | --- |
| Moodle 官方 Aiken importer | 单行题干、A./A) 选项、ANSWER: A 的纯文本多选项单正确答案格式 | 独立 JavaScript 解析，BOM/CRLF 处理，严格拒绝残缺题，免模型导入 | Moodle 后台、PHP 插件、GIFT、Moodle XML、成绩册 |
| Anki 官方文本导入说明 | 结构化字段、重复项处理、按用途组织复习内容的思路 | 项目自定义 JSON 白名单、题目指纹去重、来源快照、卡片规则匹配后复制到新库 | Anki TSV/CSV 兼容导入、APKG、AnkiConnect、FSRS 或复习日程 |

## 2. 可核验来源

官方文件地址：

- Moodle Aiken 源文件：`https://raw.githubusercontent.com/moodle/moodle/main/public/question/format/aiken/format.php`
- Anki 文本导入说明：`https://docs.ankiweb.net/importing/text-files.html`
- Anki 许可原文：`https://raw.githubusercontent.com/ankitects/anki/main/LICENSE`

仅本地保存的证据目录：`artifacts/question-banks-20261012/open-source`。文件：

- `moodle-aiken.php`：仅参考证据，不在应用代码或 Vite 构建中执行。
- `anki-text-import.html`：官方说明快照。
- `anki-license.txt`：官方许可快照。
- `sources.json`：获取/复核时间、文件大小、SHA-256、失败历史。首次 Moodle 请求的 SSL 失败保留，后来成功获取的文件单独记录复核时间；不倒填成首次获取成功。

网页检索工具本轮没有返回可引用结果；以上材料通过直接获取官方内容核验，因此未附伪造网页引用编号。材料基于 2026-10-12 的本地快照，不声称固定到未核验的 Git 提交。

## 3. 许可记录

Moodle 该源文件头标记 GPL v3 或后续版本；Anki LICENSE 标记主体 AGPL v3 或后续版本，并列出贡献/部分组件的其他许可。这里只记录官方文件内容，不据此将当前工程声明为 Moodle/Anki 的衍生分发，也不声称所有组件同一许可。

本次独立编写解析、校验、去重、路由和页面，未复制上述项目代码；原许可证和文件头留在证据中。若今后实际搬入其代码或完整服务，应针对确切版本和拟分发方式另行检查许可及归属说明。

## 4. 为什么没有直接部署整套项目

当前需要接入现有登录、个人教材、模型配置、知识卡片和 SQLite 数据；整套 Moodle/Anki 会引入不同的存储与运行栈。此次保留当前架构，做文件导入、审核、可追溯整合和练习闭环，不用额外服务替换已有学习空间。

详细验收记录保存在本地 `docs/QUESTION-BANKS-20261012.md`。
