import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { loadStepDetail, loadStepsWorkspace, readLocalAsset, readWorkspaceDoc } from './steps-engine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const BEVY_ROOT = process.env.AGY_STEPS_TEST_WORKSPACE || 'F:\\okzkx\\bevy';

async function testEngineDirect() {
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

  // Check docs hub
  assert.ok(data.docsHub.items.length >= 80, `DocsHub should have >= 80 docs, got ${data.docsHub.items.length}`);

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
}

async function testMcpServerRoundtrip() {
  const client = new Client({ name: 'agy-steps-smoke', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PLUGIN_ROOT, 'server', 'index.mjs')],
  });

  await client.connect(transport);
  try {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    assert.ok(names.includes('open_steps_view'), 'open_steps_view tool must exist');
    assert.ok(names.includes('steps_load_workspace'), 'steps_load_workspace tool must exist');
    assert.ok(names.includes('steps_read_doc'), 'steps_read_doc tool must exist');

    const resources = await client.listResources();
    assert.ok(
      resources.resources.some((r) => r.uri === 'ui://agy-steps/app.html'),
      'UI resource ui://agy-steps/app.html must be registered',
    );

    const res = await client.callTool({
      name: 'open_steps_view',
      arguments: { rootPath: BEVY_ROOT },
    });
    assert.notEqual(res.isError, true, 'open_steps_view should succeed');
    assert.equal(res.structuredContent?.workspace?.found, true);
    assert.equal(res.structuredContent?.workspace?.steps?.length, 15);

    const detailRes = await client.callTool({
      name: 'steps_get_step_detail',
      arguments: { rootPath: BEVY_ROOT, stepId: 13 },
    });
    assert.notEqual(detailRes.isError, true);
    assert.equal(detailRes.structuredContent?.step?.segments?.length, 16);

    const probe = await client.callTool({
      name: 'steps_resolve_active',
      arguments: { watchRootPath: BEVY_ROOT },
    });
    assert.notEqual(probe.isError, true);
    assert.ok(probe.structuredContent?.monitorState?.stepsSignature);

    console.log('[mcp] OK — tools, UI resource, open_steps_view, and steps_resolve_active verified');
  } finally {
    await client.close();
  }
}

await testEngineDirect();
await testMcpServerRoundtrip();
console.log('ALL SMOKE TESTS PASSED');
