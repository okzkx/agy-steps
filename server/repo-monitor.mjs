import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { normalizeRepoKey, runGit } from './git-engine.mjs';

const MAX_WATCHED_REPOS = 2;
const IDLE_EVICT_MS = 90_000;
const CLEANUP_INTERVAL_MS = 30_000;
const WORKTREE_DEBOUNCE_MS = 160;
const GITDIR_DEBOUNCE_MS = 180;
const LOCK_RETRY_MS = 220;
const MAX_STAT_FILES = 200;

const IGNORED_WORKTREE_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.vite',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  '.vs',
  '.idea',
  '.gradle',
  'target',
  'Library',
  'Temp',
  'Logs',
  'Obj',
]);

function sha1Short(parts) {
  const h = crypto.createHash('sha1');
  for (const part of parts) {
    h.update(part);
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

function isIgnoredWorktreeFilename(filename) {
  if (!filename) return false;
  const norm = String(filename).replace(/\\/g, '/').replace(/^\.?\/+/, '');
  if (!norm) return false;
  const parts = norm.split('/');
  for (const seg of parts) {
    if (IGNORED_WORKTREE_SEGMENTS.has(seg)) return true;
  }
  const leaf = parts[parts.length - 1] || '';
  if (
    leaf === '.DS_Store' ||
    leaf === 'Thumbs.db' ||
    leaf === '4913' ||
    leaf.endsWith('.swp') ||
    leaf.endsWith('.swo') ||
    leaf.endsWith('~')
  ) {
    return true;
  }
  return false;
}

function isIgnoredGitDirFilename(filename) {
  if (!filename) return false;
  const norm = String(filename).replace(/\\/g, '/').replace(/^\.?\/+/, '');
  if (!norm) return false;
  if (
    norm === 'objects' ||
    norm.startsWith('objects/') ||
    norm === 'fsmonitor--daemon' ||
    norm.startsWith('fsmonitor--daemon/') ||
    norm === 'COMMIT_EDITMSG' ||
    norm === 'MERGE_MSG' ||
    norm === 'SQUASH_MSG'
  ) {
    return true;
  }
  return false;
}

function nthSpaceIndex(str, n) {
  let idx = -1;
  for (let count = 0; count < n; count += 1) {
    idx = str.indexOf(' ', idx + 1);
    if (idx === -1) return -1;
  }
  return idx;
}

export function parsePorcelainV2(stdout) {
  const branchHeaders = [];
  const workingEntries = [];
  const dirtyPaths = [];

  if (!stdout) {
    return { branchHeaders, workingEntries, dirtyPaths };
  }

  const tokens = stdout.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i++];
    if (!token) continue;

    if (token.startsWith('# ')) {
      branchHeaders.push(token);
      continue;
    }

    if (token.startsWith('1 ')) {
      workingEntries.push(token);
      const sp = nthSpaceIndex(token, 8);
      if (sp !== -1) {
        const p = token.slice(sp + 1);
        if (p) dirtyPaths.push(p);
      }
      continue;
    }

    if (token.startsWith('2 ')) {
      const origPath = tokens[i++] || '';
      workingEntries.push(`${token}\0${origPath}`);
      const sp = nthSpaceIndex(token, 9);
      if (sp !== -1) {
        const p = token.slice(sp + 1);
        if (p) dirtyPaths.push(p);
      }
      continue;
    }

    if (token.startsWith('u ')) {
      workingEntries.push(token);
      const sp = nthSpaceIndex(token, 10);
      if (sp !== -1) {
        const p = token.slice(sp + 1);
        if (p) dirtyPaths.push(p);
      }
      continue;
    }

    if (token.startsWith('? ')) {
      workingEntries.push(token);
      const p = token.slice(2);
      if (p) dirtyPaths.push(p);
      continue;
    }

    workingEntries.push(token);
  }

  return { branchHeaders, workingEntries, dirtyPaths };
}

