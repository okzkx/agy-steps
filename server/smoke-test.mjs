import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { loadStepDetail, loadStepsWorkspace, readLocalAsset, readWorkspaceDoc } from './steps-engine.mjs';
import {
  SegmentSessionStore,
  buildConstructionPrompt,
  buildSegmentSessionTags,
  buildSegmentSessionTitle,
  extractSegmentIdFromTags,
  extractSegmentIdFromText,
  resolveWorkspaceSessions,
} from './session-store.mjs';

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
    });
    assert.ok(prompt.startsWith('/plan-execute 13.12\n'));
    assert.ok(prompt.includes('施工计划：.agents/docs/开发步骤/13-全项目分模块重构/13.12-清理/施工计划：清理.md'));
    assert.ok(prompt.includes('段 README：.agents/docs/开发步骤/13-全项目分模块重构/13.12-清理/README.md'));
    assert.equal(buildSegmentSessionTitle('13.12', '清理'), '施工 13.12 · 清理');
    assert.deepEqual(buildSegmentSessionTags('13.12'), ['agy-steps', 'seg:13.12']);

    const validIds = new Set(['13.11', '13.12', '13.13']);
    assert.equal(extractSegmentIdFromText('/plan-execute 13.12', validIds)?.segmentId, '13.12');
    assert.equal(extractSegmentIdFromText('Plan Execute 13.12', validIds)?.segmentId, '13.12');
    assert.equal(extractSegmentIdFromText('施工 13.13 · 验收', validIds)?.segmentId, '13.13');
    assert.equal(extractSegmentIdFromText('Antigravity 2.41 release', validIds), null);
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
        const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'track-workspace.mjs')], {
          env: { ...process.env, PLUGIN_DATA: tmpDir },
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
      lastUserInput: '/plan-execute 13.12',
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

    console.log('[sessions] OK — prompt, 1:1 store, auto-discovery, dismissal, and hook tracking verified');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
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
    assert.ok(names.includes('steps_load_workspace'), 'steps_load_workspace tool must exist');
    assert.ok(names.includes('steps_read_doc'), 'steps_read_doc tool must exist');
    assert.ok(names.includes('steps_get_sessions'), 'steps_get_sessions tool must exist');
    assert.ok(names.includes('steps_bind_segment_session'), 'steps_bind_segment_session tool must exist');
    assert.ok(names.includes('steps_unbind_segment_session'), 'steps_unbind_segment_session tool must exist');
    assert.ok(names.includes('steps_launch_segment_session'), 'steps_launch_segment_session tool must exist');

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
    assert.ok(res.structuredContent?.sessionContext, 'open_steps_view must return sessionContext');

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
    assert.ok(probe.structuredContent?.sessionContext?.sessionsSignature);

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

    console.log('[mcp] OK — tools, UI resource, open_steps_view, steps_resolve_active, and segment sessions verified');
  } finally {
    await client.close();
    await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

await testEngineDirect();
await testSessionStoreAndAutoDiscovery();
await testMcpServerRoundtrip();
console.log('ALL SMOKE TESTS PASSED');
