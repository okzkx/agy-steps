import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildUntrackedFileDiff, parseUnifiedDiff } from './diff-parser.mjs';

const GIT_BASE_ARGS = [
  '-c',
  'core.quotepath=false',
  '-c',
  'i18n.logOutputEncoding=utf-8',
  '-c',
  'color.ui=never',
];

const REPO_ROOT_CACHE_HIT_TTL_MS = 15_000;
const REPO_ROOT_CACHE_MISS_TTL_MS = 3_000;
const repoRootCache = new Map();

export function normalizeRepoKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function runGit(cwd, args, options = {}) {
  const {
    allowExitCodes = [0],
    maxBuffer = 16 * 1024 * 1024,
    timeout = 30_000,
    noOptionalLocks = false,
  } = options;

  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...GIT_BASE_ARGS, ...args],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer,
        timeout,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          ...(noOptionalLocks ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
        },
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, code: 0 });
          return;
        }
        const code = typeof error.code === 'number' ? error.code : -1;
        if (allowExitCodes.includes(code)) {
          resolve({ stdout: stdout || '', stderr: stderr || '', code });
          return;
        }
        const detail = (stderr || stdout || error.message || 'git command failed').trim();
        reject(new Error(`git ${args[0] || ''} failed (${code}): ${detail}`));
      },
    );
  });
}

function assertInsideRepo(repoRoot, relPath) {
  const normalizedRoot = path.resolve(repoRoot);
  const abs = path.resolve(normalizedRoot, relPath);
  const rootKey = normalizeRepoKey(normalizedRoot);
  const absKey = normalizeRepoKey(abs);
  if (absKey !== rootKey && !absKey.startsWith(rootKey + path.sep)) {
    throw new Error(`Path escapes repository root: ${relPath}`);
  }
  return abs;
}

function toSafeFileUri(absPath) {
  try {
    return pathToFileURL(absPath).href;
  } catch {
    return '';
  }
}

export async function resolveRepoRoot(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') {
    return null;
  }
  let target = inputPath.trim();
  if (!target) return null;
  if (target.startsWith('file://')) {
    try {
      const url = new URL(target);
      target = decodeURIComponent(url.pathname);
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(target)) {
        target = target.slice(1);
      }
    } catch {
      return null;
    }
  }
  if (target.startsWith('~')) {
    target = path.join(os.homedir(), target.slice(1));
  }
  target = path.resolve(target);

  try {
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) {
      target = path.dirname(target);
    }
  } catch {
    return null;
  }

  const cacheKey = normalizeRepoKey(target);
  const now = Date.now();
  const cached = repoRootCache.get(cacheKey);
  if (cached) {
    const age = now - cached.checkedAt;
    const hasGitAtTarget = fsSync.existsSync(path.join(target, '.git'));
    if (cached.root) {
      if (
        age < REPO_ROOT_CACHE_HIT_TTL_MS &&
        hasGitAtTarget === cached.hadGitAtTarget &&
        fsSync.existsSync(path.join(cached.root, '.git'))
      ) {
        return cached.root;
      }
    } else if (age < REPO_ROOT_CACHE_MISS_TTL_MS && !hasGitAtTarget) {
      return null;
    }
  }

  const hadGitAtTarget = fsSync.existsSync(path.join(target, '.git'));
  let resolvedRoot = null;
  try {
    const { stdout } = await runGit(target, ['rev-parse', '--show-toplevel'], {
      noOptionalLocks: true,
    });
    const top = stdout.trim();
    if (top) resolvedRoot = path.resolve(top);
  } catch {
    resolvedRoot = null;
  }

  repoRootCache.set(cacheKey, {
    root: resolvedRoot,
    checkedAt: Date.now(),
    hadGitAtTarget,
  });
  if (repoRootCache.size > 200) {
    const oldest = repoRootCache.keys().next().value;
    if (oldest) repoRootCache.delete(oldest);
  }
  return resolvedRoot;
}

