# Agy Steps

面向 Google Antigravity（AGY）的本地可视化**开发步骤与路线图工作台**插件（基于 SEP-1865 MCP Apps），挂载在 **右侧辅助栏（Aux Pane）**，以交互式 UI 呈现已完成 / 正在执行 / 未开始已计划的开发步骤、待修复清单、外置拓展需求以及各步骤的设计与调研文档。

## 主要功能

- **路线图（Roadmap）**
  - 顶部总体进度条与「当前推进锚点」卡片，高亮当前活跃步骤与下一待开工段，支持一键查看计划、附带到对话或发送 `/plan-execute`
  - 状态筛选（`全部` / `进行中` / `已计划` / `已完成`），垂直工程脊线展示全部步骤、里程碑标签与彩色分段进度点（每段一个可点击进度块）
  - 点击任意步骤进入详情：大白话「计划 / 结果」对比、全部 `N.M` 分段展开查看（含 `N.M.K` 任务记录表与段内计划/导读/日志）、本步专属「设计与调研」清单及原始 README 渲染
- **待修复清单（Fixes）**
  - 顶部 KPI 统计（未修复 / 部分闭环 / 已关闭 / 已归档记录）
  - 按状态与优先级筛选，开放项置顶展示；展开卡片查看代码落点（支持一键在 AGY 原生侧栏打开对应源文件）、方向与证据结论，以及独立归档记录与配套计划文档
- **外置拓展需求（Extensions）**
  - 按主题方向分组展示，支持按状态筛选（挂起 / 部分已落地 / 部分已缓解 / 暂无计划 / 永久挂起）
  - 关联依赖芯片（`#13`、`#22` 等）支持一键跳转定位，附带「已转正 / 已移出历史」追溯栏，支持一键发给 AI 走立案流程
- **设计与调研中心（Design & Research）**
  - 汇总全项目所有步骤的施工计划、架构流程导读、技术调研（含跨目录 `笔记/` 中的选型调研与机制正本）与诊断验收报告
  - 按文档类别与所属步骤筛选，点击直接在内置 Markdown 阅读器中打开
- **内置 Markdown 阅读器与 AGY 深度联动**
  - 支持 GFM 表格、语法高亮代码块（带语言标签与一键复制）、本地相对路径图片渲染、内部相对 `.md` 链接无缝跳转、`预览 / 源码` 切换与目录大纲
  - 一键附带到对话上下文（`updateModelContext`）、一键发给 AI 解读/施工（`sendMessage`）、一键在 AGY 侧栏打开源文件（`toggle-aux-pane` `fileView`）
  - 自动跟随当前 Antigravity 会话工程，监听文档变更静默实时刷新，自动同步 AGY 浅色 / 深色主题与配色变量

## 链接到 Antigravity

在 `~/.gemini/config/plugins.json` 的 `entries` 中将 `agy-steps` 加入 `F:/okzkx` 的 `include_only`：

```json
{
  "entries": [
    {
      "path": "F:/okzkx",
      "include_only": ["agy-git", "agy-files", "agy-steps"]
    }
  ]
}
```

## 开发与构建

```powershell
npm install
npm run typecheck
npm run build:ui
npm run test:server
```
