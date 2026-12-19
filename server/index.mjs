#!/usr/bin/env node
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import {
  StateStore,
  discoverExtraNoteWatchDirs,
  discoverStepsRoot,
  getParentHint,
  loadStepDetail,
  loadStepsWorkspace,
  normalizePathKey,
  readLocalAsset,
  readWorkspaceDoc,
  resolveDirectory,
  scanSubfolders,
  summarizeStepsWorkspace,
} from './steps-engine.mjs';
import { StepsMonitor } from './steps-monitor.mjs';
import { GitTracker, resolveCommitStepContext } from './git-tracker.mjs';
import {
  checkoutBranch,
  createCommit,
  discardFiles,
  executeMergeChain,
  getCommitDetail,
  getCommitFileDiff,
  getCommitHistory,
  getRepoOverview,
  getWorkingDiff,
  getWorkingStatus,
  previewMergeChain,
  pushBranch,
  resolveRepoRoot,
  runGit,
  stageFiles,
  stashAction,
  unstageFiles,
} from './git-engine.mjs';
import { AutoCommitRunner } from './auto-commit-runner.mjs';
import { RepoMonitor } from './repo-monitor.mjs';
import {
  ConversationServiceClient,
  SegmentSessionStore,
  buildConstructionPrompt,
  buildSegmentSessionTags,
  buildSegmentSessionTitle,
  buildStepLaunchPrompt,
  buildStepSessionTags,
  buildStepSessionTitle,
  resolveWorkspaceSessions,
} from './session-store.mjs';
import { writeSystemClipboard } from './clipboard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_URI = 'ui://agy-steps/app.html';
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, 'dist', 'app.html');

function parseArgValue(prefix) {
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

const dataDir = parseArgValue('--data_dir=') || process.env.AGY_STEPS_DATA_DIR;
const resolvedDataDir = dataDir
  ? path.resolve(dataDir)
  : path.join(os.homedir(), '.gemini', 'config', 'agy-steps-data');
const stateStore = new StateStore(resolvedDataDir);
const sessionStore = new SegmentSessionStore(resolvedDataDir);
const convClient = new ConversationServiceClient();
const gitTracker = new GitTracker();
const stepsMonitor = new StepsMonitor();
const repoMonitor = new RepoMonitor();
const autoCommitRunner = new AutoCommitRunner({
  onJobFinished: async (repoPath, rec) => {
    repoMonitor.invalidate(repoPath);
    gitTracker.invalidate(repoPath);
    let commitsCreated = 0;
    let remainingDirty = null;
    try {
      const countArgs = rec.beforeHead
        ? ['rev-list', '--count', `${rec.beforeHead}..HEAD`]
        : ['rev-list', '--count', 'HEAD'];
      const countRes = await runGit(repoPath, countArgs, { allowExitCodes: [0, 128] });
      if (countRes.code === 0) {
        commitsCreated = Number.parseInt(countRes.stdout.trim(), 10) || 0;
      }
    } catch {
      // Non-fatal
    }
    try {
      const st = await getWorkingStatus(repoPath);
      remainingDirty = st.counts.total;
    } catch {
      // Non-fatal
    }
    return { commitsCreated, remainingDirty };
  },
});
const transcriptInferenceCache = new Map();
const convProjectIdCache = new Map();
const workspaceSegmentsCache = new Map();
const workspaceSummaryCache = new Map();
const SUMMARY_CACHE_TTL_MS = 10_000;
let rootsRevision = 0;

function getCachedWorkspaceSummary(wsPath) {
  if (!wsPath) return null;
  const cached = workspaceSummaryCache.get(normalizePathKey(wsPath));
  if (!cached) return null;
  return cached.summary;
}

function primeWorkspaceSummaryCache(rootPath, data, gitContext) {
  if (!rootPath || !data) return null;
  const resolved = path.resolve(rootPath);
  const name = path.basename(resolved) || resolved;
  const parentHint = getParentHint(resolved);
  const stats = data.stats;
  const roadmap = data.roadmap;
  const hasSteps = Boolean(data.found);
  const totalSteps = stats?.totalSteps || 0;
  const completedSteps = stats?.completedSteps || 0;
  const inProgressSteps = stats?.inProgressSteps || 0;
  const plannedSteps = stats?.plannedSteps || 0;
  const totalSegments = stats?.totalSegments || 0;
  const completedSegments = stats?.completedSegments || 0;
  const inProgressSegments = stats?.inProgressSegments || 0;
  const openFixes = stats?.openFixes || 0;
  const totalExtensions = stats?.totalExtensions || 0;

  let health = 'nosteps';
  if (hasSteps) {
    if (inProgressSteps > 0 || inProgressSegments > 0) health = 'in_progress';
    else if (totalSteps > 0 && completedSteps >= totalSteps) health = 'completed';
    else if (plannedSteps > 0) health = 'planned';
    else health = 'completed';
  }

  const curStepObj = hasSteps
    ? (roadmap?.currentStep != null && (data.steps || []).find((s) => s.id === roadmap.currentStep)) ||
      (data.steps || []).find((s) => s.status === 'in_progress') ||
      (data.steps || []).find((s) => s.status === 'planned') ||
      null
    : null;

  const summary = {
    path: resolved,
    name,
    parentHint,
    exists: true,
    hasSteps,
    health,
    projectTitle: roadmap?.project || name,
    stepsRootRel: data.stepsRootRel || null,
    totalSteps,
    completedSteps,
    inProgressSteps,
    plannedSteps,
    totalSegments,
    completedSegments,
    inProgressSegments,
    openFixes,
    totalExtensions,
    currentStepId: curStepObj ? curStepObj.id : roadmap?.currentStep ?? null,
    currentStepTitle: curStepObj ? curStepObj.title : '',
    nextSegmentId: stats?.nextFocus?.segmentId || roadmap?.nextSegment || '',
    nextSegmentTitle: stats?.nextFocus?.segmentTitle || '',
    updatedAt: roadmap?.updatedAt || '',
    isGitRepo: Boolean(gitContext?.isGitRepo),
    gitBranch: gitContext?.currentBranch || '',
    gitDirtyCount:
      typeof gitContext?.workingDirtyCount === 'number' ? gitContext.workingDirtyCount : 0,
    checkedAt: Date.now(),
    error: null,
  };
  workspaceSummaryCache.set(normalizePathKey(resolved), {
    at: Date.now(),
    summary,
  });
  return summary;
}

async function readQuickGitPulse(wsPath) {
  if (!wsPath) return { isGitRepo: false, gitBranch: '', gitDirtyCount: 0 };
  if (!fsSync.existsSync(path.join(wsPath, '.git'))) {
    return { isGitRepo: false, gitBranch: '', gitDirtyCount: 0 };
  }
  try {
    const res = await runGit(wsPath, ['status', '--porcelain=v2', '--branch'], {
      timeoutMs: 2500,
      allowExitCodes: [0, 128],
    });
    if (res.code !== 0) return { isGitRepo: false, gitBranch: '', gitDirtyCount: 0 };
    let gitBranch = '';
    let gitDirtyCount = 0;
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith('# branch.head ')) {
        gitBranch = line.slice('# branch.head '.length).trim();
      } else if (!line.startsWith('# ')) {
        gitDirtyCount += 1;
      }
    }
    return { isGitRepo: true, gitBranch, gitDirtyCount };
  } catch {
    return { isGitRepo: false, gitBranch: '', gitDirtyCount: 0 };
  }
}

async function fetchWorkspaceSummary(wsPath, { forceRefresh = false } = {}) {
  const key = normalizePathKey(wsPath);
  const now = Date.now();
  if (!forceRefresh) {
    const cached = workspaceSummaryCache.get(key);
    if (cached && now - cached.at < SUMMARY_CACHE_TTL_MS) {
      return cached.summary;
    }
  }
  const summary = await summarizeStepsWorkspace(wsPath);
  if (summary.exists) {
    const pulse = await readQuickGitPulse(summary.path);
    summary.isGitRepo = pulse.isGitRepo;
    summary.gitBranch = pulse.gitBranch;
    summary.gitDirtyCount = pulse.gitDirtyCount;
  }
  workspaceSummaryCache.set(key, { at: Date.now(), summary });
  if (workspaceSummaryCache.size > 64) {
    const oldest = workspaceSummaryCache.keys().next().value;
    if (oldest) workspaceSummaryCache.delete(oldest);
  }
  return summary;
}

async function fetchWorkspaceSummariesBatch(wsPaths, { forceRefresh = false, concurrency = 4 } = {}) {
  const unique = [];
  const seen = new Set();
  for (const p of wsPaths || []) {
    if (!p || typeof p !== 'string') continue;
    const resolved = path.resolve(p);
    const key = normalizePathKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(resolved);
  }
  const results = new Array(unique.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), unique.length || 1);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < unique.length) {
        const idx = cursor;
        cursor += 1;
        results[idx] = await fetchWorkspaceSummary(unique[idx], { forceRefresh });
      }
    }),
  );
  return results;
}

async function resolveLatestSessionRoot(convMap) {
  const ws = typeof convMap?.latest?.workspacePath === 'string' ? convMap.latest.workspacePath.trim() : '';
  if (!ws) return null;
  return resolveDirectory(ws);
}

