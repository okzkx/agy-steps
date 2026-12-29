---
schema: agy-steps/v1
kind: segment
id: "4.1"
step: 4
title: 左侧全局入口与多项目监控侧栏
status: completed
status_label: 收官
summary: 在 open_steps_view 注册 global 侧栏入口，新增多项目进度摘要接口与左侧 ProjectSidebar 监控栏组件
---

# 4.1 左侧全局入口与多项目监控侧栏

> 状态：**✅ 收官** ｜ 上级：[步骤 4：全局入口、多项目侧栏与分类笔记库](../README.md)

## 计划

为插件新增 Antigravity 左侧主导航栏全屏入口（`global`），在无会话上下文时支持自动跟随最新工作区，并提供左侧多项目监控列表、目录扫描批量加入、置顶排序与进度脉搏刷新。

## 结果

已于 2026-12-18～19 落地前后端完整实现并打包 `dist/app.html`。当前该全局多项目总览能力已整合至 `/projects-mgr`，后续将按新步骤在本插件内移除相关代码。

## 任务与记录

| 编号 | 打算做什么 | 结果 | 记录 |
| --- | --- | --- | --- |
| 4.1.1 | 注册 `global` 全局入口、增加 `hook_latest_global` 跟随与本地打开失败回退提示 | 已更新 `server/index.mjs`、`ui/src/App.tsx` 与冒烟测试 | `3eb0f7c` |
| 4.1.2 | 服务端增加工作区轻量摘要 `summarizeStepsWorkspace` 与多项目监控管理接口 | 已在 `steps-engine.mjs` 与 `index.mjs` 新增 `steps_list_workspaces`、`steps_workspaces_status` 等能力 | `0321c82` |
| 4.1.3 | 前端新增 `ProjectSidebar.tsx` 左侧监控栏并更新单文件产物 | 已实现筛选/排序/批量扫描/拖拽改宽并重打 `dist/app.html` | `08001ed`、`56265d6` |

## 详细材料

- 上级步骤说明：[步骤 4 README](../README.md)
- 多项目侧栏组件：[ProjectSidebar.tsx](../../../../ui/src/components/ProjectSidebar.tsx)
