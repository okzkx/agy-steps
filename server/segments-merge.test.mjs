import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadStepDetail, loadStepsWorkspace } from './steps-engine.mjs';

const BEVY_ROOT = process.env.AGY_STEPS_TEST_WORKSPACE || 'F:\\okzkx\\bevy';

async function testMixedFolderAndFrontmatterSegments() {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-steps-merge-'));
  try {
    const stepsRoot = path.join(tmpRoot, '.agents', 'docs', '开发步骤');
    const stepDir = path.join(stepsRoot, '2-混合测试步骤');
    const seg1Dir = path.join(stepDir, '2.1-第一段');
    await fs.mkdir(seg1Dir, { recursive: true });

    await fs.writeFile(
      path.join(stepsRoot, '学习目标实现步骤.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: roadmap',
        'project: test',
        'title: 测试路线图',
        'current_step: 2',
        'next_segment: "2.2"',
        '---',
        '# 测试路线图',
      ].join('\n'),
      'utf8',
    );

    await fs.writeFile(path.join(stepDir, '施工计划：主计划.md'), '# 施工计划\n', 'utf8');

    await fs.writeFile(
      path.join(stepDir, 'README.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: step',
        'id: 2',
        'title: 混合测试步骤',
        'status: in_progress',
        'status_label: 施工中',
        'segments:',
        '  - id: "2.1"',
        '    title: 第一段旧标题',
        '    status: planned',
        '    status_label: 待开工',
        '    plan_doc: 施工计划：主计划.md',
        '  - id: "2.10"',
        '    title: 第十段',
        '    status: planned',
        '    status_label: 待开工',
        '    plan_doc: 施工计划：主计划.md',
        '  - id: "2.2"',
        '    title: 第二段',
        '    status: planned',
        '    status_label: 待开工',
        '    plan_doc: 施工计划：主计划.md',
        '---',
        '# 步骤 2：混合测试步骤',
      ].join('\n'),
      'utf8',
    );

    await fs.writeFile(
      path.join(seg1Dir, 'README.md'),
      [
        '---',
        'schema: agy-steps/v1',
        'kind: segment',
        'id: "2.1"',
        'step: 2',
        'title: 第一段实装',
        'status: completed',
        'status_label: 收官',
        'summary: 第一段已完成',
        '---',
        '# 2.1 第一段实装',
      ].join('\n'),
      'utf8',
    );

    const detail = await loadStepDetail(tmpRoot, 2);
    assert.deepEqual(
      detail.segments.map((s) => s.id),
      ['2.1', '2.2', '2.10'],
      '合并后应同时保留实体段目录与未建目录的计划段，并按自然数字序排列',
    );
    const seg1 = detail.segments[0];
    assert.equal(seg1.title, '第一段实装', '实体段目录应覆盖 frontmatter 同名段元数据');
    assert.equal(seg1.status, 'completed');
    assert.ok(seg1.planDoc && seg1.planDoc.endsWith('施工计划：主计划.md'), '实体段缺专属计划时应继承 frontmatter 的 plan_doc');
    assert.equal(detail.segments[1].status, 'planned');
    assert.equal(detail.segments[2].id, '2.10');

    const overview = await loadStepsWorkspace(tmpRoot);
    assert.equal(overview.stats.nextFocus?.segmentId, '2.2', 'next_segment 应能命中未建目录的 2.2');
    console.log('[ok] testMixedFolderAndFrontmatterSegments passed');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

async function testBevyStep14AllSegmentsVisible() {
  const detail = await loadStepDetail(BEVY_ROOT, 14);
  const ids = detail.segments.map((s) => s.id);
  assert.deepEqual(ids, ['14.1', '14.2', '14.3', '14.4', '14.5'], `Expected 14.1..14.5, got ${ids.join(', ')}`);
  assert.equal(detail.segments[0].status, 'completed', '14.1 应从实体目录识别为 completed');
  assert.ok(detail.segments[0].folder, '14.1 应保留实体目录路径');
  for (const id of ['14.2', '14.3', '14.4', '14.5']) {
    const seg = detail.segments.find((s) => s.id === id);
    assert.equal(seg?.status, 'planned', `${id} 应保留为待开工`);
    assert.ok(seg?.planDoc, `${id} 应保留施工计划关联`);
  }
  const overview = await loadStepsWorkspace(BEVY_ROOT);
  assert.equal(overview.stats.nextFocus?.segmentId, '14.2', '下一步焦点应指向 14.2');
  console.log('[ok] testBevyStep14AllSegmentsVisible passed');
}

await testMixedFolderAndFrontmatterSegments();
await testBevyStep14AllSegmentsVisible();