function splitMonitoredAndDiscovered(state, allWorkspaces, clientRoots, extraSummaries = new Map()) {
  const pinnedSet = new Set((state.pinnedWorkspaces || []).map(normalizePathKey));
  const wsSet = new Set((clientRoots || []).map((r) => normalizePathKey(r.path)));
  const recentMap = new Map(
    (state.recentWorkspaces || []).map((r) => [normalizePathKey(r.path), r]),
  );
  const allByKey = new Map((allWorkspaces || []).map((r) => [normalizePathKey(r.path), r]));

  const monitoredRaw = Array.isArray(state.monitoredWorkspaces) ? state.monitoredWorkspaces : [];
  const monitoredKeys = new Set();
  const monitoredWorkspaces = [];

  for (const item of monitoredRaw) {
    if (!item?.path) continue;
    const resolved = path.resolve(item.path);
    const key = normalizePathKey(resolved);
    if (monitoredKeys.has(key)) continue;
    monitoredKeys.add(key);

    const discoveredMatch = allByKey.get(key);
    const recentMatch = recentMap.get(key);
    const summary = extraSummaries.get(key) || getCachedWorkspaceSummary(resolved);

    monitoredWorkspaces.push({
      path: resolved,
      name: item.name || path.basename(resolved) || resolved,
      parentHint: getParentHint(resolved),
      isPinned: pinnedSet.has(key),
      isWorkspaceRoot: wsSet.has(key),
      hasSteps: Boolean(summary ? summary.hasSteps : discoveredMatch?.hasSteps),
      addedAt: item.addedAt || 0,
      lastOpened: recentMatch?.lastOpened || 0,
      summary: summary || null,
    });
  }

  const discoveredWorkspaces = (allWorkspaces || [])
    .filter((r) => !monitoredKeys.has(normalizePathKey(r.path)))
    .map((r) => ({
      ...r,
      parentHint: getParentHint(r.path),
    }));

  return { monitoredWorkspaces, discoveredWorkspaces };
}

function cacheWorkspaceSegments(rootPath, stepsSignature, wsData) {
  if (!rootPath || !wsData?.found) return;
  const key = normalizePathKey(rootPath);
  workspaceSegmentsCache.set(key, {
    signature: stepsSignature || '',
    found: true,
    steps: (wsData.steps || []).map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status || '',
      statusLabel: s.statusLabel || '',
      segments: (s.segments || []).map((g) => ({
        id: g.id,
        title: g.title,
        status: g.status,
        statusLabel: g.statusLabel || '',
        taskCount:
          typeof g.taskCount === 'number'
            ? g.taskCount
            : Array.isArray(g.tasks)
              ? g.tasks.length
              : 0,
      })),
    })),
  });
  if (workspaceSegmentsCache.size > 16) {
    const oldest = workspaceSegmentsCache.keys().next().value;
    if (oldest) workspaceSegmentsCache.delete(oldest);
  }
}

async function getLightweightWorkspaceForSessions(rootPath, stepsSignature) {
  const key = normalizePathKey(rootPath);
  const cached = workspaceSegmentsCache.get(key);
  if (cached && (!stepsSignature || cached.signature === stepsSignature)) {
    return cached;
  }
  const full = await loadStepsWorkspace(rootPath);
  if (full.found) {
    cacheWorkspaceSegments(rootPath, stepsSignature, full);
  }
  return full;
}

const PROJECT_ROOT_MARKERS = [
  '.agents',
  '.git',
  'Cargo.toml',
  'package.json',
  'pyproject.toml',
  'go.mod',
  'plugin.json',
];

const server = new McpServer(
  {
    name: 'agy-steps',
    version: '0.1.0',
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  },
);

try {
  server.server.setNotificationHandler(RootsListChangedNotificationSchema, () => {
    rootsRevision += 1;
  });
} catch {
  // Mock or older transports
}

async function getClientWorkspaceRoots() {
  const caps = server.server.getClientCapabilities?.();
  if (!caps?.roots) return [];

  try {
    const res = await Promise.race([
      server.server.listRoots(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('listRoots timeout')), 1500)),
    ]);
    const roots = Array.isArray(res?.roots) ? res.roots : [];
    const dirs = [];
    for (const r of roots) {
      if (!r?.uri) continue;
      const resolved = await resolveDirectory(r.uri);
      if (resolved) {
        dirs.push({
          path: resolved,
          name: r.name || path.basename(resolved) || resolved,
          isWorkspaceRoot: true,
        });
      }
    }
    return dirs;
  } catch {
    return [];
  }
}

async function buildWorkspaceList(
  state,
  clientRoots,
  convMap = null,
  activeRootHint = null,
  { includeSiblings = true } = {},
) {
  const pinnedSet = new Set(state.pinnedWorkspaces.map(normalizePathKey));
  const byKey = new Map();

  const upsert = (entry) => {
    const key = normalizePathKey(entry.path);
    const existing = byKey.get(key);
    if (existing) {
      existing.isWorkspaceRoot = existing.isWorkspaceRoot || Boolean(entry.isWorkspaceRoot);
      existing.isPinned = existing.isPinned || pinnedSet.has(key);
      if (entry.hasSteps) existing.hasSteps = true;
      if (entry.lastOpened && (!existing.lastOpened || entry.lastOpened > existing.lastOpened)) {
        existing.lastOpened = entry.lastOpened;
      }
      return;
    }
    byKey.set(key, {
      path: path.resolve(entry.path),
      name: entry.name || path.basename(entry.path) || entry.path,
      parentHint: getParentHint(entry.path),
      isWorkspaceRoot: Boolean(entry.isWorkspaceRoot),
      isPinned: pinnedSet.has(key),
      lastOpened: entry.lastOpened || 0,
      hasSteps: Boolean(entry.hasSteps),
    });
  };

  for (const r of clientRoots) upsert(r);
  for (const p of state.pinnedWorkspaces) {
    const valid = await resolveDirectory(p);
    if (valid) upsert({ path: valid, name: path.basename(valid) || valid });
  }
  for (const r of state.recentWorkspaces) {
    const valid = await resolveDirectory(r.path);
    if (valid) {
      upsert({ path: valid, name: r.name || path.basename(valid) || valid, lastOpened: r.lastOpened });
    }
  }
  if (Array.isArray(state.monitoredWorkspaces)) {
    for (const m of state.monitoredWorkspaces) {
      const valid = await resolveDirectory(m.path);
      if (valid) upsert({ path: valid, name: m.name || path.basename(valid) || valid });
    }
  }

  if (convMap && typeof convMap === 'object') {
    const trackedEntries = [];
    if (convMap.latest?.workspacePath) trackedEntries.push(convMap.latest);
    if (convMap.byProjectId && typeof convMap.byProjectId === 'object') {
      trackedEntries.push(...Object.values(convMap.byProjectId));
    }
    if (convMap.byConversation && typeof convMap.byConversation === 'object') {
      trackedEntries.push(...Object.values(convMap.byConversation));
    }
    const seen = new Set();
    for (const item of trackedEntries) {
      const ws = typeof item?.workspacePath === 'string' ? item.workspacePath.trim() : '';
      if (!ws) continue;
      const wsKey = normalizePathKey(ws);
      if (seen.has(wsKey)) continue;
      seen.add(wsKey);
      const valid = await resolveDirectory(ws);
      if (valid) {
        upsert({
          path: valid,
          name: path.basename(valid) || valid,
          lastOpened: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
        });
      }
    }
  }

  const cwdDir = await resolveDirectory(process.cwd());
  if (cwdDir && normalizePathKey(cwdDir) !== normalizePathKey(PLUGIN_ROOT)) {
    upsert({ path: cwdDir, name: path.basename(cwdDir) || cwdDir });
  }

  if (includeSiblings) {
    const scanParent = path.dirname(activeRootHint || PLUGIN_ROOT);
    const siblings = await scanSubfolders(scanParent).catch(() => []);
    for (const s of siblings) {
      upsert({ path: s.path, name: s.name, hasSteps: s.hasSteps });
    }
  }

  const list = Array.from(byKey.values());
  await Promise.all(
    list.map(async (item) => {
      if (!item.hasSteps) {
        item.hasSteps = Boolean(await discoverStepsRoot(item.path));
      }
    }),
  );

  list.sort((a, b) => {
    if (a.isWorkspaceRoot !== b.isWorkspaceRoot) return a.isWorkspaceRoot ? -1 : 1;
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.hasSteps !== b.hasSteps) return a.hasSteps ? -1 : 1;
    if (a.lastOpened !== b.lastOpened) return b.lastOpened - a.lastOpened;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return list;
}

function extractConversationMeta(extra) {
  const meta = extra?._meta;
  if (!meta || typeof meta !== 'object') {
    return {
      conversationId: '',
      rootConversationId: '',
      conversationTitle: '',
      artifactsDir: '',
      projectId: '',
      directPath: '',
    };
  }
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const firstFromArray = (arr) => (Array.isArray(arr) ? arr.map(str).find(Boolean) || '' : '');
  const directCandidates = [
    meta.rootPath,
    meta.repoPath,
    meta.workspacePath,
    meta.workspaceUri,
    meta.rootUri,
    meta.cwd,
    firstFromArray(meta.workspaceUris),
    firstFromArray(meta.workspacePaths),
    meta['com.google.antigravity/workspace']?.uri,
    meta['com.google.antigravity/workspace']?.path,
    meta['antigravity.google/workspace_path'],
    meta['antigravity.google/workspace_uri'],
    firstFromArray(meta['antigravity.google/workspace_paths']),
    firstFromArray(meta['antigravity.google/workspace_uris']),
    meta['antigravity.google/project_path'],
    meta['antigravity.google/cwd'],
  ];
  const directPath = directCandidates.map(str).find(Boolean) || '';
  const projectId =
    [
      meta['antigravity.google/project_id'],
      meta['com.google.antigravity/project_id'],
      meta.projectId,
    ]
      .map(str)
      .find(Boolean) || '';
  return {
    conversationId: str(meta['antigravity.google/conversation_id']),
    rootConversationId: str(meta['antigravity.google/root_conversation_id']),
    conversationTitle:
      [
        meta['antigravity.google/conversation_title'],
        meta['com.google.antigravity/conversation_title'],
        meta.conversationTitle,
      ]
        .map(str)
        .find(Boolean) || '',
    artifactsDir: str(meta['antigravity.google/artifacts_dir']),
    projectId,
    directPath,
  };
}

async function readConvWorkspaceMap() {
  const mapPath = path.join(resolvedDataDir, 'conv-workspaces.json');
  try {
    const parsed = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return {
        latest: parsed.latest || null,
        byConversation:
          parsed.byConversation && typeof parsed.byConversation === 'object'
            ? parsed.byConversation
            : {},
        byProjectId:
          parsed.byProjectId && typeof parsed.byProjectId === 'object'
            ? parsed.byProjectId
            : {},
      };
    }
  } catch {
    // Not yet written
  }
  return { latest: null, byConversation: {}, byProjectId: {} };
}

