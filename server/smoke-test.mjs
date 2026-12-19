import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadStepDetail, loadStepsWorkspace, readLocalAsset, readWorkspaceDoc } from './steps-engine.mjs';
import {
  GitTracker,
  buildDefaultSegmentBranch,
  buildDefaultStepBranch,
  extractSegmentIdFromBranch,
  extractSegmentIdFromMergeSubject,
  extractStepIdFromBranch,
  extractStepIdFromMergeSubject,
  extractTaskIdsFromCommitSubject,
  parseMergeBodyCommits,
  resolveCommitStepContext,
} from './git-tracker.mjs';
import { pickDefaultMergeTarget } from './git-engine.mjs';
import {
  SegmentSessionStore,
  buildCloseoutPrompt,
  buildConstructionPrompt,
  buildSegmentSessionTags,
  buildSegmentSessionTitle,
  buildStepFinishCommand,
  buildStepFinishPrompt,
  buildStepLaunchPrompt,
  buildStepSessionTags,
  buildStepSessionTitle,
  extractSegmentIdFromTags,
  extractSegmentIdFromText,
  isRawPromptLikeText,
  resolveWorkspaceSessions,
  sanitizeSingleLineTitle,
} from './session-store.mjs';
import { writeSystemClipboard } from './clipboard.mjs';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const BEVY_ROOT = process.env.AGY_STEPS_TEST_WORKSPACE || 'F:\\okzkx\\bevy';
const HAS_BEVY_ROOT = fsSync.existsSync(BEVY_ROOT);

