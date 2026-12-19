#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function getDataDir() {
  const fromEnv = (process.env.PLUGIN_DATA || process.env.AGY_STEPS_DATA_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), '.gemini', 'config', 'agy-steps-data');
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

const LS_FETCH_TIMEOUT_MS = 750;
const PROJECT_SYNC_TTL_MS = 15000;

function normalizeRunHintFromLsState(rawState) {
  const s = String(rawState || '').toUpperCase().trim();
  if (s === 'RUN_STATE_RUNNING' || s === 'RUNNING') return 'running';
  if (s === 'RUN_STATE_CANCELLING' || s === 'CANCELLING') return 'cancelling';
  if (s === 'RUN_STATE_IDLE' || s === 'IDLE') return 'idle';
  return '';
}

function parseIsoMs(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function parseLsConversation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const conv = raw.conversation && typeof raw.conversation === 'object' ? raw.conversation : raw;
  const id = typeof conv.id === 'string' ? conv.id.trim() : '';
  if (!id) return null;
  const meta = conv.metadata && typeof conv.metadata === 'object' ? conv.metadata : {};
  const ann = conv.annotations && typeof conv.annotations === 'object' ? conv.annotations : {};
  const st = conv.state && typeof conv.state === 'object' ? conv.state : {};
  return {
    id,
    projectId: typeof meta.projectId === 'string' ? meta.projectId.trim() : '',
    title: typeof ann.title === 'string' ? ann.title.trim() : '',
    summary: typeof st.summary === 'string' ? st.summary.trim() : '',
    pinned: Boolean(ann.pinned),
    archived: Boolean(ann.archived),
    runHint: normalizeRunHintFromLsState(st.runState),
    createdAt: parseIsoMs(meta.createTime),
    updatedAt: parseIsoMs(st.updateTime) || parseIsoMs(meta.createTime),
  };
}

async function callLsConversationApi(method, body, timeoutMs = LS_FETCH_TIMEOUT_MS) {
  const addr = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!addr || !csrf || typeof fetch !== 'function') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(body || {}),
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readConvMap(mapPath) {
  let map = { latest: null, byConversation: {}, byProjectId: {} };
  try {
    const existing = JSON.parse(await fs.readFile(mapPath, 'utf8'));
    if (existing && typeof existing === 'object') {
      map = {
        latest: existing.latest || null,
        byConversation:
          existing.byConversation && typeof existing.byConversation === 'object'
            ? existing.byConversation
            : {},
        byProjectId:
          existing.byProjectId && typeof existing.byProjectId === 'object'
            ? existing.byProjectId
            : {},
      };
    }
  } catch {
    // Fresh map
  }
  return map;
}