async function lookupConversationProjectId(conversationId) {
  if (!conversationId) return '';
  if (convProjectIdCache.has(conversationId)) {
    return convProjectIdCache.get(conversationId) || '';
  }
  const addr = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!addr || !csrf || typeof fetch !== 'function') return '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch(`http://${addr}/product.v1.ConversationService/GetConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify({ conversationId }),
      signal: controller.signal,
    });
    if (!resp.ok) return '';
    const data = await resp.json();
    const pid = typeof data?.metadata?.projectId === 'string' ? data.metadata.projectId.trim() : '';
    if (pid) {
      convProjectIdCache.set(conversationId, pid);
      if (convProjectIdCache.size > 100) {
        const oldest = convProjectIdCache.keys().next().value;
        if (oldest) convProjectIdCache.delete(oldest);
      }
    }
    return pid;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function lookupTrackedWorkspace(convMeta, convMap) {
  if (convMeta.artifactsDir) {
    const markerCandidates = [
      path.join(convMeta.artifactsDir, 'scratch', '.agy-steps-workspace.json'),
      path.join(convMeta.artifactsDir, 'scratch', '.agy-files-workspace.json'),
      path.join(convMeta.artifactsDir, 'scratch', '.agy-git-workspace.json'),
    ];
    for (const markerPath of markerCandidates) {
      try {
        const parsed = JSON.parse(await fs.readFile(markerPath, 'utf8'));
        if (typeof parsed?.workspacePath === 'string' && parsed.workspacePath.trim()) {
          return {
            workspacePath: parsed.workspacePath.trim(),
            source: 'hook_conv_map',
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
          };
        }
      } catch {
        // Next marker
      }
    }
  }

  const map = convMap || (await readConvWorkspaceMap());
  if (convMeta.conversationId || convMeta.rootConversationId) {
    const byConv = map.byConversation || {};
    const entry =
      (convMeta.conversationId && byConv[convMeta.conversationId]) ||
      (convMeta.rootConversationId && byConv[convMeta.rootConversationId]);
    if (typeof entry?.workspacePath === 'string' && entry.workspacePath.trim()) {
      return {
        workspacePath: entry.workspacePath.trim(),
        source: 'hook_conv_map',
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      };
    }
  }

  let projectId = convMeta.projectId;
  if (!projectId && convMeta.conversationId) {
    projectId = await lookupConversationProjectId(convMeta.conversationId);
  }
  if (projectId && map.byProjectId?.[projectId]?.workspacePath) {
    const entry = map.byProjectId[projectId];
    return {
      workspacePath: entry.workspacePath.trim(),
      source: 'project_id_map',
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
    };
  }

  return null;
}