async function testEngineDirect() {
  if (HAS_BEVY_ROOT) {
  const data = await loadStepsWorkspace(BEVY_ROOT);
  assert.equal(data.found, true, 'Should discover .agents/docs/开发步骤 in bevy workspace');
  assert.ok(data.steps.length >= 15, `Expected >= 15 steps, got ${data.steps.length}`);
  assert.ok(data.roadmap.currentStep != null, 'Current step should be detected');
  assert.ok(data.stats.completedSteps >= 12, 'Completed steps should be >= 12');
  assert.ok(
    data.stats.completedSteps + data.stats.inProgressSteps + data.stats.plannedSteps === data.steps.length,
    'Step status counts should sum to totalSteps',
  );

  // Check step 13 segments (13.0..13.15 = 16 segments)
  const step13 = data.steps.find((s) => s.id === 13);
  assert.ok(step13, 'Step 13 should exist');
  assert.ok(step13.segments.length >= 16, 'Step 13 should have >= 16 segments');
  assert.ok(step13.counts.completed >= 12, 'Step 13 should have >= 12 completed segments');
  assert.equal(
    step13.counts.completed +
      step13.counts.in_progress +
      step13.counts.planned +
      step13.counts.partial +
      step13.counts.deferred +
      step13.counts.promoted,
    step13.segments.length,
    'Step 13 segment counts should sum to segment length',
  );

  // Check step 14 inline segments + VT/VSM research docs
  const step14 = data.steps.find((s) => s.id === 14);
  assert.ok(step14, 'Step 14 should exist');
  assert.equal(step14.segments.length, 3, 'Step 14 should have 3 inline planned segments');
  const step14Detail = await loadStepDetail(BEVY_ROOT, 14);
  assert.ok(
    step14Detail.docs.some((d) => d.category === 'research' && d.path.includes('虚拟纹理调研')),
    'Step 14 should include VT research doc',
  );
  assert.ok(
    step14Detail.docs.some((d) => d.category === 'research' && d.path.includes('虚拟阴影贴图调研')),
    'Step 14 should include VSM research doc',
  );

  // Check step 15 inline segments + multi-weather research doc
  const step15 = data.steps.find((s) => s.id === 15);
  assert.ok(step15, 'Step 15 should exist');
  assert.equal(step15.segments.length, 5, 'Step 15 should have 5 inline planned segments');
  const step15Detail = await loadStepDetail(BEVY_ROOT, 15);
  assert.ok(
    step15Detail.docs.some((d) => d.category === 'research' && d.path.includes('多天气系统调研')),
    'Step 15 should include multi-weather research doc',
  );

  // Check step 13 detail has full tasks table
  const step13Detail = await loadStepDetail(BEVY_ROOT, 13);
  const seg1311 = step13Detail.segments.find((g) => g.id === '13.11');
  assert.ok(seg1311 && seg1311.tasks.length === 4, 'Segment 13.11 should have 4 tasks');

  // Check fixes ledger
  assert.ok(data.fixes, 'Fixes ledger should load');
  assert.ok(data.fixes.counts.open >= 1, 'Open fixes should be parsed');
  assert.ok(data.fixes.counts.closed >= 30, `Closed fixes should be >= 30, got ${data.fixes.counts.closed}`);
  assert.ok(data.fixes.archives.length >= 1, 'Should have archived fix records');
  const f22 = data.fixes.items.find((i) => i.id === 'F22');
  assert.ok(f22, 'F22 should exist');

  // Check extensions ledger
  assert.ok(data.extensions, 'Extensions ledger should load');
  assert.equal(data.extensions.groups.length, 4, 'Extensions should have 4 groups');
  assert.equal(data.extensions.counts.total, 18, 'Extensions should have 18 items');
  assert.ok(data.extensions.promotedHistory.length >= 5, 'Should include promoted history entries');

  // Check docs hub (strictly excludes construction plans)
  assert.ok(data.docsHub.items.length >= 80, `DocsHub should have >= 80 notes, got ${data.docsHub.items.length}`);
  assert.equal(
    data.docsHub.items.filter((d) => d.category === 'plan' || d.path.includes('施工计划')).length,
    0,
    'Notes hub must never include construction plans (施工计划)',
  );
  assert.ok(
    Array.isArray(data.docsHub.topics) && data.docsHub.topics.length >= 5,
    'Notes hub should populate categorized topic metadata',
  );

  // Check payload byte budget (< 300 KiB, safely under Antigravity 1 MiB trajectory cap)
  const payloadBytes = Buffer.byteLength(JSON.stringify(data), 'utf8');
  assert.ok(
    payloadBytes < 300 * 1024,
    `Workspace payload too large: ${(payloadBytes / 1024).toFixed(1)} KiB`,
  );

  // Check doc reader & local asset reader
  const doc = await readWorkspaceDoc(BEVY_ROOT, step13.readmePath);
  assert.equal(doc.hasFrontmatter, true);
  assert.equal(doc.frontmatter.id, 13);
  assert.ok(doc.toc.length >= 3);

  const asset = await readLocalAsset(
    BEVY_ROOT,
    '.agents/docs/开发步骤/10-表现与使用体验优化/README.md',
    '_assets/ssao-ssr-screen-effects.png',
  );
  assert.ok(asset.dataUrl.startsWith('data:image/png;base64,'));

  console.log(
    `[engine] OK — 15 steps, ${data.stats.totalSegments} segments, ${data.fixes.counts.total} fixes (${data.fixes.counts.open} open), ${data.extensions.counts.total} extensions, ${data.docsHub.items.length} design/research docs, payload=${(payloadBytes / 1024).toFixed(1)} KiB`,
  );
  } else {
    console.log(`[engine] SKIP bevy assertions — ${BEVY_ROOT} not present on this machine`);
  }

  // Synthetic 5-column non-frontmatter legacy format (开发目标实现步骤.md + **当前状态** + 5-col task table + ### 1. extensions)
  const legacyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-5col-'));
  try {
    const step1Dir = path.join(legacyRoot, '.agents', 'docs', '开发步骤', '1-底座升级');
    const seg11Dir = path.join(step1Dir, '1.1-核心底座');
    const step2Dir = path.join(legacyRoot, '.agents', 'docs', '开发步骤', '2-自动工具');
    const seg21Dir = path.join(step2Dir, '2.1-脚本底座');
    const fixesDir = path.join(legacyRoot, '.agents', 'docs', '开发步骤', '待修复清单');
    const extDir = path.join(legacyRoot, '.agents', 'docs', '开发步骤', '外置拓展需求');
    await Promise.all([
      fs.mkdir(seg11Dir, { recursive: true }),
      fs.mkdir(seg21Dir, { recursive: true }),
      fs.mkdir(fixesDir, { recursive: true }),
      fs.mkdir(extDir, { recursive: true }),
    ]);
    await fs.writeFile(
      path.join(legacyRoot, '.agents', 'docs', '开发步骤', '开发目标实现步骤.md'),
      '# 开发目标实现步骤\n\n## 当前位置\n\n- 正在准备步骤 2\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(legacyRoot, '.agents', 'docs', '开发步骤', '开发目标执行记录归档.md'),
      '# 归档\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(step1Dir, 'README.md'),
      '# 步骤 1：底座升级\n\n**一句话说明**：替换旧底座。\n\n**当前状态：✅ 全段收官（2026-12-15，已全部验证通过）**\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(seg11Dir, '1.1.1-记录.md'),
      '# 记录\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(seg11Dir, 'README.md'),
      [
        '# 1.1 核心底座',
        '',
        '**一句话说明**：实现新存储容器。',
        '',
        '**当前状态：✅ 收官（2026-12-15；全部单测已通过）**',
        '',
        '## 任务清单',
        '',
        '| 编号 | 任务 | 范围 | 验收要点（判定线草案） | 状态 |',
        '|---|---|---|---|---|',
        '| 1.1.1 | 实现核心容器 | `Assets/Core/` | 这里是一大段非常长的验收要点描述，绝不能被塞进右侧状态标签里导致文本向左溢出重叠 | ✅ 代码就位（[记录](1.1.1-记录.md)） |',
        '| 1.1.2 | 编写语义单测 | `Assets/Tests/` | 覆盖全部用例 | 🟡 用例就位（待 1.5 实跑） |',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(step2Dir, 'README.md'),
      '# 步骤 2：自动工具\n\n**一句话说明**：自动化导入流程。\n\n**当前状态：⬜ 已立案（2026-12-16 待开工）**\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(seg21Dir, 'README.md'),
      '# 2.1 脚本底座\n\n**当前状态：⬜ 已立案（2026-12-16）**\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(fixesDir, '待修复清单.md'),
      [
        '# 待修复清单',
        '',
        '## 2. P2：待排期',
        '| 编号 | 问题 | 落点 | 修复方向 | 关闭条件 | 状态 |',
        '|---|---|---|---|---|---|',
        '| F1 | 注释不符（`Bar.cs:54` 写错） | `Assets/Bar.cs:54` | 顺手订正 | 一致 | ✅ |',
        '',
        '## 3. P3：顺手清理',
        '| 编号 | 问题 | 落点 | 修复方向 | 状态 |',
        '|---|---|---|---|---|',
        '| F2 | 历史拼写问题 | `Assets/Foo.cs` | 独立重命名 | ⬜ |',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(extDir, '外置拓展需求.md'),
      [
        '# 外置拓展需求',
        '',
        '## 条目',
        '',
        '### 1. 热点优化（2026-12-15 登记）',
        '',
        '- **来源**：阶段六。',
        '- **内容**：局部优化。',
        '- **恢复条件**：实测发现瓶颈时。',
        '- **边界**：不进步骤 1。',
      ].join('\n'),
      'utf8',
    );

    const legacyWs = await loadStepsWorkspace(legacyRoot);
    assert.equal(legacyWs.roadmap.roadmapDoc, '.agents/docs/开发步骤/开发目标实现步骤.md');
    assert.equal(legacyWs.roadmap.archiveDoc, '.agents/docs/开发步骤/开发目标执行记录归档.md');
    assert.equal(legacyWs.steps[0].status, 'completed');
    assert.equal(legacyWs.steps[0].statusLabel, '全段收官');
    assert.equal(legacyWs.steps[0].counts.completed, 1);
    assert.equal(legacyWs.steps[1].status, 'planned');
    assert.equal(legacyWs.steps[1].statusLabel, '已立案');
    assert.equal(legacyWs.stats.nextFocus?.segmentId, '2.1');
    assert.equal(legacyWs.fixes?.items.find((i) => i.id === 'F2')?.priority, 'P3');
    assert.equal(legacyWs.extensions?.counts.total, 1);
    assert.equal(legacyWs.extensions?.groups[0].items[0].id, '#1');

    const legacyS1 = await loadStepDetail(legacyRoot, 1);
    assert.equal(legacyS1.segments[0].status, 'completed');
    assert.equal(legacyS1.segments[0].statusLabel, '收官');
    assert.equal(legacyS1.segments[0].tasks.length, 2);
    assert.equal(legacyS1.segments[0].tasks[0].docLabel, '记录');
    assert.ok(legacyS1.segments[0].tasks[0].docPath?.endsWith('1.1.1-记录.md'));
    assert.ok(
      !legacyS1.segments[0].tasks[0].docLabel.includes('验收要点'),
      '5-col acceptance criteria must never bleed into right-side docLabel',
    );
    assert.equal(legacyS1.segments[0].tasks[1].docLabel, '🟡 用例就位（待 1.5 实跑）');
    console.log('[engine] OK — 5-column task table, bold status, 开发目标实现步骤.md, P3 fixes, and numbered extensions verified');
  } finally {
    await fs.rm(legacyRoot, { recursive: true, force: true }).catch(() => {});
  }

  // Synthetic 3-column tasks table (no N.M.K docs/folders; info lives in N.M README + commit message)
  const synRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-3col-'));
  try {
    const segDir = path.join(synRoot, '.agents', 'docs', '开发步骤', '1-示例步骤', '1.1-示例分段');
    await fs.mkdir(segDir, { recursive: true });
    await fs.writeFile(
      path.join(synRoot, '.agents', 'docs', '开发步骤', '学习目标实现步骤.md'),
      '---\nschema: agy-steps/v1\nkind: roadmap\nproject: syn\ntitle: 测试路线\nupdated_at: "2026-12-16"\ncurrent_step: 1\nnext_segment: "1.1"\n---\n# 测试路线\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(synRoot, '.agents', 'docs', '开发步骤', '1-示例步骤', 'README.md'),
      '---\nschema: agy-steps/v1\nkind: step\nid: 1\ntitle: 示例步骤\nstatus: in_progress\nstatus_label: 施工中\nsummary: 测试\n---\n# 步骤 1\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(segDir, 'README.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: segment',
        'id: "1.1"',
        'step: 1',
        'title: 示例分段',
        'status: completed',
        'status_label: 收官',
        'summary: 验证三列表与无小步文件模式',
        '---',
        '# 1.1 示例分段',
        '',
        '## 任务与记录',
        '',
        '| 编号 | 打算做什么 | 结果 |',
        '|---|---|---|',
        '| 1.1.1 | 第一小步 | 已完成并单笔提交 |',
        '| 1.1.2 | 第二小步 | 已验收通过 |',
        '',
      ].join('\n'),
      'utf8',
    );
    const synDetail = await loadStepDetail(synRoot, 1);
    assert.equal(synDetail.segments.length, 1);
    assert.equal(synDetail.segments[0].tasks.length, 2, '3-column tasks table must parse all rows');
    assert.equal(synDetail.segments[0].tasks[0].id, '1.1.1');
    assert.equal(synDetail.segments[0].tasks[0].docPath, null);
    assert.equal(synDetail.segments[0].tasks[0].docLabel, '');
    assert.equal(synDetail.segments[0].docs.length, 0, 'No N.M.K files needed');
  } finally {
    await fs.rm(synRoot, { recursive: true, force: true }).catch(() => {});
  }

  // Synthetic notes categorization & construction plan exclusion test
  const notesRootTest = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-notes-'));
  try {
    const stepsDir = path.join(notesRootTest, '.agents', 'docs', '开发步骤');
    const step1Dir = path.join(stepsDir, '1-渲染管线');
    const seg11Dir = path.join(step1Dir, '1.1-阴影搭建');
    const notesDir = path.join(notesRootTest, '.agents', 'docs', '笔记');
    const lightingDir = path.join(notesDir, '光照与材质');
    const syncDir = path.join(notesDir, '同步与队列');
    const readingDir = path.join(notesRootTest, '.agents', 'docs', '阅读路线');
    const fixesDir = path.join(stepsDir, '待修复清单');
    await Promise.all([
      fs.mkdir(seg11Dir, { recursive: true }),
      fs.mkdir(lightingDir, { recursive: true }),
      fs.mkdir(syncDir, { recursive: true }),
      fs.mkdir(readingDir, { recursive: true }),
      fs.mkdir(fixesDir, { recursive: true }),
    ]);

    await fs.writeFile(
      path.join(stepsDir, '学习目标实现步骤.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: roadmap',
        'project: notes-demo',
        'title: 笔记分类测试',
        'current_step: 1',
        'next_segment: "1.1"',
        'notes_root: ../笔记',
        '---',
        '# 笔记分类测试',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(notesDir, 'README.md'),
      [
        '# 专题笔记目录',
        '',
        '| 目录 | 说明 |',
        '|---|---|',
        '| [同步与队列](同步与队列/) | 帧间屏障与信号量同步机制 |',
        '| [光照与材质](光照与材质/) | PBR、阴影与色调映射专题 |',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(path.join(syncDir, '同步模型.md'), '# 同步模型\n\n核心机制说明。\n', 'utf8');
    await fs.writeFile(
      path.join(lightingDir, 'README.md'),
      '# 光照与材质专题导航\n\n集中整理直接光与全局光照笔记。\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(lightingDir, '虚拟阴影贴图调研.md'),
      '# 虚拟阴影贴图调研\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(lightingDir, '施工计划：不应进入笔记的草稿.md'),
      '# 施工计划草稿\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(readingDir, 'README.md'),
      '# 代码阅读路线\n\n按模块顺序阅读源码。\n',
      'utf8',
    );
    await fs.writeFile(path.join(readingDir, '地基.md'), '# 地基\n', 'utf8');
    await fs.writeFile(
      path.join(step1Dir, 'README.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: step',
        'id: 1',
        'title: 渲染管线',
        'status: in_progress',
        'docs:',
        '  plans:',
        '    - title: 施工计划：渲染管线总纲',
        '      path: 施工计划：渲染管线总纲.md',
        '  research:',
        '    - title: 虚拟阴影贴图调研',
        '      path: ../../笔记/光照与材质/虚拟阴影贴图调研.md',
        '---',
        '# 步骤 1：渲染管线',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(path.join(step1Dir, '施工计划：渲染管线总纲.md'), '# 施工计划\n', 'utf8');
    await fs.writeFile(
      path.join(seg11Dir, 'README.md'),
      '---\nschema: agy-steps/v1\nkind: segment\nid: "1.1"\nstep: 1\ntitle: 阴影搭建\nstatus: in_progress\n---\n# 1.1\n',
      'utf8',
    );
    await fs.writeFile(path.join(seg11Dir, '施工计划：阴影搭建.md'), '# 施工计划\n', 'utf8');
    await fs.writeFile(path.join(seg11Dir, '阴影管线流程导读.md'), '# 流程导读\n', 'utf8');
    await fs.writeFile(path.join(seg11Dir, '1.1.2-压测报告.md'), '# 压测报告\n', 'utf8');
    await fs.writeFile(
      path.join(fixesDir, '待修复清单.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: fixes',
        'related_docs:',
        '  - title: 施工计划：批量修复方案',
        '    path: ../1-渲染管线/施工计划：渲染管线总纲.md',
        '    category: plan',
        '---',
        '# 待修复清单',
      ].join('\n'),
      'utf8',
    );

    const notesWs = await loadStepsWorkspace(notesRootTest);
    const hub = notesWs.docsHub;
    assert.equal(hub.notesIndexDoc, '.agents/docs/笔记/README.md');
    assert.equal(
      hub.items.filter((d) => d.category === 'plan' || d.path.includes('施工计划') || d.title.includes('施工计划')).length,
      0,
      'Construction plans must be excluded from docsHub even when referenced by steps, notes dir, or fixes',
    );
    assert.ok(
      hub.items.some((d) => d.path.endsWith('同步与队列/同步模型.md') && d.topic === '同步与队列' && d.category === 'design'),
      'All notes inside notes_root should be discovered and tagged with their topic',
    );
    assert.ok(
      hub.items.some(
        (d) =>
          d.path.endsWith('光照与材质/虚拟阴影贴图调研.md') &&
          d.topic === '光照与材质' &&
          d.category === 'research' &&
          d.stepIds.includes(1),
      ),
      'Cross-step research notes should keep topic metadata and merge linked stepIds',
    );
    assert.ok(
      hub.items.some((d) => d.path.endsWith('阅读路线/地基.md') && d.scope === 'project' && d.topic === '阅读路线' && d.category === 'guide'),
      'Sibling knowledge directories (e.g. 阅读路线) should be discovered as project topics',
    );
    assert.ok(
      hub.items.some((d) => d.path.endsWith('阴影管线流程导读.md') && d.category === 'guide' && d.primaryStepId === 1),
      'Step flow guide should be categorized as guide with primaryStepId',
    );
    assert.ok(
      hub.items.some((d) => d.path.endsWith('1.1.2-压测报告.md') && d.category === 'report' && d.primaryStepId === 1),
      'Verification/benchmark reports should be categorized as report',
    );
    // Verify topic ordering and descriptions parsed from 笔记/README.md
    const notesTopics = (hub.topics || []).filter((t) => t.section === 'notes');
    assert.equal(notesTopics[0]?.name, '同步与队列', 'Topic ordering should follow notes/README.md table');
    assert.ok(notesTopics[0]?.description?.includes('信号量'), 'Topic description should be parsed from notes/README.md');
    assert.equal(notesTopics[1]?.name, '光照与材质');
    assert.ok(notesTopics[1]?.indexDoc?.endsWith('光照与材质/README.md'), 'Subfolder README should attach as topic indexDoc');
    // Verify construction plans are STILL available inside step detail and roadmap
    const step1Detail = await loadStepDetail(notesRootTest, 1);
    assert.ok(
      step1Detail.docs.some((d) => d.category === 'plan' && d.path.includes('施工计划：渲染管线总纲')),
      'Step detail must keep construction plans intact',
    );
    assert.ok(
      step1Detail.segments[0]?.planDoc?.includes('施工计划：阴影搭建'),
      'Segment planDoc must stay intact',
    );
    console.log('[engine] OK — notes topic discovery, categorization, README descriptions, and construction-plan exclusion verified');
  } finally {
    await fs.rm(notesRootTest, { recursive: true, force: true }).catch(() => {});
  }
}

async function testSessionStoreAndAutoDiscovery() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-sess-test-'));
  try {
    // 1. Prompt, title, tags, and segment extraction
    const prompt = buildConstructionPrompt({
      segmentId: '13.12',
      segmentTitle: '清理与架构整理',
      stepId: 13,
      stepTitle: '全项目分模块重构',
      planDoc: '.agents/docs/开发步骤/13-全项目分模块重构/13.12-清理/施工计划：清理.md',
      readmePath: '.agents/docs/开发步骤/13-全项目分模块重构/13.12-清理/README.md',
      summary: '整理遗留模块边界',
      tasks: [
        { id: '13.12.1', plan: '拆分双面不透明通道' },
        { id: '13.12.2', plan: '校准薄壳偏置' },
      ],
    });
    assert.ok(
      prompt.startsWith('/step-work 13.12\n'),
      'Prompt must start with /step-work <N.M>',
    );
    assert.ok(prompt.includes('大步骤分支：step/13'));
    assert.ok(prompt.includes('中步骤分支：step/13.12'));
    assert.ok(prompt.includes('- 13.12.1：拆分双面不透明通道'));
    assert.ok(prompt.includes('type(13.12.K): 摘要'));
    assert.ok(prompt.includes('不再为 `13.12.K` 单独新建文档或子文件夹'));
    assert.ok(prompt.includes('/step-finish 13.12'));
    assert.ok(prompt.includes('3 分钟'));
    assert.ok(prompt.includes('全程用大白话写清'));
    assert.ok(prompt.includes('施工计划：.agents/docs/开发步骤/13-全项目分模块重构/13.12-清理/施工计划：清理.md'));
    assert.ok(prompt.includes('段 README：.agents/docs/开发步骤/13-全项目分模块重构/13.12-清理/README.md'));
    assert.equal(buildSegmentSessionTitle('13.12', '清理'), '施工 13.12 · 清理');
    assert.deepEqual(buildSegmentSessionTags('13.12'), ['agy-steps', 'seg:13.12']);
    assert.equal(buildStepFinishCommand({ segmentId: '13.12' }), '/step-finish 13.12');
    assert.equal(buildStepFinishCommand({ stepId: 13 }), '/step-finish 13');

    const stepLaunch = buildStepLaunchPrompt({
      stepId: 13,
      stepTitle: '全项目分模块重构',
      readmePath: '.agents/docs/开发步骤/13-全项目分模块重构/README.md',
      summary: '整步推进重构',
      pendingSegments: [{ id: '13.12', title: '双面几何' }],
    });
    assert.ok(stepLaunch.startsWith('/step-work 13\n'));
    assert.ok(stepLaunch.includes('step/13'));
    assert.ok(stepLaunch.includes('/step-finish 13'));
    assert.ok(stepLaunch.includes('3 分钟'));

    const closeout = buildCloseoutPrompt({
      segmentId: '13.12',
      segmentTitle: '双面几何阴影与法线修复',
      stepId: 13,
      stepTitle: '全项目分模块重构',
      branchName: 'step/13.12',
      stepBranchName: 'step/13',
      baseBranch: 'main',
      commitSha: '0d1e9cd',
      readmePath: '.agents/docs/开发步骤/13-全项目分模块重构/13.12-双面/README.md',
      stepReadmePath: '.agents/docs/开发步骤/13-全项目分模块重构/README.md',
      roadmapDoc: '.agents/docs/开发步骤/学习目标实现步骤.md',
    });
    assert.ok(closeout.startsWith('/step-finish 13.12\n'));
    assert.ok(closeout.includes('源分支：step/13.12 → 目标分支：step/13'));
    assert.ok(closeout.includes('git merge --no-ff step/13.12'));
    assert.ok(closeout.includes('status: completed'));
    assert.ok(closeout.includes('git branch -d step/13.12'));

    const stepFinish = buildStepFinishPrompt({
      stepId: 13,
      stepTitle: '全项目分模块重构',
      branchName: 'step/13',
      baseBranch: 'main',
      mergedSegmentCount: 2,
      totalSegmentCount: 2,
    });
    assert.ok(stepFinish.startsWith('/step-finish 13\n'));
    assert.ok(stepFinish.includes('源分支：step/13 → 目标主干：main'));
    assert.ok(stepFinish.includes('feat(step-13): 步骤 13 全项目分模块重构 全段收官'));
    assert.ok(stepFinish.includes('git branch -d step/13'));

    const validIds = new Set(['13.11', '13.12', '13.13']);
    assert.equal(extractSegmentIdFromText('/step-work 13.12', validIds)?.segmentId, '13.12');
    assert.equal(extractSegmentIdFromText('/step-finish 13.13', validIds)?.segmentId, '13.13');
    assert.equal(extractSegmentIdFromText('step/13.12', validIds)?.segmentId, '13.12');
    assert.equal(
      extractSegmentIdFromText('/branch-execute branch=goal/13.12 plans/x.md', validIds)?.segmentId,
      '13.12',
    );
    assert.equal(
      extractSegmentIdFromText(
        '/branch-execute .agents/docs/开发步骤/13-重构/13.13-高光/施工计划：高光.md',
        validIds,
      )?.segmentId,
      '13.13',
    );
    assert.equal(extractSegmentIdFromText('/plan-execute 13.12', validIds)?.segmentId, '13.12');
    assert.equal(extractSegmentIdFromText('Plan Execute 13.12', validIds)?.segmentId, '13.12');
    assert.equal(extractSegmentIdFromText('Branch Execute Goal 13.12', validIds)?.segmentId, '13.12');
    assert.equal(extractSegmentIdFromText('施工 13.13 · 验收', validIds)?.segmentId, '13.13');
    assert.equal(extractSegmentIdFromText('Antigravity 2.41 release', validIds), null);
    assert.equal(extractSegmentIdFromText('feat(13.12.1): 阴影拆分', validIds), null);
    assert.equal(extractSegmentIdFromTags(['agy-steps', 'seg:13.11'], validIds)?.segmentId, '13.11');

    // 2. Strict 1:1 persistence & dismissal rules
    const store = new SegmentSessionStore(tmpDir);
    await store.bindSegment(BEVY_ROOT, {
      segmentId: '13.11',
      stepId: 13,
      segmentTitle: '测试段A',
      conversationId: 'conv-alpha',
      title: '施工 13.11 · 测试段A',
      source: 'launched',
    });
    const reassign = await store.bindSegment(BEVY_ROOT, {
      segmentId: '13.13',
      stepId: 13,
      segmentTitle: '测试段B',
      conversationId: 'conv-alpha',
      title: '施工 13.13 · 测试段B',
      source: 'manual',
    });
    assert.equal(reassign.reassignedFromSegmentId, '13.11', '1:1 bind must move conv-alpha off 13.11');
    let entry = await store.getWorkspaceEntry(BEVY_ROOT);
    assert.equal(entry.bindings['13.11'], undefined);
    assert.equal(entry.bindings['13.13']?.conversationId, 'conv-alpha');

    await store.unbindSegment(BEVY_ROOT, '13.13', { dismissConversationId: 'conv-alpha' });
    entry = await store.getWorkspaceEntry(BEVY_ROOT);
    assert.equal(entry.bindings['13.13'], undefined);
    assert.ok(entry.dismissedAuto['13.13']?.includes('conv-alpha'));

    // 3. Auto-discovery with mocked ConversationService client
    const mockConvClient = {
      isAvailable: () => true,
      async getConversation(id) {
        if (id === 'conv-live-1312') {
          return {
            ok: true,
            missing: false,
            conversation: {
              id: 'conv-live-1312',
              projectId: 'proj-bevy',
              title: 'Plan Execute 13.12',
              summary: '/plan-execute 13.12',
              metadataTags: [],
              annotationTags: [],
              runState: 'running',
              archived: false,
              pinned: true,
              createdAt: 1700000000000,
              updatedAt: 1700000500000,
            },
          };
        }
        return { ok: false, missing: true };
      },
      async listConversations() {
        return {
          ok: true,
          conversations: [
            {
              id: 'conv-live-1312',
              projectId: 'proj-bevy',
              title: 'Plan Execute 13.12',
              summary: '/plan-execute 13.12',
              metadataTags: [],
              annotationTags: [],
              runState: 'running',
              archived: false,
              pinned: true,
              createdAt: 1700000000000,
              updatedAt: 1700000500000,
            },
            {
              id: 'conv-alpha',
              projectId: 'proj-bevy',
              title: '施工 13.13 · 测试段B',
              summary: '/plan-execute 13.13',
              metadataTags: [],
              annotationTags: ['seg:13.13'],
              runState: 'idle',
              archived: false,
              pinned: false,
              createdAt: 1700000000000,
              updatedAt: 1700000100000,
            },
          ],
        };
      },
    };

    const wsData = {
      found: true,
      steps: [
        {
          id: 13,
          title: '全项目分模块重构',
          segments: [
            { id: '13.11', title: '段11', status: 'completed' },
            { id: '13.12', title: '段12', status: 'in_progress' },
            { id: '13.13', title: '段13', status: 'planned' },
          ],
        },
      ],
    };

    const resolved = await resolveWorkspaceSessions({
      rootPath: BEVY_ROOT,
      workspaceData: wsData,
      convMeta: { conversationId: 'conv-live-1312', projectId: 'proj-bevy' },
      convMap: { latest: null, byConversation: {}, byProjectId: {} },
      currentConvWorkspace: BEVY_ROOT,
      sessionStore: store,
      convClient: mockConvClient,
      includeProjectConversations: true,
    });

    assert.equal(resolved.sessionContext.sessionsBySegment['13.12']?.conversationId, 'conv-live-1312');
    assert.equal(resolved.sessionContext.sessionsBySegment['13.12']?.source, 'auto');
    assert.equal(resolved.sessionContext.sessionsBySegment['13.12']?.runState, 'running');
    assert.equal(resolved.sessionContext.sessionsBySegment['13.12']?.pinned, true);
    assert.equal(resolved.sessionContext.sessionsBySegment['13.12']?.isCurrentConversation, true);
    assert.equal(resolved.sessionContext.currentBoundSegment?.segmentId, '13.12');
    assert.equal(
      resolved.sessionContext.sessionsBySegment['13.13'],
      undefined,
      'Dismissed auto conversation must not re-bind automatically',
    );
    assert.equal(resolved.projectConversations.length, 2);

    // 4. Hook script tracking verification (PreInvocation -> Stop)
    const runHook = (payloadObj) =>
      new Promise((resolve, reject) => {
        const cleanEnv = { ...process.env, PLUGIN_DATA: tmpDir };
        delete cleanEnv.ANTIGRAVITY_LS_ADDRESS;
        delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;
        delete cleanEnv.ANTIGRAVITY_PROJECT_ID;
        const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'track-workspace.mjs')], {
          env: cleanEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => {
          out += d.toString();
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code !== 0) reject(new Error(`hook exited with ${code}`));
          else resolve(out);
        });
        child.stdin.write(JSON.stringify(payloadObj));
        child.stdin.end();
      });

    await runHook({
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'hook-conv-1',
      workspacePaths: [BEVY_ROOT],
      lastUserInput: '/branch-execute branch=goal/13.12 .agents/docs/开发步骤/13-重构/13.12-双面/施工计划：双面.md',
    });
    let convMapJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'conv-workspaces.json'), 'utf8'));
    assert.equal(convMapJson.byConversation['hook-conv-1']?.detectedSegmentId, '13.12');
    assert.equal(convMapJson.byConversation['hook-conv-1']?.runHint, 'running');

    await runHook({
      hookEventName: 'Stop',
      conversationId: 'hook-conv-1',
      workspacePaths: [BEVY_ROOT],
      lastUserInput: '继续验收',
    });
    convMapJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'conv-workspaces.json'), 'utf8'));
    assert.equal(convMapJson.byConversation['hook-conv-1']?.detectedSegmentId, '13.12');
    assert.equal(convMapJson.byConversation['hook-conv-1']?.runHint, 'idle');

    // 5. Title resolution: never leak raw /branch-execute prompt; prefer real conversation title
    assert.equal(
      isRawPromptLikeText(
        '/branch-execute branch=goal/13.14 .agents/docs/开发步骤/13-重构/13.14-测试/施工计划.md\n\n正文',
      ),
      true,
    );
    assert.equal(isRawPromptLikeText('/goal  /plan-execute 13.12'), true);
    assert.equal(isRawPromptLikeText('自发光GI与体素自适应施工计划'), false);
    assert.equal(sanitizeSingleLineTitle('  第一行标题  \n第二行'), '第一行标题');

    await store.bindSegment(BEVY_ROOT, {
      segmentId: '13.11',
      stepId: 13,
      segmentTitle: '段11',
      conversationId: 'hook-raw-1311',
      title: '施工 13.11 · 段11',
      source: 'launched',
    });

    const unavailableConvClient = { isAvailable: () => false };
    const resolvedOffline = await resolveWorkspaceSessions({
      rootPath: BEVY_ROOT,
      workspaceData: wsData,
      convMeta: { conversationId: 'hook-raw-1311' },
      convMap: {
        latest: null,
        byProjectId: {},
        byConversation: {
          'hook-raw-1311': {
            workspacePath: BEVY_ROOT,
            firstUserInput:
              '/branch-execute branch=goal/13.11 .agents/docs/开发步骤/13-全项目分模块重构/13.11-段11/施工计划.md',
            lastUserInput:
              '/branch-execute branch=goal/13.11 .agents/docs/开发步骤/13-全项目分模块重构/13.11-段11/施工计划.md',
            detectedSegmentId: '13.11',
            runHint: 'running',
            updatedAt: 1700000900000,
          },
          'hook-auto-1312': {
            workspacePath: BEVY_ROOT,
            firstUserInput: '/goal  /plan-execute 13.12',
            lastUserInput: '/goal  /plan-execute 13.12',
            detectedSegmentId: '13.12',
            runHint: 'running',
            updatedAt: 1700000800000,
          },
        },
      },
      currentConvWorkspace: BEVY_ROOT,
      sessionStore: store,
      convClient: unavailableConvClient,
      includeProjectConversations: true,
    });
    assert.equal(
      resolvedOffline.sessionContext.sessionsBySegment['13.11']?.title,
      '施工 13.11 · 段11',
      'Offline bound session must fall back to stored segment title, never raw /branch-execute prompt',
    );
    assert.equal(
      resolvedOffline.sessionContext.sessionsBySegment['13.12']?.title,
      '施工 13.12 · 段12',
      'Offline auto-discovered session must not display raw /goal /plan-execute prompt as title',
    );
    assert.equal(
      resolvedOffline.projectConversations.find((c) => c.id === 'hook-raw-1311')?.title,
      '施工 13.11 · 段11',
      'Project conversation picker must not show raw /branch-execute command as title',
    );

    // When hook caches the real Antigravity conversation title, it must win over stored segment placeholder
    const resolvedWithHookTitle = await resolveWorkspaceSessions({
      rootPath: BEVY_ROOT,
      workspaceData: wsData,
      convMeta: { conversationId: 'hook-raw-1311' },
      convMap: {
        latest: null,
        byProjectId: {},
        byConversation: {
          'hook-raw-1311': {
            workspacePath: BEVY_ROOT,
            title: '自发光GI与体素自适应施工计划',
            firstUserInput:
              '/branch-execute branch=goal/13.11 .agents/docs/开发步骤/13-全项目分模块重构/13.11-段11/施工计划.md',
            detectedSegmentId: '13.11',
            runHint: 'running',
            updatedAt: 1700000900000,
          },
        },
      },
      currentConvWorkspace: BEVY_ROOT,
      sessionStore: store,
      convClient: unavailableConvClient,
      includeProjectConversations: true,
    });
    assert.equal(
      resolvedWithHookTitle.sessionContext.sessionsBySegment['13.11']?.title,
      '自发光GI与体素自适应施工计划',
      'Real conversation title cached by hook must take precedence over local placeholder',
    );

    // When LS API is available without targetProjectId, hook-seeded bindings must still hydrate via GetConversation
    const hydrateOnlyClient = {
      isAvailable: () => true,
      async getConversation(id) {
        if (id === 'hook-raw-1311') {
          return {
            ok: true,
            missing: false,
            conversation: {
              id: 'hook-raw-1311',
              projectId: '',
              annotationTitle: '自发光GI与体素自适应施工计划',
              title: '自发光GI与体素自适应施工计划',
              summary: '/branch-execute branch=goal/13.11 .agents/docs/开发步骤/13.11.md',
              metadataTags: [],
              annotationTags: [],
              runState: 'running',
              archived: false,
              pinned: true,
              createdAt: 1700000000000,
              updatedAt: 1700000950000,
            },
          };
        }
        return { ok: false, missing: true };
      },
      async listConversations() {
        return { ok: true, conversations: [] };
      },
    };
    const resolvedHydrated = await resolveWorkspaceSessions({
      rootPath: BEVY_ROOT,
      workspaceData: wsData,
      convMeta: { conversationId: 'hook-raw-1311' },
      convMap: {
        latest: null,
        byProjectId: {},
        byConversation: {
          'hook-raw-1311': {
            workspacePath: BEVY_ROOT,
            firstUserInput: '/branch-execute branch=goal/13.11 .agents/docs/开发步骤/13.11.md',
            detectedSegmentId: '13.11',
            runHint: 'running',
            updatedAt: 1700000900000,
          },
        },
      },
      currentConvWorkspace: BEVY_ROOT,
      sessionStore: store,
      convClient: hydrateOnlyClient,
      includeProjectConversations: true,
    });
    assert.equal(
      resolvedHydrated.sessionContext.sessionsBySegment['13.11']?.title,
      '自发光GI与体素自适应施工计划',
      'Hook-seeded bound session must be hydrated via GetConversation to pick up annotations.title',
    );
    assert.equal(resolvedHydrated.sessionContext.sessionsBySegment['13.11']?.pinned, true);

    // 6. Hook LS ConversationService enrichment (GetConversation on follow-up PreInvocation + ListConversations on Stop)
    let mockTitleReady = false;
    const mockLsServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/product.v1.ConversationService/GetConversation') {
        res.end(
          JSON.stringify({
            id: body.conversationId,
            metadata: { projectId: 'proj-mock-bevy', createTime: '2026-12-16T09:00:00Z' },
            annotations: mockTitleReady
              ? { title: '自发光GI与体素自适应施工计划', pinned: true }
              : {},
            state: {
              summary: '/branch-execute branch=goal/13.14 .agents/docs/开发步骤/13.14.md',
              runState: 'RUN_STATE_RUNNING',
              updateTime: '2026-12-16T09:05:00Z',
            },
          }),
        );
        return;
      }
      if (req.url === '/product.v1.ConversationService/ListConversations') {
        res.end(
          JSON.stringify({
            conversations: [
              {
                id: 'hook-ls-conv',
                metadata: { projectId: 'proj-mock-bevy', createTime: '2026-12-16T09:00:00Z' },
                annotations: mockTitleReady
                  ? { title: '自发光GI与体素自适应施工计划', pinned: true }
                  : {},
                state: {
                  summary: '/branch-execute branch=goal/13.14 .agents/docs/开发步骤/13.14.md',
                  runState: 'RUN_STATE_IDLE',
                  updateTime: '2026-12-16T09:06:00Z',
                },
              },
              {
                id: 'sibling-conv-1313',
                metadata: { projectId: 'proj-mock-bevy', createTime: '2026-12-16T08:00:00Z' },
                annotations: { title: '室内高光遮蔽施工计划执行' },
                state: {
                  summary: '/branch-execute branch=goal/13.13 .agents/docs/开发步骤/13.13.md',
                  runState: 'RUN_STATE_IDLE',
                  updateTime: '2026-12-16T08:40:00Z',
                },
              },
            ],
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise((resolve) => mockLsServer.listen(0, '127.0.0.1', resolve));
    const mockPort = mockLsServer.address().port;
    const runHookWithLs = (payloadObj) =>
      new Promise((resolve, reject) => {
        const mockEnv = {
          ...process.env,
          PLUGIN_DATA: tmpDir,
          ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${mockPort}`,
          ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
        };
        delete mockEnv.ANTIGRAVITY_PROJECT_ID;
        const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'track-workspace.mjs')], {
          env: mockEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => {
          out += d.toString();
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code !== 0) reject(new Error(`hook exited with ${code}`));
          else resolve(out);
        });
        child.stdin.write(JSON.stringify(payloadObj));
        child.stdin.end();
      });
    try {
      await runHookWithLs({
        hookEventName: 'PreInvocation',
        invocationNum: 0,
        conversationId: 'hook-ls-conv',
        workspacePaths: [BEVY_ROOT],
        lastUserInput: '/branch-execute branch=goal/13.14 .agents/docs/开发步骤/13.14.md',
      });
      convMapJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'conv-workspaces.json'), 'utf8'));
      assert.equal(
        convMapJson.byConversation['hook-ls-conv']?.title,
        undefined,
        'Hook must not store raw /branch-execute summary as title before annotations.title is generated',
      );
      assert.equal(convMapJson.byConversation['hook-ls-conv']?.projectId, 'proj-mock-bevy');

      mockTitleReady = true;
      await runHookWithLs({
        hookEventName: 'PreInvocation',
        invocationNum: 1,
        conversationId: 'hook-ls-conv',
        workspacePaths: [BEVY_ROOT],
        lastUserInput: '/branch-execute branch=goal/13.14 .agents/docs/开发步骤/13.14.md',
      });
      convMapJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'conv-workspaces.json'), 'utf8'));
      assert.equal(
        convMapJson.byConversation['hook-ls-conv']?.title,
        '自发光GI与体素自适应施工计划',
        'Follow-up PreInvocation must capture newly generated annotations.title',
      );

      await runHookWithLs({
        hookEventName: 'Stop',
        conversationId: 'hook-ls-conv',
        workspacePaths: [BEVY_ROOT],
        lastUserInput: '/branch-execute branch=goal/13.14 .agents/docs/开发步骤/13.14.md',
      });
      convMapJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'conv-workspaces.json'), 'utf8'));
      assert.equal(
        convMapJson.byConversation['sibling-conv-1313']?.title,
        '室内高光遮蔽施工计划执行',
        'Stop hook project sync must populate real titles for sibling project conversations',
      );
    } finally {
      mockLsServer.close();
    }

    console.log('[sessions] OK — /branch-execute prompt, 1:1 store, auto-discovery, title resolution, dismissal, and hook tracking verified');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function testGitTraceability() {
  const validSteps = new Set([1, 2, 12, 13]);
  const validSegs = new Set(['1.1', '1.2', '13.10', '13.11', '13.12', '12.4']);

  // 1. Unit tests for two-tier step/segment branches, task commits, merge subjects & default merge target
  assert.equal(buildDefaultStepBranch(1), 'step/1');
  assert.equal(buildDefaultSegmentBranch('13.12'), 'step/13.12');
  assert.equal(extractStepIdFromBranch('step/1', validSteps)?.stepId, 1);
  assert.equal(extractStepIdFromBranch('step/1.2', validSteps), null, 'Segment branch must not match major step');
  assert.equal(extractStepIdFromBranch('goal/13', validSteps)?.stepId, 13);
  assert.equal(extractStepIdFromBranch('main', validSteps), null);

  assert.equal(extractSegmentIdFromBranch('step/1.2', validSegs)?.segmentId, '1.2');
  assert.equal(extractSegmentIdFromBranch('goal/13.12', validSegs)?.segmentId, '13.12');
  assert.equal(extractSegmentIdFromBranch('step/13.11-cleanup', validSegs)?.segmentId, '13.11');
  assert.equal(extractSegmentIdFromBranch('step/1', validSegs), null, 'Major step branch must not match segment');
  assert.equal(extractSegmentIdFromBranch('main', validSegs), null);

  assert.equal(
    extractStepIdFromMergeSubject('feat(step-1): 步骤 1 基础底座 全段收官', validSteps)?.stepId,
    1,
  );
  assert.equal(
    extractStepIdFromMergeSubject("Merge branch 'step/2'", validSteps)?.stepId,
    2,
  );
  assert.equal(
    extractStepIdFromMergeSubject('feat(1.1): 不应匹配大步骤', validSteps),
    null,
  );
  assert.equal(
    extractStepIdFromMergeSubject('docs(step-1): 启动步骤 1 施工', validSteps),
    null,
    'Kickoff docs commit must not falsely match as a step merge commit',
  );

  // Two-tier default merge target selection
  const twoTierLocalBranches = [{ name: 'main' }, { name: 'step/1' }, { name: 'step/1.2' }];
  assert.equal(pickDefaultMergeTarget('step/1.2', twoTierLocalBranches), 'step/1');
  assert.equal(pickDefaultMergeTarget('step/1', twoTierLocalBranches), 'main');
  assert.equal(
    pickDefaultMergeTarget('goal/13.12', [{ name: 'main' }, { name: 'goal/13.12' }]),
    'main',
    'Legacy single-tier branch without step/13 falls back to main',
  );

  assert.deepEqual(extractTaskIdsFromCommitSubject('feat(13.12.1): 阴影命令环拆分', validSegs), ['13.12.1']);
  assert.deepEqual(extractTaskIdsFromCommitSubject('fix(13.12.10): 第十项', validSegs), ['13.12.10']);
  assert.deepEqual(
    extractTaskIdsFromCommitSubject('docs(13.10): 补齐 13.10.1～13.10.4 施工记录', validSegs),
    [],
    'Segment-level docs range must not falsely match individual N.M.K endpoints',
  );
  assert.deepEqual(
    extractTaskIdsFromCommitSubject('docs: 整理 13.10.1-13.10.4 摘要', validSegs),
    [],
    'ASCII hyphen task range must not falsely match individual N.M.K endpoints',
  );
  assert.deepEqual(
    extractTaskIdsFromCommitSubject('docs(13.10): 13.10.1-13.10.4 汇总', validSegs),
    [],
    'Segment-scoped ASCII hyphen range must not match leading endpoint',
  );
  assert.deepEqual(extractTaskIdsFromCommitSubject('chore: release v13.12.1', validSegs), []);

  assert.equal(
    extractSegmentIdFromMergeSubject('feat(13.10): 调试界面与 BRP 远程通道重构', validSegs)?.segmentId,
    '13.10',
  );
  assert.equal(
    extractSegmentIdFromMergeSubject('feat(渲染): 12.4 收官——Shadow v2 五层深度数组', validSegs)?.segmentId,
    '12.4',
  );
  assert.equal(
    extractSegmentIdFromMergeSubject('docs(开发步骤): 立案 13.12～13.15 四段计划', validSegs),
    null,
  );

  const parsedBody = parseMergeBodyCommits(
    '合入 2 个提交：\n  - a1b2c3d feat(13.10.1): 第一小步\n  - e4f5a6b fix(13.10.2): 第二小步\n',
    validSegs,
  );
  assert.equal(parsedBody.commitCount, 2);
  assert.equal(parsedBody.commits.length, 2);
  assert.deepEqual(parsedBody.commits[0].taskIds, ['13.10.1']);

  // 2. Non-Git directory must degrade gracefully with isGitRepo = false
  const nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-nongit-'));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-git-'));
  try {
    const tracker = new GitTracker();
    const fakeWs = {
      found: true,
      steps: [
        {
          id: 13,
          title: '测试步骤',
          segments: [
            { id: '13.11', title: '已合入段', status: 'completed', taskCount: 2 },
            { id: '13.12', title: '开发中段', status: 'in_progress', taskCount: 2 },
            { id: '13.13', title: '未开工段', status: 'planned', taskCount: 0 },
          ],
        },
      ],
    };

    const nonGitCtx = await tracker.resolveWorkspaceGitContext(nonGitDir, fakeWs);
    assert.equal(nonGitCtx.isGitRepo, false);
    assert.deepEqual(nonGitCtx.stepsById, {});
    assert.deepEqual(nonGitCtx.segmentsById, {});

    // 2b. Empty/messy Git repo (no commits yet) must degrade gracefully without throwing
    const emptyGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-emptygit-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: emptyGitDir, windowsHide: true });
      const emptyCtx = await tracker.resolveWorkspaceGitContext(emptyGitDir, fakeWs);
      assert.deepEqual(emptyCtx.stepsById, {});
      assert.deepEqual(emptyCtx.segmentsById, {});
    } finally {
      await fs.rm(emptyGitDir, { recursive: true, force: true }).catch(() => {});
    }

    // 2c. Full two-tier Git lifecycle: main -> step/1 -> step/1.1 & step/1.2 -> merge back to step/1 -> merge to main
    const twoTierDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-twotier-'));
    try {
      const git2 = (args) =>
        execFileAsync('git', args, { cwd: twoTierDir, windowsHide: true, encoding: 'utf8' });
      const twoTierWs = {
        found: true,
        steps: [
          {
            id: 1,
            title: '核心底座',
            status: 'in_progress',
            statusLabel: '施工中',
            segments: [
              { id: '1.1', title: '数据模型', status: 'completed', statusLabel: '收官', taskCount: 2 },
              { id: '1.2', title: '交互联动', status: 'in_progress', statusLabel: '施工中', taskCount: 1 },
            ],
          },
        ],
      };

      await git2(['init', '-b', 'main']);
      await git2(['config', 'user.name', 'Test User']);
      await git2(['config', 'user.email', 'test@example.com']);
      await fs.writeFile(path.join(twoTierDir, 'README.md'), 'root\n', 'utf8');
      await git2(['add', 'README.md']);
      await git2(['commit', '-m', 'chore: init']);

      // Fork major step branch step/1 from main with kickoff anchor
      await git2(['switch', '-c', 'step/1']);
      await fs.writeFile(path.join(twoTierDir, 'step1.md'), 'kickoff\n', 'utf8');
      await git2(['add', 'step1.md']);
      await git2(['commit', '-m', 'docs(step-1): 启动步骤 1 施工']);

      // Fork medium step branch step/1.1 from step/1, commit 1.1.1 & 1.1.2, then --no-ff merge back to step/1
      await git2(['switch', '-c', 'step/1.1']);
      await fs.writeFile(path.join(twoTierDir, 'm1.txt'), '1.1.1\n', 'utf8');
      await git2(['add', 'm1.txt']);
      await git2(['commit', '-m', 'feat(1.1.1): 建立基础模型', '-m', '- 改动落点：m1.txt\n- 验收：单测通过']);
      const { stdout: s111 } = await git2(['rev-parse', '--short', 'HEAD']);
      await fs.writeFile(path.join(twoTierDir, 'm2.txt'), '1.1.2\n', 'utf8');
      await git2(['add', 'm2.txt']);
      await git2(['commit', '-m', 'test(1.1.2): 补齐模型单测']);
      const { stdout: s112 } = await git2(['rev-parse', '--short', 'HEAD']);

      await git2(['switch', 'step/1']);
      await git2([
        'merge',
        '--no-ff',
        'step/1.1',
        '-m',
        'feat(1.1): 数据模型收官',
        '-m',
        `合入 2 个提交：\n  - ${s111.trim()} feat(1.1.1): 建立基础模型\n  - ${s112.trim()} test(1.1.2): 补齐模型单测`,
      ]);
      const { stdout: m11Sha } = await git2(['rev-parse', '--short', 'HEAD']);
      await git2(['branch', '-d', 'step/1.1']);

      // Fork medium step branch step/1.2 from updated step/1, commit 1.2.1 (unmerged)
      await git2(['switch', '-c', 'step/1.2']);
      await fs.writeFile(path.join(twoTierDir, 'ui.txt'), '1.2.1\n', 'utf8');
      await git2(['add', 'ui.txt']);
      await git2(['commit', '-m', 'feat(1.2.1): 完成交互联动', '-m', '- 改动落点：ui.txt']);
      const { stdout: s121 } = await git2(['rev-parse', '--short', 'HEAD']);

      // Mid-step check: step/1 open, 1.1 merged into step/1 (not main), 1.2 active off step/1
      const midCtx = await tracker.resolveWorkspaceGitContext(twoTierDir, twoTierWs, { forceRefresh: true });
      assert.equal(midCtx.isGitRepo, true);
      assert.equal(midCtx.stepsById?.[1]?.branchName, 'step/1');
      assert.equal(midCtx.stepsById?.[1]?.awaitingMerge, true);
      assert.equal(midCtx.stepsById?.[1]?.merged, false);
      assert.equal(midCtx.stepsById?.[1]?.mergedSegmentCount, 1);
      assert.deepEqual(midCtx.stepsById?.[1]?.activeSegmentBranches, ['step/1.2']);

      assert.equal(midCtx.segmentsById['1.1']?.merged, true);
      assert.equal(midCtx.segmentsById['1.1']?.mergedToMain, false, '1.1 merged to step/1, not main yet');
      assert.equal(midCtx.segmentsById['1.1']?.mergedInto, 'step/1');
      assert.equal(midCtx.segmentsById['1.1']?.mergeCommit?.commitCount, 2);

      assert.equal(midCtx.segmentsById['1.2']?.branchName, 'step/1.2');
      assert.equal(midCtx.segmentsById['1.2']?.mergeTarget, 'step/1');
      assert.equal(midCtx.segmentsById['1.2']?.aheadCount, 1, 'step/1.2 ahead count must compare against step/1, not main');
      assert.equal(midCtx.segmentsById['1.2']?.awaitingMerge, true);
      assert.equal(midCtx.segmentsById['1.2']?.merged, false);

      // Step detail mid-flight enrichment
      const midDetail = await tracker.enrichStepDetailWithGit(
        twoTierDir,
        {
          id: 1,
          title: '核心底座',
          status: 'in_progress',
          statusLabel: '施工中',
          segments: [
            {
              id: '1.1',
              status: 'completed',
              statusLabel: '收官',
              tasks: [
                { id: '1.1.1', plan: '模型', result: '', docPath: null, docLabel: '' },
                { id: '1.1.2', plan: '单测', result: '', docPath: null, docLabel: '' },
              ],
            },
            {
              id: '1.2',
              status: 'in_progress',
              statusLabel: '施工中',
              tasks: [{ id: '1.2.1', plan: '联动', result: '', docPath: null, docLabel: '' }],
            },
          ],
        },
        { forceRefresh: true },
      );
      assert.equal(midDetail.git?.branchName, 'step/1');
      assert.equal(midDetail.git?.mergedSegmentCount, 1);
      assert.equal(midDetail.segments[0].git.mergedInto, 'step/1');
      assert.equal(midDetail.segments[0].git.mergedToMain, false);
      assert.equal(midDetail.segments[0].tasks[0].commits.length, 1);
      assert.equal(midDetail.segments[1].git.mergeTarget, 'step/1');
      assert.equal(midDetail.segments[1].git.aheadCount, 1);

      // Finish 1.2 -> step/1, then finish step/1 -> main
      await git2(['switch', 'step/1']);
      await git2([
        'merge',
        '--no-ff',
        'step/1.2',
        '-m',
        'feat(1.2): 交互联动收官',
        '-m',
        `合入 1 个提交：\n  - ${s121.trim()} feat(1.2.1): 完成交互联动`,
      ]);
      const { stdout: m12Sha } = await git2(['rev-parse', '--short', 'HEAD']);
      await git2(['branch', '-d', 'step/1.2']);

      await git2(['switch', 'main']);
      const stepMergeBody = `合入步骤 1 共 2 个分段：\n  - ${m11Sha.trim()} feat(1.1): 数据模型收官\n  - ${m12Sha.trim()} feat(1.2): 交互联动收官`;
      await git2([
        'merge',
        '--no-ff',
        'step/1',
        '-m',
        'feat(step-1): 步骤 1 核心底座 全段收官',
        '-m',
        stepMergeBody,
      ]);
      const { stdout: stepMergeFullSha } = await git2(['rev-parse', 'HEAD']);
      await git2(['branch', '-d', 'step/1']);

      // Post-closeout check: step/1 merged into main, and nested 1.1 & 1.2 merges remain traceable on main!
      const finalCtx = await tracker.resolveWorkspaceGitContext(twoTierDir, twoTierWs, { forceRefresh: true });
      assert.equal(finalCtx.stepsById?.[1]?.branchName, null);
      assert.equal(finalCtx.stepsById?.[1]?.merged, true);
      assert.equal(finalCtx.stepsById?.[1]?.awaitingMerge, false);
      assert.equal(finalCtx.stepsById?.[1]?.mergeCommit?.commitCount, 2);
      assert.equal(finalCtx.segmentsById['1.1']?.merged, true);
      assert.equal(finalCtx.segmentsById['1.1']?.mergedToMain, true);
      assert.equal(finalCtx.segmentsById['1.1']?.mergedInto, 'main');
      assert.equal(finalCtx.segmentsById['1.2']?.merged, true);
      assert.equal(finalCtx.segmentsById['1.2']?.mergedToMain, true);
      assert.equal(finalCtx.segmentsById['1.2']?.mergedInto, 'main');

      // Major-step merge commit resolves cleanly via resolveCommitStepContext
      const stepMergeLink = await resolveCommitStepContext(
        twoTierDir,
        {
          hash: stepMergeFullSha.trim(),
          shortHash: stepMergeFullSha.trim().slice(0, 7),
          parents: ['aaaaaaa', 'bbbbbbb'],
          subject: 'feat(step-1): 步骤 1 核心底座 全段收官',
          body: stepMergeBody,
          refs: [],
        },
        twoTierWs,
      );
      assert.equal(stepMergeLink?.kind, 'step_merge');
      assert.equal(stepMergeLink?.stepId, 1);
      assert.equal(stepMergeLink?.segmentId, '');
      assert.equal(stepMergeLink?.mergeBodyCommits?.length, 2);
      assert.equal(stepMergeLink?.mergeBodyCommits?.[0]?.segmentId, '1.1');
      assert.equal(stepMergeLink?.mergeBodyCommits?.[1]?.segmentId, '1.2');

      // Detached HEAD graceful check
      await git2(['checkout', '--detach', 'HEAD']);
      const detachedCtx = await tracker.resolveWorkspaceGitContext(twoTierDir, twoTierWs, { forceRefresh: true });
      assert.equal(detachedCtx.isGitRepo, true);
      assert.equal(detachedCtx.stepsById?.[1]?.merged, true);
    } finally {
      await fs.rm(twoTierDir, { recursive: true, force: true }).catch(() => {});
    }

    // 3. Synthetic Git repo with 13.11 merge-chain + 13.12 active branch & N.M.K commits
    const git = (args) =>
      execFileAsync('git', args, { cwd: repoDir, windowsHide: true, encoding: 'utf8' });
    await git(['init', '-b', 'main']);
    await git(['config', 'user.name', 'Test User']);
    await git(['config', 'user.email', 'test@example.com']);
    await fs.writeFile(path.join(repoDir, 'README.md'), 'init\n', 'utf8');
    await git(['add', 'README.md']);
    await git(['commit', '-m', 'chore: initial commit']);

    // Segment 13.11 merged via --no-ff merge-chain commit
    await git(['switch', '-c', 'goal/13.11']);
    await fs.writeFile(path.join(repoDir, 'a.txt'), '13.11.1\n', 'utf8');
    await git(['add', 'a.txt']);
    await git([
      'commit',
      '-m',
      'feat(13.11.1): 完成 13.11 第一小步',
      '-m',
      '- 改动落点：a.txt\n- 验收：单测全绿',
    ]);
    const { stdout: sha111 } = await git(['rev-parse', '--short', 'HEAD']);
    await fs.writeFile(path.join(repoDir, 'b.txt'), '13.11.2\n', 'utf8');
    await git(['add', 'b.txt']);
    await git(['commit', '-m', 'test(13.11.2): 完成 13.11 第二小步']);
    const { stdout: sha112 } = await git(['rev-parse', '--short', 'HEAD']);

    await git(['switch', 'main']);
    await git([
      'merge',
      '--no-ff',
      'goal/13.11',
      '-m',
      'feat(13.11): 已合入段收官',
      '-m',
      `合入 2 个提交：\n  - ${sha111.trim()} feat(13.11.1): 完成 13.11 第一小步\n  - ${sha112.trim()} test(13.11.2): 完成 13.11 第二小步`,
    ]);
    await git(['branch', '-d', 'goal/13.11']);

    // Segment 13.12 active branch with 1 committed small step and 1 pending
    await git(['switch', '-c', 'goal/13.12']);
    await fs.writeFile(path.join(repoDir, 'c.txt'), '13.12.1\n', 'utf8');
    await git(['add', 'c.txt']);
    await git([
      'commit',
      '-m',
      'feat(13.12.1): 完成 13.12 第一小步',
      '-m',
      '- 改动落点：c.txt\n- 验收：实跑通过',
    ]);

    const gitCtx = await tracker.resolveWorkspaceGitContext(repoDir, fakeWs);
    assert.equal(gitCtx.isGitRepo, true);
    assert.equal(gitCtx.currentBranch, 'goal/13.12');
    assert.equal(gitCtx.baseBranch, 'main');
    assert.equal(gitCtx.segmentsById['13.11']?.mergeCommit?.commitCount, 2);
    assert.equal(gitCtx.segmentsById['13.11']?.branchName, null);
    assert.equal(gitCtx.segmentsById['13.11']?.awaitingMerge, false);
    assert.equal(gitCtx.segmentsById['13.11']?.matchedTaskCount, 2);
    assert.equal(gitCtx.segmentsById['13.12']?.branchName, 'goal/13.12');
    assert.equal(gitCtx.segmentsById['13.12']?.isCurrent, true);
    assert.equal(gitCtx.segmentsById['13.12']?.awaitingMerge, true);
    assert.equal(gitCtx.segmentsById['13.12']?.aheadCount, 1);
    assert.equal(gitCtx.segmentsById['13.12']?.matchedTaskCount, 1);
    assert.equal(gitCtx.segmentsById['13.13'], undefined, 'Unstarted segment without Git trace stays clean');

    const enriched = await tracker.enrichStepDetailWithGit(repoDir, {
      id: 13,
      status: 'in_progress',
      statusLabel: '施工中',
      segments: [
        {
          id: '13.11',
          status: 'completed',
          statusLabel: '收官',
          tasks: [
            { id: '13.11.1', plan: 'p1', result: '', docPath: null, docLabel: '' },
            { id: '13.11.2', plan: 'p2', result: '', docPath: null, docLabel: '' },
          ],
        },
        {
          id: '13.12',
          status: 'completed',
          statusLabel: '已收官',
          tasks: [
            { id: '13.12.1', plan: 'p1', result: '', docPath: null, docLabel: '' },
            { id: '13.12.2', plan: 'p2', result: '', docPath: null, docLabel: '' },
          ],
        },
      ],
    });
    assert.equal(enriched.segments[0].git.mergeCommit.commits.length, 2);
    assert.ok(
      enriched.segments[0].git.mergeCommit.commits[0].body.includes('改动落点：a.txt'),
      'merge-chain commit list must hydrate full commit body',
    );
    assert.equal(enriched.segments[0].git.awaitingMerge, false);
    assert.equal(enriched.segments[0].tasks[0].commits.length, 1);
    assert.ok(
      enriched.segments[0].tasks[0].commits[0].body.includes('单测全绿'),
      'N.M.K task commit must hydrate full commit body',
    );
    assert.equal(enriched.segments[0].tasks[1].commits.length, 1);
    assert.equal(enriched.segments[1].status, 'completed', 'Markdown status must remain authoritative');
    assert.equal(enriched.segments[1].git.awaitingMerge, true, 'Unmerged non-main branch must be flagged as read-only reference');
    assert.equal(enriched.segments[1].git.branchCommits.length, 1);
    assert.ok(
      enriched.segments[1].git.branchCommits[0].body.includes('实跑通过'),
      'Branch commit list must hydrate full commit body',
    );
    assert.equal(enriched.segments[1].tasks[0].commits.length, 1);
    assert.equal(enriched.segments[1].tasks[0].commits[0].onBranch, 'goal/13.12');
    assert.equal(enriched.segments[1].tasks[1].commits.length, 0);

    // 4. Real bevy workspace traceability check (13.10 merge-chain + 4 tasks + commit body)
    if (HAS_BEVY_ROOT) {
      const bevyStep13 = await loadStepDetail(BEVY_ROOT, 13);
      const bevyStep13Git = await tracker.enrichStepDetailWithGit(BEVY_ROOT, bevyStep13);
      const seg1310 = bevyStep13Git.segments.find((s) => s.id === '13.10');
      assert.ok(seg1310?.git?.mergeCommit?.shortSha, 'bevy 13.10 should trace its merge-chain commit');
      assert.equal(seg1310.git.matchedTaskCount, 4, 'bevy 13.10 should trace all 4 N.M.K commits');
      assert.ok(
        seg1310.tasks[0]?.commits?.[0]?.body?.includes('B1'),
        'bevy 13.10.1 commit should hydrate its real multi-line body',
      );
    }

    console.log('[git] OK — branch, merge-chain, 1:1 N.M.K commits, and non-Git graceful degradation verified');
  } finally {
    await fs.rm(nonGitDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function testMcpServerRoundtrip() {
  const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-mcp-test-'));
  const client = new Client({ name: 'agy-steps-smoke', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PLUGIN_ROOT, 'server', 'index.mjs'), `--data_dir=${tmpDataDir}`],
  });

  await client.connect(transport);
  try {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    assert.ok(names.includes('open_steps_view'), 'open_steps_view tool must exist');
    const openStepsTool = tools.tools.find((t) => t.name === 'open_steps_view');
    const entrypoints = openStepsTool?._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(
      entrypoints.some((e) => e.type === 'aux_pane' && e.title === '开发步骤'),
      'open_steps_view must declare aux_pane entrypoint',
    );
    assert.ok(
      entrypoints.some((e) => e.type === 'global' && e.title === '开发步骤'),
      'open_steps_view must declare global sidebar entrypoint',
    );
    assert.ok(names.includes('steps_load_workspace'), 'steps_load_workspace tool must exist');
    assert.ok(names.includes('steps_read_doc'), 'steps_read_doc tool must exist');
    assert.ok(names.includes('steps_get_sessions'), 'steps_get_sessions tool must exist');
    assert.ok(names.includes('steps_bind_segment_session'), 'steps_bind_segment_session tool must exist');
    assert.ok(names.includes('steps_unbind_segment_session'), 'steps_unbind_segment_session tool must exist');
    assert.ok(names.includes('steps_launch_segment_session'), 'steps_launch_segment_session tool must exist');
    assert.ok(names.includes('steps_pin_session'), 'steps_pin_session tool must exist');
    for (const gitTool of [
      'steps_git_load',
      'steps_git_poll',
      'steps_git_working_status',
      'steps_git_working_diff',
      'steps_git_history',
      'steps_git_commit_detail',
      'steps_git_commit_file_diff',
      'steps_git_stage',
      'steps_git_unstage',
      'steps_git_discard',
      'steps_git_commit',
      'steps_git_checkout',
      'steps_git_stash',
      'steps_git_push',
      'steps_git_merge_chain_preview',
      'steps_git_merge_chain',
      'steps_git_auto_commit_start',
      'steps_git_auto_commit_status',
      'steps_git_auto_commit_cancel',
    ]) {
      assert.ok(names.includes(gitTool), `${gitTool} tool must exist`);
    }

    // Synthetic Steps + Git repo roundtrip covering embedded Git workbench & bidirectional Step<->Commit links
    const synGitRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-git-wb-'));
    try {
      const runSynGit = (args) =>
        execFileAsync('git', args, { cwd: synGitRoot, windowsHide: true });
      await runSynGit(['init', '-b', 'main']);
      await runSynGit(['config', 'user.email', 'test@example.com']);
      await runSynGit(['config', 'user.name', 'Test User']);

      const step1Dir = path.join(synGitRoot, '.agents', 'docs', '开发步骤', '1-基础架构');
      const seg11Dir = path.join(step1Dir, '1.1-核心模块');
      const seg12Dir = path.join(step1Dir, '1.2-增量能力');
      await fs.mkdir(seg11Dir, { recursive: true });
      await fs.mkdir(seg12Dir, { recursive: true });
      await fs.writeFile(
        path.join(synGitRoot, '.agents', 'docs', '开发步骤', '学习目标实现步骤.md'),
        '---\nschema: agy-steps/v1\nkind: roadmap\nproject: syn-git\ntitle: 测试Git联调\ncurrent_step: 1\nnext_segment: "1.2"\n---\n# 路线图\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(step1Dir, 'README.md'),
        '---\nschema: agy-steps/v1\nkind: step\nid: 1\ntitle: 基础架构\nstatus: in_progress\nstatus_label: 施工中\nsummary: 测试\n---\n# 步骤 1\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(seg11Dir, 'README.md'),
        '---\nschema: agy-steps/v1\nkind: segment\nid: "1.1"\nstep: 1\ntitle: 核心模块\nstatus: completed\nstatus_label: 收官\nsummary: 已完成\n---\n# 1.1 核心模块\n\n## 任务与记录\n\n| 编号 | 打算做什么 | 结果 |\n|---|---|---|\n| 1.1.1 | 搭建配置解析器 | 已落地 |\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(seg12Dir, 'README.md'),
        '---\nschema: agy-steps/v1\nkind: segment\nid: "1.2"\nstep: 1\ntitle: 增量能力\nstatus: in_progress\nstatus_label: 施工中\nsummary: 进行中\n---\n# 1.2 增量能力\n\n## 任务与记录\n\n| 编号 | 打算做什么 | 结果 |\n|---|---|---|\n| 1.2.1 | 实现缓存层 | 进行中 |\n',
        'utf8',
      );
      await fs.writeFile(path.join(synGitRoot, 'app.txt'), 'line 1\nline 2\n', 'utf8');
      await runSynGit(['add', '-A']);
      await runSynGit(['commit', '-m', 'chore: init repo']);

      // Segment 1.1 branch + task commit + merge-chain style merge into main
      await runSynGit(['checkout', '-b', 'goal/1.1']);
      await fs.writeFile(path.join(synGitRoot, 'app.txt'), 'line 1\nline 2 parser\n', 'utf8');
      await runSynGit(['add', 'app.txt']);
      await runSynGit(['commit', '-m', 'feat(1.1.1): 搭建配置解析器']);
      const { stdout: taskShaOut } = await runSynGit(['rev-parse', '--short', 'HEAD']);
      const task111Sha = taskShaOut.trim();
      await runSynGit(['checkout', 'main']);
      await runSynGit([
        'merge',
        '--no-ff',
        'goal/1.1',
        '-m',
        'feat(1.1): 核心模块收官',
        '-m',
        `合入 1 个提交：\n  - ${task111Sha} feat(1.1.1): 搭建配置解析器`,
      ]);
      const { stdout: mergeShaOut } = await runSynGit(['rev-parse', 'HEAD']);
      const merge11Sha = mergeShaOut.trim();
      await runSynGit(['branch', '-d', 'goal/1.1']);

      // Segment 1.2 active branch + working tree change
      await runSynGit(['checkout', '-b', 'goal/1.2']);
      await fs.writeFile(path.join(synGitRoot, 'cache.txt'), 'cache v1\n', 'utf8');

      // 1. open_steps_view with tab=git and commit
      const openGitRes = await client.callTool({
        name: 'open_steps_view',
        arguments: { rootPath: synGitRoot, tab: 'git', commit: task111Sha },
      });
      assert.notEqual(openGitRes.isError, true, 'open_steps_view(tab=git) should succeed');
      assert.equal(openGitRes.structuredContent?.initialTab, 'git');
      assert.equal(openGitRes.structuredContent?.initialCommit, task111Sha);
      assert.equal(openGitRes.structuredContent?.gitContext?.workingDirtyCount, 1);

      // 2. steps_git_load
      const loadRes = await client.callTool({
        name: 'steps_git_load',
        arguments: { rootPath: synGitRoot },
      });
      assert.notEqual(loadRes.isError, true, 'steps_git_load should succeed');
      assert.equal(loadRes.structuredContent?.isGitRepo, true);
      assert.equal(loadRes.structuredContent?.overview?.branch, 'goal/1.2');
      assert.equal(loadRes.structuredContent?.status?.counts?.untracked, 1);
      assert.ok(loadRes.structuredContent?.history?.commits?.length >= 3);

      // 3. steps_git_commit_detail for task commit -> resolves stepLink with task plan!
      const taskDetailRes = await client.callTool({
        name: 'steps_git_commit_detail',
        arguments: { rootPath: synGitRoot, hash: task111Sha },
      });
      assert.notEqual(taskDetailRes.isError, true);
      assert.equal(taskDetailRes.structuredContent?.stepLink?.kind, 'task');
      assert.equal(taskDetailRes.structuredContent?.stepLink?.stepId, 1);
      assert.equal(taskDetailRes.structuredContent?.stepLink?.segmentId, '1.1');
      assert.equal(taskDetailRes.structuredContent?.stepLink?.tasks?.[0]?.id, '1.1.1');
      assert.equal(taskDetailRes.structuredContent?.stepLink?.tasks?.[0]?.plan, '搭建配置解析器');

      // 4. steps_git_commit_detail for merge commit -> resolves kind=merge + mergeBodyCommits
      const mergeDetailRes = await client.callTool({
        name: 'steps_git_commit_detail',
        arguments: { rootPath: synGitRoot, hash: merge11Sha },
      });
      assert.notEqual(mergeDetailRes.isError, true);
      assert.equal(mergeDetailRes.structuredContent?.stepLink?.kind, 'merge');
      assert.equal(mergeDetailRes.structuredContent?.stepLink?.segmentId, '1.1');
      assert.equal(mergeDetailRes.structuredContent?.stepLink?.mergeBodyCommits?.length, 1);
      assert.equal(mergeDetailRes.structuredContent?.stepLink?.mergeBodyCommits?.[0]?.taskIds?.[0], '1.1.1');

      // 5. Commit file diff + working diff + stage + commit
      const commitDiffRes = await client.callTool({
        name: 'steps_git_commit_file_diff',
        arguments: { rootPath: synGitRoot, hash: task111Sha, filePath: 'app.txt' },
      });
      assert.notEqual(commitDiffRes.isError, true);
      assert.equal(commitDiffRes.structuredContent?.additions, 1);

      const workDiffRes = await client.callTool({
        name: 'steps_git_working_diff',
        arguments: { rootPath: synGitRoot, filePath: 'cache.txt', untracked: true },
      });
      assert.notEqual(workDiffRes.isError, true);
      assert.equal(workDiffRes.structuredContent?.additions, 1);

      const stageRes = await client.callTool({
        name: 'steps_git_stage',
        arguments: { rootPath: synGitRoot, paths: ['cache.txt'] },
      });
      assert.notEqual(stageRes.isError, true);
      assert.equal(stageRes.structuredContent?.status?.counts?.staged, 1);

      const commitRes = await client.callTool({
        name: 'steps_git_commit',
        arguments: { rootPath: synGitRoot, message: 'feat(1.2.1): 实现缓存层' },
      });
      assert.notEqual(commitRes.isError, true);
      assert.equal(commitRes.structuredContent?.status?.counts?.total, 0);

      // 6. Merge Chain preview & execute (goal/1.2 -> main)
      const mcPrev = await client.callTool({
        name: 'steps_git_merge_chain_preview',
        arguments: { rootPath: synGitRoot, source: 'goal/1.2', target: 'main' },
      });
      assert.notEqual(mcPrev.isError, true);
      assert.equal(mcPrev.structuredContent?.canExecute, true);
      assert.equal(mcPrev.structuredContent?.incomingCommits?.length, 1);

      const mcExec = await client.callTool({
        name: 'steps_git_merge_chain',
        arguments: {
          rootPath: synGitRoot,
          source: 'goal/1.2',
          target: 'main',
          message: 'feat(1.2): 增量能力收官',
          deleteSource: true,
          push: false,
        },
      });
      assert.notEqual(mcExec.isError, true);
      assert.equal(mcExec.structuredContent?.ok, true);
      assert.equal(mcExec.structuredContent?.sourceDeleted, true);
      assert.equal(mcExec.structuredContent?.overview?.branch, 'main');

      // 7. steps_save_prefs with Git preferences
      const prefsRes = await client.callTool({
        name: 'steps_save_prefs',
        arguments: { gitDiffMode: 'split', gitIgnoreWhitespace: true, gitAutoPush: true },
      });
      assert.notEqual(prefsRes.isError, true);
      assert.equal(prefsRes.structuredContent?.uiPrefs?.gitDiffMode, 'split');
      assert.equal(prefsRes.structuredContent?.uiPrefs?.gitIgnoreWhitespace, true);
      assert.equal(prefsRes.structuredContent?.uiPrefs?.gitAutoPush, true);

      // Direct unit sanity check for resolveCommitStepContext
      const synWs = await loadStepsWorkspace(synGitRoot);
      const directCtx = await resolveCommitStepContext(
        synGitRoot,
        {
          hash: 'deadbeef',
          shortHash: 'deadbee',
          parents: ['1111111'],
          subject: 'feat(1.1.1): 搭建配置解析器',
          body: '',
          refs: [],
        },
        synWs,
        loadStepDetail,
      );
      assert.equal(directCtx?.segmentId, '1.1');
      assert.equal(directCtx?.tasks?.[0]?.plan, '搭建配置解析器');

      console.log('[mcp-git] OK — embedded Git workbench, diff, stage/commit, merge-chain, and bidirectional Step<->Commit links verified');
    } finally {
      await fs.rm(synGitRoot, { recursive: true, force: true }).catch(() => {});
    }

    const resources = await client.listResources();
    assert.ok(
      resources.resources.some((r) => r.uri === 'ui://agy-steps/app.html'),
      'UI resource ui://agy-steps/app.html must be registered',
    );

    if (HAS_BEVY_ROOT) {
    const res = await client.callTool({
      name: 'open_steps_view',
      arguments: { rootPath: BEVY_ROOT },
    });
    assert.notEqual(res.isError, true, 'open_steps_view should succeed');
    assert.equal(res.structuredContent?.workspace?.found, true);
    assert.equal(res.structuredContent?.workspace?.steps?.length, 15);
    assert.ok(res.structuredContent?.sessionContext, 'open_steps_view must return sessionContext');
    assert.equal(res.structuredContent?.gitContext?.isGitRepo, true, 'open_steps_view must return gitContext');

    const detailRes = await client.callTool({
      name: 'steps_get_step_detail',
      arguments: { rootPath: BEVY_ROOT, stepId: 13 },
    });
    assert.notEqual(detailRes.isError, true);
    assert.equal(detailRes.structuredContent?.step?.segments?.length, 16);
    const mcpSeg1310 = detailRes.structuredContent?.step?.segments?.find((s) => s.id === '13.10');
    assert.ok(mcpSeg1310?.git?.mergeCommit?.shortSha, 'MCP step detail must include merge-chain trace');
    assert.equal(mcpSeg1310?.tasks?.[0]?.commits?.length, 1, 'MCP step detail must include N.M.K commits');

    const probe = await client.callTool({
      name: 'steps_resolve_active',
      arguments: { watchRootPath: BEVY_ROOT },
    });
    assert.notEqual(probe.isError, true);
    assert.ok(probe.structuredContent?.monitorState?.stepsSignature);
    assert.ok(probe.structuredContent?.sessionContext?.sessionsSignature);
    assert.ok(probe.structuredContent?.gitContext?.gitSignature);

    // Global view (no conversationId) should follow conv-workspaces.json latest as non-fallback
    await fs.writeFile(
      path.join(tmpDataDir, 'conv-workspaces.json'),
      JSON.stringify({
        latest: {
          conversationId: 'global-latest-conv',
          workspacePath: BEVY_ROOT,
          updatedAt: 1735000000000,
        },
        byConversation: {},
        byProjectId: {},
      }),
      'utf8',
    );
    const globalProbe = await client.callTool({
      name: 'steps_resolve_active',
      arguments: { watchRootPath: BEVY_ROOT },
    });
    assert.notEqual(globalProbe.isError, true);
    assert.equal(globalProbe.structuredContent?.resolution?.source, 'hook_latest_global');
    assert.equal(globalProbe.structuredContent?.resolution?.isFallback, false);
    assert.equal(globalProbe.structuredContent?.resolution?.updatedAt, 1735000000000);

    // Bind & unbind segment session roundtrip
    const bindRes = await client.callTool({
      name: 'steps_bind_segment_session',
      arguments: {
        rootPath: BEVY_ROOT,
        segmentId: '13.12',
        stepId: 13,
        segmentTitle: '测试绑定',
        conversationId: 'test-conv-1312',
        source: 'manual',
      },
    });
    assert.notEqual(bindRes.isError, true, 'steps_bind_segment_session should succeed');
    assert.equal(
      bindRes.structuredContent?.sessionContext?.sessionsBySegment?.['13.12']?.conversationId,
      'test-conv-1312',
    );

    const getRes = await client.callTool({
      name: 'steps_get_sessions',
      arguments: { rootPath: BEVY_ROOT, includeProjectConversations: true },
    });
    assert.notEqual(getRes.isError, true);
    assert.equal(
      getRes.structuredContent?.sessionContext?.sessionsBySegment?.['13.12']?.conversationId,
      'test-conv-1312',
    );

    const pinRes = await client.callTool({
      name: 'steps_pin_session',
      arguments: {
        rootPath: BEVY_ROOT,
        conversationId: 'test-conv-1312',
        pinned: true,
      },
    });
    assert.notEqual(pinRes.isError, true, 'steps_pin_session should succeed gracefully');

    const unbindRes = await client.callTool({
      name: 'steps_unbind_segment_session',
      arguments: {
        rootPath: BEVY_ROOT,
        segmentId: '13.12',
        conversationId: 'test-conv-1312',
      },
    });
    assert.notEqual(unbindRes.isError, true, 'steps_unbind_segment_session should succeed');
    assert.equal(unbindRes.structuredContent?.sessionContext?.sessionsBySegment?.['13.12'], undefined);
    } else {
      console.log(`[mcp] SKIP bevy workspace roundtrip — ${BEVY_ROOT} not present on this machine`);
    }

    // Verify monitoredWorkspaces lifecycle, batch add, pin, remove, status summaries, and sidebar prefs
    const tmpMonRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-mon-'));
    try {
      const wsWithSteps = path.join(tmpMonRoot, 'demo-roadmap-proj');
      const wsPlain = path.join(tmpMonRoot, 'demo-plain-proj');
      const wsMissing = path.join(tmpMonRoot, 'nonexistent-proj');
      await fs.mkdir(path.join(wsWithSteps, '.agents', 'docs', '开发步骤', '01-起步'), { recursive: true });
      await fs.mkdir(wsPlain, { recursive: true });
      await fs.writeFile(
        path.join(wsWithSteps, '.agents', 'docs', '开发步骤', '开发目标实现步骤.md'),
        `---\nproject: DemoRoadmap\n---\n# DemoRoadmap 开发步骤\n\n## 总进度\n\n| 步骤 | 名称 | 状态 |\n| --- | --- | --- |\n| 01 | 起步 | 🚧 进行中 |\n`,
        'utf8',
      );
      await fs.writeFile(
        path.join(wsWithSteps, '.agents', 'docs', '开发步骤', '01-起步', 'README.md'),
        `# 01 起步\n\n> 状态：🚧 进行中\n\n| 分段 | 名称 | 状态 |\n| --- | --- | --- |\n| 1.1 | 初始化骨架 | 🚧 施工中 |\n`,
        'utf8',
      );

      const addBatchRes = await client.callTool({
        name: 'steps_list_workspaces',
        arguments: { addPaths: [wsWithSteps, wsPlain] },
      });
      assert.notEqual(addBatchRes.isError, true, 'addPaths should succeed');
      const monList1 = addBatchRes.structuredContent?.monitoredWorkspaces || [];
      assert.ok(
        monList1.some((m) => m.path.toLowerCase() === wsWithSteps.toLowerCase()),
        'wsWithSteps should be in monitoredWorkspaces',
      );
      assert.ok(
        monList1.some((m) => m.path.toLowerCase() === wsPlain.toLowerCase()),
        'wsPlain should be in monitoredWorkspaces',
      );

      const pinMonRes = await client.callTool({
        name: 'steps_list_workspaces',
        arguments: { togglePinPath: wsWithSteps },
      });
      assert.notEqual(pinMonRes.isError, true);
      const pinnedItem = (pinMonRes.structuredContent?.monitoredWorkspaces || []).find(
        (m) => m.path.toLowerCase() === wsWithSteps.toLowerCase(),
      );
      assert.equal(pinnedItem?.isPinned, true, 'wsWithSteps should be marked pinned');

      const statusRes = await client.callTool({
        name: 'steps_workspaces_status',
        arguments: { rootPaths: [wsWithSteps, wsPlain, wsMissing], forceRefresh: true },
      });
      assert.notEqual(statusRes.isError, true, 'steps_workspaces_status should succeed');
      const sums = statusRes.structuredContent?.summaries || [];
      assert.equal(sums.length, 3, 'should return 3 workspace summaries');
      const sSteps = sums.find((s) => s.path.toLowerCase() === wsWithSteps.toLowerCase());
      const sPlain = sums.find((s) => s.path.toLowerCase() === wsPlain.toLowerCase());
      const sMiss = sums.find((s) => s.path.toLowerCase() === wsMissing.toLowerCase());
      assert.equal(sSteps?.hasSteps, true, 'wsWithSteps should have hasSteps=true');
      assert.equal(sSteps?.health, 'in_progress', 'wsWithSteps should be in_progress');
      assert.equal(sSteps?.totalSteps, 1, 'wsWithSteps should report 1 total step');
      assert.equal(sPlain?.hasSteps, false, 'wsPlain should have hasSteps=false');
      assert.equal(sPlain?.health, 'nosteps', 'wsPlain should have health=nosteps');
      assert.equal(sMiss?.exists, false, 'wsMissing should have exists=false');
      assert.equal(sMiss?.health, 'missing', 'wsMissing should have health=missing');

      const remMonRes = await client.callTool({
        name: 'steps_list_workspaces',
        arguments: { removePath: wsPlain },
      });
      assert.notEqual(remMonRes.isError, true);
      assert.ok(
        !(remMonRes.structuredContent?.monitoredWorkspaces || []).some(
          (m) => m.path.toLowerCase() === wsPlain.toLowerCase(),
        ),
        'wsPlain should be removed from monitoredWorkspaces',
      );

      const openNotesTabRes = await client.callTool({
        name: 'open_steps_view',
        arguments: { rootPath: wsWithSteps, tab: 'notes' },
      });
      assert.notEqual(openNotesTabRes.isError, true, 'open_steps_view(tab=notes) should succeed');
      assert.equal(
        openNotesTabRes.structuredContent?.initialTab,
        'docs',
        'tab=notes alias should map cleanly to initialTab=docs',
      );

      const prefsRes = await client.callTool({
        name: 'steps_save_prefs',
        arguments: { sidebarOpen: false, sidebarWidth: 300, projectSort: 'status' },
      });
      assert.notEqual(prefsRes.isError, true);
      assert.equal(prefsRes.structuredContent?.uiPrefs?.sidebarOpen, false);
      assert.equal(prefsRes.structuredContent?.uiPrefs?.sidebarWidth, 300);
      assert.equal(prefsRes.structuredContent?.uiPrefs?.projectSort, 'status');
    } finally {
      await fs.rm(tmpMonRoot, { recursive: true, force: true }).catch(() => {});
    }

    const listedTools = await client.listTools();
    const toolNames = new Set((listedTools.tools || []).map((t) => t.name));
    assert.ok(toolNames.has('steps_launch_step_session'), 'steps_launch_step_session tool should be registered');
    assert.ok(toolNames.has('steps_copy_clipboard'), 'steps_copy_clipboard tool should be registered');

    console.log('[mcp] OK — tools, UI resource, open_steps_view, steps_resolve_active, monitored workspaces, and segment sessions verified');
  } finally {
    await client.close();
    await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function testStepSessionAndClipboardHelpers() {
  assert.equal(buildStepSessionTitle(16, '场景管理'), '整步 16 · 场景管理');
  assert.deepEqual(buildStepSessionTags(16), ['agy-steps', 'step:16']);

  const calls = [];
  const winRes = await writeSystemClipboard('/step-work 16\n场景管理', {
    platform: 'win32',
    runner: async (cmd, args, text) => {
      calls.push({ cmd, args, text });
      return { ok: true };
    },
  });
  assert.equal(winRes.ok, true, 'win32 clipboard helper should succeed');
  assert.equal(winRes.method, 'powershell');
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.equal(calls[0].text, '/step-work 16\n场景管理');

  const macRes = await writeSystemClipboard('hello', {
    platform: 'darwin',
    runner: async (cmd) => ({ ok: cmd === 'pbcopy' }),
  });
  assert.equal(macRes.ok, true);
  assert.equal(macRes.method, 'pbcopy');

  const linuxRes = await writeSystemClipboard('hello', {
    platform: 'linux',
    runner: async (cmd) => (cmd === 'xclip' ? { ok: true } : { ok: false, error: 'not found' }),
  });
  assert.equal(linuxRes.ok, true);
  assert.equal(linuxRes.method, 'xclip');

  const emptyRes = await writeSystemClipboard('');
  assert.equal(emptyRes.ok, false, 'empty clipboard text should fail cleanly');

  console.log('[helpers] OK — step session title/tags and cross-platform clipboard helper verified');
}

await testEngineDirect();
await testSessionStoreAndAutoDiscovery();
await testGitTraceability();
await testStepSessionAndClipboardHelpers();
await testMcpServerRoundtrip();
console.log('ALL SMOKE TESTS PASSED');