export async function getRepoOverview(repoPath) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) {
    throw new Error(`Not a Git repository: ${repoPath}`);
  }

  const [
    branchRes,
    headHashRes,
    gitDirRes,
    commonDirRes,
    upstreamRes,
    remotesRes,
    refsRes,
    stashRes,
    worktreesRes,
  ] = await Promise.all([
    runGit(root, ['symbolic-ref', '--short', 'HEAD'], { allowExitCodes: [0, 128], noOptionalLocks: true }),
    runGit(root, ['rev-parse', 'HEAD', '--short', 'HEAD'], { allowExitCodes: [0, 128], noOptionalLocks: true }),
    runGit(root, ['rev-parse', '--absolute-git-dir'], { allowExitCodes: [0, 128], noOptionalLocks: true }),
    runGit(root, ['rev-parse', '--git-common-dir'], { allowExitCodes: [0, 128], noOptionalLocks: true }),
    runGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
      allowExitCodes: [0, 128],
      noOptionalLocks: true,
    }),
    runGit(root, ['remote'], { allowExitCodes: [0, 128], noOptionalLocks: true }),
    runGit(
      root,
      [
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(refname)%09%(refname:short)%09%(objectname:short)%09%(HEAD)',
        'refs/heads',
        'refs/remotes',
        'refs/tags',
      ],
      { allowExitCodes: [0, 128], noOptionalLocks: true },
    ),
    runGit(root, ['stash', 'list', '--format=%gd%x09%gs%x09%cr'], {
      allowExitCodes: [0, 128],
      noOptionalLocks: true,
    }),
    runGit(root, ['worktree', 'list', '--porcelain'], {
      allowExitCodes: [0, 128],
      noOptionalLocks: true,
    }),
  ]);

  const headLines =
    headHashRes.code === 0
      ? headHashRes.stdout
          .trim()
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const headFullHash = headLines[0] || '';
  const headHash = headLines[1] || headFullHash.slice(0, 7);
  const hasCommits = Boolean(headHash);
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() : '';
  const isDetached = hasCommits && !branch;

  let ahead = 0;
  let behind = 0;
  const upstream = upstreamRes.code === 0 ? upstreamRes.stdout.trim() : '';
  const remotes =
    remotesRes.code === 0
      ? remotesRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  if (upstream) {
    const ab = await runGit(root, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`], {
      allowExitCodes: [0, 128],
    });
    if (ab.code === 0) {
      const [bStr, aStr] = ab.stdout.trim().split(/\s+/);
      behind = Number.parseInt(bStr, 10) || 0;
      ahead = Number.parseInt(aStr, 10) || 0;
    }
  }

  let pushTarget = null;
  if (hasCommits && branch && !isDetached) {
    if (upstream) {
      const slash = upstream.indexOf('/');
      const remote = slash > 0 ? upstream.slice(0, slash) : remotes[0] || 'origin';
      const remoteBranch = slash > 0 ? upstream.slice(slash + 1) : branch;
      pushTarget = { remote, remoteBranch, hasUpstream: true };
    } else if (remotes.length > 0) {
      const preferredRemote =
        remotes.find((r) => r === 'origin') ||
        remotes.find((r) => r !== 'upstream') ||
        remotes[0];
      pushTarget = { remote: preferredRemote, remoteBranch: branch, hasUpstream: false };
    }
  }

  const gitDir = gitDirRes.stdout.trim();
  const commonDir = commonDirRes.stdout.trim()
    ? path.resolve(root, commonDirRes.stdout.trim())
    : '';
  const isWorktree = Boolean(
    gitDir && commonDir && normalizeRepoKey(gitDir) !== normalizeRepoKey(commonDir),
  );

  let activeOperation = null;
  if (gitDir) {
    if (fsSync.existsSync(path.join(gitDir, 'MERGE_HEAD'))) activeOperation = 'MERGING';
    else if (
      fsSync.existsSync(path.join(gitDir, 'rebase-merge')) ||
      fsSync.existsSync(path.join(gitDir, 'rebase-apply'))
    ) {
      activeOperation = 'REBASING';
    } else if (fsSync.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) {
      activeOperation = 'CHERRY-PICKING';
    } else if (fsSync.existsSync(path.join(gitDir, 'REVERT_HEAD'))) {
      activeOperation = 'REVERTING';
    }
  }

  const localBranches = [];
  const remoteBranches = [];
  const tags = [];
  for (const line of refsRes.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const [fullRef, shortName, sha, headMark] = line.split('\t');
    if (fullRef.startsWith('refs/heads/')) {
      localBranches.push({ name: shortName, sha, isCurrent: headMark === '*' });
    } else if (fullRef.startsWith('refs/remotes/')) {
      if (!shortName.endsWith('/HEAD')) {
        remoteBranches.push({ name: shortName, sha });
      }
    } else if (fullRef.startsWith('refs/tags/')) {
      tags.push({ name: shortName, sha });
    }
  }

  const stashes = stashRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [ref, message, relDate] = line.split('\t');
      return { ref, message, relDate };
    });

  const worktrees = [];
  let curWt = null;
  for (const line of worktreesRes.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      if (curWt) worktrees.push(curWt);
      const wtPath = path.resolve(line.slice('worktree '.length).trim());
      curWt = {
        path: wtPath,
        name: path.basename(wtPath),
        branch: '',
        head: '',
        isCurrent: normalizeRepoKey(wtPath) === normalizeRepoKey(root),
      };
    } else if (curWt && line.startsWith('HEAD ')) {
      curWt.head = line.slice(5).trim().slice(0, 7);
    } else if (curWt && line.startsWith('branch ')) {
      curWt.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    }
  }
  if (curWt) worktrees.push(curWt);

  return {
    repoPath: root,
    name: path.basename(root),
    branch: branch || (isDetached ? `HEAD @ ${headHash}` : '(unborn)'),
    isDetached,
    hasCommits,
    headHash,
    headFullHash,
    upstream,
    ahead,
    behind,
    remotes,
    pushTarget,
    isWorktree,
    activeOperation,
    localBranches,
    remoteBranches: remoteBranches.slice(0, 60),
    tags: tags.slice(0, 40),
    stashes,
    worktrees,
  };
}

function parseNumstatZ(stdout) {
  const map = new Map();
  if (!stdout) return map;
  const parts = stdout.split('\0');
  let i = 0;
  while (i < parts.length) {
    const rec = parts[i++];
    if (!rec) continue;
    const tab1 = rec.indexOf('\t');
    const tab2 = rec.indexOf('\t', tab1 + 1);
    if (tab1 === -1 || tab2 === -1) continue;
    const addRaw = rec.slice(0, tab1);
    const delRaw = rec.slice(tab1 + 1, tab2);
    const restPath = rec.slice(tab2 + 1);
    let filePath = restPath;
    if (!restPath) {
      const oldPath = parts[i++] || '';
      const newPath = parts[i++] || '';
      filePath = newPath || oldPath;
    }
    const isBinary = addRaw === '-' || delRaw === '-';
    map.set(filePath, {
      additions: isBinary ? 0 : Number.parseInt(addRaw, 10) || 0,
      deletions: isBinary ? 0 : Number.parseInt(delRaw, 10) || 0,
      isBinary,
    });
  }
  return map;
}

export async function getWorkingStatus(repoPath) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) {
    throw new Error(`Not a Git repository: ${repoPath}`);
  }

  const [statusRes, unstagedStatRes, stagedStatRes] = await Promise.all([
    runGit(root, ['status', '--porcelain=v1', '-z', '-uall'], { noOptionalLocks: true }),
    runGit(root, ['diff', '--numstat', '-z'], { allowExitCodes: [0, 1], noOptionalLocks: true }),
    runGit(root, ['diff', '--cached', '--numstat', '-z'], { allowExitCodes: [0, 1], noOptionalLocks: true }),
  ]);

  const unstagedStats = parseNumstatZ(unstagedStatRes.stdout);
  const stagedStats = parseNumstatZ(stagedStatRes.stdout);

  const staged = [];
  const unstaged = [];
  const untracked = [];
  const conflicted = [];

  const tokens = statusRes.stdout.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i++];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    let origPath;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      origPath = tokens[i++] || undefined;
    }

    const absPath = path.join(root, filePath);
    const fileUri = toSafeFileUri(absPath);

    const isConflict =
      (x === 'U' || y === 'U') ||
      (x === 'A' && y === 'A') ||
      (x === 'D' && y === 'D');

    if (isConflict) {
      conflicted.push({
        path: filePath,
        origPath,
        status: `${x}${y}`,
        section: 'conflicted',
        additions: 0,
        deletions: 0,
        isBinary: false,
        absPath,
        fileUri,
      });
      continue;
    }

    if (x === '?' && y === '?') {
      untracked.push({
        path: filePath,
        status: 'U',
        section: 'untracked',
        additions: 0,
        deletions: 0,
        isBinary: false,
        absPath,
        fileUri,
      });
      continue;
    }

    if (x !== ' ' && x !== '?') {
      const st = stagedStats.get(filePath) || { additions: 0, deletions: 0, isBinary: false };
      staged.push({
        path: filePath,
        origPath,
        status: x,
        section: 'staged',
        additions: st.additions,
        deletions: st.deletions,
        isBinary: st.isBinary,
        absPath,
        fileUri,
      });
    }

    if (y !== ' ' && y !== '?') {
      const st = unstagedStats.get(filePath) || { additions: 0, deletions: 0, isBinary: false };
      unstaged.push({
        path: filePath,
        origPath,
        status: y,
        section: 'unstaged',
        additions: st.additions,
        deletions: st.deletions,
        isBinary: st.isBinary,
        absPath,
        fileUri,
      });
    }
  }

  return {
    repoPath: root,
    staged,
    unstaged,
    untracked,
    conflicted,
    counts: {
      staged: staged.length,
      unstaged: unstaged.length,
      untracked: untracked.length,
      conflicted: conflicted.length,
      total: staged.length + unstaged.length + untracked.length + conflicted.length,
    },
  };
}

export async function getWorkingDiff(repoPath, filePath, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  const absPath = assertInsideRepo(root, filePath);

  const {
    staged = false,
    untracked = false,
    origPath = '',
    ignoreWhitespace = false,
    contextLines = 3,
    maxBytes = 262144,
  } = options;

  if (untracked) {
    const buf = await fs.readFile(absPath);
    const parsed = buildUntrackedFileDiff(buf, maxBytes);
    return {
      repoPath: root,
      filePath,
      origPath: origPath || undefined,
      staged: false,
      untracked: true,
      absPath,
      fileUri: toSafeFileUri(absPath),
      ...parsed,
    };
  }

  const args = ['diff', `--unified=${contextLines}`, '--find-renames'];
  if (staged) args.push('--cached');
  if (ignoreWhitespace) args.push('-w');
  args.push('--');
  if (origPath) args.push(origPath);
  args.push(filePath);

  const { stdout } = await runGit(root, args, { allowExitCodes: [0, 1], noOptionalLocks: true });
  const parsed = parseUnifiedDiff(stdout, maxBytes);
  return {
    repoPath: root,
    filePath,
    origPath: origPath || undefined,
    staged,
    untracked: false,
    absPath,
    fileUri: toSafeFileUri(absPath),
    ...parsed,
  };
}

function parseRefs(rawRefs) {
  if (!rawRefs) return [];
  const result = [];
  for (const rawPart of rawRefs.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    if (part === 'refs/stash' || part.startsWith('refs/stash')) continue;
    if (part.startsWith('HEAD -> ')) {
      const target = part.slice('HEAD -> '.length).trim().replace(/^refs\/heads\//, '');
      result.push({ type: 'branch', label: target, isCurrent: true });
    } else if (part === 'HEAD') {
      result.push({ type: 'head', label: 'HEAD', isCurrent: true });
    } else if (part.startsWith('tag: ')) {
      const tagName = part.slice('tag: '.length).trim().replace(/^refs\/tags\//, '');
      result.push({ type: 'tag', label: tagName });
    } else if (part.startsWith('refs/heads/')) {
      result.push({ type: 'branch', label: part.slice('refs/heads/'.length) });
    } else if (part.startsWith('refs/remotes/')) {
      const remoteName = part.slice('refs/remotes/'.length);
      if (/\/HEAD(\s+->|$)/.test(remoteName)) continue;
      result.push({ type: 'remote', label: remoteName });
    } else if (part.startsWith('refs/tags/')) {
      result.push({ type: 'tag', label: part.slice('refs/tags/'.length) });
    } else if (part.startsWith('refs/')) {
      continue;
    } else if (/\/HEAD(\s+->|$)/.test(part)) {
      continue;
    } else if (part.includes('/')) {
      result.push({ type: 'remote', label: part });
    } else {
      result.push({ type: 'branch', label: part });
    }
  }
  const rank = (r) => {
    if (r.isCurrent) return 0;
    if (r.type === 'head') return 1;
    if (r.type === 'branch') return 2;
    if (r.type === 'remote') return 3;
    return 4;
  };
  result.sort((a, b) => rank(a) - rank(b));
  return result;
}

function parseCommitRecords(stdout) {
  if (!stdout) return [];
  const commits = [];
  for (const rawRec of stdout.split('\x1e')) {
    const rec = rawRec.replace(/^[\r\n]+/, '');
    if (!rec) continue;
    const parts = rec.split('\x1f');
    if (parts.length < 9) continue;
    const [hash, shortHash, parentsRaw, authorName, authorEmail, authorTs, relDate, refsRaw, subject] =
      parts;
    commits.push({
      hash,
      shortHash,
      parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
      authorName,
      authorEmail,
      authorTimestamp: Number.parseInt(authorTs, 10) || 0,
      relDate,
      refs: parseRefs(refsRaw),
      subject,
    });
  }
  return commits;
}

export async function getCommitHistory(repoPath, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  const {
    ref = '',
    allBranches = true,
    search = '',
    author = '',
    filePath = '',
    limit = 80,
    skip = 0,
  } = options;

  const safeLimit = Math.max(1, Math.min(300, Number(limit) || 80));
  const safeSkip = Math.max(0, Number(skip) || 0);

  const fmt = '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ar%x1f%D%x1f%s%x1e';
  const args = [
    'log',
    '--date-order',
    '--decorate=full',
    `--format=${fmt}`,
    '-n',
    String(safeLimit + 1),
    `--skip=${safeSkip}`,
  ];

  const trimmedSearch = (search || '').trim();
  const isHashQuery = /^[0-9a-f]{4,40}$/i.test(trimmedSearch);

  if (trimmedSearch && !isHashQuery) {
    args.push(`--grep=${trimmedSearch}`, '--regexp-ignore-case');
  }
  if (author && author.trim()) {
    args.push(`--author=${author.trim()}`, '--regexp-ignore-case');
  }

  if (ref && ref.trim()) {
    args.push(ref.trim());
  } else if (allBranches) {
    args.push('--exclude=refs/stash', '--exclude=refs/notes/*', '--all');
  }

  if (filePath && filePath.trim()) {
    args.push('--follow', '--', filePath.trim());
  }

  if (isHashQuery) {
    const revCheck = await runGit(root, ['rev-parse', '--verify', `${trimmedSearch}^{commit}`], {
      allowExitCodes: [0, 128],
    });
    if (revCheck.code === 0 && revCheck.stdout.trim()) {
      const singleHash = revCheck.stdout.trim();
      const singleRes = await runGit(root, ['show', '-s', '--decorate=full', `--format=${fmt}`, singleHash], {
        allowExitCodes: [0, 128],
      });
      const commits = parseCommitRecords(singleRes.stdout);
      return { repoPath: root, commits, hasMore: false, skip: 0 };
    }
    args.push(`--grep=${trimmedSearch}`, '--regexp-ignore-case');
  }

  const res = await runGit(root, args, { allowExitCodes: [0, 128] });
  if (res.code !== 0) {
    return { repoPath: root, commits: [], hasMore: false, skip: safeSkip };
  }

  const allParsed = parseCommitRecords(res.stdout);
  const hasMore = allParsed.length > safeLimit;
  const commits = hasMore ? allParsed.slice(0, safeLimit) : allParsed;

  return {
    repoPath: root,
    commits,
    hasMore,
    skip: safeSkip,
  };
}

export async function getCommitDetail(repoPath, hash) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  if (!hash || !/^[0-9a-fA-F^~@{}.\-_/]+$/.test(hash.trim())) {
    throw new Error(`Invalid commit reference: ${hash}`);
  }
  const ref = hash.trim();

  const metaFmt = '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ai%x1f%ar%x1f%cn%x1f%ci%x1f%D%x1f%s%x1f%b';
  const [metaRes, nameStatusRes, numstatRes] = await Promise.all([
    runGit(root, ['show', '-s', '--decorate=full', `--format=${metaFmt}`, ref]),
    runGit(root, [
      'diff-tree',
      '--no-commit-id',
      '-r',
      '--root',
      '-M',
      '-m',
      '--first-parent',
      '--name-status',
      '-z',
      ref,
    ]),
    runGit(root, [
      'diff-tree',
      '--no-commit-id',
      '-r',
      '--root',
      '-M',
      '-m',
      '--first-parent',
      '--numstat',
      '-z',
      ref,
    ]),
  ]);

  const parts = metaRes.stdout.split('\x1f');
  const commit = {
    hash: parts[0]?.trim() || ref,
    shortHash: parts[1]?.trim() || ref.slice(0, 7),
    parents: (parts[2] || '').trim().split(' ').filter(Boolean),
    authorName: parts[3] || '',
    authorEmail: parts[4] || '',
    authorDate: parts[5] || '',
    relDate: parts[6] || '',
    committerName: parts[7] || '',
    committerDate: parts[8] || '',
    refs: parseRefs(parts[9] || ''),
    subject: parts[10] || '',
    body: (parts[11] || '').trim(),
  };

  const numstats = parseNumstatZ(numstatRes.stdout);
  const files = [];
  const nsTokens = nameStatusRes.stdout.split('\0');
  let i = 0;
  let totalInsertions = 0;
  let totalDeletions = 0;

  while (i < nsTokens.length) {
    const statusRaw = nsTokens[i++];
    if (!statusRaw) continue;
    const statusChar = statusRaw[0];
    let filePath = '';
    let origPath;
    if (statusChar === 'R' || statusChar === 'C') {
      origPath = nsTokens[i++] || '';
      filePath = nsTokens[i++] || '';
    } else {
      filePath = nsTokens[i++] || '';
    }
    if (!filePath) continue;
    const st = numstats.get(filePath) || { additions: 0, deletions: 0, isBinary: false };
    totalInsertions += st.additions;
    totalDeletions += st.deletions;
    const absPath = path.join(root, filePath);
    files.push({
      path: filePath,
      origPath,
      status: statusChar,
      additions: st.additions,
      deletions: st.deletions,
      isBinary: st.isBinary,
      absPath,
      fileUri: toSafeFileUri(absPath),
    });
  }

  return {
    repoPath: root,
    commit,
    files,
    stats: {
      filesChanged: files.length,
      insertions: totalInsertions,
      deletions: totalDeletions,
    },
  };
}

export async function getCommitFileDiff(repoPath, hash, filePath, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  const absPath = assertInsideRepo(root, filePath);

  const {
    origPath = '',
    ignoreWhitespace = false,
    contextLines = 3,
    maxBytes = 262144,
  } = options;

  const args = [
    'show',
    '--format=',
    '--patch',
    '--root',
    '-M',
    '-m',
    '--first-parent',
    `--unified=${contextLines}`,
  ];
  if (ignoreWhitespace) args.push('-w');
  args.push(hash.trim(), '--');
  if (origPath) args.push(origPath);
  args.push(filePath);

  const { stdout } = await runGit(root, args);
  const parsed = parseUnifiedDiff(stdout, maxBytes);
  return {
    repoPath: root,
    hash: hash.trim(),
    filePath,
    origPath: origPath || undefined,
    absPath,
    fileUri: toSafeFileUri(absPath),
    ...parsed,
  };
}

export async function stageFiles(repoPath, paths = [], all = false) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  if (all) {
    await runGit(root, ['add', '-A']);
    return getWorkingStatus(root);
  }
  if (!paths.length) return getWorkingStatus(root);
  for (const p of paths) assertInsideRepo(root, p);
  await runGit(root, ['add', '--', ...paths]);
  return getWorkingStatus(root);
}

export async function unstageFiles(repoPath, paths = [], all = false) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  const headCheck = await runGit(root, ['rev-parse', '--verify', 'HEAD'], {
    allowExitCodes: [0, 128],
  });
  const hasHead = headCheck.code === 0;

  if (all) {
    if (hasHead) {
      await runGit(root, ['restore', '--staged', '--', '.']);
    } else {
      await runGit(root, ['rm', '--cached', '-r', '--ignore-unmatch', '.']);
    }
    return getWorkingStatus(root);
  }

  if (!paths.length) return getWorkingStatus(root);
  for (const p of paths) assertInsideRepo(root, p);

  if (hasHead) {
    await runGit(root, ['restore', '--staged', '--', ...paths]);
  } else {
    await runGit(root, ['rm', '--cached', '--ignore-unmatch', '--', ...paths]);
  }
  return getWorkingStatus(root);
}

export async function discardFiles(repoPath, paths = [], untracked = false) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  if (!paths.length) return getWorkingStatus(root);

  if (untracked) {
    for (const p of paths) {
      const abs = assertInsideRepo(root, p);
      await fs.rm(abs, { recursive: true, force: true });
    }
  } else {
    for (const p of paths) assertInsideRepo(root, p);
    await runGit(root, ['restore', '--worktree', '--', ...paths]);
  }
  return getWorkingStatus(root);
}

export async function createCommit(repoPath, message, { amend = false } = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  const trimmed = (message || '').trim();
  if (!trimmed) {
    throw new Error('Commit message cannot be empty.');
  }
  const args = ['commit', '-m', trimmed];
  if (amend) args.push('--amend');
  const { stdout } = await runGit(root, args);
  return {
    output: stdout.trim(),
    overview: await getRepoOverview(root),
    status: await getWorkingStatus(root),
  };
}

export async function checkoutBranch(repoPath, branchName) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);
  const name = (branchName || '').trim();
  if (!name) throw new Error('Branch name is required.');
  await runGit(root, ['switch', name]);
  return {
    overview: await getRepoOverview(root),
    status: await getWorkingStatus(root),
  };
}

export async function stashAction(repoPath, action, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  if (action === 'push') {
    const args = ['stash', 'push'];
    if (options.includeUntracked) args.push('-u');
    if (options.message && options.message.trim()) {
      args.push('-m', options.message.trim());
    }
    await runGit(root, args);
  } else if (action === 'pop') {
    await runGit(root, ['stash', 'pop', ...(options.ref ? [options.ref] : [])]);
  } else if (action === 'apply') {
    await runGit(root, ['stash', 'apply', ...(options.ref ? [options.ref] : [])]);
  } else if (action === 'drop') {
    if (!options.ref) throw new Error('Stash ref required for drop');
    await runGit(root, ['stash', 'drop', options.ref]);
  } else {
    throw new Error(`Unsupported stash action: ${action}`);
  }

  return {
    overview: await getRepoOverview(root),
    status: await getWorkingStatus(root),
  };
}

export async function pushBranch(repoPath, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  const before = await getRepoOverview(root);
  if (!before.hasCommits || before.isDetached) {
    throw new Error('当前处于游离 HEAD 或暂无提交，无法推送。');
  }

  const targetRemote = (options.remote || '').trim() || before.pushTarget?.remote || '';
  if (!targetRemote) {
    throw new Error('当前仓库未配置 Git 远端 (remote)，无法推送。');
  }
  if (before.remotes.length > 0 && !before.remotes.includes(targetRemote)) {
    throw new Error(`未找到指定远端：${targetRemote}`);
  }

  const branch = before.branch;
  let args;
  let pushedTo;

  if (before.upstream && (!options.remote || targetRemote === before.pushTarget?.remote)) {
    const remoteBranch = before.pushTarget?.remoteBranch || branch;
    args = ['push', targetRemote, `HEAD:refs/heads/${remoteBranch}`];
    pushedTo = `${targetRemote}/${remoteBranch}`;
  } else {
    args = ['push', '-u', targetRemote, branch];
    pushedTo = `${targetRemote}/${branch}`;
  }

  const res = await runGit(root, args, { timeout: 60_000 });
  const output = (res.stderr || res.stdout || '').trim();

  return {
    remote: targetRemote,
    branch,
    pushedTo,
    output,
    overview: await getRepoOverview(root),
    status: await getWorkingStatus(root),
  };
}

const MERGE_CHAIN_HEADLINE_TYPES = ['feat', 'fix', 'perf', 'refactor'];
const PROTECTED_BRANCHES = new Set(['main', 'master', 'develop']);

async function isAncestorCommit(root, ancestorSha, descendantSha) {
  const res = await runGit(root, ['merge-base', '--is-ancestor', ancestorSha, descendantSha], {
    allowExitCodes: [0, 1, 128],
  });
  return res.code === 0;
}

async function resolveTargetRemoteForBranch(root, targetBranch) {
  const cfg = await runGit(root, ['config', '--get', `branch.${targetBranch}.remote`], {
    allowExitCodes: [0, 1, 128],
  });
  const tracked = cfg.code === 0 ? cfg.stdout.trim() : '';
  if (tracked) return tracked;
  const remotesRes = await runGit(root, ['remote'], { allowExitCodes: [0, 128] });
  const remotes =
    remotesRes.code === 0
      ? remotesRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  if (remotes.includes('origin')) return 'origin';
  return remotes[0] || '';
}

export function pickDefaultMergeTarget(sourceBranch, localBranches) {
  const others = localBranches.filter((b) => b.name !== sourceBranch);
  if (others.length === 0) return '';
  // Two-tier step workflow: segment branch step/N.M (or goal/N.M) merges into parent step/N (or goal/N) first
  const segMatch = String(sourceBranch || '').match(
    /^(?:step|goal|seg|segment)\/(\d+)\.\d+(?!\.\d)(?:[-_\/].*)?$/i,
  );
  if (segMatch && segMatch[1]) {
    const stepNum = segMatch[1];
    for (const parentCand of [`step/${stepNum}`, `goal/${stepNum}`]) {
      const parentMatch = others.find((b) => b.name === parentCand);
      if (parentMatch) return parentMatch.name;
    }
  }
  const isMainLike = sourceBranch === 'main' || sourceBranch === 'master';
  const order = isMainLike
    ? ['release', 'stage', 'staging', 'prod', 'production', 'develop']
    : ['main', 'master', 'develop'];
  for (const name of order) {
    const match = others.find((b) => b.name === name);
    if (match) return match.name;
  }
  return others[0].name;
}

function composeMergeChainMessage(incomingCommits, explicitMessage) {
  const explicit = (explicitMessage || '').trim();
  let title = explicit;
  if (!title) {
    title = incomingCommits.length > 0 ? incomingCommits[incomingCommits.length - 1].subject : '';
    for (let i = incomingCommits.length - 1; i >= 0; i -= 1) {
      const subj = incomingCommits[i].subject || '';
      if (MERGE_CHAIN_HEADLINE_TYPES.some((prefix) => subj.startsWith(prefix))) {
        title = subj;
        break;
      }
    }
  }
  const body = `合入 ${incomingCommits.length} 个提交：\n${incomingCommits
    .map((c) => `  - ${c.shortHash} ${c.subject}`)
    .join('\n')}`;
  return { title, body };
}

export async function previewMergeChain(repoPath, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  const [overview, porcelainRes] = await Promise.all([
    getRepoOverview(root),
    runGit(root, ['status', '--porcelain'], { allowExitCodes: [0, 128] }),
  ]);

  const isWorkingTreeClean = porcelainRes.code === 0 && porcelainRes.stdout.trim().length === 0;
  const source = (options.source || '').trim() || (!overview.isDetached && overview.hasCommits ? overview.branch : '');
  const candidateTargets = overview.localBranches
    .filter((b) => b.name !== source)
    .map((b) => ({ name: b.name, sha: b.sha }));

  const target = (options.target || '').trim() || pickDefaultMergeTarget(source, overview.localBranches);
  const ff = Boolean(options.ff);
  const allowDiverged = Boolean(options.allowDiverged);

  const emptyBase = {
    repoPath: root,
    source,
    sourceIsLocal: false,
    target,
    candidateTargets,
    cutoffHash: '',
    cutoffShort: '',
    cutoffSubject: '',
    isPartialCutoff: false,
    isWorkingTreeClean,
    isCommitInSource: false,
    alreadyIncluded: false,
    sameChain: false,
    targetOwnNonMergeCount: 0,
    divergedBlocked: false,
    incomingCommits: [],
    remainingCount: 0,
    suggestedTitle: '',
    previewBody: '',
    effectiveMode: 'no-ff',
    isTrunkTarget: PROTECTED_BRANCHES.has(target),
    pushRemote: '',
    canDeleteSource: false,
    canExecute: false,
    blockReason: '',
  };

  if (!overview.hasCommits) {
    return { ...emptyBase, blockReason: '当前仓库暂无提交记录。' };
  }
  if (!source) {
    return { ...emptyBase, blockReason: '当前处于游离 HEAD，请先切换到源分支再执行分支合并。' };
  }
  if (!target) {
    return { ...emptyBase, blockReason: '当前仓库没有其他本地目标分支，请先创建或检出目标分支。' };
  }
  if (target === source) {
    return { ...emptyBase, blockReason: '源分支与目标分支不能相同。' };
  }

  let sourceSha = '';
  let sourceIsLocal = false;
  const srcLocalRes = await runGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${source}`], {
    allowExitCodes: [0, 1, 128],
  });
  if (srcLocalRes.code === 0 && srcLocalRes.stdout.trim()) {
    sourceSha = srcLocalRes.stdout.trim();
    sourceIsLocal = true;
  } else {
    const srcRevRes = await runGit(root, ['rev-parse', '--verify', '--quiet', `${source}^{commit}`], {
      allowExitCodes: [0, 1, 128],
    });
    if (srcRevRes.code === 0 && srcRevRes.stdout.trim()) {
      sourceSha = srcRevRes.stdout.trim();
    } else {
      return { ...emptyBase, blockReason: `无法解析源分支：${source}` };
    }
  }

  const tgtRes = await runGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${target}`], {
    allowExitCodes: [0, 1, 128],
  });
  if (tgtRes.code !== 0 || !tgtRes.stdout.trim()) {
    return { ...emptyBase, sourceIsLocal, blockReason: `目标分支不存在（必须是本地分支）：${target}` };
  }
  const targetSha = tgtRes.stdout.trim();

  const commitInput = (options.commit || '').trim() || sourceSha;
  const commitRes = await runGit(root, ['rev-parse', '--verify', '--quiet', `${commitInput}^{commit}`], {
    allowExitCodes: [0, 1, 128],
  });
  if (commitRes.code !== 0 || !commitRes.stdout.trim()) {
    return { ...emptyBase, sourceIsLocal, blockReason: `无法解析截止提交：${commitInput}` };
  }
  const commitSha = commitRes.stdout.trim();

  const [cutoffMetaRes, isCommitInSource, alreadyIncluded, sameChain, pushRemote] = await Promise.all([
    runGit(root, ['show', '-s', '--format=%h%x1f%s', commitSha], { allowExitCodes: [0, 128] }),
    isAncestorCommit(root, commitSha, sourceSha),
    isAncestorCommit(root, commitSha, targetSha),
    isAncestorCommit(root, targetSha, commitSha),
    resolveTargetRemoteForBranch(root, target),
  ]);

  const [cutoffShortRaw, cutoffSubjectRaw] = (cutoffMetaRes.stdout || '').trim().split('\x1f');
  const cutoffShort = (cutoffShortRaw || commitSha.slice(0, 7)).trim();
  const cutoffSubject = (cutoffSubjectRaw || '').trim();
  const isPartialCutoff = commitSha !== sourceSha;

  const [incomingRes, ownNonMergeRes, remainingRes] = await Promise.all([
    runGit(root, ['log', '--reverse', '--format=%H%x1f%h%x1f%s', `${targetSha}..${commitSha}`], {
      allowExitCodes: [0, 128],
    }),
    sameChain
      ? Promise.resolve({ code: 0, stdout: '0' })
      : runGit(root, ['rev-list', '--no-merges', '--count', `${commitSha}..${targetSha}`], {
          allowExitCodes: [0, 128],
        }),
    isPartialCutoff && isCommitInSource
      ? runGit(root, ['rev-list', '--count', `${commitSha}..${sourceSha}`], {
          allowExitCodes: [0, 128],
        })
      : Promise.resolve({ code: 0, stdout: '0' }),
  ]);

  const incomingCommits =
    incomingRes.code === 0
      ? incomingRes.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const [hash, shortHash, subject] = line.split('\x1f');
            return { hash: (hash || '').trim(), shortHash: (shortHash || '').trim(), subject: (subject || '').trim() };
          })
          .filter((c) => Boolean(c.hash))
      : [];

  const targetOwnNonMergeCount = Number.parseInt((ownNonMergeRes.stdout || '0').trim(), 10) || 0;
  const remainingCount = Number.parseInt((remainingRes.stdout || '0').trim(), 10) || 0;
  const divergedBlocked = !sameChain && targetOwnNonMergeCount > 0;

  const { title: suggestedTitle, body: previewBody } = composeMergeChainMessage(
    incomingCommits,
    options.message,
  );
  const effectiveMode = ff && sameChain ? 'ff' : 'no-ff';
  const canDeleteSource =
    sourceIsLocal && !isPartialCutoff && !PROTECTED_BRANCHES.has(source);

  let blockReason = '';
  if (!isCommitInSource) {
    blockReason = `截止提交 ${cutoffShort} 不在源分支 ${source} 的历史中，无法合并。`;
  } else if (alreadyIncluded) {
    blockReason = `目标分支 ${target} 已包含 ${cutoffShort}，无需合并。`;
  } else if (incomingCommits.length === 0) {
    blockReason = `${source} 相对 ${target} 没有待合入的提交。`;
  } else if (divergedBlocked && !allowDiverged) {
    blockReason = `目标分支 ${target} 与截止提交已分叉（${target} 另有 ${targetOwnNonMergeCount} 个独立提交），建议先变基再合并，或勾选「允许分叉合并」。`;
  } else if (!isWorkingTreeClean) {
    blockReason = '工作区不干净（存在未提交改动或未跟踪文件），请先提交或 Stash 后再执行。';
  }

  return {
    repoPath: root,
    source,
    sourceSha,
    sourceIsLocal,
    target,
    targetSha,
    candidateTargets,
    cutoffHash: commitSha,
    cutoffShort,
    cutoffSubject,
    isPartialCutoff,
    isWorkingTreeClean,
    isCommitInSource,
    alreadyIncluded,
    sameChain,
    targetOwnNonMergeCount,
    divergedBlocked,
    incomingCommits,
    remainingCount,
    suggestedTitle,
    previewBody,
    effectiveMode,
    isTrunkTarget: PROTECTED_BRANCHES.has(target),
    pushRemote,
    canDeleteSource,
    canExecute: !blockReason,
    blockReason,
  };
}

export async function executeMergeChain(repoPath, options = {}) {
  const root = await resolveRepoRoot(repoPath);
  if (!root) throw new Error(`Not a Git repository: ${repoPath}`);

  const preview = await previewMergeChain(root, options);
  if (!preview.canExecute) {
    throw new Error(preview.blockReason || 'Merge Chain 预检未通过，无法执行。');
  }

  const keepSource = Boolean(options.keepSource);
  const push = options.push !== undefined ? Boolean(options.push) : true;
  const deleteSource =
    (options.deleteSource !== undefined ? Boolean(options.deleteSource) : !keepSource) &&
    preview.canDeleteSource;

  const oldTargetShortRes = await runGit(root, ['rev-parse', '--short', preview.targetSha], {
    allowExitCodes: [0, 128],
  });
  const oldTargetShort = (oldTargetShortRes.stdout || preview.targetSha.slice(0, 7)).trim();

  const stepsLog = [];

  await runGit(root, ['checkout', preview.target]);

  let mergeArgs;
  if (preview.effectiveMode === 'ff') {
    mergeArgs = ['merge', '--ff-only', preview.cutoffHash];
  } else {
    const { title, body } = composeMergeChainMessage(preview.incomingCommits, options.message);
    const finalTitle = title || `Merge ${preview.source} into ${preview.target}`;
    mergeArgs = ['merge', '--no-ff', '--no-edit', preview.cutoffHash, '-m', finalTitle, '-m', body];
  }

  const mergeRes = await runGit(root, mergeArgs, { allowExitCodes: [0, 1, 128] });
  if (mergeRes.code !== 0) {
    const detail = (mergeRes.stderr || mergeRes.stdout || 'merge conflict').trim();
    throw new Error(
      `合并失败（当前停留在 ${preview.target} 分支，可解决冲突后提交或执行 git merge --abort）：${detail}`,
    );
  }

  const newHeadRes = await runGit(root, ['rev-parse', 'HEAD', '--short', 'HEAD']);
  const [newHeadSha = '', newHeadShort = ''] = newHeadRes.stdout
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());

  stepsLog.push(
    `${preview.target}: ${oldTargetShort} -> ${newHeadShort}（合入 ${preview.incomingCommits.length} 个提交，截止 ${preview.cutoffShort}）`,
  );

  let sourceAdvanced = false;
  let sourceDeleted = false;
  let rebaseError = '';

  if (deleteSource) {
    let delRes = await runGit(root, ['branch', '-d', preview.source], {
      allowExitCodes: [0, 1, 128],
    });
    if (delRes.code !== 0) {
      const detail = `${delRes.stderr || ''}\n${delRes.stdout || ''}`;
      const isUpstreamWarningOnly = /not (?:yet|fully) merged/i.test(detail);
      if (isUpstreamWarningOnly && (await isAncestorCommit(root, preview.sourceSha, newHeadSha))) {
        delRes = await runGit(root, ['branch', '-D', preview.source], {
          allowExitCodes: [0, 1, 128],
        });
      }
    }
    if (delRes.code === 0) {
      sourceDeleted = true;
      stepsLog.push(`已删除已完全合入的源分支 ${preview.source}`);
    } else {
      rebaseError = `目标分支已合并完成，但删除源分支 ${preview.source} 失败：${(delRes.stderr || delRes.stdout).trim()}`;
    }
  } else if (!keepSource && preview.sourceIsLocal) {
    await runGit(root, ['checkout', preview.source]);
    let advRes;
    if (!preview.isPartialCutoff) {
      advRes = await runGit(root, ['merge', '--ff-only', newHeadSha], {
        allowExitCodes: [0, 1, 128],
      });
    } else {
      advRes = await runGit(root, ['rebase', '--onto', newHeadSha, preview.cutoffHash], {
        allowExitCodes: [0, 1, 128],
      });
    }

    if (advRes.code === 0) {
      sourceAdvanced = true;
      stepsLog.push(
        preview.isPartialCutoff
          ? `${preview.source} 剩余 ${preview.remainingCount} 个提交已变基到合并端点 ${newHeadShort}`
          : `${preview.source} 已推进到合并端点 ${newHeadShort}`,
      );
    } else {
      const detail = (advRes.stderr || advRes.stdout || 'rebase failed').trim();
      rebaseError = `目标分支 ${preview.target} 已合并至 ${newHeadShort}，但源分支 ${preview.source} 推进失败（可解决冲突后 git rebase --continue 或 git rebase --abort）：${detail}`;
    }
  }

  let pushedTo = '';
  let pushError = '';
  if (push && !rebaseError) {
    if (preview.pushRemote) {
      const pushRes = await runGit(root, ['push', preview.pushRemote, preview.target], {
        allowExitCodes: [0, 1, 128],
        timeout: 60_000,
      });
      if (pushRes.code === 0) {
        pushedTo = `${preview.pushRemote}/${preview.target}`;
        stepsLog.push(`已推送 ${preview.target} 到 ${preview.pushRemote}`);
      } else {
        const detail = (pushRes.stderr || pushRes.stdout || 'push failed').trim();
        pushError = `合并已完成，但推送 ${preview.target} 到 ${preview.pushRemote} 失败（本地合并结果不受影响）：${detail}`;
      }
    } else {
      stepsLog.push('仓库未配置远端，跳过推送');
    }
  }

  const [overview, status, history] = await Promise.all([
    getRepoOverview(root),
    getWorkingStatus(root),
    getCommitHistory(root, { limit: 60, allBranches: true }),
  ]);

  return {
    ok: !rebaseError,
    source: preview.source,
    target: preview.target,
    cutoffShort: preview.cutoffShort,
    oldTargetShort,
    newHeadShort,
    mergedCount: preview.incomingCommits.length,
    remainingCount: preview.remainingCount,
    mode: preview.effectiveMode,
    sourceAdvanced,
    sourceDeleted,
    pushedTo,
    pushError: pushError || null,
    rebaseError: rebaseError || null,
    stepsLog,
    overview,
    status,
    history,
  };
}
