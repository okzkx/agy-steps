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

export function buildDefaultSegmentBranch(segmentId) {
  const id = String(segmentId || '').trim();
  return id ? `goal/${id}` : '';
}

export function isActiveUnmergedBranch(brMatch, ahead, mergeCommit, baseBranch = '') {
  if (mergeCommit) return false;
  if (!brMatch?.branch?.name) return false;
  if (baseBranch && brMatch.branch.name === baseBranch) return false;
  const aheadCount = ahead?.aheadCount || 0;
  if (aheadCount > 0) return true;
  if (brMatch.branch.isCurrent) return true;
  return false;
}

export function extractSegmentIdFromBranch(branchName, validSegmentIds) {
  const name = String(branchName || '').trim();
  if (!name) return null;

  const patterns = [
    { re: /^goal\/(\d+\.\d+)(?!\.\d)$/i, priority: 100 },
    { re: /^goal\/(\d+\.\d+)(?!\.\d)[-_\/]/i, priority: 95 },
    { re: /^(?:step|seg|segment|feat|fix|task|work)\/(\d+\.\d+)(?!\.\d)(?:$|[-_\/])/i, priority: 92 },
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

export function extractSegmentIdFromMergeSubject(subject, validSegmentIds = null) {
  const text = String(subject || '').trim();
  if (!text) return null;

  const isValidSeg = (id) =>
    Boolean(id && /^\d+\.\d+$/.test(id) && (!validSegmentIds || validSegmentIds.size === 0 || validSegmentIds.has(id)));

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
  const planningScope = /^(?:开发步骤|路线图|文档|文档重构|规范|登记处|外置拓展|步骤\d+|笔记)$/.test(scopeText);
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
  const declaredMatch = raw.match(/合入\s+(\d+)\s*个提交/);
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
    commits.push({
      shortSha,
      subject,
      taskIds: extractTaskIdsFromCommitSubject(subject, validSegmentIds),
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

function collectValidSegments(workspaceData) {
  const segIds = new Set();
  const taskCounts = new Map();
  if (!workspaceData?.found || !Array.isArray(workspaceData.steps)) {
    return { segIds, taskCounts };
  }
  for (const step of workspaceData.steps) {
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
  return { segIds, taskCounts };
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

      if (baseBranch) {
        const [mergedOut, mergesLogOut] = await Promise.all([
          runGit(repoRoot, [
            'branch',
            '--merged',
            baseBranch,
            '--format=%(refname:short)',
          ]).catch(() => ''),
          runGit(repoRoot, [
            'log',
            '--merges',
            '--first-parent',
            `--max-count=${MAX_MERGE_COMMITS}`,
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

        for (const rec of mergesLogOut.split('\x1e')) {
          const trimmed = rec.trim();
          if (!trimmed) continue;
          const [sha, shortSha, unixStr, parentsStr, subject, ...bodyParts] = trimmed.split('\x1f');
          if (!sha) continue;
          const tsSec = parseInt(unixStr || '0', 10);
          mergeCommits.push({
            sha: sha.trim(),
            shortSha: (shortSha || sha.slice(0, 7)).trim(),
            timestamp: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : 0,
            parents: (parentsStr || '').trim().split(/\s+/).filter(Boolean),
            subject: (subject || '').trim(),
            body: bodyParts.join('\x1f').trim(),
          });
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
        branchDetailsCache: new Map(),
        commitBodyCache: new Map(),
      };
    }
  }

  async _getBranchAheadDetails(snapshot, branchName) {
    if (!snapshot.isGitRepo || !branchName) {
      return { aheadCount: 0, behindCount: 0, commits: [] };
    }
    const cache = snapshot.branchDetailsCache;
    if (cache?.has(branchName)) return cache.get(branchName);

    const { repoRoot, baseBranch } = snapshot;
    let aheadCount = 0;
    let behindCount = 0;
    let commits = [];

    if (baseBranch && branchName !== baseBranch) {
      const countOut = await runGit(repoRoot, [
        'rev-list',
        '--left-right',
        '--count',
        `${baseBranch}...${branchName}`,
      ]).catch(() => '');
      const parts = countOut.trim().split(/\s+/);
      if (parts.length >= 2) {
        behindCount = parseInt(parts[0], 10) || 0;
        aheadCount = parseInt(parts[1], 10) || 0;
      }

      if (aheadCount > 0) {
        const logOut = await runGit(repoRoot, [
          'log',
          '--reverse',
          `--max-count=${MAX_BRANCH_COMMITS}`,
          '--format=%H%x1f%h%x1f%ct%x1f%s',
          `${baseBranch}..${branchName}`,
        ]).catch(() => '');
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
    cache?.set(branchName, res);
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

    // 4. Fallback for older merged segments (> MAX_RECENT_COMMITS ago): index commits from merge-chain body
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
        segmentsById: {},
      };
    }

    const { segIds, taskCounts } = collectValidSegments(workspaceData);
    const matchedBranches = this._matchSegmentBranches(snapshot, segIds);
    const matchedMergeCommits = this._matchSegmentMergeCommits(snapshot, segIds);

    // Fetch ahead/behind details for the most relevant matched branches (current first, then newest)
    const sortedMatched = Array.from(matchedBranches.entries()).sort((a, b) => {
      if (a[1].branch.isCurrent !== b[1].branch.isCurrent) return a[1].branch.isCurrent ? -1 : 1;
      if (a[1].merged !== b[1].merged) return a[1].merged ? 1 : -1;
      return (b[1].branch.timestampMs || 0) - (a[1].branch.timestampMs || 0);
    });

    const branchCommitsBySegment = new Map();
    const aheadDetailsBySegment = new Map();
    await Promise.all(
      sortedMatched.slice(0, MAX_ACTIVE_BRANCH_DETAILS).map(async ([segId, info]) => {
        const details = await this._getBranchAheadDetails(snapshot, info.branch.name);
        aheadDetailsBySegment.set(segId, details);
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
    for (const segId of relevantSegIds) {
      const brMatch = matchedBranches.get(segId);
      const mcMatch = matchedMergeCommits.get(segId)?.mergeCommit || null;
      const ahead = aheadDetailsBySegment.get(segId);
      const matchedTaskSet = matchedTasksBySeg.get(segId);
      const awaitingMerge = isActiveUnmergedBranch(brMatch, ahead, mcMatch, snapshot.baseBranch);
      const merged = !awaitingMerge && Boolean(mcMatch || (brMatch?.merged && (ahead?.aheadCount || 0) === 0));
      segmentsById[segId] = {
        segmentId: segId,
        expectedBranch: buildDefaultSegmentBranch(segId),
        branchName: brMatch ? brMatch.branch.name : null,
        isCurrent: brMatch ? brMatch.branch.isCurrent : false,
        merged,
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
      segmentsById,
    };
  }

  async enrichStepDetailWithGit(workspaceRoot, stepDetail, { forceRefresh = false } = {}) {
    if (!stepDetail || !Array.isArray(stepDetail.segments)) return stepDetail;
    const snapshot = await this._loadRawSnapshot(workspaceRoot, { forceRefresh });
    if (!snapshot.isGitRepo) {
      return stepDetail;
    }

    const segIds = new Set(stepDetail.segments.map((s) => s.id).filter(Boolean));
    const matchedBranches = this._matchSegmentBranches(snapshot, segIds);
    const matchedMergeCommits = this._matchSegmentMergeCommits(snapshot, segIds);

    const branchCommitsBySegment = new Map();
    const aheadDetailsBySegment = new Map();
    await Promise.all(
      Array.from(matchedBranches.entries()).map(async ([segId, info]) => {
        const details = await this._getBranchAheadDetails(snapshot, info.branch.name);
        aheadDetailsBySegment.set(segId, details);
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
      const awaitingMerge = isActiveUnmergedBranch(brMatch, ahead, mcMatch, snapshot.baseBranch);
      const merged = !awaitingMerge && Boolean(mcMatch || (brMatch?.merged && (ahead?.aheadCount || 0) === 0));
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

    return {
      ...stepDetail,
      gitRepo: {
        isGitRepo: true,
        currentBranch: snapshot.currentBranch,
        baseBranch: snapshot.baseBranch,
        headSha: snapshot.headSha,
      },
      segments: enrichedSegments,
    };
  }
}