async function safeLstatSig(absPath) {
  try {
    const st = await fs.lstat(absPath);
    return `${st.size}:${st.mtimeMs}:${st.isDirectory() ? 'd' : 'f'}`;
  } catch {
    return '-';
  }
}

function safeResolveInsideRepo(repoRoot, relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const trimmed = relPath.trim();
  if (!trimmed) return null;
  const normRoot = path.resolve(repoRoot);
  const abs = path.resolve(normRoot, trimmed);
  const rootKey = normalizeRepoKey(normRoot);
  const absKey = normalizeRepoKey(abs);
  if (absKey !== rootKey && !absKey.startsWith(rootKey + path.sep)) {
    return null;
  }
  return abs;
}

async function readFastGitMetaSig(gitDir, commonDir) {
  let headText = '';
  let headRefTarget = '';
  try {
    headText = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim().slice(0, 256);
    if (headText.startsWith('ref:')) {
      headRefTarget = headText.slice(4).trim();
    }
  } catch {
    headText = '';
  }

  const probePaths = [
    path.join(gitDir, 'HEAD'),
    path.join(gitDir, 'index'),
    path.join(gitDir, 'logs', 'HEAD'),
    path.join(gitDir, 'MERGE_HEAD'),
    path.join(gitDir, 'rebase-merge'),
    path.join(gitDir, 'rebase-apply'),
    path.join(gitDir, 'CHERRY_PICK_HEAD'),
    path.join(gitDir, 'REVERT_HEAD'),
    path.join(commonDir, 'packed-refs'),
    path.join(commonDir, 'refs', 'stash'),
    path.join(commonDir, 'logs', 'refs', 'stash'),
    path.join(commonDir, 'worktrees'),
  ];
  if (headRefTarget) {
    probePaths.push(path.join(commonDir, headRefTarget));
  }

  const stats = await Promise.all(probePaths.map((p) => safeLstatSig(p)));
  return `${headText}|${stats.join('|')}`;
}