async function main() {
  const raw = await readStdin();
  if (!raw) {
    process.stdout.write('{}');
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write('{}');
    return;
  }

  const conversationId =
    typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
  const hasLsApi = Boolean(
    String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim() &&
      String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim(),
  );
  const isFollowupPreInvocation =
    payload.hookEventName === 'PreInvocation' &&
    typeof payload.invocationNum === 'number' &&
    payload.invocationNum > 0;

  if (isFollowupPreInvocation && (!hasLsApi || !conversationId || payload.invocationNum > 3)) {
    process.stdout.write('{}');
    return;
  }

  const payloadTitle = (
    (typeof payload.conversationTitle === 'string' ? payload.conversationTitle : '') ||
    (typeof payload.title === 'string' ? payload.title : '')
  ).trim();
  const projectIdFromPayloadOrEnv = (
    (typeof payload.projectId === 'string' ? payload.projectId : '') ||
    process.env.ANTIGRAVITY_PROJECT_ID ||
    ''
  ).trim();
  const workspacePaths = Array.isArray(payload.workspacePaths)
    ? payload.workspacePaths.filter((p) => typeof p === 'string' && p.trim())
    : [];
  const cwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
  const workspacePath = workspacePaths[0] || cwd;
  const artifactDir =
    typeof payload.artifactDirectoryPath === 'string' ? payload.artifactDirectoryPath.trim() : '';
  const hookEventName =
    typeof payload.hookEventName === 'string' ? payload.hookEventName.trim() : '';
  const rawUserInput =
    typeof payload.lastUserInput === 'string' ? payload.lastUserInput.trim() : '';
  const lastUserInput = rawUserInput.length > 240 ? rawUserInput.slice(0, 240) : rawUserInput;

  const detectSegmentId = (text) => {
    const s = String(text || '').trim();
    if (!s) return '';
    const patterns = [
      /\/step-(?:work|finish)\b[^\r\n]*?(?:^|[\s:：#])(\d+\.\d+)(?!\.\d)\b/i,
      /\/branch-execute\b[^\r\n]*?\bbranch=(?:goal|step|seg|segment|feat|fix)\/(\d+\.\d+)(?!\.\d)\b/i,
      /\bbranch=(?:goal|step|seg|segment|feat|fix)\/(\d+\.\d+)(?!\.\d)\b/i,
      /\/branch-execute\b[^\r\n]*?(?:[\/\\](\d+\.\d+)-|(?:^|[\s:：#])(\d+\.\d+)(?!\.\d)\b)/i,
      /\/plan-execute\s+(\d+\.\d+)(?!\.\d)\b/i,
      /\b(?:branch|plan)[\s_-]+execute\b[^\r\n]*?(?:goal\/|step\/|中步骤\s*|分段\s*|段\s*)?(\d+\.\d+)(?!\.\d)\b/i,
      /\b(?:step|goal)\/(\d+\.\d+)(?!\.\d)\b/i,
      /(?:中步骤（分段）|中步骤|施工分段|施工|分段|segment)\s*[:：#]?\s*(\d+\.\d+)(?!\.\d)\b/i,
    ];
    for (const re of patterns) {
      const m = s.match(re);
      const hit = m ? m[1] || m[2] : '';
      if (hit) return hit;
    }
    return '';
  };

  if (workspacePath) {
    const dataDir = getDataDir();
    const mapPath = path.join(dataDir, 'conv-workspaces.json');
    const map = await readConvMap(mapPath);
    const prev = conversationId ? map.byConversation[conversationId] || {} : {};

    // For follow-up PreInvocation ticks (invocationNum 1..3), only run when title is still missing
    if (isFollowupPreInvocation && prev.title) {
      process.stdout.write('{}');
      return;
    }

    let lsConv = null;
    if (hasLsApi && conversationId) {
      const rawConv = await callLsConversationApi('GetConversation', { conversationId });
      lsConv = parseLsConversation(rawConv);
    }

    const now = Date.now();
    const effectiveProjectId =
      lsConv?.projectId || projectIdFromPayloadOrEnv || prev.projectId || '';
    const record = {
      conversationId,
      projectId: effectiveProjectId,
      workspacePath: path.resolve(workspacePath),
      workspacePaths: workspacePaths.map((p) => path.resolve(p)),
      updatedAt: now,
    };

    if (artifactDir) {
      const markerPath = path.join(artifactDir, 'scratch', '.agy-steps-workspace.json');
      await fs.mkdir(path.dirname(markerPath), { recursive: true }).catch(() => {});
      await fs.writeFile(markerPath, JSON.stringify(record), 'utf8').catch(() => {});
    }

    map.latest = record;
    if (conversationId) {
      const firstUserInput = prev.firstUserInput || lastUserInput || '';
      const effectiveLastInput = lastUserInput || prev.lastUserInput || '';
      const effectiveTitle = lsConv?.title || payloadTitle || prev.title || '';
      const effectiveLsSummary = lsConv?.summary || prev.lsSummary || '';
      const detectedSegmentId =
        prev.detectedSegmentId ||
        detectSegmentId(firstUserInput) ||
        detectSegmentId(effectiveLsSummary) ||
        detectSegmentId(effectiveTitle) ||
        detectSegmentId(effectiveLastInput) ||
        '';
      let runHint = prev.runHint || 'idle';
      if (hookEventName === 'PreInvocation') runHint = 'running';
      else if (hookEventName === 'Stop') runHint = 'idle';
      else if (hookEventName === 'SessionStart') runHint = lastUserInput ? 'running' : 'idle';
      else if (lsConv?.runHint) runHint = lsConv.runHint;

      map.byConversation[conversationId] = {
        projectId: effectiveProjectId || undefined,
        workspacePath: record.workspacePath,
        workspacePaths: record.workspacePaths,
        title: effectiveTitle || undefined,
        lsSummary: effectiveLsSummary || undefined,
        firstUserInput: firstUserInput || undefined,
        lastUserInput: effectiveLastInput || undefined,
        detectedSegmentId: detectedSegmentId || undefined,
        pinned: typeof lsConv?.pinned === 'boolean' ? lsConv.pinned : prev.pinned,
        archived: typeof lsConv?.archived === 'boolean' ? lsConv.archived : prev.archived,
        lastHookEvent: hookEventName || prev.lastHookEvent || undefined,
        runHint,
        createdAt:
          typeof prev.createdAt === 'number'
            ? prev.createdAt
            : lsConv?.createdAt || now,
        updatedAt: now,
      };
    }

    if (effectiveProjectId) {
      const prevProj = map.byProjectId[effectiveProjectId] || {};
      const shouldSyncProject =
        hasLsApi &&
        !isFollowupPreInvocation &&
        (hookEventName === 'Stop' ||
          hookEventName === 'SessionStart' ||
          now - (prevProj.syncedAt || 0) > PROJECT_SYNC_TTL_MS);

      let syncedAt = prevProj.syncedAt || 0;
      if (shouldSyncProject) {
        const listed = await callLsConversationApi(
          'ListConversations',
          { projectId: effectiveProjectId, pageSize: 50, includeArchived: false },
          900,
        );
        const rawConvs = Array.isArray(listed?.conversations) ? listed.conversations : [];
        if (rawConvs.length > 0) {
          syncedAt = now;
          for (const rawItem of rawConvs) {
            const parsed = parseLsConversation(rawItem);
            if (!parsed) continue;
            const existing = map.byConversation[parsed.id] || {};
            const isSelf = parsed.id === conversationId;
            const mergedTitle = parsed.title || existing.title || '';
            const mergedSummary = parsed.summary || existing.lsSummary || '';
            const mergedSeg =
              existing.detectedSegmentId ||
              detectSegmentId(existing.firstUserInput) ||
              detectSegmentId(mergedSummary) ||
              detectSegmentId(mergedTitle) ||
              '';
            map.byConversation[parsed.id] = {
              ...existing,
              projectId: parsed.projectId || effectiveProjectId,
              workspacePath: existing.workspacePath || record.workspacePath,
              workspacePaths:
                Array.isArray(existing.workspacePaths) && existing.workspacePaths.length > 0
                  ? existing.workspacePaths
                  : record.workspacePaths,
              title: mergedTitle || undefined,
              lsSummary: mergedSummary || undefined,
              detectedSegmentId: mergedSeg || undefined,
              pinned: parsed.pinned,
              archived: parsed.archived,
              runHint: isSelf ? existing.runHint : parsed.runHint || existing.runHint || 'idle',
              createdAt:
                typeof existing.createdAt === 'number' && existing.createdAt > 0
                  ? existing.createdAt
                  : parsed.createdAt || now,
              updatedAt: isSelf
                ? existing.updatedAt || now
                : Math.max(existing.updatedAt || 0, parsed.updatedAt || 0) || now,
            };
          }
        }
      }

      map.byProjectId[effectiveProjectId] = {
        workspacePath: record.workspacePath,
        workspacePaths: record.workspacePaths,
        syncedAt: syncedAt || undefined,
        updatedAt: now,
      };
    }

    const entries = Object.entries(map.byConversation);
    if (entries.length > 300) {
      entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      map.byConversation = Object.fromEntries(entries.slice(0, 300));
    }
    const projectEntries = Object.entries(map.byProjectId);
    if (projectEntries.length > 100) {
      projectEntries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      map.byProjectId = Object.fromEntries(projectEntries.slice(0, 100));
    }

    await fs.mkdir(dataDir, { recursive: true }).catch(() => {});
    const tmpPath = `${mapPath}.${process.pid}.tmp`;
    await fs
      .writeFile(tmpPath, JSON.stringify(map, null, 2), 'utf8')
      .then(() => fs.rename(tmpPath, mapPath))
      .catch(async () => {
        await fs.writeFile(mapPath, JSON.stringify(map, null, 2), 'utf8').catch(() => {});
        await fs.rm(tmpPath, { force: true }).catch(() => {});
      });
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