function findProjectRootFast(fileOrDirPath, cache) {
  if (!fileOrDirPath) return null;
  let candidate;
  try {
    candidate = path.resolve(fileOrDirPath);
  } catch {
    return null;
  }
  let dir = candidate;
  try {
    const st = fsSync.statSync(candidate);
    if (!st.isDirectory()) dir = path.dirname(candidate);
  } catch {
    dir = path.dirname(candidate);
    if (!fsSync.existsSync(dir)) return null;
  }

  const visited = [];
  let cur = dir;
  for (let depth = 0; depth < 24; depth += 1) {
    const key = normalizePathKey(cur);
    if (cache.has(key)) {
      const found = cache.get(key);
      for (const v of visited) cache.set(v, found);
      return found;
    }
    visited.push(key);
    for (const marker of PROJECT_ROOT_MARKERS) {
      if (fsSync.existsSync(path.join(cur, marker))) {
        for (const v of visited) cache.set(v, cur);
        return cur;
      }
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  for (const v of visited) cache.set(v, dir);
  return dir;
}

async function inferWorkspaceFromTranscript(artifactsDir, cacheKey) {
  if (!artifactsDir) return null;
  const transcriptPath = path.join(artifactsDir, '.system_generated', 'logs', 'transcript.jsonl');
  let st;
  try {
    st = await fs.stat(transcriptPath);
  } catch {
    return null;
  }

  const cached = cacheKey ? transcriptInferenceCache.get(cacheKey) : null;
  if (cached && cached.mtimeMs === st.mtimeMs) return cached.rootPath;

  let text;
  try {
    text =
      st.size <= 512 * 1024
        ? await fs.readFile(transcriptPath, 'utf8')
        : (await fs.readFile(transcriptPath, 'utf8')).slice(-256 * 1024);
  } catch {
    return null;
  }

  const rootCache = new Map();
  const scores = new Map();

  const addCandidate = (rawPath, weight) => {
    if (typeof rawPath !== 'string') return;
    const p = rawPath.trim();
    if (!p || !/^(?:[A-Za-z]:[/\\]|\/)/.test(p)) return;
    const norm = p.replace(/\\/g, '/').toLowerCase();
    if (norm.includes('/.gemini/') || norm.includes('/node_modules/')) return;
    const root = findProjectRootFast(p, rootCache);
    if (!root) return;
    const key = normalizePathKey(root);
    const cur = scores.get(key) || { root, score: 0 };
    cur.score += weight;
    scores.set(key, cur);
  };

  for (const line of text.split(/\r?\n/)) {
    if (!line || !line.includes('tool_calls')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const calls = Array.isArray(obj?.tool_calls) ? obj.tool_calls : [];
    for (const tc of calls) {
      const a = tc?.args;
      if (!a || typeof a !== 'object') continue;
      addCandidate(a.Path || a.rootPath || a.repoPath || a.Cwd, 2);
    }
  }

  let best = null;
  for (const entry of scores.values()) {
    if (!best || entry.score > best.score) best = entry;
  }

  const resolved = best ? await resolveDirectory(best.root) : null;
  if (cacheKey) {
    transcriptInferenceCache.set(cacheKey, { mtimeMs: st.mtimeMs, rootPath: resolved });
  }
  return resolved;
}

async function resolveDefaultWorkspace(explicitRootPath, extra, opts = {}) {
  const { hostContextPath = '', recordState = true, includeWorkspaceList = true } = opts;

  const [state, clientRoots, convMap] = await Promise.all([
    stateStore.load(),
    getClientWorkspaceRoots(),
    readConvWorkspaceMap(),
  ]);
  const convMeta = extractConversationMeta(extra);

  let activeRoot = null;
  let source = 'none';
  let resolvedUpdatedAt = 0;

  if (explicitRootPath) {
    activeRoot = await resolveDirectory(explicitRootPath);
    if (!activeRoot) throw new Error(`不是有效的本地文件夹：${explicitRootPath}`);
    source = 'explicit_arg';
  }
  if (!activeRoot && convMeta.directPath) {
    activeRoot = await resolveDirectory(convMeta.directPath);
    if (activeRoot) source = 'meta_direct_path';
  }
  if (!activeRoot && hostContextPath) {
    activeRoot = await resolveDirectory(hostContextPath);
    if (activeRoot) source = 'host_context_hint';
  }
  if (!activeRoot) {
    const tracked = await lookupTrackedWorkspace(convMeta, convMap);
    if (tracked?.workspacePath) {
      activeRoot = await resolveDirectory(tracked.workspacePath);
      resolvedUpdatedAt = tracked.updatedAt || 0;
      if (activeRoot) source = tracked.source;
    }
  }
  if (!activeRoot && convMeta.artifactsDir) {
    activeRoot = await inferWorkspaceFromTranscript(
      convMeta.artifactsDir,
      convMeta.conversationId || convMeta.artifactsDir,
    );
    if (activeRoot) source = 'transcript_infer';
  }
  if (!activeRoot && !convMeta.conversationId && convMap?.latest?.workspacePath) {
    activeRoot = await resolveDirectory(convMap.latest.workspacePath);
    resolvedUpdatedAt = typeof convMap?.latest?.updatedAt === 'number' ? convMap.latest.updatedAt : 0;
    if (activeRoot) source = 'hook_latest_global';
  }
  if (!activeRoot && clientRoots.length > 0) {
    activeRoot = clientRoots[0].path;
    source = 'mcp_roots';
  }
  if (!activeRoot && convMap?.latest?.workspacePath) {
    activeRoot = await resolveDirectory(convMap.latest.workspacePath);
    resolvedUpdatedAt = typeof convMap?.latest?.updatedAt === 'number' ? convMap.latest.updatedAt : 0;
    if (activeRoot) source = 'hook_latest_fallback';
  }
  if (!activeRoot && state.lastWorkspace) {
    activeRoot = await resolveDirectory(state.lastWorkspace);
    if (activeRoot) source = 'state_last_workspace_fallback';
  }
  if (!activeRoot) {
    const cwdDir = await resolveDirectory(process.cwd());
    if (cwdDir && normalizePathKey(cwdDir) !== normalizePathKey(PLUGIN_ROOT)) {
      activeRoot = cwdDir;
      source = 'process_cwd_fallback';
    }
  }
  if (!activeRoot) {
    activeRoot = (await resolveDirectory(PLUGIN_ROOT)) || os.homedir();
    source = 'plugin_root_fallback';
  }

  let latestState = state;
  if (activeRoot && recordState) {
    latestState = await stateStore.recordOpenedWorkspace(activeRoot);
  }
  const latestSessionRoot = await resolveLatestSessionRoot(convMap);
  const isConvScoped = Boolean(convMeta.conversationId);

  if (includeWorkspaceList && !Array.isArray(latestState.monitoredWorkspaces)) {
    const convTrackedPaths = [];
    if (convMap && typeof convMap === 'object') {
      if (convMap.latest?.workspacePath) convTrackedPaths.push(convMap.latest.workspacePath);
      if (convMap.byProjectId && typeof convMap.byProjectId === 'object') {
        for (const v of Object.values(convMap.byProjectId)) {
          if (v?.workspacePath) convTrackedPaths.push(v.workspacePath);
        }
      }
      if (convMap.byConversation && typeof convMap.byConversation === 'object') {
        for (const v of Object.values(convMap.byConversation)) {
          if (v?.workspacePath) convTrackedPaths.push(v.workspacePath);
        }
      }
    }
    const seedPaths = [
      activeRoot,
      ...clientRoots.map((r) => r.path),
      ...convTrackedPaths,
    ].filter(Boolean);
    latestState = await stateStore.ensureMonitoredWorkspaces(seedPaths);
  }

  const workspaces = includeWorkspaceList
    ? await buildWorkspaceList(latestState, clientRoots, convMap, activeRoot, {
        includeSiblings: !isConvScoped,
      })
    : [];

  return {
    activeRoot,
    workspaces,
    clientRoots,
    latestSessionRoot,
    state: latestState,
    convMeta,
    convMap,
    resolution: {
      source,
      isFallback: source.endsWith('_fallback') || source === 'none',
      hasConvId: Boolean(convMeta.conversationId),
      updatedAt: resolvedUpdatedAt,
      rootsRevision,
    },
  };
}

async function resolveCurrentConversationWorkspace(convMeta, convMap) {
  if (convMeta?.directPath) {
    const valid = await resolveDirectory(convMeta.directPath);
    if (valid) return valid;
  }
  const tracked = await lookupTrackedWorkspace(convMeta || {}, convMap);
  if (tracked?.workspacePath) {
    const valid = await resolveDirectory(tracked.workspacePath);
    if (valid) return valid;
  }
  return '';
}

async function buildSessionContextForWorkspace(
  rootPath,
  workspaceData,
  extra,
  { convMeta: preConvMeta, convMap: preConvMap, forceRefresh = false, includeProjectConversations = false } = {},
) {
  const convMeta = preConvMeta || extractConversationMeta(extra);
  const convMap = preConvMap || (await readConvWorkspaceMap());
  const currentConvWorkspace = await resolveCurrentConversationWorkspace(convMeta, convMap);
  return resolveWorkspaceSessions({
    rootPath,
    workspaceData,
    convMeta,
    convMap,
    currentConvWorkspace,
    sessionStore,
    convClient,
    forceRefresh,
    includeProjectConversations,
  });
}

function appResult(data, textSummary) {
  return {
    content: [{ type: 'text', text: textSummary || JSON.stringify(data) }],
    structuredContent: data,
  };
}

function appError(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { error: message },
  };
}

// ---------------------------------------------------------------------------
// UI Resource (read fresh on every open for fast iteration)
// ---------------------------------------------------------------------------
registerAppResource(
  server,
  'Agy Steps Roadmap Workbench UI',
  APP_URI,
  {
    description:
      'Interactive development steps roadmap, fixes ledger, external extensions backlog, and design/research reader.',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const htmlPath = process.env.AGY_STEPS_APP_HTML || DEFAULT_HTML_PATH;
    let html;
    try {
      html = await fs.readFile(htmlPath, 'utf8');
    } catch {
      html = `<!doctype html><html><body style="font-family:system-ui;padding:24px;">
        <h3>Agy Steps UI bundle not found</h3>
        <p>Expected: <code>${htmlPath}</code></p>
        <p>Run <code>npm run build:ui</code> inside <code>${PLUGIN_ROOT}</code>.</p>
      </body></html>`;
    }
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  },
);

// ---------------------------------------------------------------------------
// Primary Entrypoint Tool (model + aux_pane + global sidebar)
// ---------------------------------------------------------------------------
registerAppTool(
  server,
  'open_steps_view',
  {
    title: '开发步骤',
    description:
      'Open the interactive development steps roadmap panel in the side pane or global sidebar view to browse completed, in-progress, and planned steps/segments, bug fixes ledger, external extension backlog, and categorized project notes.',
    inputSchema: z.object({
      rootPath: z
        .string()
        .optional()
        .describe('Local workspace directory path (defaults to active Antigravity workspace).'),
      tab: z
        .enum(['roadmap', 'fixes', 'extensions', 'docs', 'notes', 'git'])
        .optional()
        .describe('Initial view tab: roadmap, fixes, extensions, notes (alias: docs), or git.'),
      stepId: z
        .number()
        .int()
        .optional()
        .describe('Optional step number to open immediately (e.g. 13).'),
      segmentId: z
        .string()
        .optional()
        .describe('Optional segment ID to highlight immediately (e.g. "13.12").'),
      docPath: z
        .string()
        .optional()
        .describe('Optional workspace-relative Markdown path to open in the reader.'),
      filter: z
        .enum(['all', 'in_progress', 'planned', 'completed'])
        .optional()
        .describe('Optional initial status filter on the roadmap tab.'),
      commit: z
        .string()
        .optional()
        .describe('Optional Git commit hash to inspect immediately in the Git tab.'),
      gitSubTab: z
        .enum(['changes', 'history'])
        .optional()
        .describe('Optional initial sub-tab inside the Git tab: changes or history.'),
      filePath: z
        .string()
        .optional()
        .describe('Optional repository-relative file path to select in the Git tab.'),
    }),
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '开发步骤', hideFloatingComposer: true },
          { type: 'global', title: '开发步骤' },
        ],
      },
    },
  },
  async (args = {}, extra) => {
    try {
      const {
        activeRoot,
        workspaces,
        clientRoots,
        latestSessionRoot,
        state,
        resolution,
        convMeta,
        convMap,
      } = await resolveDefaultWorkspace(args?.rootPath, extra);
      const data = await loadStepsWorkspace(activeRoot);
      const monitorState = await stepsMonitor.inspect(data.watchDirs, { forceCheck: true });
      cacheWorkspaceSegments(activeRoot, monitorState.stepsSignature, data);
      const [{ sessionContext }, gitContext] = await Promise.all([
        buildSessionContextForWorkspace(activeRoot, data, extra, {
          convMeta,
          convMap,
        }),
        gitTracker.resolveWorkspaceGitContext(activeRoot, data, { forceRefresh: true }),
      ]);
      if (gitContext?.isGitRepo && gitContext.repoRoot) {
        const repoState = await repoMonitor.inspect(gitContext.repoRoot, { forceCheck: false }).catch(() => null);
        if (repoState && typeof repoState.dirtyCount === 'number') {
          gitContext.workingDirtyCount = repoState.dirtyCount;
        }
      }
      const activeSummary = primeWorkspaceSummaryCache(activeRoot, data, gitContext);
      const extraSummaries = new Map();
      if (activeSummary) extraSummaries.set(normalizePathKey(activeRoot), activeSummary);
      const { monitoredWorkspaces, discoveredWorkspaces } = splitMonitoredAndDiscovered(
        state,
        workspaces,
        clientRoots,
        extraSummaries,
      );

      const boundSessionCount = Object.keys(sessionContext.sessionsBySegment || {}).length;
      const activeGitBranchSeg = gitContext?.isGitRepo
        ? Object.values(gitContext.segmentsById || {}).find((g) => g.awaitingMerge && g.isCurrent) ||
          Object.values(gitContext.segmentsById || {}).find((g) => g.awaitingMerge) ||
          Object.values(gitContext.segmentsById || {}).find((g) => g.isCurrent)
        : null;
      const activeGitBranchStep = gitContext?.isGitRepo
        ? Object.values(gitContext.stepsById || {}).find((g) => g.awaitingMerge && g.isCurrent) ||
          Object.values(gitContext.stepsById || {}).find((g) => g.awaitingMerge) ||
          Object.values(gitContext.stepsById || {}).find((g) => g.isCurrent)
        : null;
      const summary = data.found
        ? [
            `已打开开发步骤面板：${data.roadmap.project}（${activeRoot}）`,
            `步骤进度：${data.stats.completedSteps}/${data.stats.totalSteps} 已完成 · ${data.stats.inProgressSteps} 进行中 · ${data.stats.plannedSteps} 已计划（分段 ${data.stats.completedSegments}/${data.stats.totalSegments}）`,
            data.stats.nextFocus
              ? `下一推进段：${data.stats.nextFocus.segmentId} ${data.stats.nextFocus.segmentTitle}`
              : '',
            activeGitBranchSeg
              ? `关联未合入中步骤分支：${activeGitBranchSeg.branchName}（分段 ${activeGitBranchSeg.segmentId}${activeGitBranchSeg.aheadCount > 0 ? `，领先 ${activeGitBranchSeg.mergeTarget || gitContext.baseBranch || '主干'} ${activeGitBranchSeg.aheadCount} 笔提交，待 /step-finish ${activeGitBranchSeg.segmentId}` : ''}）`
              : activeGitBranchStep
                ? `关联大步骤分支：${activeGitBranchStep.branchName}（步骤 ${activeGitBranchStep.stepId}${activeGitBranchStep.aheadCount > 0 ? `，领先 ${gitContext.baseBranch || 'main'} ${activeGitBranchStep.aheadCount} 笔提交，待 /step-finish ${activeGitBranchStep.stepId}` : ''}）`
                : '',
            boundSessionCount > 0 ? `已关联施工会话：${boundSessionCount} 个分段` : '',
            `待修复清单：${data.stats.openFixes} 项未修复（${data.stats.partialFixes} 部分闭环，${data.stats.closedFixes} 已关闭）`,
            `外置拓展需求：${data.stats.totalExtensions} 项 ｜ 项目笔记：${data.docsHub.items.length} 篇`,
          ]
            .filter(Boolean)
            .join('\n')
        : `工作区 ${activeRoot} 未找到开发步骤目录（默认路径 .agents/docs/开发步骤）。请在面板中切换工作区或初始化路线图。`;

      return appResult(
        {
          activeRoot,
          resolution,
          monitorState,
          sessionContext,
          gitContext,
          workspaces,
          monitoredWorkspaces,
          discoveredWorkspaces,
          latestSessionRoot,
          uiPrefs: state.uiPrefs,
          scanRoots: state.scanRoots,
          suggestedScanDir: path.dirname(activeRoot),
          initialTab: args?.commit
            ? 'git'
            : args?.tab === 'notes'
              ? 'docs'
              : args?.tab || 'roadmap',
          initialStepId: args?.stepId ?? null,
          initialSegmentId: args?.segmentId || null,
          initialDocPath: args?.docPath || null,
          initialFilter: args?.filter || 'all',
          initialCommit: args?.commit || null,
          initialGitSubTab: args?.gitSubTab || null,
          initialFilePath: args?.filePath || null,
          workspace: data,
        },
        summary,
      );
    } catch (err) {
      return appError(err);
    }
  },
);

