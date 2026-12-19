import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizePathKey } from './steps-engine.mjs';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_RECENT_COMMITS = 600;
const MAX_MERGE_COMMITS = 250;
const MAX_ACTIVE_BRANCH_DETAILS = 12;
const MAX_BRANCH_COMMITS = 40;
const MAX_CACHE_ENTRIES = 16;

export function buildDefaultStepBranch(stepId) {
  const id = stepId != null ? String(stepId).trim() : '';
  return id ? `step/${id}` : '';
}

export function buildDefaultSegmentBranch(segmentId) {
  const id = String(segmentId || '').trim();
  return id ? `step/${id}` : '';
}

export function isActiveUnmergedBranch(brMatch, ahead, mergeCommit, compareBranch = '', baseBranch = '') {
  if (!brMatch?.branch?.name) return false;
  if (compareBranch && brMatch.branch.name === compareBranch) return false;
  if (baseBranch && brMatch.branch.name === baseBranch) return false;
  const aheadCount = ahead?.aheadCount || 0;
  // Even if an older mergeCommit exists, a living local branch with new unmerged commits is active
  if (aheadCount > 0) return true;
  if (mergeCommit) return false;
  if (brMatch.branch.isCurrent) return true;
  return false;
}

export function extractStepIdFromBranch(branchName, validStepIds = null) {
  const name = String(branchName || '').trim();
  if (!name) return null;

  const patterns = [
    { re: /^step\/(\d+)(?!\.\d)$/i, priority: 100 },
    { re: /^step\/(\d+)(?!\.\d)[-_]/i, priority: 96 },
    { re: /^goal\/(\d+)(?!\.\d)$/i, priority: 92 },
    { re: /^goal\/(\d+)(?!\.\d)[-_]/i, priority: 88 },
    { re: /^(?:milestone|stage|phase)\/(\d+)(?!\.\d)(?:$|[-_])/i, priority: 82 },
  ];

  for (const { re, priority } of patterns) {
    const m = name.match(re);
    if (m && m[1]) {
      const stepId = parseInt(m[1], 10);
      if (Number.isInteger(stepId) && (!validStepIds || validStepIds.size === 0 || validStepIds.has(stepId))) {
        return { stepId, priority };
      }
    }
  }
  return null;
}

export function extractSegmentIdFromBranch(branchName, validSegmentIds) {
  const name = String(branchName || '').trim();
  if (!name) return null;

  const patterns = [
    { re: /^step\/(\d+\.\d+)(?!\.\d)$/i, priority: 100 },
    { re: /^goal\/(\d+\.\d+)(?!\.\d)$/i, priority: 98 },
    { re: /^step\/(\d+\.\d+)(?!\.\d)[-_\/]/i, priority: 96 },
    { re: /^goal\/(\d+\.\d+)(?!\.\d)[-_\/]/i, priority: 95 },
    { re: /^(?:seg|segment|feat|fix|task|work)\/(\d+\.\d+)(?!\.\d)(?:$|[-_\/])/i, priority: 92 },
    { re: /(?:^|\/)(\d+\.\d+)(?!\.\d)(?:$|[-_])/i, priority: 84 },
  ];

  for (const { re, priority } of patterns) {
    const m = name.match(re);
    if (m && m[1]) {
      if (!validSegmentIds || validSegmentIds.size === 0 || validSegmentIds.has(m[1])) {
        return { segmentId: m[1], priority };
      }
    }
  }
  return null;
}

export function extractTaskIdsFromCommitSubject(subject, validSegmentIds = null) {
  const text = String(subject || '').trim();
  if (!text) return [];

  const found = [];
  const seen = new Set();

  const pushIfValid = (id) => {
    if (!id || seen.has(id)) return;
    const parts = id.split('.');
    if (parts.length !== 3) return;
    const segId = `${parts[0]}.${parts[1]}`;
    if (validSegmentIds && validSegmentIds.size > 0 && !validSegmentIds.has(segId)) {
      return;
    }
    seen.add(id);
    found.push(id);
  };

  // 1. Conventional Commit scope: type(13.12.1): ... or type(13.12.1, 13.12.2): ...
  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  if (ccMatch) {
    const scopeText = (ccMatch[2] || '').trim();
    const descText = (ccMatch[3] || '').trim();
    if (scopeText) {
      const scopeRe = /(?<![\d.a-zA-Z])(\d+\.\d+\.\d+)(?![\d.])/g;
      let m;
      while ((m = scopeRe.exec(scopeText)) !== null) {
        pushIfValid(m[1]);
      }
      // If scope explicitly names N.M.K task(s), treat scope as authoritative
      if (found.length > 0) return found;
      // If scope is a segment-level N.M (e.g. docs(13.10): 补齐 13.10.1～13.10.4), only allow explicit leading task prefix
      if (/^\d+\.\d+$/.test(scopeText)) {
        if (/^[\[(【]?\d+\.\d+\.\d+[\])】]?\s*[～~—–-]\s*\d+\.\d+\.\d+/.test(descText)) {
          return found;
        }
        const leading = descText.match(/^[\[(【]?(\d+\.\d+\.\d+)(?![\d.])[\])】]?(?:\s*[:：—\-]|\s+(?![～~—–-]))/);
        if (leading && leading[1]) {
          pushIfValid(leading[1]);
        }
        return found;
      }
    }
    // Otherwise inspect description after stripping ranges like "13.10.1～13.10.4" or "13.10.1-13.10.4"
    const cleanedDesc = descText.replace(/\d+\.\d+\.\d+\s*[～~—–-]\s*\d+\.\d+\.\d+/g, ' ');
    const descRe = /(?<![\d.a-zA-Z])(\d+\.\d+\.\d+)(?![\d.])/g;
    let dm;
    while ((dm = descRe.exec(cleanedDesc)) !== null) {
      pushIfValid(dm[1]);
    }
    return found;
  }

  // 2. Non-CC subject: strip ranges first, then match standalone N.M.K (rejecting version prefixes like v1.2.3)
  const cleaned = text.replace(/\d+\.\d+\.\d+\s*[～~—–-]\s*\d+\.\d+\.\d+/g, ' ');
  const generalRe = /(?<![\d.a-zA-Z])(\d+\.\d+\.\d+)(?![\d.])/g;
  let gm;
  while ((gm = generalRe.exec(cleaned)) !== null) {
    pushIfValid(gm[1]);
  }

  return found;
}

