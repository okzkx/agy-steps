---
schema: agy-steps/v1
kind: segment
id: "3.2"
step: 3
title: 内置Git工作台与两级分支联动
status: completed
status_label: 收官
summary: 完整内嵌 Git 工作台前后端能力（分支图、Diff、暂存提交、Stash、合并分支、AI 自动提交）并打通两级分支与任务单双向跳转
---

# 3.2 内置 Git 工作台与两级分支联动

> 状态：**✅ 收官** ｜ 上级：[步骤 3：Git 提交追溯与内置 Git 工作台](../README.md)

## 计划

在开发步骤面板顶部新增「Git」页签，把完整的 Git 浏览与日常操作搬进面板，同时把分支追踪升级为 `main → step/<N> → step/<N.M>` 两级结构，实现任务单点进 Git、Git 历史点回任务单的双向联动。

## 结果

已于 2026-12-19 完成内置 Git 引擎、前端工作台组件族、两级分支与工作台冒烟测试及 Skill 说明同步。

## 任务与记录

| 编号 | 打算做什么 | 结果 | 记录 |
| --- | --- | --- | --- |
| 3.2.1 | 服务端新增内置 Git 工作台引擎并升级两级分支追踪 | 已新增 `git-engine.mjs`、`diff-parser.mjs`、`repo-monitor.mjs`、`auto-commit-runner.mjs` 并注册 `steps_git_*` 工具 | `c7b0b6c` |
| 3.2.2 | 前端接入内置 Git 工作台与两级分支看板双向跳转交互 | 已新增 `ui/src/git/` 完整组件集（含宽屏历史/变更视图、窄屏紧凑栏、MergeChain 弹窗与任务单关联卡片） | `1d81219` |
| 3.2.3 | 扩充两级分支与内置 Git 工作台冒烟测试并同步 Skill 文档 | 已补充合成仓库端到端 Git 测试并更新 `skills/agy-steps/SKILL.md` | `1459925`、`c7e0081` |

## 详细材料

- 上级步骤说明：[步骤 3 README](../README.md)
- Git 工作台主入口：[GitWorkbench.tsx](../../../../ui/src/git/GitWorkbench.tsx)
