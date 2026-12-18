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
  discoverStepsRoot,
  loadStepDetail,
  loadStepsWorkspace,
  normalizePathKey,
  readLocalAsset,
  readWorkspaceDoc,
  resolveDirectory,
  scanSubfolders,
} from './steps-engine.mjs';
import { StepsMonitor } from './steps-monitor.mjs';
import { GitTracker } from './git-tracker.mjs';
import {
  ConversationServiceClient,
  SegmentSessionStore,
  buildConstructionPrompt,
  buildSegmentSessionTags,
  buildSegmentSessionTitle,
  resolveWorkspaceSessions,
} from './session-store.mjs';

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
const transcriptInferenceCache = new Map();
const convProjectIdCache = new Map();
const workspaceSegmentsCache = new Map();
let rootsRevision = 0;

function cacheWorkspaceSegments(rootPath, stepsSignature, wsData) {
  if (!rootPath || !wsData?.found) return;
  const key = normalizePathKey(rootPath);
  workspaceSegmentsCache.set(key, {
    signature: stepsSignature || '',
    found: true,
    steps: (wsData.steps || []).map((s) => ({
      id: s.id,
      title: s.title,
      segments: (s.segments || []).map((g) => ({
        id: g.id,
        title: g.title,
        status: g.status,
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

async function buildWorkspaceList(state, clientRoots, convMap = null) {
  const pinnedSet = new Set(state.pinnedWorkspaces.map(normalizePathKey));
  const byKey = new Map();

  const upsert = (entry) => {
    const key = normalizePathKey(entry.path);
    const existing = byKey.get(key);
    if (existing) {
      existing.isWorkspaceRoot = existing.isWorkspaceRoot || Boolean(entry.isWorkspaceRoot);
      existing.isPinned = existing.isPinned || pinnedSet.has(key);
      if (entry.lastOpened && (!existing.lastOpened || entry.lastOpened > existing.lastOpened)) {
        existing.lastOpened = entry.lastOpened;
      }
      return;
    }
    byKey.set(key, {
      path: path.resolve(entry.path),
      name: entry.name || path.basename(entry.path) || entry.path,
      isWorkspaceRoot: Boolean(entry.isWorkspaceRoot),
      isPinned: pinnedSet.has(key),
      lastOpened: entry.lastOpened || 0,
      hasSteps: false,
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

  const list = Array.from(byKey.values());
  await Promise.all(
    list.map(async (item) => {
      item.hasSteps = Boolean(await discoverStepsRoot(item.path));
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
  const workspaces = includeWorkspaceList
    ? await buildWorkspaceList(latestState, clientRoots, convMap)
    : [];

  return {
    activeRoot,
    workspaces,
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
      'Open the interactive development steps roadmap panel in the side pane or global sidebar view to browse completed, in-progress, and planned steps/segments, bug fixes ledger, external extension backlog, and each step design plans & research notes.',
    inputSchema: z.object({
      rootPath: z
        .string()
        .optional()
        .describe('Local workspace directory path (defaults to active Antigravity workspace).'),
      tab: z
        .enum(['roadmap', 'fixes', 'extensions', 'docs'])
        .optional()
        .describe('Initial view tab: roadmap, fixes, extensions, or docs.'),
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
      const { activeRoot, workspaces, state, resolution, convMeta, convMap } =
        await resolveDefaultWorkspace(args?.rootPath, extra);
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

      const boundSessionCount = Object.keys(sessionContext.sessionsBySegment || {}).length;
      const activeGitBranchSeg = gitContext?.isGitRepo
        ? Object.values(gitContext.segmentsById || {}).find((g) => g.awaitingMerge && g.isCurrent) ||
          Object.values(gitContext.segmentsById || {}).find((g) => g.awaitingMerge) ||
          Object.values(gitContext.segmentsById || {}).find((g) => g.isCurrent)
        : null;
      const summary = data.found
        ? [
            `已打开开发步骤面板：${data.roadmap.project}（${activeRoot}）`,
            `步骤进度：${data.stats.completedSteps}/${data.stats.totalSteps} 已完成 · ${data.stats.inProgressSteps} 进行中 · ${data.stats.plannedSteps} 已计划（分段 ${data.stats.completedSegments}/${data.stats.totalSegments}）`,
            data.stats.nextFocus
              ? `下一推进段：${data.stats.nextFocus.segmentId} ${data.stats.nextFocus.segmentTitle}`
              : '',
            activeGitBranchSeg
              ? `关联未合入分支：${activeGitBranchSeg.branchName}（分段 ${activeGitBranchSeg.segmentId}${activeGitBranchSeg.aheadCount > 0 ? `，领先 ${gitContext.baseBranch || '主干'} ${activeGitBranchSeg.aheadCount} 笔提交，待 /merge-chain` : ''}）`
              : '',
            boundSessionCount > 0 ? `已关联施工会话：${boundSessionCount} 个分段` : '',
            `待修复清单：${data.stats.openFixes} 项未修复（${data.stats.partialFixes} 部分闭环，${data.stats.closedFixes} 已关闭）`,
            `外置拓展需求：${data.stats.totalExtensions} 项 ｜ 设计与调研文档：${data.docsHub.items.length} 篇`,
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
          uiPrefs: state.uiPrefs,
          scanRoots: state.scanRoots,
          suggestedScanDir: path.dirname(activeRoot),
          initialTab: args?.tab || 'roadmap',
          initialStepId: args?.stepId ?? null,
          initialSegmentId: args?.segmentId || null,
          initialDocPath: args?.docPath || null,
          initialFilter: args?.filter || 'all',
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
      const { activeRoot, resolution, convMeta, convMap } = await resolveDefaultWorkspace(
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
          watchDirs.push(found.absPath);
          const notesCand = path.resolve(found.absPath, '../笔记');
          if (fsSync.existsSync(notesCand)) watchDirs.push(notesCand);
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
        }
      }

      return appResult({ activeRoot, resolution, monitorState, sessionContext, gitContext });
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
      const { activeRoot, workspaces, state, resolution, convMeta, convMap } =
        await resolveDefaultWorkspace(rootPath, extra, {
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

      return appResult({
        activeRoot,
        resolution,
        monitorState,
        sessionContext,
        gitContext,
        ...(isLight ? {} : { workspaces }),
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
    description: 'List, add, pin, or scan local workspaces for development steps.',
    inputSchema: z.object({
      addPath: z.string().optional(),
      togglePinPath: z.string().optional(),
      scanDir: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      let state = await stateStore.load();
      let addedPath = null;
      let scannedFolders = [];

      if (args.addPath) {
        const resolved = await resolveDirectory(args.addPath);
        if (!resolved) return appError(new Error(`不是有效的本地目录：${args.addPath}`));
        state = await stateStore.recordOpenedWorkspace(resolved);
        addedPath = resolved;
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
      const workspaces = await buildWorkspaceList(state, clientRoots, convMap);
      return appResult({
        workspaces,
        addedPath,
        scannedFolders,
        scanRoots: state.scanRoots,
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

const transport = new StdioServerTransport();
const cleanup = () => {
  stepsMonitor.closeAll();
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
