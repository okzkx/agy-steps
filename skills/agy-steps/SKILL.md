---
name: agy-steps
description: 打开右侧可视化开发步骤面板（Agy Steps MCP App），按统一文档规范浏览已完成、进行中与已计划的开发步骤和分段、待修复清单、外置拓展需求，以及各步骤的施工计划、架构导读与技术调研。当用户要求打开开发步骤面板、查看项目路线图进度、看下一步该做什么、看待修复清单/外置拓展需求，或查阅步骤设计与调研时使用。
---

# Agy Steps 开发步骤面板

当用户希望在 Antigravity 右侧辅助栏直观查看当前项目的开发步骤进度、待修复清单、外置拓展需求或各步骤的设计与调研文档时，调用 `agy-steps` MCP Server 提供的 `open_steps_view` 工具。

## 调用建议

- **传入当前工作区路径**：优先传 `rootPath` 为当前活跃工程目录，确保直接加载当前项目的 `.agents/docs/开发步骤/`（也兼容 `.agents/steps/`、`docs/开发步骤/`、`docs/steps/` 或 `.agents/steps.json` 自定义路径）。
- **按意图选初始标签与定位目标**：
  - 看开发步骤总览 / 某一步骤或分段：`tab: "roadmap"`，可附带 `stepId`（如 `13`）、`segmentId`（如 `"13.12"`）或 `filter`（`"all" | "in_progress" | "planned" | "completed"`）
  - 看待修复清单：`tab: "fixes"`
  - 看外置拓展需求：`tab: "extensions"`
  - 汇总查阅各步骤的设计计划、流程导读与技术调研：`tab: "docs"`，或直接传 `docPath` 打开指定 Markdown 文档
- **不要在聊天里重复大段照抄路线图**：打开面板后，用几行简洁总结当前活跃步骤、下一待开工段与开放修复数即可，让用户在右侧面板交互浏览。
- **一分段一会话与 Git 渐进追溯（`N.M` 用文档与文件夹，`N.M.K` 记入 `N.M` 文档与 commit message）**：开发步骤的路线图、步骤/段 README 与施工计划仍以 Markdown 文档为主体，面板绝不覆盖文档状态，追溯不到 Git 记录或会话时静默降级、不影响显示。只有大步骤 `N` 与中步骤 `N.M` 建目录与独立文档；小步骤 `N.M.K` 不再单独新建文档（`N.M.K-*.md`）或子文件夹（`N.M.K-*/`），其任务拆解与结果摘要记在所属 `N.M` 段文档中，改动要点、落点文件与验收证据写入对应 Git commit 正文（标题 `type(<N.M.K>): 摘要`），由面板在 `N.M.K` 任务行与分支/合入列表中直接内联展开渲染（兼容 3 列/4 列任务表及历史 `N.M.K-*.md`）。支持在分段或「下一步推进」卡片一键**新会话施工**（发送 `/branch-execute branch=goal/<段号> <施工计划>` + `N.M.K` 小步清单），存在未合入主干的非主干分支且有提交时提供一键**「收官」**按钮（流转收官状态并执行 `/merge-chain` 合入主干，完成后 UI 自动刷新并展示 `merge-chain` 合并提交）。同时兼容历史 `/plan-execute N.M` 会话，保留「附带到当前对话」与手动关联/换绑/重开/解绑能力。

## 统一文档结构约定（`schema: agy-steps/v1`）

当维护或新增步骤文档时，保持以下 YAML Frontmatter 与正文同步（同时插件对旧格式 Markdown 提供平滑回退解析），并严格遵守**全程大白话原则**：路线图目标、步骤/段 README、施工计划（`施工计划：*.md`）、小步任务拆解、结果信息、Git commit 标题与正文以及待修复/外置拓展条目，**全部必须用普通人一眼能看懂的大白话写清楚**（说清遇到什么问题、打算怎么做、做成后怎么算过关、实际结果如何、不碰什么），严禁堆砌晦涩黑话或大段代码符号墙；必须提及文件名、配置项或技术词时，紧跟一句人话说明其作用。

1. **路线图正本（`学习目标实现步骤.md`）**：`kind: roadmap`，含 `current_step`、`next_segment`、`registries.{fixes,extensions}`、`notes_root`、`research_index`。
2. **步骤 README（`N-名称/README.md`）**：`kind: step`，含 `id`、`title`、`milestone`、`status`（`completed | in_progress | planned`）、`status_label`、`summary`、`docs.{plans,designs,research,reports}`；尚无子目录的步骤可用 `segments[]` 声明内联分段。
3. **段 README（`N-名称/N.M-名称/README.md`）**：`kind: segment`，含 `id`、`step`、`title`、`status`（`completed | in_progress | planned | partial | deferred | promoted`）、`status_label`、`summary`、`research_docs[]`。
4. **待修复清单（`待修复清单/待修复清单.md`）**：`kind: fixes`，正文分 `## 未修复` / `## 部分闭环` / `## 已关闭` 统一七列表格（`编号 | 优先级 | 分类 | 状态 | 问题与现象 | 落点 | 方向与结论`）。
5. **外置拓展需求（`外置拓展需求/外置拓展需求.md`）**：`kind: extensions`，按 `## <方向>` → `### #<编号> <标题>` → `> 状态：... ｜ 关联：... ｜ 调研：...` 组织。
