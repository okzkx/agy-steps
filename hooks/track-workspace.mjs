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

  if (
    payload.hookEventName === 'PreInvocation' &&
    typeof payload.invocationNum === 'number' &&
    payload.invocationNum > 0
  ) {
    process.stdout.write('{}');
    return;
  }

  const conversationId =
    typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
  const projectId = (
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

  if (workspacePath) {
    const now = Date.now();
    const record = {
      conversationId,
      projectId,
      workspacePath: path.resolve(workspacePath),
      workspacePaths: workspacePaths.map((p) => path.resolve(p)),
      updatedAt: now,
    };

    if (artifactDir) {
      const markerPath = path.join(artifactDir, 'scratch', '.agy-steps-workspace.json');
      await fs.mkdir(path.dirname(markerPath), { recursive: true }).catch(() => {});
      await fs.writeFile(markerPath, JSON.stringify(record), 'utf8').catch(() => {});
    }

    const dataDir = getDataDir();
    const mapPath = path.join(dataDir, 'conv-workspaces.json');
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

    map.latest = record;
    if (conversationId) {
      map.byConversation[conversationId] = {
        projectId: projectId || undefined,
        workspacePath: record.workspacePath,
        workspacePaths: record.workspacePaths,
        updatedAt: now,
      };
    }
    if (projectId) {
      map.byProjectId[projectId] = {
        workspacePath: record.workspacePath,
        workspacePaths: record.workspacePaths,
        updatedAt: now,
      };
    }

    const entries = Object.entries(map.byConversation);
    if (entries.length > 200) {
      entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      map.byConversation = Object.fromEntries(entries.slice(0, 200));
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