async function resolveGitDirs(repoRoot) {
  const res = await runGit(repoRoot, ['rev-parse', '--absolute-git-dir', '--git-common-dir'], {
    allowExitCodes: [0, 128],
    noOptionalLocks: true,
  });
  if (res.code !== 0) {
    return null;
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const gitDir = path.resolve(repoRoot, lines[0]);
  const commonDir = lines[1] ? path.resolve(repoRoot, lines[1]) : gitDir;
  return { gitDir, commonDir };
}

async function computeRepoFingerprint(repoRoot, gitDir, commonDir, watchFilePath = '') {
  const [statusRes, refsRes, stashLogSig, worktreesSig] = await Promise.all([
    runGit(repoRoot, ['status', '--porcelain=v2', '--branch', '-z', '-uall'], {
      allowExitCodes: [0, 128],
      noOptionalLocks: true,
    }),
    runGit(
      repoRoot,
      [
        'for-each-ref',
        '--format=%(refname)%09%(objectname)',
        'refs/heads',
        'refs/remotes',
        'refs/tags',
        'refs/stash',
      ],
      {
        allowExitCodes: [0, 128],
        noOptionalLocks: true,
      },
    ),
    safeLstatSig(path.join(commonDir, 'logs', 'refs', 'stash')),
    safeLstatSig(path.join(commonDir, 'worktrees')),
  ]);

  if (statusRes.code !== 0) {
    throw new Error(statusRes.stderr || 'git status fingerprint failed');
  }

  const { branchHeaders, workingEntries, dirtyPaths } = parsePorcelainV2(statusRes.stdout);

  const activeOps = [
    fsSync.existsSync(path.join(gitDir, 'MERGE_HEAD')) ? 'M' : '',
    fsSync.existsSync(path.join(gitDir, 'rebase-merge')) ? 'RM' : '',
    fsSync.existsSync(path.join(gitDir, 'rebase-apply')) ? 'RA' : '',
    fsSync.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD')) ? 'CP' : '',
    fsSync.existsSync(path.join(gitDir, 'REVERT_HEAD')) ? 'RV' : '',
  ].join(',');

  const normWatch = watchFilePath ? watchFilePath.replace(/\\/g, '/') : '';
  const dirtySet = new Set(dirtyPaths.map((p) => p.replace(/\\/g, '/')));
  const statPathList = [];
  const seenStat = new Set();
  const pushStatTarget = (rel) => {
    if (!rel || statPathList.length >= MAX_STAT_FILES) return;
    const norm = rel.replace(/\\/g, '/');
    if (seenStat.has(norm)) return;
    const abs = safeResolveInsideRepo(repoRoot, norm);
    if (!abs) return;
    seenStat.add(norm);
    statPathList.push({ rel: norm, abs });
  };

  if (normWatch && dirtySet.has(normWatch)) {
    pushStatTarget(normWatch);
  }
  for (const p of dirtyPaths) {
    pushStatTarget(p);
  }
  statPathList.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const fileStatParts = await Promise.all(
    statPathList.map(async ({ rel, abs }) => `${rel}=${await safeLstatSig(abs)}`),
  );

  const historyToken = sha1Short([
    ...branchHeaders,
    refsRes.code === 0 ? refsRes.stdout : '',
    activeOps,
    stashLogSig,
    worktreesSig,
  ]);
  const workingToken = sha1Short([...workingEntries, ...fileStatParts]);

  return {
    repoPath: repoRoot,
    repoSignature: `${historyToken}:${workingToken}`,
    historyToken,
    workingToken,
    dirtyCount: dirtyPaths.length,
    checkedAt: Date.now(),
  };
}

export class RepoMonitor {
  constructor() {
    this.entries = new Map();
    this.cleanupTimer = setInterval(() => {
      this._evictIdle();
    }, CLEANUP_INTERVAL_MS);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  _closeEntry(entry) {
    if (!entry || entry.closed) return;
    entry.closed = true;
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.lockRetryTimer) {
      clearTimeout(entry.lockRetryTimer);
      entry.lockRetryTimer = null;
    }
    for (const w of entry.watchers) {
      try {
        w.close();
      } catch {
        // Ignore watcher close errors
      }
    }
    entry.watchers = [];
    entry.watcherActive = false;
  }

  _evictIdle() {
    const now = Date.now();
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.lastAccessAt > IDLE_EVICT_MS) {
        this._closeEntry(entry);
        this.entries.delete(key);
      }
    }
  }

  _enforceCapacity(keepKey) {
    if (this.entries.size <= MAX_WATCHED_REPOS) return;
    const candidates = Array.from(this.entries.entries())
      .filter(([k]) => k !== keepKey)
      .sort((a, b) => a[1].lastAccessAt - b[1].lastAccessAt);
    while (this.entries.size > MAX_WATCHED_REPOS && candidates.length > 0) {
      const [evictKey, evictEntry] = candidates.shift();
      this._closeEntry(evictEntry);
      this.entries.delete(evictKey);
    }
  }

  _scheduleBump(entry, delayMs) {
    if (entry.closed) return;
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      if (entry.closed) return;
      if (fsSync.existsSync(path.join(entry.gitDir, 'index.lock'))) {
        this._scheduleLockRetry(entry);
        return;
      }
      entry.dirtyHintSeq += 1;
    }, delayMs);
    if (typeof entry.debounceTimer.unref === 'function') {
      entry.debounceTimer.unref();
    }
  }

  _scheduleLockRetry(entry) {
    if (entry.closed || entry.lockRetryTimer) return;
    entry.lockRetryTimer = setTimeout(() => {
      entry.lockRetryTimer = null;
      if (entry.closed) return;
      if (fsSync.existsSync(path.join(entry.gitDir, 'index.lock'))) {
        this._scheduleLockRetry(entry);
        return;
      }
      entry.dirtyHintSeq += 1;
    }, LOCK_RETRY_MS);
    if (typeof entry.lockRetryTimer.unref === 'function') {
      entry.lockRetryTimer.unref();
    }
  }

  _attachWatchers(entry) {
    const watchTargets = [
      { dir: entry.repoRoot, kind: 'worktree' },
      { dir: entry.gitDir, kind: 'gitdir' },
    ];
    if (normalizeRepoKey(entry.commonDir) !== normalizeRepoKey(entry.gitDir)) {
      watchTargets.push({ dir: entry.commonDir, kind: 'gitdir' });
    }

    const seenDirs = new Set();
    let attachedWorktree = false;
    let attachedGitDir = false;

    for (const target of watchTargets) {
      const dirKey = normalizeRepoKey(target.dir);
      if (seenDirs.has(dirKey)) continue;
      seenDirs.add(dirKey);

      try {
        const watcher = fsSync.watch(target.dir, { recursive: true }, (_eventType, filename) => {
          if (entry.closed) return;
          if (target.kind === 'worktree') {
            if (isIgnoredWorktreeFilename(filename)) return;
            this._scheduleBump(entry, WORKTREE_DEBOUNCE_MS);
          } else {
            if (isIgnoredGitDirFilename(filename)) return;
            this._scheduleBump(entry, GITDIR_DEBOUNCE_MS);
          }
        });
        watcher.on('error', () => {
          entry.watcherActive = false;
        });
        if (typeof watcher.unref === 'function') {
          watcher.unref();
        }
        entry.watchers.push(watcher);
        if (target.kind === 'worktree') attachedWorktree = true;
        if (target.kind === 'gitdir') attachedGitDir = true;
      } catch {
        // Unsupported recursive watch or inaccessible directory; fallback polling remains active
      }
    }

    entry.watcherActive = attachedWorktree && attachedGitDir;
  }

  async _ensureEntry(repoRoot) {
    const resolvedRoot = path.resolve(repoRoot);
    const key = normalizeRepoKey(resolvedRoot);
    const existing = this.entries.get(key);
    if (existing && !existing.closed) {
      existing.lastAccessAt = Date.now();
      return existing;
    }

    const dirs = await resolveGitDirs(resolvedRoot);
    if (!dirs) return null;

    const entry = {
      repoRoot: resolvedRoot,
      gitDir: dirs.gitDir,
      commonDir: dirs.commonDir,
      watchers: [],
      watcherActive: false,
      dirtyHintSeq: 0,
      lastCheckedHintSeq: -1,
      lastFastMetaSig: '',
      lastWatchFilePath: '',
      lastWatchFileSig: '',
      lastCheckAt: 0,
      lastCheckDurationMs: 120,
      lastAccessAt: Date.now(),
      generation: 0,
      fingerprint: null,
      inFlight: null,
      debounceTimer: null,
      lockRetryTimer: null,
      closed: false,
    };

    this._attachWatchers(entry);
    this.entries.set(key, entry);
    this._enforceCapacity(key);
    return entry;
  }

  invalidate(repoPath) {
    if (!repoPath) return;
    const key = normalizeRepoKey(repoPath);
    const entry = this.entries.get(key);
    if (!entry || entry.closed) return;
    entry.generation += 1;
    entry.dirtyHintSeq += 1;
    entry.fingerprint = null;
    entry.inFlight = null;
  }

  async inspect(repoRoot, options = {}) {
    if (!repoRoot) return null;
    const { forceCheck = false, watchFilePath = '' } = options;

    const entry = await this._ensureEntry(repoRoot);
    if (!entry) return null;

    const normWatchFile = typeof watchFilePath === 'string' ? watchFilePath.trim().replace(/\\/g, '/') : '';

    if (!forceCheck && entry.fingerprint && fsSync.existsSync(path.join(entry.gitDir, 'index.lock'))) {
      this._scheduleLockRetry(entry);
      return {
        ...entry.fingerprint,
        watcherActive: entry.watcherActive,
      };
    }

    const [fastMetaSig, watchFileSig] = await Promise.all([
      readFastGitMetaSig(entry.gitDir, entry.commonDir),
      normWatchFile
        ? (() => {
            const abs = safeResolveInsideRepo(entry.repoRoot, normWatchFile);
            return abs ? safeLstatSig(abs) : Promise.resolve('');
          })()
        : Promise.resolve(''),
    ]);

    const now = Date.now();
    const safetyIntervalMs = entry.watcherActive
      ? Math.min(30_000, Math.max(10_000, entry.lastCheckDurationMs * 25))
      : Math.min(15_000, Math.max(3_000, entry.lastCheckDurationMs * 6));

    const noCache = !entry.fingerprint;
    const watcherBumped = entry.dirtyHintSeq !== entry.lastCheckedHintSeq;
    const fastMetaChanged = fastMetaSig !== entry.lastFastMetaSig;
    let watchFileChanged = false;
    if (normWatchFile) {
      if (normWatchFile !== entry.lastWatchFilePath) {
        entry.lastWatchFilePath = normWatchFile;
        entry.lastWatchFileSig = watchFileSig;
      } else if (watchFileSig !== entry.lastWatchFileSig) {
        watchFileChanged = true;
      }
    } else {
      entry.lastWatchFilePath = '';
      entry.lastWatchFileSig = '';
    }
    const safetyDue = now - entry.lastCheckAt >= safetyIntervalMs;

    const needsCheck =
      Boolean(forceCheck) || noCache || watcherBumped || fastMetaChanged || watchFileChanged || safetyDue;

    if (!needsCheck && entry.fingerprint) {
      return {
        ...entry.fingerprint,
        watcherActive: entry.watcherActive,
      };
    }

    if (entry.inFlight && !forceCheck) {
      return entry.inFlight;
    }

    const runGeneration = entry.generation;
    const seqAtStart = entry.dirtyHintSeq;
    const t0 = Date.now();

    const task = (async () => {
      try {
        const fp = await computeRepoFingerprint(
          entry.repoRoot,
          entry.gitDir,
          entry.commonDir,
          normWatchFile,
        );
        const elapsed = Date.now() - t0;
        const [postMetaSig, postWatchSig] = await Promise.all([
          readFastGitMetaSig(entry.gitDir, entry.commonDir),
          normWatchFile
            ? (() => {
                const abs = safeResolveInsideRepo(entry.repoRoot, normWatchFile);
                return abs ? safeLstatSig(abs) : Promise.resolve('');
              })()
            : Promise.resolve(''),
        ]);

        if (!entry.closed && entry.generation === runGeneration) {
          entry.fingerprint = fp;
          entry.lastCheckedHintSeq = seqAtStart;
          entry.lastFastMetaSig = postMetaSig;
          entry.lastWatchFilePath = normWatchFile;
          entry.lastWatchFileSig = postWatchSig;
          entry.lastCheckAt = Date.now();
          entry.lastCheckDurationMs = Math.max(50, elapsed);
        }

        return {
          ...fp,
          watcherActive: entry.watcherActive,
        };
      } catch {
        this._scheduleBump(entry, 400);
        if (entry.fingerprint) {
          return {
            ...entry.fingerprint,
            watcherActive: entry.watcherActive,
          };
        }
        return null;
      } finally {
        if (entry.inFlight === task) {
          entry.inFlight = null;
        }
      }
    })();

    entry.inFlight = task;
    return task;
  }

  closeRepo(repoPath) {
    if (!repoPath) return;
    const key = normalizeRepoKey(repoPath);
    const entry = this.entries.get(key);
    if (entry) {
      this._closeEntry(entry);
      this.entries.delete(key);
    }
  }

  closeAll() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const entry of this.entries.values()) {
      this._closeEntry(entry);
    }
    this.entries.clear();
  }
}