export function extractStepIdFromMergeSubject(subject, validStepIds = null) {
  const text = String(subject || '').trim();
  if (!text) return null;

  const isValidStep = (n) =>
    Number.isInteger(n) && n >= 0 && (!validStepIds || validStepIds.size === 0 || validStepIds.has(n));

  // Default Git merge commit message: Merge branch 'step/1' or Merge branch 'goal/1'
  const gitMergeMatch = text.match(/^Merge\s+(?:remote-tracking\s+)?branch\s+['"](?:[^/'"]+\/)?(?:step|goal)\/(\d+)(?:[-_][^'"]*)?['"]/i);
  if (gitMergeMatch) {
    const stepId = parseInt(gitMergeMatch[1], 10);
    if (isValidStep(stepId)) {
      return { stepId, priority: 90, isDocs: false };
    }
  }

  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  const commitType = ccMatch ? ccMatch[1].toLowerCase() : '';
  const scopeText = ccMatch ? (ccMatch[2] || '').trim() : '';
  const descText = ccMatch ? (ccMatch[3] || '').trim() : text;
  const isDocs = commitType === 'docs';

  // Reject explicit N.M or N.M.K scopes
  if (/^\d+\.\d+(?:\.\d+)?$/.test(scopeText)) {
    return null;
  }

  // 1. Explicit step scope: feat(step-1): ... / feat(step/1): ... / feat(步骤1): ... / feat(步骤 1): ...
  const stepScopeMatch = scopeText.match(/^(?:step[-_/]?|步骤\s*)(\d+)$/i);
  if (stepScopeMatch) {
    const stepId = parseInt(stepScopeMatch[1], 10);
    if (isValidStep(stepId)) {
      if (isDocs && /^(?:立案|规划|登记|启动)/.test(descText)) return null;
      return { stepId, priority: isDocs ? 92 : 100, isDocs };
    }
  }

  // 2. Bare integer scope: feat(1): 步骤 1 ... (must not be a docs planning commit)
  if (/^\d+$/.test(scopeText)) {
    const stepId = parseInt(scopeText, 10);
    if (isValidStep(stepId)) {
      if (isDocs && (!/(?:收官|完成|合入)/.test(descText) || /^(?:立案|规划|登记|启动)/.test(descText))) {
        return null;
      }
      return { stepId, priority: isDocs ? 88 : 96, isDocs };
    }
  }

  // Exclude multi-step planning/registration docs
  const planningScope = /^(?:开发步骤|路线图|文档|文档重构|规范|登记处|外置拓展|笔记)$/.test(scopeText);
  if (isDocs && planningScope) {
    return null;
  }

  // Strip ranges like 步骤 1～3 or 步骤 1-3
  const cleanedDesc = descText.replace(/步骤\s*\d+\s*[～~—–-]\s*(?:步骤\s*)?\d+/g, ' ');
  if (/^(?:立案|规划|登记|启动)/.test(cleanedDesc)) {
    return null;
  }

  // 3. Description explicitly names "步骤 N ... 收官/全段/合入/完成" (and does not target a single N.M)
  if (!/(?<![\d.a-zA-Z])\d+\.\d+(?![\d.])/.test(cleanedDesc)) {
    const stepDescMatch = cleanedDesc.match(/步骤\s*(\d+)(?!\.\d)[^\r\n]*(?:收官|全段|合入|完成)/);
    if (stepDescMatch) {
      const stepId = parseInt(stepDescMatch[1], 10);
      if (isValidStep(stepId)) {
        return { stepId, priority: isDocs ? 82 : 88, isDocs };
      }
    }
  }

  return null;
}

export function extractSegmentIdFromMergeSubject(subject, validSegmentIds = null) {
  const text = String(subject || '').trim();
  if (!text) return null;

  const isValidSeg = (id) =>
    Boolean(id && /^\d+\.\d+$/.test(id) && (!validSegmentIds || validSegmentIds.size === 0 || validSegmentIds.has(id)));

  // Default Git merge commit message: Merge branch 'step/1.2' or Merge branch 'goal/1.2'
  const gitMergeMatch = text.match(/^Merge\s+(?:remote-tracking\s+)?branch\s+['"](?:[^/'"]+\/)?(?:step|goal|seg|segment)\/(\d+\.\d+)(?!\.\d)(?:[-_][^'"]*)?['"]/i);
  if (gitMergeMatch && isValidSeg(gitMergeMatch[1])) {
    return { segmentId: gitMergeMatch[1], priority: 89, isDocs: false };
  }

  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  const commitType = ccMatch ? ccMatch[1].toLowerCase() : '';
  const scopeText = ccMatch ? (ccMatch[2] || '').trim() : '';
  const descText = ccMatch ? (ccMatch[3] || '').trim() : text;
  const isDocs = commitType === 'docs';

  // 1. Conventional Commit scope is strictly a single segment ID: feat(13.10): ...
  if (scopeText && /^\d+\.\d+$/.test(scopeText) && isValidSeg(scopeText)) {
    return { segmentId: scopeText, priority: isDocs ? 95 : 100, isDocs };
  }

  // Exclude obvious multi-segment planning / doc-registration merges when scope is not N.M
  const planningScope = /^(?:开发步骤|路线图|文档|文档重构|规范|登记处|外置拓展|步骤\d+|step-?\d+|笔记)$/i.test(scopeText);
  if (isDocs && planningScope) {
    return null;
  }

  // Strip ranges like 13.12～13.15 or 11.12-11.14
  const cleanedDesc = descText.replace(/\d+\.\d+\s*[～~—–-]\s*\d+\.\d+/g, ' ');

  // 2. Explicit "<N.M> 收官" anywhere in description (e.g. "chore(渲染): 13.0 收官——...")
  const closeMatch = cleanedDesc.match(/(?<![\d.a-zA-Z])(\d+\.\d+)(?![\d.])\s*收官/);
  if (closeMatch && isValidSeg(closeMatch[1])) {
    return { segmentId: closeMatch[1], priority: isDocs ? 88 : 94, isDocs };
  }

  // 3. Description starts directly with N.M (e.g. "13.1 公共底座与..." or "feat(渲染): 9.1 天空收官...")
  const leadMatch = cleanedDesc.match(/^[\[(【]?(\d+\.\d+)(?![\d.])[\])】]?(?:\s+|[:：—\-])/);
  if (leadMatch && isValidSeg(leadMatch[1])) {
    if (!/^(?:立案|规划|登记)/.test(cleanedDesc)) {
      return { segmentId: leadMatch[1], priority: isDocs ? 84 : 90, isDocs };
    }
  }

  return null;
}

export function parseMergeBodyCommits(body, validSegmentIds = null) {
  const raw = String(body || '');
  const declaredMatch =
    raw.match(/合入(?:步骤\s*\d+\s*)?共?\s*(\d+)\s*个?(?:提交|分段|中步骤)/) ||
    raw.match(/合入\s+(\d+)\s*个提交/);
  const declaredCount = declaredMatch ? parseInt(declaredMatch[1], 10) || 0 : 0;

  const commits = [];
  const seen = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+([0-9a-f]{6,40})\s+(.+)$/i);
    if (!m) continue;
    const shortSha = m[1].trim();
    const subject = m[2].trim();
    const key = shortSha.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const taskIds = extractTaskIdsFromCommitSubject(subject, validSegmentIds);
    const segHit = taskIds.length === 0 ? extractSegmentIdFromMergeSubject(subject, validSegmentIds) : null;
    commits.push({
      shortSha,
      subject,
      taskIds,
      segmentId: segHit ? segHit.segmentId : null,
    });
  }

  return {
    commitCount: declaredCount || commits.length,
    commits,
  };
}

async function runGit(cwd, args) {
  const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
    encoding: 'utf8',
  });
  return String(stdout || '');
}