// ---------------------------------------------------------------------------
// App-Only Tools (hidden from model, called exclusively by the MCP App UI)
// ---------------------------------------------------------------------------
const APP_ONLY_META = { ui: { visibility: ['app'] } };

server.registerTool(
  'steps_resolve_active',
  {
    description: 'Lightweight probe to detect active workspace and live steps/doc signature changes.',
    inputSchema: z.object({
      hostContextPath: z.string().optional(),
      watchRootPath: z.string().optional(),
      watchDocPath: z.string().optional(),
      forceCheck: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ hostContextPath, watchRootPath, watchDocPath, forceCheck } = {}, extra) => {
    try {
      const { activeRoot, latestSessionRoot, resolution, convMeta, convMap } =
        await resolveDefaultWorkspace(
          undefined,
          extra,
          {
            hostContextPath: hostContextPath || '',
            recordState: false,
            includeWorkspaceList: false,
          },
        );

      const targetRoot = (watchRootPath && (await resolveDirectory(watchRootPath))) || activeRoot;
      let monitorState = null;
      let sessionContext = null;
      let gitContext = null;
      if (targetRoot) {
        const found = await discoverStepsRoot(targetRoot);
        const watchDirs = [];
        if (found?.absPath) {
          watchDirs.push(found.absPath, ...discoverExtraNoteWatchDirs(found.absPath));
        }
        const absWatchDoc =
          watchDocPath && targetRoot ? path.resolve(targetRoot, watchDocPath) : '';
        monitorState = await stepsMonitor.inspect(watchDirs, {
          forceCheck: Boolean(forceCheck),
          watchDocPath: absWatchDoc,
        });
        if (found?.absPath) {
          const lightWs = await getLightweightWorkspaceForSessions(
            targetRoot,
            monitorState.stepsSignature,
          );
          const [resolved, resolvedGit] = await Promise.all([
            buildSessionContextForWorkspace(targetRoot, lightWs, extra, {
              convMeta,
              convMap,
              forceRefresh: Boolean(forceCheck),
            }),
            gitTracker.resolveWorkspaceGitContext(targetRoot, lightWs, {
              forceRefresh: Boolean(forceCheck),
            }),
          ]);
          sessionContext = resolved.sessionContext;
          gitContext = resolvedGit;
        } else {
          gitContext = await gitTracker.resolveWorkspaceGitContext(targetRoot, null, {
            forceRefresh: Boolean(forceCheck),
          });
        }
        if (gitContext?.isGitRepo && gitContext.repoRoot) {
          const repoState = await repoMonitor
            .inspect(gitContext.repoRoot, { forceCheck: Boolean(forceCheck) })
            .catch(() => null);
          if (repoState && typeof repoState.dirtyCount === 'number') {
            gitContext.workingDirtyCount = repoState.dirtyCount;
          }
        }
      }

      return appResult({
        activeRoot,
        latestSessionRoot,
        resolution,
        monitorState,
        sessionContext,
        gitContext,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_load_workspace',
  {
    description: 'Load or reload the full structured development steps data for a workspace.',
    inputSchema: z.object({
      rootPath: z.string().optional(),
      hostContextPath: z.string().optional(),
      lightweight: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, hostContextPath, lightweight } = {}, extra) => {
    try {
      const isLight = Boolean(lightweight);
      const {
        activeRoot,
        workspaces,
        clientRoots,
        latestSessionRoot,
        state,
        resolution,
        convMeta,
        convMap,
      } = await resolveDefaultWorkspace(rootPath, extra, {
        hostContextPath: hostContextPath || '',
        recordState: !isLight,
        includeWorkspaceList: !isLight,
      });
      const data = await loadStepsWorkspace(activeRoot);
      const monitorState = await stepsMonitor.inspect(data.watchDirs, { forceCheck: true });
      cacheWorkspaceSegments(activeRoot, monitorState.stepsSignature, data);
      const [{ sessionContext }, gitContext] = await Promise.all([
        buildSessionContextForWorkspace(activeRoot, data, extra, {
          convMeta,
          convMap,
          forceRefresh: !isLight,
        }),
        gitTracker.resolveWorkspaceGitContext(activeRoot, data, {
          forceRefresh: !isLight,
        }),
      ]);
      if (gitContext?.isGitRepo && gitContext.repoRoot) {
        const repoState = await repoMonitor
          .inspect(gitContext.repoRoot, { forceCheck: !isLight })
          .catch(() => null);
        if (repoState && typeof repoState.dirtyCount === 'number') {
          gitContext.workingDirtyCount = repoState.dirtyCount;
        }
      }
      const activeSummary = primeWorkspaceSummaryCache(activeRoot, data, gitContext);
      const extraSummaries = new Map();
      if (activeSummary) extraSummaries.set(normalizePathKey(activeRoot), activeSummary);
      const splitLists = isLight
        ? null
        : splitMonitoredAndDiscovered(state, workspaces, clientRoots, extraSummaries);

      return appResult({
        activeRoot,
        latestSessionRoot,
        resolution,
        monitorState,
        sessionContext,
        gitContext,
        ...(isLight
          ? {}
          : {
              workspaces,
              monitoredWorkspaces: splitLists.monitoredWorkspaces,
              discoveredWorkspaces: splitLists.discoveredWorkspaces,
            }),
        uiPrefs: state.uiPrefs,
        scanRoots: state.scanRoots,
        suggestedScanDir: path.dirname(activeRoot),
        workspace: data,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_list_workspaces',
  {
    description: 'List, monitor, add, remove, pin, or scan local workspaces for development steps.',
    inputSchema: z.object({
      addPath: z.string().optional(),
      addPaths: z.array(z.string()).optional(),
      removePath: z.string().optional(),
      togglePinPath: z.string().optional(),
      scanDir: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      let state = await stateStore.ensureMonitoredWorkspaces([]);
      let addedPath = null;
      let addedPaths = [];
      let scannedFolders = [];

      if (args.addPath) {
        const resolved = await resolveDirectory(args.addPath);
        if (!resolved) return appError(new Error(`不是有效的本地目录：${args.addPath}`));
        const addRes = await stateStore.addMonitoredWorkspaces([resolved]);
        state = addRes.state;
        addedPath = resolved;
        addedPaths = addRes.added;
      }
      if (Array.isArray(args.addPaths) && args.addPaths.length > 0) {
        const validPaths = [];
        for (const p of args.addPaths) {
          const resolved = await resolveDirectory(p);
          if (resolved) validPaths.push(resolved);
        }
        if (validPaths.length > 0) {
          const addRes = await stateStore.addMonitoredWorkspaces(validPaths);
          state = addRes.state;
          addedPaths = [...addedPaths, ...addRes.added];
        }
      }
      if (args.removePath) {
        state = await stateStore.removeMonitoredWorkspace(args.removePath);
      }
      if (args.togglePinPath) {
        state = await stateStore.togglePinnedWorkspace(args.togglePinPath);
      }
      if (args.scanDir) {
        scannedFolders = await scanSubfolders(args.scanDir);
        if (scannedFolders.length > 0) {
          state = await stateStore.addScanRoot(args.scanDir);
        }
      }

      const [clientRoots, convMap] = await Promise.all([
        getClientWorkspaceRoots(),
        readConvWorkspaceMap(),
      ]);
      const latestSessionRoot = await resolveLatestSessionRoot(convMap);
      const hintRoot = addedPath || state.lastWorkspace || latestSessionRoot || PLUGIN_ROOT;
      const workspaces = await buildWorkspaceList(state, clientRoots, convMap, hintRoot, {
        includeSiblings: true,
      });
      const { monitoredWorkspaces, discoveredWorkspaces } = splitMonitoredAndDiscovered(
        state,
        workspaces,
        clientRoots,
      );
      return appResult({
        workspaces,
        monitoredWorkspaces,
        discoveredWorkspaces,
        latestSessionRoot,
        addedPath,
        addedPaths,
        scannedFolders,
        scanRoots: state.scanRoots,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_workspaces_status',
  {
    description: 'Fetch lightweight roadmap progress & Git pulse summaries for monitored workspaces.',
    inputSchema: z.object({
      rootPaths: z.array(z.string()).optional(),
      forceRefresh: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPaths, forceRefresh } = {}) => {
    try {
      const state = await stateStore.ensureMonitoredWorkspaces([]);
      const targets =
        Array.isArray(rootPaths) && rootPaths.length > 0
          ? rootPaths
          : (state.monitoredWorkspaces || []).map((w) => w.path);
      const summaries = await fetchWorkspaceSummariesBatch(targets, {
        forceRefresh: Boolean(forceRefresh),
        concurrency: 4,
      });
      return appResult({
        summaries,
        checkedAt: Date.now(),
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_get_step_detail',
  {
    description: 'Load full step details including plan/result prose, segment task tables, and all step/segment documents.',
    inputSchema: z.object({
      rootPath: z.string(),
      stepId: z.number().int(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, stepId }) => {
    try {
      const rawStep = await loadStepDetail(rootPath, stepId);
      const step = await gitTracker.enrichStepDetailWithGit(rootPath, rawStep);
      return appResult({ step });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_read_doc',
  {
    description: 'Read a Markdown document inside the active workspace with frontmatter and TOC parsed.',
    inputSchema: z.object({
      rootPath: z.string(),
      relPath: z.string(),
      maxBytes: z.number().int().min(16 * 1024).max(2 * 1024 * 1024).optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, relPath, maxBytes }) => {
    try {
      const doc = await readWorkspaceDoc(rootPath, relPath, maxBytes);
      return appResult(doc);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_read_asset',
  {
    description: 'Read a local image referenced relative to a Markdown file as a data URL.',
    inputSchema: z.object({
      rootPath: z.string(),
      baseFileRelPath: z.string(),
      assetHref: z.string(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, baseFileRelPath, assetHref }) => {
    try {
      const data = await readLocalAsset(rootPath, baseFileRelPath, assetHref);
      return appResult(data);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_save_prefs',
  {
    description: 'Persist UI preferences across reloads.',
    inputSchema: z.object({
      layoutMode: z.enum(['auto', 'tabs', 'split']).optional(),
      sidebarOpen: z.boolean().optional(),
      sidebarWidth: z.number().int().min(210).max(420).optional(),
      projectSort: z.enum(['default', 'status', 'recent', 'name']).optional(),
      gitDiffMode: z.enum(['unified', 'split']).optional(),
      gitIgnoreWhitespace: z.boolean().optional(),
      gitAutoPush: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (patch) => {
    try {
      const state = await stateStore.updateUiPrefs(patch);
      return appResult({ uiPrefs: state.uiPrefs });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_get_sessions',
  {
    description:
      'Fetch live 1:1 segment-to-conversation bindings and recent project conversations for manual binding.',
    inputSchema: z.object({
      rootPath: z.string(),
      forceRefresh: z.boolean().optional(),
      includeProjectConversations: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, forceRefresh, includeProjectConversations }, extra) => {
    try {
      const resolved = await resolveDirectory(rootPath);
      if (!resolved) return appError(new Error(`无效的工作区目录：${rootPath}`));
      const wsData = await getLightweightWorkspaceForSessions(resolved);
      const result = await buildSessionContextForWorkspace(resolved, wsData, extra, {
        forceRefresh: Boolean(forceRefresh),
        includeProjectConversations: includeProjectConversations !== false,
      });
      return appResult(result);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_bind_segment_session',
  {
    description:
      'Bind a construction segment 1:1 to a conversation ID and optionally rename/tag the conversation.',
    inputSchema: z.object({
      rootPath: z.string(),
      segmentId: z.string(),
      stepId: z.number().int().optional(),
      segmentTitle: z.string().optional(),
      conversationId: z.string(),
      source: z.enum(['launched', 'manual']).optional(),
      renameTitle: z.boolean().optional(),
      pin: z.boolean().optional(),
      previousConversationId: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (
    {
      rootPath,
      segmentId,
      stepId,
      segmentTitle,
      conversationId,
      source = 'manual',
      renameTitle = false,
      pin,
      previousConversationId = '',
    },
    extra,
  ) => {
    try {
      const resolved = await resolveDirectory(rootPath);
      if (!resolved) return appError(new Error(`无效的工作区目录：${rootPath}`));

      const desiredTitle = buildSegmentSessionTitle(segmentId, segmentTitle || '');
      const desiredTags = buildSegmentSessionTags(segmentId);
      const shouldPin = typeof pin === 'boolean' ? pin : source === 'launched';
      let finalTitle = '';
      let renamed = false;
      let pinned = false;

      if (convClient.isAvailable()) {
        const existing = await convClient.getConversation(conversationId, { forceRefresh: true });
        const existingTitle = existing.ok ? existing.conversation?.annotationTitle || '' : '';
        const existingTags = existing.ok ? existing.conversation?.annotationTags || [] : [];
        const mergedTags = Array.from(new Set([...existingTags, ...desiredTags]));
        const annotations = { tags: mergedTags };
        if (renameTitle || !existingTitle) {
          annotations.title = desiredTitle;
        }
        if (shouldPin) {
          annotations.pinned = true;
        }
        const upd = await convClient.updateConversation(conversationId, annotations);
        if (upd.ok) {
          renamed = Boolean(annotations.title);
          pinned = Boolean(upd.conversation?.pinned ?? annotations.pinned);
          finalTitle = upd.conversation?.annotationTitle || annotations.title || existingTitle;
        } else {
          finalTitle = existingTitle;
        }
      }

      if (previousConversationId && previousConversationId !== conversationId) {
        await sessionStore.unbindSegment(resolved, segmentId, {
          dismissConversationId: previousConversationId,
        });
      }

      const { binding, reassignedFromSegmentId } = await sessionStore.bindSegment(resolved, {
        segmentId,
        stepId,
        segmentTitle: segmentTitle || '',
        conversationId,
        title: finalTitle || (renameTitle ? desiredTitle : ''),
        source,
      });

      const wsData = await getLightweightWorkspaceForSessions(resolved);
      const { sessionContext, projectConversations } = await buildSessionContextForWorkspace(
        resolved,
        wsData,
        extra,
        { forceRefresh: true, includeProjectConversations: true },
      );

      return appResult({
        binding,
        reassignedFromSegmentId,
        renamed,
        pinned,
        sessionContext,
        projectConversations,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_unbind_segment_session',
  {
    description: 'Unbind a segment from its associated conversation and suppress auto-rebinding for it.',
    inputSchema: z.object({
      rootPath: z.string(),
      segmentId: z.string(),
      conversationId: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, segmentId, conversationId }, extra) => {
    try {
      const resolved = await resolveDirectory(rootPath);
      if (!resolved) return appError(new Error(`无效的工作区目录：${rootPath}`));

      const { removed } = await sessionStore.unbindSegment(resolved, segmentId, {
        dismissConversationId: conversationId || '',
      });
      const wsData = await getLightweightWorkspaceForSessions(resolved);
      const { sessionContext, projectConversations } = await buildSessionContextForWorkspace(
        resolved,
        wsData,
        extra,
        { forceRefresh: true, includeProjectConversations: true },
      );
      return appResult({ removed, sessionContext, projectConversations });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_launch_segment_session',
  {
    description:
      'Create a dedicated conversation for a segment via Antigravity ConversationService and bind it 1:1 (fallback for cross-workspace or hosts without target=new sendMessage).',
    inputSchema: z.object({
      rootPath: z.string(),
      segmentId: z.string(),
      stepId: z.number().int(),
      stepTitle: z.string().optional(),
      segmentTitle: z.string().optional(),
      planDoc: z.string().nullable().optional(),
      readmePath: z.string().nullable().optional(),
      summary: z.string().optional(),
      branchName: z.string().optional(),
      stepBranchName: z.string().optional(),
      tasks: z
        .array(
          z.object({
            id: z.string(),
            plan: z.string().optional(),
          }),
        )
        .optional(),
      prompt: z.string().optional(),
      previousConversationId: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args, extra) => {
    try {
      const resolved = await resolveDirectory(args.rootPath);
      if (!resolved) return appError(new Error(`无效的工作区目录：${args.rootPath}`));
      if (!convClient.isAvailable()) {
        return appError(new Error('当前环境未暴露 Antigravity ConversationService，无法在服务端创建会话'));
      }

      const wsData = await getLightweightWorkspaceForSessions(resolved);
      const pre = await buildSessionContextForWorkspace(resolved, wsData, extra, {
        forceRefresh: false,
      });
      const targetProjectId = pre.sessionContext.targetProjectId;
      if (!targetProjectId) {
        return appError(
          new Error('尚未识别该工作区对应的 Antigravity 项目 ID，请先在对应工程下打开一次会话后再试'),
        );
      }

      const title = buildSegmentSessionTitle(args.segmentId, args.segmentTitle || '');
      const tags = buildSegmentSessionTags(args.segmentId);
      const promptText =
        (args.prompt && args.prompt.trim()) ||
        buildConstructionPrompt({
          segmentId: args.segmentId,
          segmentTitle: args.segmentTitle || '',
          stepId: args.stepId,
          stepTitle: args.stepTitle || '',
          planDoc: args.planDoc || null,
          readmePath: args.readmePath || null,
          summary: args.summary || '',
          branchName: args.branchName || '',
          stepBranchName: args.stepBranchName || '',
          tasks: args.tasks || [],
        });

      const created = await convClient.createConversation({
        projectId: targetProjectId,
        title,
        tags,
        promptText,
      });
      if (!created.ok || !created.conversation?.id) {
        return appError(new Error(created.error || '创建施工会话失败'));
      }

      // Pin newly launched construction session to the top of the left sidebar
      const pinUpd = await convClient.updateConversation(created.conversation.id, { pinned: true });
      const pinned = Boolean(pinUpd.ok && (pinUpd.conversation?.pinned ?? true));

      if (args.previousConversationId && args.previousConversationId !== created.conversation.id) {
        await sessionStore.unbindSegment(resolved, args.segmentId, {
          dismissConversationId: args.previousConversationId,
        });
      }

      const { binding } = await sessionStore.bindSegment(resolved, {
        segmentId: args.segmentId,
        stepId: args.stepId,
        segmentTitle: args.segmentTitle || '',
        conversationId: created.conversation.id,
        title: created.conversation.annotationTitle || title,
        source: 'launched',
      });

      const after = await buildSessionContextForWorkspace(resolved, wsData, extra, {
        forceRefresh: true,
        includeProjectConversations: true,
      });

      return appResult({
        conversationId: created.conversation.id,
        title: created.conversation.annotationTitle || title,
        pinned,
        binding,
        sessionContext: after.sessionContext,
        projectConversations: after.projectConversations,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_launch_step_session',
  {
    description:
      'Create a dedicated conversation for launching a whole step (/step-work <stepId>) via Antigravity ConversationService.',
    inputSchema: z.object({
      rootPath: z.string(),
      stepId: z.number().int(),
      stepTitle: z.string().optional(),
      stepBranchName: z.string().optional(),
      readmePath: z.string().nullable().optional(),
      summary: z.string().optional(),
      pendingSegments: z
        .array(
          z.object({
            id: z.string(),
            title: z.string().optional(),
          }),
        )
        .optional(),
      prompt: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args, extra) => {
    try {
      const resolved = await resolveDirectory(args.rootPath);
      if (!resolved) return appError(new Error(`无效的工作区目录：${args.rootPath}`));
      if (!convClient.isAvailable()) {
        return appError(new Error('当前环境未暴露 Antigravity ConversationService，无法在服务端创建会话'));
      }

      const wsData = await getLightweightWorkspaceForSessions(resolved);
      const pre = await buildSessionContextForWorkspace(resolved, wsData, extra, {
        forceRefresh: false,
      });
      const targetProjectId = pre.sessionContext.targetProjectId;
      if (!targetProjectId) {
        return appError(
          new Error('尚未识别该工作区对应的 Antigravity 项目 ID，请先在对应工程下打开一次会话后再试'),
        );
      }

      const title = buildStepSessionTitle(args.stepId, args.stepTitle || '');
      const tags = buildStepSessionTags(args.stepId);
      const promptText =
        (args.prompt && args.prompt.trim()) ||
        buildStepLaunchPrompt({
          stepId: args.stepId,
          stepTitle: args.stepTitle || '',
          stepBranchName: args.stepBranchName || '',
          readmePath: args.readmePath || '',
          summary: args.summary || '',
          pendingSegments: args.pendingSegments || [],
        });

      const created = await convClient.createConversation({
        projectId: targetProjectId,
        title,
        tags,
        promptText,
      });
      if (!created.ok || !created.conversation?.id) {
        return appError(new Error(created.error || '创建整步施工会话失败'));
      }

      const pinUpd = await convClient.updateConversation(created.conversation.id, { pinned: true });
      const pinned = Boolean(pinUpd.ok && (pinUpd.conversation?.pinned ?? true));

      const after = await buildSessionContextForWorkspace(resolved, wsData, extra, {
        forceRefresh: true,
        includeProjectConversations: false,
      });

      return appResult({
        conversationId: created.conversation.id,
        title: created.conversation.annotationTitle || title,
        pinned,
        sessionContext: after.sessionContext,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_copy_clipboard',
  {
    description:
      'Copy UTF-8 text to the local OS clipboard as a reliable fallback when sandboxed iframe clipboard APIs are blocked.',
    inputSchema: z.object({
      text: z.string().min(1).max(200_000),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ text }) => {
    try {
      const res = await writeSystemClipboard(text);
      if (!res.ok) {
        return appResult({ ok: false, error: res.error || '写入系统剪贴板失败' });
      }
      return appResult({ ok: true, method: res.method });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_pin_session',
  {
    description:
      'Pin or unpin a conversation in Antigravity left sidebar via ConversationService/UpdateConversation.',
    inputSchema: z.object({
      rootPath: z.string(),
      conversationId: z.string(),
      pinned: z.boolean().optional(),
      includeProjectConversations: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, conversationId, pinned = true, includeProjectConversations = false }, extra) => {
    try {
      const resolved = await resolveDirectory(rootPath);
      if (!resolved) return appError(new Error(`无效的工作区目录：${rootPath}`));

      const cid = String(conversationId || '').trim();
      if (!cid) return appError(new Error('缺少 conversationId'));

      if (!convClient.isAvailable()) {
        return appResult({
          ok: false,
          unavailable: true,
          conversationId: cid,
          pinned: false,
        });
      }

      const upd = await convClient.updateConversation(cid, { pinned: Boolean(pinned) });
      const wsData = await getLightweightWorkspaceForSessions(resolved);
      const refreshed = await buildSessionContextForWorkspace(resolved, wsData, extra, {
        forceRefresh: true,
        includeProjectConversations: Boolean(includeProjectConversations),
      });

      return appResult({
        ok: upd.ok,
        conversationId: cid,
        pinned: upd.ok ? Boolean(upd.conversation?.pinned ?? pinned) : false,
        error: upd.ok ? undefined : upd.error || '更新置顶状态失败',
        sessionContext: refreshed.sessionContext,
        projectConversations: refreshed.projectConversations,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

// ---------------------------------------------------------------------------
// Embedded Git Workbench App-Only Tools (mirrors agy-git + Steps link context)
// ---------------------------------------------------------------------------

server.registerTool(
  'steps_git_load',
  {
    description:
      'Load full Git workbench bundle (overview, working status, commit history, live state, auto-commit availability) for the active workspace.',
    inputSchema: z.object({
      rootPath: z.string(),
      ref: z.string().optional(),
      allBranches: z.boolean().optional(),
      search: z.string().optional(),
      filePath: z.string().optional(),
      historyLimit: z.number().int().min(10).max(200).optional(),
      watchFilePath: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, ref, allBranches, search, filePath, historyLimit, watchFilePath }) => {
    try {
      const repoRoot = await resolveRepoRoot(rootPath);
      const autoCommitAvailable = await autoCommitRunner.isAvailable();
      if (!repoRoot) {
        return appResult({
          isGitRepo: false,
          repoRoot: null,
          overview: null,
          status: null,
          history: { commits: [], hasMore: false, skip: 0 },
          repoState: null,
          autoCommitAvailable,
          autoCommitJob: null,
        });
      }

      const [overview, status, history, repoState] = await Promise.all([
        getRepoOverview(repoRoot),
        getWorkingStatus(repoRoot),
        getCommitHistory(repoRoot, {
          limit: historyLimit || 60,
          ref: ref || undefined,
          allBranches: allBranches ?? !ref,
          search: search || undefined,
          filePath: filePath || undefined,
          skip: 0,
        }),
        repoMonitor.inspect(repoRoot, {
          forceCheck: true,
          watchFilePath: watchFilePath || '',
        }),
      ]);

      return appResult({
        isGitRepo: true,
        repoRoot,
        overview,
        status,
        history,
        repoState,
        autoCommitAvailable,
        autoCommitJob: autoCommitRunner.getJob(repoRoot),
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_poll',
  {
    description: 'Lightweight live-change probe for the embedded Git workbench.',
    inputSchema: z.object({
      rootPath: z.string(),
      watchFilePath: z.string().optional(),
      forceCheck: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, watchFilePath, forceCheck }) => {
    try {
      const repoRoot = await resolveRepoRoot(rootPath);
      if (!repoRoot) {
        return appResult({ isGitRepo: false, repoRoot: null, repoState: null, autoCommitJob: null });
      }
      const repoState = await repoMonitor.inspect(repoRoot, {
        forceCheck: Boolean(forceCheck),
        watchFilePath: watchFilePath || '',
      });
      return appResult({
        isGitRepo: true,
        repoRoot,
        repoState,
        autoCommitJob: autoCommitRunner.getJob(repoRoot),
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_working_status',
  {
    description: 'Refresh repository overview and working-tree status.',
    inputSchema: z.object({
      rootPath: z.string(),
      includeOverview: z.boolean().optional(),
      watchFilePath: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, includeOverview = true, watchFilePath }) => {
    try {
      const repoRoot = (await resolveRepoRoot(rootPath)) || rootPath;
      const [overview, status, repoState] = await Promise.all([
        includeOverview ? getRepoOverview(repoRoot) : Promise.resolve(undefined),
        getWorkingStatus(repoRoot),
        repoMonitor.inspect(repoRoot, {
          forceCheck: true,
          watchFilePath: watchFilePath || '',
        }),
      ]);
      return appResult({
        ...(overview ? { overview } : {}),
        status,
        repoState,
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_working_diff',
  {
    description: 'Fetch parsed line-by-line diff for a local changed or untracked file.',
    inputSchema: z.object({
      rootPath: z.string(),
      filePath: z.string(),
      staged: z.boolean().optional(),
      untracked: z.boolean().optional(),
      origPath: z.string().optional(),
      ignoreWhitespace: z.boolean().optional(),
      contextLines: z.number().int().min(0).max(50).optional(),
      maxBytes: z.number().int().min(0).max(4 * 1024 * 1024).optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const diff = await getWorkingDiff(args.rootPath, args.filePath, args);
      return appResult(diff);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_history',
  {
    description: 'Fetch paginated commit history with optional ref, search, author, or file filter.',
    inputSchema: z.object({
      rootPath: z.string(),
      ref: z.string().optional(),
      allBranches: z.boolean().optional(),
      search: z.string().optional(),
      author: z.string().optional(),
      filePath: z.string().optional(),
      limit: z.number().int().min(1).max(300).optional(),
      skip: z.number().int().min(0).optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const history = await getCommitHistory(args.rootPath, args);
      return appResult(history);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_commit_detail',
  {
    description: 'Fetch full metadata, changed file list, and linked Steps/Segment/Task context for a commit.',
    inputSchema: z.object({
      rootPath: z.string(),
      hash: z.string(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, hash }) => {
    try {
      const detail = await getCommitDetail(rootPath, hash);
      let stepLink = null;
      try {
        const wsData = await getLightweightWorkspaceForSessions(rootPath);
        if (wsData?.found) {
          stepLink = await resolveCommitStepContext(rootPath, detail.commit, wsData, loadStepDetail);
        }
      } catch {
        // Non-fatal: commit detail still works without steps metadata
      }
      return appResult({ ...detail, stepLink });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_commit_file_diff',
  {
    description: 'Fetch parsed line-by-line diff for a single file within a commit.',
    inputSchema: z.object({
      rootPath: z.string(),
      hash: z.string(),
      filePath: z.string(),
      origPath: z.string().optional(),
      ignoreWhitespace: z.boolean().optional(),
      contextLines: z.number().int().min(0).max(50).optional(),
      maxBytes: z.number().int().min(0).max(4 * 1024 * 1024).optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const diff = await getCommitFileDiff(args.rootPath, args.hash, args.filePath, args);
      return appResult(diff);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_stage',
  {
    description: 'Stage selected files or all local changes.',
    inputSchema: z.object({
      rootPath: z.string(),
      paths: z.array(z.string()).optional(),
      all: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, paths, all }) => {
    try {
      const status = await stageFiles(rootPath, paths || [], Boolean(all));
      const root = status.repoPath || rootPath;
      repoMonitor.invalidate(root);
      const repoState = await repoMonitor.inspect(root, { forceCheck: true });
      return appResult({ status, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_unstage',
  {
    description: 'Unstage selected files or all staged changes.',
    inputSchema: z.object({
      rootPath: z.string(),
      paths: z.array(z.string()).optional(),
      all: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, paths, all }) => {
    try {
      const status = await unstageFiles(rootPath, paths || [], Boolean(all));
      const root = status.repoPath || rootPath;
      repoMonitor.invalidate(root);
      const repoState = await repoMonitor.inspect(root, { forceCheck: true });
      return appResult({ status, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_discard',
  {
    description: 'Discard working-tree changes or remove untracked files.',
    inputSchema: z.object({
      rootPath: z.string(),
      paths: z.array(z.string()),
      untracked: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, paths, untracked }) => {
    try {
      const status = await discardFiles(rootPath, paths, Boolean(untracked));
      const root = status.repoPath || rootPath;
      repoMonitor.invalidate(root);
      const repoState = await repoMonitor.inspect(root, { forceCheck: true });
      return appResult({ status, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_commit',
  {
    description: 'Create a commit from staged changes.',
    inputSchema: z.object({
      rootPath: z.string(),
      message: z.string(),
      amend: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, message, amend }) => {
    try {
      const res = await createCommit(rootPath, message, { amend: Boolean(amend) });
      const root = res.overview?.repoPath || rootPath;
      repoMonitor.invalidate(root);
      gitTracker.invalidate(root);
      const [history, repoState] = await Promise.all([
        getCommitHistory(root, { limit: 60, allBranches: true }),
        repoMonitor.inspect(root, { forceCheck: true }),
      ]);
      return appResult({ ...res, history, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_checkout',
  {
    description: 'Switch to a local Git branch.',
    inputSchema: z.object({
      rootPath: z.string(),
      branch: z.string(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, branch }) => {
    try {
      const res = await checkoutBranch(rootPath, branch);
      const root = res.overview?.repoPath || rootPath;
      repoMonitor.invalidate(root);
      gitTracker.invalidate(root);
      const [history, repoState] = await Promise.all([
        getCommitHistory(root, { limit: 60, allBranches: true }),
        repoMonitor.inspect(root, { forceCheck: true }),
      ]);
      return appResult({ ...res, history, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_stash',
  {
    description: 'Manage Git stashes (push, pop, apply, drop).',
    inputSchema: z.object({
      rootPath: z.string(),
      action: z.enum(['push', 'pop', 'apply', 'drop']),
      ref: z.string().optional(),
      message: z.string().optional(),
      includeUntracked: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, action, ref, message, includeUntracked }) => {
    try {
      const res = await stashAction(rootPath, action, { ref, message, includeUntracked });
      const root = res.overview?.repoPath || rootPath;
      repoMonitor.invalidate(root);
      const repoState = await repoMonitor.inspect(root, { forceCheck: true });
      return appResult({ ...res, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_push',
  {
    description: 'Push current local branch to its tracking upstream or default remote (non-force).',
    inputSchema: z.object({
      rootPath: z.string(),
      remote: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, remote }) => {
    try {
      const res = await pushBranch(rootPath, { remote });
      const root = res.overview?.repoPath || rootPath;
      repoMonitor.invalidate(root);
      gitTracker.invalidate(root);
      const [history, repoState] = await Promise.all([
        getCommitHistory(root, { limit: 60, allBranches: true }),
        repoMonitor.inspect(root, { forceCheck: true }),
      ]);
      return appResult({ ...res, history, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_merge_chain_preview',
  {
    description:
      'Dry-run preflight for Merge Chain (MR-style partial or full branch merge) without modifying the repository.',
    inputSchema: z.object({
      rootPath: z.string(),
      source: z.string().optional(),
      target: z.string().optional(),
      commit: z.string().optional(),
      ff: z.boolean().optional(),
      allowDiverged: z.boolean().optional(),
      message: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const preview = await previewMergeChain(args.rootPath, args);
      return appResult(preview);
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_merge_chain',
  {
    description:
      'Execute Merge Chain: merge commits up to cutoff into target branch, handle source branch deletion/advance, and optionally push target.',
    inputSchema: z.object({
      rootPath: z.string(),
      source: z.string().optional(),
      target: z.string(),
      commit: z.string().optional(),
      message: z.string().optional(),
      ff: z.boolean().optional(),
      allowDiverged: z.boolean().optional(),
      keepSource: z.boolean().optional(),
      push: z.boolean().optional(),
      deleteSource: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const res = await executeMergeChain(args.rootPath, args);
      const root = res.overview?.repoPath || args.rootPath;
      repoMonitor.invalidate(root);
      gitTracker.invalidate(root);
      const repoState = await repoMonitor.inspect(root, { forceCheck: true });
      return appResult({ ...res, repoState });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_auto_commit_start',
  {
    description:
      'Start a background headless AI auto-commit (/auto-commit split) job via local agy CLI for surfaces without host conversation messaging.',
    inputSchema: z.object({
      rootPath: z.string(),
      split: z.boolean().optional(),
      push: z.boolean().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath, split = true, push = false }) => {
    try {
      const root = await resolveRepoRoot(rootPath);
      if (!root) {
        return appError(new Error(`不是有效的 Git 仓库：${rootPath}`));
      }
      const [overview, status] = await Promise.all([
        getRepoOverview(root),
        getWorkingStatus(root),
      ]);
      if (status.counts.total === 0) {
        return appError(new Error('当前工作区干净，暂无待提交变更'));
      }
      if (status.counts.conflicted > 0) {
        return appError(new Error(`当前存在 ${status.counts.conflicted} 个未解决合并冲突，请先解决冲突后再自动提交`));
      }
      const job = await autoCommitRunner.start({
        repoPath: root,
        branch: overview.branch,
        beforeHead: overview.headFullHash || overview.headHash || '',
        split: Boolean(split),
        push: Boolean(push),
      });
      return appResult({ job });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_auto_commit_status',
  {
    description: 'Check headless auto-commit availability and current job status for a repository.',
    inputSchema: z.object({
      rootPath: z.string(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath }) => {
    try {
      const root = (await resolveRepoRoot(rootPath)) || rootPath;
      const available = await autoCommitRunner.isAvailable();
      return appResult({
        available,
        job: autoCommitRunner.getJob(root),
      });
    } catch (err) {
      return appError(err);
    }
  },
);

server.registerTool(
  'steps_git_auto_commit_cancel',
  {
    description: 'Cancel a running background headless auto-commit job.',
    inputSchema: z.object({
      rootPath: z.string(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ rootPath }) => {
    try {
      const root = (await resolveRepoRoot(rootPath)) || rootPath;
      return appResult(autoCommitRunner.cancel(root));
    } catch (err) {
      return appError(err);
    }
  },
);

const transport = new StdioServerTransport();
const cleanup = () => {
  stepsMonitor.closeAll();
  repoMonitor.closeAll();
  autoCommitRunner.dispose();
};
process.once('exit', cleanup);
process.once('SIGINT', cleanup);
process.once('SIGTERM', cleanup);
try {
  server.server.onclose = cleanup;
} catch {
  // Ignore
}
await server.connect(transport);