async function resolveGitDirs(workspaceRoot) {
  let cur = path.resolve(workspaceRoot);
  for (let depth = 0; depth < 10; depth += 1) {
    const dotGit = path.join(cur, '.git');
    try {
      const st = await fs.stat(dotGit);
      if (st.isDirectory()) {
        return { repoRoot: cur, gitDir: dotGit, commonDir: dotGit };
      }
      if (st.isFile()) {
        const content = await fs.readFile(dotGit, 'utf8');
        const m = content.match(/^gitdir:\s*(.+)$/im);
        if (m && m[1]) {
          const gitDir = path.resolve(cur, m[1].trim());
          let commonDir = gitDir;
          try {
            const cdRaw = await fs.readFile(path.join(gitDir, 'commondir'), 'utf8');
            const cdTrim = cdRaw.trim();
            if (cdTrim) commonDir = path.resolve(gitDir, cdTrim);
          } catch {
            // Standalone gitfile repo (e.g. separate-dir)
          }
          return { repoRoot: cur, gitDir, commonDir };
        }
      }
    } catch {
      // Not at this level
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

async function collectRefsFiles(dir, prefix = '', out = [], depth = 0) {
  if (depth > 5) return out;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      await collectRefsFiles(full, rel, out, depth + 1);
    } else if (e.isFile()) {
      try {
        const val = (await fs.readFile(full, 'utf8')).trim();
        out.push(`${rel}=${val}`);
      } catch {
        // Ignore transient lock/deleted ref
      }
    }
  }
  return out;
}

async function computeFastRefsSignature(gitDir, commonDir) {
  const h = crypto.createHash('sha1');
  try {
    const headRaw = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
    h.update(`HEAD:${headRaw}\0`);
  } catch {
    h.update('HEAD:missing\0');
  }

  for (const packedPath of [path.join(commonDir, 'packed-refs')]) {
    try {
      const st = await fs.stat(packedPath);
      h.update(`packed:${st.size}:${Math.floor(st.mtimeMs)}\0`);
    } catch {
      // Optional
    }
  }

  const headRefs = await collectRefsFiles(path.join(commonDir, 'refs', 'heads'));
  for (const line of headRefs) {
    h.update(`ref:${line}\0`);
  }
  return h.digest('hex').slice(0, 16);
}

function collectValidStepsAndSegments(workspaceData) {
  const stepIds = new Set();
  const stepSegCounts = new Map();
  const segIds = new Set();
  const taskCounts = new Map();
  if (!workspaceData?.found || !Array.isArray(workspaceData.steps)) {
    return { stepIds, stepSegCounts, segIds, taskCounts };
  }
  for (const step of workspaceData.steps) {
    if (typeof step?.id === 'number' && Number.isInteger(step.id)) {
      stepIds.add(step.id);
      stepSegCounts.set(step.id, Array.isArray(step.segments) ? step.segments.length : 0);
    }
    for (const seg of step.segments || []) {
      if (!seg?.id) continue;
      segIds.add(seg.id);
      const count =
        typeof seg.taskCount === 'number'
          ? seg.taskCount
          : Array.isArray(seg.tasks)
            ? seg.tasks.length
            : 0;
      taskCounts.set(seg.id, count);
    }
  }
  return { stepIds, stepSegCounts, segIds, taskCounts };
}

function parseMergeRecords(rawOut, { onBaseBranch = false, baseFirstParentMerges = null } = {}) {
  const list = [];
  for (const rec of String(rawOut || '').split('\x1e')) {
    const trimmed = rec.trim();
    if (!trimmed) continue;
    const [sha, shortSha, unixStr, parentsStr, subject, ...bodyParts] = trimmed.split('\x1f');
    if (!sha) continue;
    const cleanSha = sha.trim();
    const tsSec = parseInt(unixStr || '0', 10);
    list.push({
      sha: cleanSha,
      shortSha: (shortSha || cleanSha.slice(0, 7)).trim(),
      timestamp: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : 0,
      parents: (parentsStr || '').trim().split(/\s+/).filter(Boolean),
      subject: (subject || '').trim(),
      body: bodyParts.join('\x1f').trim(),
      onBaseBranch: Boolean(onBaseBranch),
      isBaseFirstParent: Boolean(onBaseBranch && baseFirstParentMerges?.has(cleanSha)),
    });
  }
  return list;
}

function detectBaseBranch(localBranches, remoteHeadTargets) {
  if (!localBranches.length) return '';
  const byName = new Map(localBranches.map((b) => [b.name, b]));

  for (const target of remoteHeadTargets) {
    const stripped = target.replace(/^[^/]+\//, '');
    if (byName.has(stripped)) return stripped;
  }

  const preferred = ['main', 'master', 'develop', 'trunk']
    .map((n) => byName.get(n))
    .filter(Boolean);
  if (preferred.length === 1) return preferred[0].name;
  if (preferred.length > 1) {
    preferred.sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
    return preferred[0].name;
  }

  const current = localBranches.find((b) => b.isCurrent);
  return current ? current.name : localBranches[0].name;
}

export class GitTracker {
  constructor() {
    this.cache = new Map();
  }

  invalidate(workspaceRoot = '') {
    if (!workspaceRoot) {
      this.cache.clear();
      return;
    }
    const key = normalizePathKey(workspaceRoot);
    this.cache.delete(key);
  }

  async _loadRawSnapshot(workspaceRoot, { forceRefresh = false } = {}) {
    const gitDirs = await resolveGitDirs(workspaceRoot);
    if (!gitDirs) {
      return {
        isGitRepo: false,
        repoRoot: '',
        refsSignature: 'no-git',
        currentBranch: '',
        baseBranch: '',
        headSha: '',
        localBranches: [],
        mergedBranches: new Set(),
        recentCommits: [],
        mergeCommits: [],
      };
    }

    const { repoRoot, gitDir, commonDir } = gitDirs;
    const refsSignature = await computeFastRefsSignature(gitDir, commonDir);
    const cacheKey = normalizePathKey(repoRoot);
    const cached = this.cache.get(cacheKey);
    if (!forceRefresh && cached && cached.refsSignature === refsSignature) {
      return cached.snapshot;
    }

    let localBranches = [];
    let remoteHeadTargets = [];
    let currentBranch = '';
    let headSha = '';
    let mergedBranches = new Set();
    let recentCommits = [];

    try {
      const [refsOut, remoteHeadOut, headShaOut, recentLogOut] = await Promise.all([
        runGit(repoRoot, [
          'for-each-ref',
          '--format=%(refname:short)%1f%(objectname)%1f%(objectname:short)%1f%(committerdate:unix)%1f%(HEAD)%1f%(contents:subject)',
          'refs/heads',
        ]).catch(() => ''),
        runGit(repoRoot, ['for-each-ref', '--format=%(symref:short)', 'refs/remotes']).catch(() => ''),
        runGit(repoRoot, ['rev-parse', '--short', 'HEAD']).catch(() => ''),
        runGit(repoRoot, [
          'log',
          '--all',
          `--max-count=${MAX_RECENT_COMMITS}`,
          '--format=%H%x1f%h%x1f%ct%x1f%s',
        ]).catch(() => ''),
      ]);

      headSha = headShaOut.trim();
      remoteHeadTargets = remoteHeadOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const line of refsOut.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [name, sha, shortSha, unixStr, headMark, ...subjParts] = line.split('\x1f');
        if (!name) continue;
        const isCurrent = headMark?.trim() === '*';
        if (isCurrent) currentBranch = name.trim();
        const tsSec = parseInt(unixStr || '0', 10);
        localBranches.push({
          name: name.trim(),
          sha: (sha || '').trim(),
          shortSha: (shortSha || '').trim(),
          timestampMs: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : 0,
          isCurrent,
          subject: subjParts.join('\x1f').trim(),
        });
      }

      const baseBranch = detectBaseBranch(localBranches, remoteHeadTargets);
      const mergeCommits = [];
      const seenMergeShas = new Set();

      if (baseBranch) {
        const [mergedOut, firstParentMergeShasOut, baseMergesLogOut] = await Promise.all([
          runGit(repoRoot, [
            'branch',
            '--merged',
            baseBranch,
            '--format=%(refname:short)',
          ]).catch(() => ''),
          runGit(repoRoot, [
            'rev-list',
            '--merges',
            '--first-parent',
            `--max-count=${MAX_MERGE_COMMITS}`,
            baseBranch,
          ]).catch(() => ''),
          runGit(repoRoot, [
            'log',
            '--merges',
            `--max-count=${MAX_MERGE_COMMITS + 150}`,
            '--format=%H%x1f%h%x1f%ct%x1f%P%x1f%s%x1f%b%x1e',
            baseBranch,
          ]).catch(() => ''),
        ]);

        mergedBranches = new Set(
          mergedOut
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
        );

        const baseFirstParentMerges = new Set(
          firstParentMergeShasOut
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
        );

        for (const mc of parseMergeRecords(baseMergesLogOut, {
          onBaseBranch: true,
          baseFirstParentMerges,
        })) {
          if (seenMergeShas.has(mc.sha)) continue;
          seenMergeShas.add(mc.sha);
          mergeCommits.push(mc);
        }

        // Also scan merges residing on active unmerged branches (e.g. step/<N> that has absorbed step/<N.M> merges)
        const unmergedLocalNames = localBranches
          .map((b) => b.name)
          .filter((name) => name && name !== baseBranch && !mergedBranches.has(name))
          .slice(0, 24);
        if (unmergedLocalNames.length > 0) {
          const sideMergesLogOut = await runGit(repoRoot, [
            'log',
            '--merges',
            '--max-count=150',
            '--format=%H%x1f%h%x1f%ct%x1f%P%x1f%s%x1f%b%x1e',
            ...unmergedLocalNames,
            '--not',
            baseBranch,
          ]).catch(() => '');
          for (const mc of parseMergeRecords(sideMergesLogOut, { onBaseBranch: false })) {
            if (seenMergeShas.has(mc.sha)) continue;
            seenMergeShas.add(mc.sha);
            mergeCommits.push(mc);
          }
        }
      }

      for (const line of recentLogOut.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [sha, shortSha, unixStr, ...subjParts] = line.split('\x1f');
        if (!sha) continue;
        const tsSec = parseInt(unixStr || '0', 10);
        recentCommits.push({
          sha: sha.trim(),
          shortSha: (shortSha || sha.slice(0, 7)).trim(),
          timestamp: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : 0,
          subject: subjParts.join('\x1f').trim(),
        });
      }

      const snapshot = {
        isGitRepo: true,
        repoRoot,
        refsSignature,
        currentBranch,
        baseBranch,
        headSha,
        localBranches,
        mergedBranches,
        recentCommits,
        mergeCommits,
        branchMergedCache: new Map(),
        branchDetailsCache: new Map(),
        commitBodyCache: new Map(),
      };

      this.cache.set(cacheKey, { refsSignature, snapshot });
      if (this.cache.size > MAX_CACHE_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      return snapshot;
    } catch {
      return {
        isGitRepo: fsSync.existsSync(gitDir),
        repoRoot,
        refsSignature,
        currentBranch,
        baseBranch: '',
        headSha,
        localBranches: [],
        mergedBranches: new Set(),
        recentCommits: [],
        mergeCommits: [],
        branchMergedCache: new Map(),
        branchDetailsCache: new Map(),
        commitBodyCache: new Map(),
      };
    }
  }

  async _getMergedBranchesInto(snapshot, targetRef) {
    if (!snapshot?.isGitRepo || !targetRef) return new Set();
    if (targetRef === snapshot.baseBranch) return snapshot.mergedBranches || new Set();
    if (!snapshot.branchMergedCache) snapshot.branchMergedCache = new Map();
    if (snapshot.branchMergedCache.has(targetRef)) {
      return snapshot.branchMergedCache.get(targetRef);
    }
    const out = await runGit(snapshot.repoRoot, [
      'branch',
      '--merged',
      targetRef,
      '--format=%(refname:short)',
    ]).catch(() => '');
    const set = new Set(
      out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    snapshot.branchMergedCache.set(targetRef, set);
    return set;
  }

  async _getBranchAheadDetails(
    snapshot,
    branchName,
    compareBase = '',
    { firstParentOnly = false } = {},
  ) {
    if (!snapshot.isGitRepo || !branchName) {
      return { aheadCount: 0, behindCount: 0, commits: [] };
    }
    const effectiveBase = compareBase || snapshot.baseBranch || '';
    const cacheKey = `${effectiveBase}..${branchName}:${firstParentOnly ? 1 : 0}`;
    const cache = snapshot.branchDetailsCache;
    if (cache?.has(cacheKey)) return cache.get(cacheKey);

    const { repoRoot } = snapshot;
    let aheadCount = 0;
    let behindCount = 0;
    let commits = [];

    if (effectiveBase && branchName !== effectiveBase) {
      const countOut = await runGit(repoRoot, [
        'rev-list',
        '--left-right',
        '--count',
        `${effectiveBase}...${branchName}`,
      ]).catch(() => '');
      const parts = countOut.trim().split(/\s+/);
      if (parts.length >= 2) {
        behindCount = parseInt(parts[0], 10) || 0;
        aheadCount = parseInt(parts[1], 10) || 0;
      }

      if (aheadCount > 0) {
        const logArgs = [
          'log',
          '--reverse',
          ...(firstParentOnly ? ['--first-parent'] : []),
          `--max-count=${MAX_BRANCH_COMMITS}`,
          '--format=%H%x1f%h%x1f%ct%x1f%s',
          `${effectiveBase}..${branchName}`,
        ];
        const logOut = await runGit(repoRoot, logArgs).catch(() => '');
        for (const line of logOut.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const [sha, shortSha, unixStr, ...subjParts] = line.split('\x1f');
          if (!sha) continue;
          const tsSec = parseInt(unixStr || '0', 10);
          commits.push({
            sha: sha.trim(),
            shortSha: (shortSha || sha.slice(0, 7)).trim(),
            timestamp: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : 0,
            subject: subjParts.join('\x1f').trim(),
          });
        }
      }
    }

    const res = { aheadCount, behindCount, commits };
    cache?.set(cacheKey, res);
    return res;
  }

  async _hydrateCommitBodies(snapshot, shas) {
    if (!snapshot?.isGitRepo || !Array.isArray(shas) || shas.length === 0) return;
    if (!snapshot.commitBodyCache) snapshot.commitBodyCache = new Map();
    const cache = snapshot.commitBodyCache;

    const toFetch = [];
    const seen = new Set();
    for (const raw of shas) {
      const s = String(raw || '').trim();
      if (!s || !/^[0-9a-f]{6,40}$/i.test(s)) continue;
      const key = s.toLowerCase();
      if (seen.has(key) || cache.has(key)) continue;
      seen.add(key);
      toFetch.push(s);
    }
    if (toFetch.length === 0) return;

    const CHUNK = 80;
    for (let i = 0; i < toFetch.length; i += CHUNK) {
      const batch = toFetch.slice(i, i + CHUNK);
      const out = await runGit(snapshot.repoRoot, [
        'log',
        '--no-walk=unsorted',
        '--ignore-missing',
        '--format=%H%x1f%h%x1f%ct%x1f%s%x1f%b%x1e',
        ...batch,
      ]).catch(() => '');

      for (const rec of out.split('\x1e')) {
        const trimmed = rec.trim();
        if (!trimmed) continue;
        const [sha, shortSha, unixStr, subject, ...bodyParts] = trimmed.split('\x1f');
        if (!sha) continue;
        const tsSec = parseInt(unixStr || '0', 10);
        const entry = {
          sha: sha.trim(),
          shortSha: (shortSha || sha.slice(0, 7)).trim(),
          timestamp: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : 0,
          subject: (subject || '').trim(),
          body: bodyParts.join('\x1f').trim(),
        };
        const fullKey = entry.sha.toLowerCase();
        const shortKey = entry.shortSha.toLowerCase();
        cache.set(fullKey, entry);
        cache.set(shortKey, entry);
        for (const req of batch) {
          const rk = req.toLowerCase();
          if (fullKey.startsWith(rk)) cache.set(rk, entry);
        }
      }
      // Mark any unresolved SHA as empty so we don't keep retrying it
      for (const req of batch) {
        const rk = req.toLowerCase();
        if (!cache.has(rk)) {
          cache.set(rk, { sha: req, shortSha: req.slice(0, 7), timestamp: 0, subject: '', body: '' });
        }
      }
    }
  }

  _matchStepBranches(snapshot, validStepIds) {
    const matched = new Map();
    for (const br of snapshot.localBranches || []) {
      if (br.name === snapshot.baseBranch) continue;
      const hit = extractStepIdFromBranch(br.name, validStepIds);
      if (!hit) continue;
      const isMerged = snapshot.mergedBranches?.has(br.name) || false;
      const prev = matched.get(hit.stepId);
      const score = (item, priority, merged) => [
        priority,
        item.isCurrent ? 2 : 0,
        merged ? 0 : 1,
        item.timestampMs || 0,
      ];
      let replace = !prev;
      if (prev) {
        const a = score(br, hit.priority, isMerged);
        const b = score(prev.branch, prev.priority, prev.merged);
        for (let i = 0; i < a.length; i += 1) {
          if (a[i] !== b[i]) {
            replace = a[i] > b[i];
            break;
          }
        }
      }
      if (replace) {
        matched.set(hit.stepId, {
          branch: br,
          priority: hit.priority,
          merged: isMerged,
        });
      }
    }
    return matched;
  }

  _matchStepMergeCommits(snapshot, validStepIds, validSegmentIds = null) {
    const matched = new Map();
    for (const mc of snapshot.mergeCommits || []) {
      if (!mc.onBaseBranch) continue;
      const hit = extractStepIdFromMergeSubject(mc.subject, validStepIds);
      if (!hit) continue;
      const prev = matched.get(hit.stepId);
      const score = (item, priority, isDocs) => [
        item.isBaseFirstParent ? 2 : 1,
        priority,
        isDocs ? 0 : 1,
        item.timestamp || 0,
      ];
      let replace = !prev;
      if (prev) {
        const a = score(mc, hit.priority, hit.isDocs);
        const b = score(prev.raw, prev.priority, prev.isDocs);
        for (let i = 0; i < a.length; i += 1) {
          if (a[i] !== b[i]) {
            replace = a[i] > b[i];
            break;
          }
        }
      }
      if (replace) {
        const parsedBody = parseMergeBodyCommits(mc.body, validSegmentIds);
        matched.set(hit.stepId, {
          raw: mc,
          priority: hit.priority,
          isDocs: hit.isDocs,
          mergeCommit: {
            sha: mc.sha,
            shortSha: mc.shortSha,
            subject: mc.subject,
            timestamp: mc.timestamp,
            commitCount: parsedBody.commitCount,
            commits: parsedBody.commits,
            onBaseBranch: Boolean(mc.onBaseBranch),
            isBaseFirstParent: Boolean(mc.isBaseFirstParent),
          },
        });
      }
    }
    return matched;
  }

  _matchSegmentBranches(snapshot, validSegmentIds) {
    const matched = new Map();
    for (const br of snapshot.localBranches || []) {
      if (br.name === snapshot.baseBranch) continue;
      const hit = extractSegmentIdFromBranch(br.name, validSegmentIds);
      if (!hit) continue;
      const isMerged = snapshot.mergedBranches?.has(br.name) || false;
      const prev = matched.get(hit.segmentId);
      const score = (item, priority, merged) => [
        priority,
        item.isCurrent ? 2 : 0,
        merged ? 0 : 1,
        item.timestampMs || 0,
      ];
      let replace = !prev;
      if (prev) {
        const a = score(br, hit.priority, isMerged);
        const b = score(prev.branch, prev.priority, prev.merged);
        for (let i = 0; i < a.length; i += 1) {
          if (a[i] !== b[i]) {
            replace = a[i] > b[i];
            break;
          }
        }
      }
      if (replace) {
        matched.set(hit.segmentId, {
          branch: br,
          priority: hit.priority,
          merged: isMerged,
        });
      }
    }
    return matched;
  }

  _matchSegmentMergeCommits(snapshot, validSegmentIds) {
    const matched = new Map();
    for (const mc of snapshot.mergeCommits || []) {
      const hit = extractSegmentIdFromMergeSubject(mc.subject, validSegmentIds);
      if (!hit) continue;
      const prev = matched.get(hit.segmentId);
      const score = (item, priority, isDocs) => [
        priority,
        isDocs ? 0 : 1,
        item.timestamp || 0,
        item.onBaseBranch ? 1 : 0,
      ];
      let replace = !prev;
      if (prev) {
        const a = score(mc, hit.priority, hit.isDocs);
        const b = score(prev.raw, prev.priority, prev.isDocs);
        for (let i = 0; i < a.length; i += 1) {
          if (a[i] !== b[i]) {
            replace = a[i] > b[i];
            break;
          }
        }
      }
      if (replace) {
        const parsedBody = parseMergeBodyCommits(mc.body, validSegmentIds);
        matched.set(hit.segmentId, {
          raw: mc,
          priority: hit.priority,
          isDocs: hit.isDocs,
          mergeCommit: {
            sha: mc.sha,
            shortSha: mc.shortSha,
            subject: mc.subject,
            timestamp: mc.timestamp,
            commitCount: parsedBody.commitCount,
            commits: parsedBody.commits,
            onBaseBranch: Boolean(mc.onBaseBranch),
            isBaseFirstParent: Boolean(mc.isBaseFirstParent),
          },
        });
      }
    }
    return matched;
  }

  _indexTaskCommits(
    snapshot,
    validSegmentIds,
    branchCommitsBySegment = new Map(),
    matchedMergeCommits = new Map(),
  ) {
    // Map taskId -> array of commits (deduplicated by sha/shortSha prefix, ordered oldest -> newest)
    const byTask = new Map();
    const seenShasPerTask = new Map();

    const addTaskCommit = (taskId, commitObj) => {
      if (!byTask.has(taskId)) {
        byTask.set(taskId, []);
        seenShasPerTask.set(taskId, []);
      }
      const seenList = seenShasPerTask.get(taskId);
      const key = (commitObj.sha || commitObj.shortSha || '').toLowerCase();
      if (!key) return;
      if (seenList.some((prev) => prev.startsWith(key) || key.startsWith(prev))) {
        return;
      }
      seenList.push(key);
      byTask.get(taskId).push(commitObj);
    };

    // 1. Commits from unmerged segment branches first (tagged with onBranch + merged: false)
    const branchShaToInfo = new Map();
    for (const [segId, { branchName, commits }] of branchCommitsBySegment.entries()) {
      for (const c of commits) {
        branchShaToInfo.set(c.sha, { branchName, segId });
      }
    }

    // 2. Scan recentCommits in chronological order (oldest -> newest)
    const chronological = [...(snapshot.recentCommits || [])].reverse();
    for (const c of chronological) {
      const taskIds = extractTaskIdsFromCommitSubject(c.subject, validSegmentIds);
      if (taskIds.length === 0) continue;
      const brInfo = branchShaToInfo.get(c.sha);
      for (const tid of taskIds) {
        addTaskCommit(tid, {
          sha: c.sha,
          shortSha: c.shortSha,
          subject: c.subject,
          timestamp: c.timestamp,
          onBranch: brInfo ? brInfo.branchName : null,
          merged: !brInfo,
        });
      }
    }

    // 3. Also ensure any branch commits beyond MAX_RECENT_COMMITS are indexed
    for (const [, { branchName, commits }] of branchCommitsBySegment.entries()) {
      for (const c of commits) {
        const taskIds = extractTaskIdsFromCommitSubject(c.subject, validSegmentIds);
        for (const tid of taskIds) {
          addTaskCommit(tid, {
            sha: c.sha,
            shortSha: c.shortSha,
            subject: c.subject,
            timestamp: c.timestamp,
            onBranch: branchName,
            merged: false,
          });
        }
      }
    }

    // 4. Fallback for older merged segments (> MAX_RECENT_COMMITS ago): index commits from merge body
    for (const { mergeCommit } of matchedMergeCommits.values()) {
      for (const bc of mergeCommit.commits || []) {
        for (const tid of bc.taskIds || []) {
          addTaskCommit(tid, {
            sha: bc.shortSha,
            shortSha: bc.shortSha,
            subject: bc.subject,
            timestamp: mergeCommit.timestamp,
            onBranch: null,
            merged: true,
          });
        }
      }
    }

    return byTask;
  }

  _resolveSegmentCompareBase(segId, matchedStepBranches, baseBranch) {
    const stepId = parseInt(String(segId || '').split('.')[0], 10);
    if (Number.isInteger(stepId)) {
      const stepBr = matchedStepBranches.get(stepId);
      if (stepBr?.branch?.name) {
        return stepBr.branch.name;
      }
    }
    return baseBranch || '';
  }

  async resolveWorkspaceGitContext(workspaceRoot, workspaceData, { forceRefresh = false } = {}) {
    const snapshot = await this._loadRawSnapshot(workspaceRoot, { forceRefresh });
    if (!snapshot.isGitRepo) {
      return {
        isGitRepo: false,
        repoRoot: '',
        currentBranch: '',
        baseBranch: '',
        headSha: '',
        gitSignature: 'no-git',
        stepsById: {},
        segmentsById: {},
      };
    }

    const { stepIds, stepSegCounts, segIds, taskCounts } = collectValidStepsAndSegments(workspaceData);
    const matchedStepBranches = this._matchStepBranches(snapshot, stepIds);
    const matchedStepMergeCommits = this._matchStepMergeCommits(snapshot, stepIds, segIds);
    const matchedBranches = this._matchSegmentBranches(snapshot, segIds);
    const matchedMergeCommits = this._matchSegmentMergeCommits(snapshot, segIds);

    // Fetch ahead/behind details for matched major step branches (vs baseBranch)
    const sortedStepBranches = Array.from(matchedStepBranches.entries()).sort((a, b) => {
      if (a[1].branch.isCurrent !== b[1].branch.isCurrent) return a[1].branch.isCurrent ? -1 : 1;
      if (a[1].merged !== b[1].merged) return a[1].merged ? 1 : -1;
      return (b[1].branch.timestampMs || 0) - (a[1].branch.timestampMs || 0);
    });
    const aheadDetailsByStep = new Map();
    await Promise.all(
      sortedStepBranches.slice(0, MAX_ACTIVE_BRANCH_DETAILS).map(async ([stepId, info]) => {
        const details = await this._getBranchAheadDetails(
          snapshot,
          info.branch.name,
          snapshot.baseBranch,
          { firstParentOnly: true },
        );
        aheadDetailsByStep.set(stepId, details);
      }),
    );

    // Fetch ahead/behind details for the most relevant matched segment branches
    // (compare against parent step/<N> branch when present, else baseBranch)
    const sortedMatched = Array.from(matchedBranches.entries()).sort((a, b) => {
      if (a[1].branch.isCurrent !== b[1].branch.isCurrent) return a[1].branch.isCurrent ? -1 : 1;
      if (a[1].merged !== b[1].merged) return a[1].merged ? 1 : -1;
      return (b[1].branch.timestampMs || 0) - (a[1].branch.timestampMs || 0);
    });

    const branchCommitsBySegment = new Map();
    const aheadDetailsBySegment = new Map();
    const compareBaseBySegment = new Map();
    const mergedIntoTargetBySegment = new Map();
    await Promise.all(
      sortedMatched.slice(0, MAX_ACTIVE_BRANCH_DETAILS).map(async ([segId, info]) => {
        const compareBase = this._resolveSegmentCompareBase(segId, matchedStepBranches, snapshot.baseBranch);
        compareBaseBySegment.set(segId, compareBase);
        const [details, mergedSet] = await Promise.all([
          this._getBranchAheadDetails(snapshot, info.branch.name, compareBase),
          this._getMergedBranchesInto(snapshot, compareBase),
        ]);
        aheadDetailsBySegment.set(segId, details);
        mergedIntoTargetBySegment.set(segId, mergedSet.has(info.branch.name));
        if (details.commits.length > 0) {
          branchCommitsBySegment.set(segId, {
            branchName: info.branch.name,
            commits: details.commits,
          });
        }
      }),
    );

    const commitsByTask = this._indexTaskCommits(
      snapshot,
      segIds,
      branchCommitsBySegment,
      matchedMergeCommits,
    );

    // Count distinct matched tasks per segment
    const matchedTasksBySeg = new Map();
    for (const taskId of commitsByTask.keys()) {
      const parts = taskId.split('.');
      const segId = `${parts[0]}.${parts[1]}`;
      if (!matchedTasksBySeg.has(segId)) matchedTasksBySeg.set(segId, new Set());
      matchedTasksBySeg.get(segId).add(taskId);
    }

    const relevantSegIds = new Set([
      ...matchedBranches.keys(),
      ...matchedMergeCommits.keys(),
      ...matchedTasksBySeg.keys(),
    ]);
    const segmentsById = {};
    const mergedSegCountByStep = new Map();
    const activeSegBranchesByStep = new Map();

    for (const segId of relevantSegIds) {
      const stepId = parseInt(String(segId).split('.')[0], 10);
      const parentStepBr = Number.isInteger(stepId) ? matchedStepBranches.get(stepId) || null : null;
      const brMatch = matchedBranches.get(segId);
      const mcMatch = matchedMergeCommits.get(segId)?.mergeCommit || null;
      const ahead = aheadDetailsBySegment.get(segId);
      const matchedTaskSet = matchedTasksBySeg.get(segId);
      const compareBase =
        compareBaseBySegment.get(segId) ||
        this._resolveSegmentCompareBase(segId, matchedStepBranches, snapshot.baseBranch);
      const isMergedIntoTarget = brMatch
        ? (mergedIntoTargetBySegment.get(segId) ?? brMatch.merged)
        : false;
      const awaitingMerge = isActiveUnmergedBranch(
        brMatch,
        ahead,
        mcMatch,
        compareBase,
        snapshot.baseBranch,
      );
      const merged =
        !awaitingMerge &&
        Boolean(mcMatch || (isMergedIntoTarget && (ahead?.aheadCount || 0) === 0));
      const mergedToMain =
        merged &&
        Boolean(
          mcMatch?.onBaseBranch ||
            (brMatch?.merged && (ahead?.aheadCount || 0) === 0 && !parentStepBr),
        );
      const mergedInto = merged
        ? mergedToMain
          ? snapshot.baseBranch || 'main'
          : parentStepBr?.branch?.name ||
            (Number.isInteger(stepId) ? buildDefaultStepBranch(stepId) : '')
        : '';
      const mergeTarget = compareBase || snapshot.baseBranch || 'main';

      if (Number.isInteger(stepId)) {
        if (merged) {
          mergedSegCountByStep.set(stepId, (mergedSegCountByStep.get(stepId) || 0) + 1);
        }
        if (awaitingMerge && brMatch?.branch?.name) {
          if (!activeSegBranchesByStep.has(stepId)) activeSegBranchesByStep.set(stepId, []);
          activeSegBranchesByStep.get(stepId).push(brMatch.branch.name);
        }
      }

      segmentsById[segId] = {
        segmentId: segId,
        expectedBranch: buildDefaultSegmentBranch(segId),
        branchName: brMatch ? brMatch.branch.name : null,
        isCurrent: brMatch ? brMatch.branch.isCurrent : false,
        merged,
        mergedToMain,
        mergedInto,
        mergeTarget,
        awaitingMerge,
        aheadCount: ahead ? ahead.aheadCount : 0,
        behindCount: ahead ? ahead.behindCount : 0,
        headSha: brMatch ? brMatch.branch.shortSha : mcMatch ? mcMatch.shortSha : '',
        headSubject: brMatch ? brMatch.branch.subject : mcMatch ? mcMatch.subject : '',
        updatedAt: brMatch ? brMatch.branch.timestampMs : mcMatch ? mcMatch.timestamp : 0,
        branchCommitCount: ahead ? ahead.commits.length : 0,
        matchedTaskCount: matchedTaskSet ? matchedTaskSet.size : 0,
        totalTaskCount: taskCounts.get(segId) || 0,
        mergeCommit: mcMatch
          ? {
              sha: mcMatch.sha,
              shortSha: mcMatch.shortSha,
              subject: mcMatch.subject,
              timestamp: mcMatch.timestamp,
              commitCount: mcMatch.commitCount,
              onBaseBranch: Boolean(mcMatch.onBaseBranch),
            }
          : null,
      };
    }

    const relevantStepIds = new Set([
      ...matchedStepBranches.keys(),
      ...matchedStepMergeCommits.keys(),
    ]);
    const stepsById = {};
    for (const stepId of relevantStepIds) {
      const brMatch = matchedStepBranches.get(stepId) || null;
      const mcMatch = matchedStepMergeCommits.get(stepId)?.mergeCommit || null;
      const ahead = aheadDetailsByStep.get(stepId) || null;
      const aheadCount = ahead ? ahead.aheadCount : 0;
      const awaitingMerge = Boolean(
        brMatch && brMatch.branch.name !== snapshot.baseBranch && aheadCount > 0,
      );
      const merged = !awaitingMerge && Boolean(mcMatch);
      stepsById[stepId] = {
        stepId,
        expectedBranch: buildDefaultStepBranch(stepId),
        branchName: brMatch ? brMatch.branch.name : null,
        isCurrent: brMatch ? brMatch.branch.isCurrent : false,
        merged,
        awaitingMerge,
        aheadCount,
        behindCount: ahead ? ahead.behindCount : 0,
        headSha: brMatch ? brMatch.branch.shortSha : mcMatch ? mcMatch.shortSha : '',
        headSubject: brMatch ? brMatch.branch.subject : mcMatch ? mcMatch.subject : '',
        updatedAt: brMatch ? brMatch.branch.timestampMs : mcMatch ? mcMatch.timestamp : 0,
        mergedSegmentCount: mergedSegCountByStep.get(stepId) || 0,
        totalSegmentCount: stepSegCounts.get(stepId) || 0,
        activeSegmentBranches: activeSegBranchesByStep.get(stepId) || [],
        mergeCommit: mcMatch
          ? {
              sha: mcMatch.sha,
              shortSha: mcMatch.shortSha,
              subject: mcMatch.subject,
              timestamp: mcMatch.timestamp,
              commitCount: mcMatch.commitCount,
              onBaseBranch: Boolean(mcMatch.onBaseBranch),
            }
          : null,
      };
    }

    return {
      isGitRepo: true,
      repoRoot: snapshot.repoRoot,
      currentBranch: snapshot.currentBranch,
      baseBranch: snapshot.baseBranch,
      headSha: snapshot.headSha,
      gitSignature: snapshot.refsSignature,
      stepsById,
      segmentsById,
    };
  }

  async enrichStepDetailWithGit(workspaceRoot, stepDetail, { forceRefresh = false } = {}) {
    if (!stepDetail || !Array.isArray(stepDetail.segments)) return stepDetail;
    const snapshot = await this._loadRawSnapshot(workspaceRoot, { forceRefresh });
    if (!snapshot.isGitRepo) {
      return stepDetail;
    }

    const stepId = typeof stepDetail.id === 'number' && Number.isInteger(stepDetail.id) ? stepDetail.id : null;
    const validStepIds = stepId != null ? new Set([stepId]) : new Set();
    const segIds = new Set(stepDetail.segments.map((s) => s.id).filter(Boolean));
    const matchedStepBranches = this._matchStepBranches(snapshot, validStepIds);
    const matchedStepMergeCommits = this._matchStepMergeCommits(snapshot, validStepIds, segIds);
    const matchedBranches = this._matchSegmentBranches(snapshot, segIds);
    const matchedMergeCommits = this._matchSegmentMergeCommits(snapshot, segIds);

    const stepBrMatch = stepId != null ? matchedStepBranches.get(stepId) || null : null;
    const stepRawMc = stepId != null ? matchedStepMergeCommits.get(stepId)?.mergeCommit || null : null;
    const stepAhead = stepBrMatch
      ? await this._getBranchAheadDetails(snapshot, stepBrMatch.branch.name, snapshot.baseBranch, {
          firstParentOnly: true,
        })
      : null;

    const branchCommitsBySegment = new Map();
    const aheadDetailsBySegment = new Map();
    const compareBaseBySegment = new Map();
    const mergedIntoTargetBySegment = new Map();
    await Promise.all(
      Array.from(matchedBranches.entries()).map(async ([segId, info]) => {
        const compareBase = this._resolveSegmentCompareBase(segId, matchedStepBranches, snapshot.baseBranch);
        compareBaseBySegment.set(segId, compareBase);
        const [details, mergedSet] = await Promise.all([
          this._getBranchAheadDetails(snapshot, info.branch.name, compareBase),
          this._getMergedBranchesInto(snapshot, compareBase),
        ]);
        aheadDetailsBySegment.set(segId, details);
        mergedIntoTargetBySegment.set(segId, mergedSet.has(info.branch.name));
        if (details.commits.length > 0) {
          branchCommitsBySegment.set(segId, {
            branchName: info.branch.name,
            commits: details.commits,
          });
        }
      }),
    );

    const commitsByTask = this._indexTaskCommits(
      snapshot,
      segIds,
      branchCommitsBySegment,
      matchedMergeCommits,
    );

    // Collect all commit SHAs referenced by this step so we can batch-hydrate full commit message bodies
    const shasToHydrate = [];
    if (stepAhead?.commits) {
      for (const c of stepAhead.commits) shasToHydrate.push(c.sha);
    }
    if (stepRawMc?.commits) {
      for (const c of stepRawMc.commits) shasToHydrate.push(c.shortSha);
    }
    for (const seg of stepDetail.segments) {
      const ahead = aheadDetailsBySegment.get(seg.id);
      if (ahead?.commits) {
        for (const c of ahead.commits) shasToHydrate.push(c.sha);
      }
      const mc = matchedMergeCommits.get(seg.id)?.mergeCommit;
      if (mc?.commits) {
        for (const c of mc.commits) shasToHydrate.push(c.shortSha);
      }
      for (const t of seg.tasks || []) {
        const taskCommits = commitsByTask.get(t.id) || [];
        for (const c of taskCommits) shasToHydrate.push(c.sha || c.shortSha);
      }
    }
    await this._hydrateCommitBodies(snapshot, shasToHydrate);

    const lookupBodyInfo = (shaOrShort) => {
      const k = String(shaOrShort || '').trim().toLowerCase();
      return k ? snapshot.commitBodyCache?.get(k) || null : null;
    };

    let mergedSegmentCount = 0;
    const activeSegmentBranches = [];

    const enrichedSegments = stepDetail.segments.map((seg) => {
      const brMatch = matchedBranches.get(seg.id) || null;
      const rawMc = matchedMergeCommits.get(seg.id)?.mergeCommit || null;
      const mcMatch = rawMc
        ? {
            ...rawMc,
            commits: (rawMc.commits || []).map((c) => {
              const info = lookupBodyInfo(c.shortSha);
              return {
                ...c,
                timestamp: info?.timestamp || rawMc.timestamp || 0,
                body: info?.body || '',
              };
            }),
          }
        : null;
      const ahead = aheadDetailsBySegment.get(seg.id) || null;
      const compareBase =
        compareBaseBySegment.get(seg.id) ||
        this._resolveSegmentCompareBase(seg.id, matchedStepBranches, snapshot.baseBranch);
      const isMergedIntoTarget = brMatch
        ? (mergedIntoTargetBySegment.get(seg.id) ?? brMatch.merged)
        : false;
      const awaitingMerge = isActiveUnmergedBranch(
        brMatch,
        ahead,
        mcMatch,
        compareBase,
        snapshot.baseBranch,
      );
      const merged =
        !awaitingMerge &&
        Boolean(mcMatch || (isMergedIntoTarget && (ahead?.aheadCount || 0) === 0));
      const mergedToMain =
        merged &&
        Boolean(
          mcMatch?.onBaseBranch ||
            (brMatch?.merged && (ahead?.aheadCount || 0) === 0 && !stepBrMatch),
        );
      const mergedInto = merged
        ? mergedToMain
          ? snapshot.baseBranch || 'main'
          : stepBrMatch?.branch?.name ||
            (stepId != null ? buildDefaultStepBranch(stepId) : '')
        : '';
      const mergeTarget = compareBase || snapshot.baseBranch || 'main';

      if (merged) mergedSegmentCount += 1;
      if (awaitingMerge && brMatch?.branch?.name) activeSegmentBranches.push(brMatch.branch.name);

      const rawBranchCommits = ahead?.commits || [];
      const branchCommits = rawBranchCommits.map((c) => {
        const info = lookupBodyInfo(c.sha);
        return {
          sha: c.sha,
          shortSha: c.shortSha,
          subject: c.subject,
          body: info?.body || '',
          timestamp: c.timestamp,
          taskIds: extractTaskIdsFromCommitSubject(c.subject, segIds),
        };
      });

      let matchedTaskCount = 0;
      const enrichedTasks = (seg.tasks || []).map((t) => {
        const taskCommits = (commitsByTask.get(t.id) || []).map((c) => {
          const info = lookupBodyInfo(c.sha || c.shortSha);
          return {
            ...c,
            body: info?.body || '',
          };
        });
        if (taskCommits.length > 0) matchedTaskCount += 1;
        return {
          ...t,
          commits: taskCommits,
        };
      });

      // Also count extra N.M.K commits that match this segment even if tasks table wasn't populated
      if (enrichedTasks.length === 0) {
        const prefix = `${seg.id}.`;
        for (const tid of commitsByTask.keys()) {
          if (tid.startsWith(prefix)) matchedTaskCount += 1;
        }
      }

      return {
        ...seg,
        tasks: enrichedTasks,
        git: {
          expectedBranch: buildDefaultSegmentBranch(seg.id),
          branchName: brMatch ? brMatch.branch.name : null,
          isCurrent: brMatch ? brMatch.branch.isCurrent : false,
          merged,
          mergedToMain,
          mergedInto,
          mergeTarget,
          awaitingMerge,
          aheadCount: ahead ? ahead.aheadCount : 0,
          behindCount: ahead ? ahead.behindCount : 0,
          headSha: brMatch ? brMatch.branch.shortSha : mcMatch ? mcMatch.shortSha : '',
          headSubject: brMatch ? brMatch.branch.subject : mcMatch ? mcMatch.subject : '',
          updatedAt: brMatch ? brMatch.branch.timestampMs : mcMatch ? mcMatch.timestamp : 0,
          matchedTaskCount,
          branchCommits,
          mergeCommit: mcMatch,
        },
      };
    });

    const stepMcMatch = stepRawMc
      ? {
          ...stepRawMc,
          commits: (stepRawMc.commits || []).map((c) => {
            const info = lookupBodyInfo(c.shortSha);
            return {
              ...c,
              timestamp: info?.timestamp || stepRawMc.timestamp || 0,
              body: info?.body || '',
            };
          }),
        }
      : null;
    const stepBranchCommits = (stepAhead?.commits || []).map((c) => {
      const info = lookupBodyInfo(c.sha);
      const segHit = extractSegmentIdFromMergeSubject(c.subject, segIds);
      return {
        sha: c.sha,
        shortSha: c.shortSha,
        subject: c.subject,
        body: info?.body || '',
        timestamp: c.timestamp,
        taskIds: extractTaskIdsFromCommitSubject(c.subject, segIds),
        segmentId: segHit ? segHit.segmentId : null,
      };
    });
    const stepAheadCount = stepAhead ? stepAhead.aheadCount : 0;
    const stepAwaitingMerge = Boolean(
      stepBrMatch && stepBrMatch.branch.name !== snapshot.baseBranch && stepAheadCount > 0,
    );
    const stepMerged = !stepAwaitingMerge && Boolean(stepMcMatch);
    const stepGit =
      stepId != null && (stepBrMatch || stepMcMatch)
        ? {
            stepId,
            expectedBranch: buildDefaultStepBranch(stepId),
            branchName: stepBrMatch ? stepBrMatch.branch.name : null,
            isCurrent: stepBrMatch ? stepBrMatch.branch.isCurrent : false,
            merged: stepMerged,
            awaitingMerge: stepAwaitingMerge,
            aheadCount: stepAheadCount,
            behindCount: stepAhead ? stepAhead.behindCount : 0,
            headSha: stepBrMatch
              ? stepBrMatch.branch.shortSha
              : stepMcMatch
                ? stepMcMatch.shortSha
                : '',
            headSubject: stepBrMatch
              ? stepBrMatch.branch.subject
              : stepMcMatch
                ? stepMcMatch.subject
                : '',
            updatedAt: stepBrMatch
              ? stepBrMatch.branch.timestampMs
              : stepMcMatch
                ? stepMcMatch.timestamp
                : 0,
            mergedSegmentCount,
            totalSegmentCount: stepDetail.segments.length,
            activeSegmentBranches,
            branchCommits: stepBranchCommits,
            mergeCommit: stepMcMatch,
          }
        : undefined;

    return {
      ...stepDetail,
      gitRepo: {
        isGitRepo: true,
        currentBranch: snapshot.currentBranch,
        baseBranch: snapshot.baseBranch,
        headSha: snapshot.headSha,
      },
      ...(stepGit ? { git: stepGit } : {}),
      segments: enrichedSegments,
    };
  }
}

function extractStepIdFromNonMergeSubject(subject, validStepIds) {
  const text = String(subject || '').trim();
  if (!text) return null;
  const ccMatch = text.match(/^([a-zA-Z][a-zA-Z0-9_-]*)(?:\(([^)]+)\))?!?\s*[:：]\s*(.*)$/);
  const scopeText = ccMatch ? (ccMatch[2] || '').trim() : '';
  if (/^\d+\.\d+(?:\.\d+)?$/.test(scopeText)) return null;
  const scopeHit = scopeText.match(/^(?:step[-_/]?|步骤\s*)?(\d+)$/i);
  if (scopeHit) {
    const stepId = parseInt(scopeHit[1], 10);
    if (Number.isInteger(stepId) && validStepIds.has(stepId)) {
      return { stepId };
    }
  }
  const hit = extractStepIdFromMergeSubject(text, validStepIds);
  if (hit) return { stepId: hit.stepId };
  return null;
}

export async function resolveCommitStepContext(
  workspaceRoot,
  commit,
  workspaceData,
  loadStepDetailFn = null,
) {
  if (!commit || !workspaceData?.found || !Array.isArray(workspaceData.steps)) {
    return null;
  }

  const segById = new Map();
  const stepById = new Map();
  for (const step of workspaceData.steps) {
    if (typeof step?.id === 'number' && Number.isInteger(step.id)) {
      stepById.set(step.id, step);
    }
    for (const seg of step.segments || []) {
      if (seg?.id) {
        segById.set(seg.id, { step, seg });
      }
    }
  }
  const validStepIds = new Set(stepById.keys());
  const validSegIds = new Set(segById.keys());
  if (validStepIds.size === 0 && validSegIds.size === 0) return null;

  const isMerge = Array.isArray(commit.parents) && commit.parents.length > 1;
  const parsedMergeBody = parseMergeBodyCommits(commit.body || '', validSegIds);
  const directTaskIds = extractTaskIdsFromCommitSubject(commit.subject || '', validSegIds);

  let kind = null;
  let segmentId = '';
  let resolvedStepId = null;
  let matchedTaskIds = [];
  let branchName = '';

  if (isMerge) {
    const segMergeHit = extractSegmentIdFromMergeSubject(commit.subject || '', validSegIds);
    if (segMergeHit) {
      kind = 'merge';
      segmentId = segMergeHit.segmentId;
    } else {
      const stepMergeHit = extractStepIdFromMergeSubject(commit.subject || '', validStepIds);
      if (stepMergeHit) {
        kind = 'step_merge';
        resolvedStepId = stepMergeHit.stepId;
      } else if (parsedMergeBody.commits.length > 0) {
        // Infer whether this merge combines multiple segments of one major step, or tasks of one segment
        const segCounts = new Map();
        const stepCounts = new Map();
        for (const item of parsedMergeBody.commits) {
          if (item.segmentId && validSegIds.has(item.segmentId)) {
            segCounts.set(item.segmentId, (segCounts.get(item.segmentId) || 0) + 1);
            const sidStep = parseInt(item.segmentId.split('.')[0], 10);
            if (validStepIds.has(sidStep)) {
              stepCounts.set(sidStep, (stepCounts.get(sidStep) || 0) + 1);
            }
          }
          for (const tid of item.taskIds || []) {
            const parts = tid.split('.');
            if (parts.length === 3) {
              const sid = `${parts[0]}.${parts[1]}`;
              if (validSegIds.has(sid)) {
                segCounts.set(sid, (segCounts.get(sid) || 0) + 1);
                const sidStep = parseInt(parts[0], 10);
                if (validStepIds.has(sidStep)) {
                  stepCounts.set(sidStep, (stepCounts.get(sidStep) || 0) + 1);
                }
              }
            }
          }
        }
        if (segCounts.size > 1 && stepCounts.size === 1) {
          kind = 'step_merge';
          resolvedStepId = Array.from(stepCounts.keys())[0];
        } else {
          let bestSid = '';
          let bestCnt = 0;
          for (const [sid, cnt] of segCounts.entries()) {
            if (cnt > bestCnt) {
              bestSid = sid;
              bestCnt = cnt;
            }
          }
          if (bestSid) {
            kind = 'merge';
            segmentId = bestSid;
          }
        }
      }
    }

    if (segmentId) {
      const childTaskSet = new Set(directTaskIds);
      for (const item of parsedMergeBody.commits) {
        for (const tid of item.taskIds || []) {
          if (tid.startsWith(`${segmentId}.`)) childTaskSet.add(tid);
        }
      }
      matchedTaskIds = Array.from(childTaskSet);
    }
  }

  if (!segmentId && resolvedStepId == null && directTaskIds.length > 0) {
    kind = 'task';
    matchedTaskIds = directTaskIds;
    const firstParts = directTaskIds[0].split('.');
    segmentId = `${firstParts[0]}.${firstParts[1]}`;
  }

  if (!segmentId && resolvedStepId == null) {
    const segHit = extractSegmentIdFromMergeSubject(commit.subject || '', validSegIds);
    if (segHit) {
      kind = isMerge ? 'merge' : 'segment';
      segmentId = segHit.segmentId;
    } else {
      const stepHit = extractStepIdFromNonMergeSubject(commit.subject || '', validStepIds);
      if (stepHit) {
        kind = isMerge ? 'step_merge' : 'step';
        resolvedStepId = stepHit.stepId;
      }
    }
  }

  // Also check branch refs on the commit (e.g. step/5.5, goal/5.5, or step/5)
  for (const r of commit.refs || []) {
    if (r.type === 'branch' || r.type === 'remote') {
      const label = r.type === 'remote' ? r.label.replace(/^[^/]+\//, '') : r.label;
      const brHit = extractSegmentIdFromBranch(label, validSegIds);
      if (brHit) {
        if (!branchName) branchName = r.label;
        if (!segmentId && resolvedStepId == null) {
          kind = 'branch';
          segmentId = brHit.segmentId;
        }
        continue;
      }
      const stepBrHit = extractStepIdFromBranch(label, validStepIds);
      if (stepBrHit) {
        if (!branchName) branchName = r.label;
        if (!segmentId && resolvedStepId == null) {
          kind = 'step_branch';
          resolvedStepId = stepBrHit.stepId;
        }
      }
    }
  }

  // Major-step match (without a single segment)
  if (!segmentId && resolvedStepId != null && stepById.has(resolvedStepId)) {
    const step = stepById.get(resolvedStepId);
    return {
      kind: kind || 'step',
      stepId: step.id,
      stepTitle: step.title || '',
      stepStatus: step.status || '',
      stepStatusLabel: step.statusLabel || '',
      segmentId: '',
      segmentTitle: '',
      segmentStatus: '',
      segmentStatusLabel: '',
      branchName: branchName || '',
      tasks: [],
      mergeBodyCommits: parsedMergeBody.commits,
    };
  }

  if (!segmentId || !segById.has(segmentId)) {
    if (parsedMergeBody.commits.length === 0) return null;
    const hasAnyTask = parsedMergeBody.commits.some((c) => (c.taskIds || []).length > 0);
    if (!hasAnyTask) return null;
    const firstTid = parsedMergeBody.commits.find((c) => c.taskIds?.length)?.taskIds[0] || '';
    const parts = firstTid.split('.');
    segmentId = parts.length === 3 ? `${parts[0]}.${parts[1]}` : '';
    if (!segmentId || !segById.has(segmentId)) return null;
    kind = 'merge';
  }

  const { step, seg } = segById.get(segmentId);
  let tasks = matchedTaskIds.map((id) => ({ id, plan: '', result: '' }));

  if (loadStepDetailFn && workspaceRoot && step?.id != null) {
    try {
      const detail = await loadStepDetailFn(workspaceRoot, step.id);
      const segDetail = detail?.segments?.find((s) => s.id === segmentId);
      if (segDetail && Array.isArray(segDetail.tasks)) {
        const byTaskId = new Map(segDetail.tasks.map((t) => [t.id, t]));
        if (matchedTaskIds.length > 0) {
          tasks = matchedTaskIds.map((id) => {
            const found = byTaskId.get(id);
            return {
              id,
              plan: found?.plan || '',
              result: found?.result || '',
            };
          });
        }
      }
    } catch {
      // Non-fatal: still return segment link without hydrated task prose
    }
  }

  return {
    kind: kind || 'segment',
    stepId: step.id,
    stepTitle: step.title || '',
    stepStatus: step.status || '',
    stepStatusLabel: step.statusLabel || '',
    segmentId: seg.id,
    segmentTitle: seg.title || '',
    segmentStatus: seg.status || '',
    segmentStatusLabel: seg.statusLabel || '',
    branchName: branchName || '',
    tasks,
    mergeBodyCommits: parsedMergeBody.commits,
  };
}
