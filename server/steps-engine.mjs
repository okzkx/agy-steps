import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export function normalizePathKey(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

export function toPosixRel(relPath) {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

export async function resolveDirectory(input) {
  if (!input || typeof input !== 'string') return null;
  let candidate = input.trim();
  if (!candidate) return null;
  if (/^file:\/\//i.test(candidate)) {
    try {
      candidate = fileURLToPath(candidate);
    } catch {
      return null;
    }
  }
  try {
    const resolved = path.resolve(candidate);
    const st = await fs.stat(resolved);
    if (!st.isDirectory()) return null;
    return resolved;
  } catch {
    return null;
  }
}

export function assertInsideRoot(rootPath, relPath) {
  const resolvedRoot = path.resolve(rootPath);
  const cleanRel = String(relPath || '').replace(/^[\\/]+/, '');
  const absPath = path.resolve(resolvedRoot, cleanRel);
  const rootKey = normalizePathKey(resolvedRoot);
  const targetKey = normalizePathKey(absPath);
  if (targetKey !== rootKey && !targetKey.startsWith(`${rootKey}${path.sep}`)) {
    throw new Error(`路径越界：${relPath}`);
  }
  const normRel = toPosixRel(path.relative(resolvedRoot, absPath));
  return { absPath, relPath: normRel };
}

export function getParentHint(dirPath) {
  try {
    const parent = path.dirname(path.resolve(dirPath));
    const base = path.basename(parent);
    return base && base !== path.parse(parent).root ? base : parent;
  } catch {
    return '';
  }
}

function normalizeUiPrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawWidth = Number(obj.sidebarWidth);
  const sidebarWidth =
    Number.isFinite(rawWidth) && rawWidth >= 210 && rawWidth <= 420 ? Math.round(rawWidth) : 264;
  const projectSort =
    obj.projectSort === 'status' || obj.projectSort === 'recent' || obj.projectSort === 'name'
      ? obj.projectSort
      : 'default';
  return {
    layoutMode:
      obj.layoutMode === 'tabs' || obj.layoutMode === 'split' ? obj.layoutMode : 'auto',
    sidebarOpen: typeof obj.sidebarOpen === 'boolean' ? obj.sidebarOpen : true,
    sidebarWidth,
    projectSort,
    gitDiffMode: obj.gitDiffMode === 'split' ? 'split' : 'unified',
    gitIgnoreWhitespace: Boolean(obj.gitIgnoreWhitespace),
    gitAutoPush: Boolean(obj.gitAutoPush),
  };
}

export class StateStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.filePath = path.join(this.dataDir, 'state.json');
    this._writeChain = Promise.resolve();
  }

  _enqueue(fn) {
    const run = this._writeChain.then(fn, fn);
    this._writeChain = run.catch(() => {});
    return run;
  }

  _normalize(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const monitoredWorkspaces = Array.isArray(obj.monitoredWorkspaces)
      ? obj.monitoredWorkspaces
          .filter((r) => r && typeof r.path === 'string' && r.path.trim())
          .map((r) => {
            const resolved = path.resolve(r.path);
            return {
              path: resolved,
              name: (typeof r.name === 'string' && r.name.trim()) || path.basename(resolved) || resolved,
              addedAt: typeof r.addedAt === 'number' ? r.addedAt : 0,
            };
          })
      : null;
    return {
      lastWorkspace: typeof obj.lastWorkspace === 'string' ? obj.lastWorkspace : null,
      pinnedWorkspaces: Array.isArray(obj.pinnedWorkspaces)
        ? obj.pinnedWorkspaces.filter((s) => typeof s === 'string' && s.trim())
        : [],
      recentWorkspaces: Array.isArray(obj.recentWorkspaces)
        ? obj.recentWorkspaces
            .filter((r) => r && typeof r.path === 'string' && r.path.trim())
            .slice(0, 30)
        : [],
      monitoredWorkspaces,
      scanRoots: Array.isArray(obj.scanRoots)
        ? obj.scanRoots.filter((s) => typeof s === 'string' && s.trim()).slice(0, 12)
        : [],
      uiPrefs: normalizeUiPrefs(obj.uiPrefs),
    };
  }

  async load() {
    try {
      const text = await fs.readFile(this.filePath, 'utf8');
      return this._normalize(JSON.parse(text));
    } catch {
      return this._normalize({});
    }
  }

  async save(state) {
    const normalized = this._normalize(state);
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs
      .writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf8')
      .then(() => fs.rename(tmp, this.filePath))
      .catch(async () => {
        await fs.writeFile(this.filePath, JSON.stringify(normalized, null, 2), 'utf8');
        await fs.rm(tmp, { force: true }).catch(() => {});
      });
    return normalized;
  }

  async ensureMonitoredWorkspaces(seedPaths = []) {
    return this._enqueue(async () => {
      const state = await this.load();
      if (Array.isArray(state.monitoredWorkspaces)) {
        return state;
      }
      const candidates = [
        ...state.pinnedWorkspaces,
        ...state.recentWorkspaces.map((r) => r?.path).filter(Boolean),
        ...seedPaths.filter(Boolean),
      ];
      const seen = new Set();
      const seeded = [];
      const now = Date.now();
      for (let i = 0; i < candidates.length; i += 1) {
        const resolved = await resolveDirectory(candidates[i]);
        if (!resolved) continue;
        const key = normalizePathKey(resolved);
        if (seen.has(key)) continue;
        seen.add(key);
        seeded.push({
          path: resolved,
          name: path.basename(resolved) || resolved,
          addedAt: now - i,
        });
      }
      state.monitoredWorkspaces = seeded;
      return this.save(state);
    });
  }

  async addMonitoredWorkspaces(wsPaths = []) {
    return this._enqueue(async () => {
      const state = await this.load();
      if (!Array.isArray(state.monitoredWorkspaces)) {
        const seedCandidates = [
          ...state.pinnedWorkspaces,
          ...state.recentWorkspaces.map((r) => r?.path).filter(Boolean),
        ];
        const seedSeen = new Set();
        const seeded = [];
        for (const raw of seedCandidates) {
          const resolved = await resolveDirectory(raw);
          if (!resolved) continue;
          const k = normalizePathKey(resolved);
          if (seedSeen.has(k)) continue;
          seedSeen.add(k);
          seeded.push({
            path: resolved,
            name: path.basename(resolved) || resolved,
            addedAt: Date.now(),
          });
        }
        state.monitoredWorkspaces = seeded;
      }

      const existingKeys = new Set(state.monitoredWorkspaces.map((r) => normalizePathKey(r.path)));
      const added = [];
      const now = Date.now();
      for (const raw of wsPaths) {
        const resolved = await resolveDirectory(raw);
        if (!resolved) continue;
        const key = normalizePathKey(resolved);
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        state.monitoredWorkspaces.unshift({
          path: resolved,
          name: path.basename(resolved) || resolved,
          addedAt: now,
        });
        added.push(resolved);
      }
      const saved = await this.save(state);
      return { state: saved, added };
    });
  }

  async removeMonitoredWorkspace(wsPath) {
    return this._enqueue(async () => {
      const state = await this.load();
      const key = normalizePathKey(wsPath);
      if (Array.isArray(state.monitoredWorkspaces)) {
        state.monitoredWorkspaces = state.monitoredWorkspaces.filter(
          (r) => normalizePathKey(r.path) !== key,
        );
      } else {
        state.monitoredWorkspaces = [];
      }
      state.pinnedWorkspaces = state.pinnedWorkspaces.filter((p) => normalizePathKey(p) !== key);
      return this.save(state);
    });
  }

  async recordOpenedWorkspace(wsPath) {
    return this._enqueue(async () => {
      const state = await this.load();
      const resolved = path.resolve(wsPath);
      const key = normalizePathKey(resolved);
      state.lastWorkspace = resolved;
      state.recentWorkspaces = [
        { path: resolved, name: path.basename(resolved) || resolved, lastOpened: Date.now() },
        ...state.recentWorkspaces.filter((r) => normalizePathKey(r.path) !== key),
      ].slice(0, 30);
      return this.save(state);
    });
  }

  async togglePinnedWorkspace(wsPath) {
    return this._enqueue(async () => {
      const state = await this.load();
      const resolved = path.resolve(wsPath);
      const key = normalizePathKey(resolved);
      const exists = state.pinnedWorkspaces.some((p) => normalizePathKey(p) === key);
      if (exists) {
        state.pinnedWorkspaces = state.pinnedWorkspaces.filter((p) => normalizePathKey(p) !== key);
      } else {
        state.pinnedWorkspaces = [resolved, ...state.pinnedWorkspaces].slice(0, 30);
        if (Array.isArray(state.monitoredWorkspaces)) {
          if (!state.monitoredWorkspaces.some((r) => normalizePathKey(r.path) === key)) {
            state.monitoredWorkspaces.unshift({
              path: resolved,
              name: path.basename(resolved) || resolved,
              addedAt: Date.now(),
            });
          }
        }
      }
      return this.save(state);
    });
  }

  async addScanRoot(dirPath) {
    return this._enqueue(async () => {
      const state = await this.load();
      const resolved = path.resolve(dirPath);
      const key = normalizePathKey(resolved);
      state.scanRoots = [resolved, ...state.scanRoots.filter((p) => normalizePathKey(p) !== key)].slice(
        0,
        12,
      );
      return this.save(state);
    });
  }

  async updateUiPrefs(patch) {
    return this._enqueue(async () => {
      const state = await this.load();
      state.uiPrefs = normalizeUiPrefs({ ...state.uiPrefs, ...(patch || {}) });
      return this.save(state);
    });
  }
}

export async function scanSubfolders(scanDir) {
  const resolved = await resolveDirectory(scanDir);
  if (!resolved) return [];
  let dirents;
  try {
    dirents = await fs.readdir(resolved, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const d of dirents) {
    if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
    const full = path.join(resolved, d.name);
    const stepsRoot = await discoverStepsRoot(full);
    results.push({
      path: full,
      name: d.name,
      hasSteps: Boolean(stepsRoot),
    });
  }
  results.sort((a, b) => {
    if (a.hasSteps !== b.hasSteps) return a.hasSteps ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return results;
}

// ---------------------------------------------------------------------------
// YAML Frontmatter & Markdown helpers
// ---------------------------------------------------------------------------

export function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) {
    return { data: {}, body: text, hasFrontmatter: false };
  }
  let data = {};
  try {
    const parsed = YAML.parse(m[1]);
    if (parsed && typeof parsed === 'object') data = parsed;
  } catch {
    data = {};
  }
  return {
    data,
    body: text.slice(m[0].length),
    hasFrontmatter: true,
  };
}

function extractSection(body, headingRegex) {
  const re = new RegExp(`^##\\s+${headingRegex}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, 'm');
  const m = body.match(re);
  return m ? m[1].trim() : '';
}

function stripMdInline(text) {
  return String(text || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractLinksFromText(text, baseDir, rootPath) {
  const out = [];
  const re = /(?<!!)\[([^\]]+)\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const label = m[1].replace(/`/g, '').trim();
    const rawHref = m[2].trim();
    if (!rawHref || /^https?:\/\//i.test(rawHref) || rawHref.startsWith('#')) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(rawHref.split('#')[0]);
    } catch {
      decoded = rawHref.split('#')[0];
    }
    if (!decoded) continue;
    const rel = resolveRelPathSafe(baseDir, decoded, rootPath);
    if (rel) {
      out.push({ label, path: rel });
    }
  }
  return out;
}

function resolveRelPathSafe(baseDir, relOrHref, rootPath) {
  if (!relOrHref || typeof relOrHref !== 'string') return null;
  let cleaned = relOrHref.trim().split('#')[0];
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep as-is
  }
  if (!cleaned || /^https?:\/\//i.test(cleaned)) return null;
  const abs = path.resolve(baseDir, cleaned);
  const rootKey = normalizePathKey(rootPath);
  const absKey = normalizePathKey(abs);
  if (absKey !== rootKey && !absKey.startsWith(`${rootKey}${path.sep}`)) {
    return null;
  }
  if (!fsSync.existsSync(abs)) return null;
  return toPosixRel(path.relative(rootPath, abs));
}

function normalizeStepStatus(rawStatus, rawLabel = '') {
  const s = String(rawStatus || '').toLowerCase().trim();
  if (s === 'completed' || s === 'done') return 'completed';
  if (s === 'in_progress' || s === 'active') return 'in_progress';
  if (s === 'planned' || s === 'todo' || s === 'pending') return 'planned';
  const l = String(rawLabel || '');
  if (l.includes('🚧') || l.includes('施工中') || l.includes('进行中') || l.includes('追加段')) {
    return 'in_progress';
  }
  if (l.includes('⬜') || l.includes('未开工') || l.includes('已立案') || l.includes('待开工')) {
    return 'planned';
  }
  return 'completed';
}

function normalizeSegmentStatus(rawStatus, rawLabel = '') {
  const s = String(rawStatus || '').toLowerCase().trim();
  if (['completed', 'in_progress', 'planned', 'partial', 'deferred', 'promoted'].includes(s)) {
    return s;
  }
  const l = String(rawLabel || '');
  if (l.includes('↗️') || l.includes('升格')) return 'promoted';
  if (l.includes('延后')) return 'deferred';
  if (l.includes('🟡') || l.includes('部分')) return 'partial';
  if (l.includes('🚧') || l.includes('施工中') || l.includes('进行中')) return 'in_progress';
  if (l.includes('⬜') || l.includes('待开工') || l.includes('未开工') || l.includes('已立案')) {
    return 'planned';
  }
  if (l.includes('✅') || l.includes('收官') || l.includes('完成')) return 'completed';
  return 'planned';
}

const DEFAULT_STATUS_LABELS = {
  completed: '已完成',
  in_progress: '进行中',
  planned: '待开工',
  partial: '部分完成',
  deferred: '延后',
  promoted: '已升格',
};

function extractStatusLine(body) {
  const text = String(body || '');
  const bq = text.match(/^>\s*(?:当前)?状态[：:]\s*([^\r\n]+)/m);
  if (bq) return stripMdInline(bq[1].split('｜')[0]);
  const plain = text.match(/^(?:\*\*\s*)?(?:当前)?状态[：:]\s*([^\r\n]+)/m);
  if (plain) return stripMdInline(plain[1].replace(/\*\*\s*$/, '').split('｜')[0]);
  return '';
}

function formatStatusLabel(rawLabel, normalizedStatus) {
  let label = String(rawLabel || '').trim();
  if (label) {
    // Strip trailing verbose parenthetical detail when extracting from prose status lines
    const strippedParen = label.replace(/[（(][^）)]*[）)]\s*$/, '').trim();
    if (strippedParen && label.length > 14) {
      label = strippedParen;
    }
    label = label.replace(/^[✅⬜🚧🟡↗️\s]+/, '').trim();
  }
  return label || DEFAULT_STATUS_LABELS[normalizedStatus] || normalizedStatus;
}

function extractOneLinerSummary(body) {
  const text = String(body || '');
  const m =
    text.match(/^\*\*(?:一句话说明|目的)\*\*[：:]\s*([^\r\n]+)/m) ||
    text.match(/^(?:一句话说明|目的)[：:]\s*([^\r\n]+)/m);
  return m ? stripMdInline(m[1]).slice(0, 140) : '';
}

function isPlanDocument(category, title = '', relPath = '') {
  if (category === 'plan') return true;
  const base = path.basename(String(relPath || ''));
  return base.includes('施工计划') || String(title || '').includes('施工计划');
}

function classifyDocFilename(fileName) {
  const name = String(fileName || '');
  if (/^\d+\.\d+\.\d+/.test(name) || /^\d+\.\d+\.[A-Za-z]\d+/.test(name) || name.startsWith('记录-')) {
    // Some N.M.K files are actually verification/audit reports
    if (name.includes('核销') || name.includes('压测报告') || name.includes('终审报告') || name.includes('终验报告')) {
      return 'report';
    }
    return 'log';
  }
  if (name.includes('施工计划')) return 'plan';
  if (
    name.includes('验收') ||
    name.includes('压测') ||
    name.includes('核销') ||
    name.includes('终验') ||
    name.includes('终审') ||
    name.includes('性能记录') ||
    name.includes('基线快照') ||
    name.includes('复盘')
  ) {
    return 'report';
  }
  if (
    name.includes('调研') ||
    name.includes('诊断') ||
    name.includes('审计') ||
    name.includes('对照') ||
    name.includes('局限') ||
    name.includes('侦察') ||
    name.includes('摸底') ||
    name.includes('风险') ||
    name.includes('审查') ||
    name.includes('待迁移清单')
  ) {
    return 'research';
  }
  if (
    name.includes('导读') ||
    name.includes('指南') ||
    name.includes('手册') ||
    name.includes('阅读路线')
  ) {
    return 'guide';
  }
  return 'design';
}

function classifyNoteCategory(title, relPath, hintCategory = 'design') {
  const base = path.basename(String(relPath || ''), '.md');
  const normPath = String(relPath || '').replace(/\\/g, '/');
  const combined = `${base} ${title || ''}`;

  if (
    hintCategory === 'report' ||
    /核销|验收|压测|终验|终审|性能记录|基线快照|复盘|对账报告|归档施工记录/.test(combined)
  ) {
    return 'report';
  }
  if (
    /调研|诊断|审计|对照|局限|侦察|研究|选型|摸底|风险|缺陷审查|待迁移清单|对比/.test(combined) ||
    (/参考/.test(combined) && !normPath.includes('/参考索引/'))
  ) {
    return 'research';
  }
  if (
    normPath.includes('/阅读路线/') ||
    normPath.includes('/参考索引/') ||
    /导读|指南|手册|总览|导航|速查|索引|流程/.test(combined)
  ) {
    return 'guide';
  }
  if (hintCategory === 'guide') return 'guide';
  return 'design';
}

function cleanDocTitle(fileName) {
  return String(fileName || '').replace(/\.md$/i, '');
}

function clipProse(text, maxChars = 1800) {
  const s = String(text || '').trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars).trimEnd()}\n\n…`;
}

// ---------------------------------------------------------------------------
// Steps root discovery
// ---------------------------------------------------------------------------

export async function discoverStepsRoot(workspaceRoot) {
  const resolved = await resolveDirectory(workspaceRoot);
  if (!resolved) return null;

  // 1. Optional custom config .agents/steps.json
  const cfgPath = path.join(resolved, '.agents', 'steps.json');
  if (fsSync.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
      if (typeof cfg?.stepsRoot === 'string' && cfg.stepsRoot.trim()) {
        const { absPath, relPath } = assertInsideRoot(resolved, cfg.stepsRoot.trim());
        const st = await fs.stat(absPath).catch(() => null);
        if (st?.isDirectory()) return { absPath, relPath };
      }
    } catch {
      // Ignore malformed config
    }
  }

  const candidates = [
    '.agents/docs/开发步骤',
    '.agents/steps',
    'docs/开发步骤',
    'docs/steps',
  ];

  for (const rel of candidates) {
    const abs = path.join(resolved, rel);
    try {
      const st = await fs.stat(abs);
      if (st.isDirectory()) {
        return { absPath: abs, relPath: toPosixRel(rel) };
      }
    } catch {
      // Try next
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Segment & Step parsers
// ---------------------------------------------------------------------------

function parseTasksTable(body, segDir, rootPath) {
  const sec = extractSection(body, '(?:任务与记录|任务与提交|任务清单)');
  if (!sec) return [];
  const tasks = [];
  let headerCols = null;
  for (const line of sec.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 3) continue;
    if (/^[-:\s]+$/.test(cells[0])) continue;
    if (cells[0] === '编号' || cells[0] === '序号') {
      headerCols = cells.map((c) => stripMdInline(c));
      continue;
    }
    const id = cells[0].replace(/`/g, '').trim();
    if (!id) continue;

    // Detect column roles from header so 3-col, 4-col, and 5-col task tables all map cleanly
    let planIdx = 1;
    let resultIdx = 2;
    let recIdx = cells.length >= 4 ? 3 : -1;
    let isStatusCol = false;

    if (headerCols && headerCols.length >= 3) {
      const findCol = (re) => headerCols.findIndex((h, idx) => idx > 0 && re.test(h));
      const pIdx = findCol(/计划|打算|任务|内容/);
      const rIdx = findCol(/结果|实测|现状/);
      const sIdx = findCol(/范围|改动|产出|落点/);
      const dIdx = findCol(/记录|文档|提交|链接/);
      const stIdx = findCol(/状态/);

      if (pIdx >= 0) planIdx = pIdx;
      if (rIdx >= 0) {
        resultIdx = rIdx;
      } else if (sIdx >= 0 && headerCols.length >= 5) {
        resultIdx = sIdx;
      }

      if (dIdx >= 0) {
        recIdx = dIdx;
      } else if (stIdx >= 0) {
        recIdx = stIdx;
        isStatusCol = true;
      } else if (headerCols.length >= 5) {
        // Avoid dumping long middle columns (e.g. acceptance criteria) into right-side doc tag
        recIdx = -1;
      }
    }

    const recCell = recIdx >= 0 && recIdx < cells.length ? cells[recIdx] : '';
    const links = recCell ? extractLinksFromText(recCell, segDir, rootPath) : [];
    const firstLink = links[0] || null;
    let docLabel = firstLink ? firstLink.label : stripMdInline(recCell);
    if (!firstLink && isStatusCol && docLabel.length > 24) {
      docLabel = docLabel.replace(/[（(][^）)]*[）)]\s*$/, '').trim() || docLabel.slice(0, 24);
    }

    tasks.push({
      id,
      plan: stripMdInline(cells[planIdx] || ''),
      result: resultIdx >= 0 && resultIdx < cells.length ? stripMdInline(cells[resultIdx] || '') : '',
      docPath: firstLink ? firstLink.path : null,
      docLabel,
    });
  }
  return tasks;
}

function parseStepOrderTableFallback(body, stepDir, rootPath) {
  const sec = extractSection(body, '施工顺序');
  if (!sec) return [];
  const rows = [];
  for (const line of sec.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 5) continue;
    if (/^[-:\s]+$/.test(cells[0]) || cells[0] === '段' || cells[0] === '编号') continue;
    const id = cells[0].replace(/`/g, '').trim();
    if (!/^\d+\.\d+$/.test(id)) continue;
    let title = stripMdInline(cells[1]).replace(/（开工时立）/g, '').trim();
    title = title.replace(new RegExp(`^${id.replace('.', '\\.')}-`), '').trim();
    const statusLabel = stripMdInline(cells[4]);
    const status = normalizeSegmentStatus('', statusLabel);
    const links = extractLinksFromText(cells[1], stepDir, rootPath);
    rows.push({
      id,
      title,
      status,
      statusLabel,
      summary: stripMdInline(cells[2]),
      resultSummary: stripMdInline(cells[3]),
      readmePath: links[0]?.path || null,
    });
  }
  return rows;
}

async function parseSegmentDirectory(stepId, stepDir, segFolder, rootPath) {
  const segDir = path.join(stepDir, segFolder);
  const readmeAbs = path.join(segDir, 'README.md');
  const mId = segFolder.match(/^(\d+\.\d+)-(.+)$/);
  const segId = mId ? mId[1] : segFolder;
  const fallbackTitle = mId ? mId[2] : segFolder;

  let fm = {};
  let body = '';
  let readmePath = null;
  if (fsSync.existsSync(readmeAbs)) {
    const raw = await fs.readFile(readmeAbs, 'utf8');
    const parsed = parseFrontmatter(raw);
    fm = parsed.data || {};
    body = parsed.body || '';
    readmePath = toPosixRel(path.relative(rootPath, readmeAbs));
  }

  const statusLine = extractStatusLine(body);
  const status = normalizeSegmentStatus(fm.status, fm.status_label || statusLine);
  const statusLabel =
    typeof fm.status_label === 'string' && fm.status_label.trim()
      ? fm.status_label.trim()
      : formatStatusLabel(statusLine, status);

  const title =
    typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : fallbackTitle;
  const planSec = extractSection(body, '计划');
  const resultSec = extractSection(body, '结果');
  const summary =
    typeof fm.summary === 'string' && fm.summary.trim()
      ? fm.summary.trim()
      : stripMdInline(planSec.split(/\r?\n\r?\n/)[0] || '').slice(0, 140) ||
        extractOneLinerSummary(body);
  const resultSummary = stripMdInline(resultSec.split(/\r?\n\r?\n/)[0] || '').slice(0, 180);

  const tasks = parseTasksTable(body, segDir, rootPath);

  // Scan all .md files inside segment dir
  const docs = [];
  const seenPaths = new Set();
  const pushDoc = (doc) => {
    if (!doc?.path) return;
    const key = doc.path.toLowerCase();
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    docs.push(doc);
  };

  let entries = [];
  try {
    entries = await fs.readdir(segDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const mdFiles = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md') && e.name.toLowerCase() !== 'readme.md')
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  let planDoc = null;
  let guideDoc = null;

  for (const fname of mdFiles) {
    const rel = toPosixRel(path.relative(rootPath, path.join(segDir, fname)));
    const category = classifyDocFilename(fname);
    if (category === 'plan' && !planDoc) planDoc = rel;
    if (category === 'guide') guideDoc = rel;
    else if (category === 'design' && !guideDoc) guideDoc = rel;
    pushDoc({
      id: rel,
      title: cleanDocTitle(fname),
      path: rel,
      category,
      stepIds: [stepId],
      segmentId: segId,
      scope: 'segment',
    });
  }

  // Merge frontmatter research_docs (cross-folder links into ../笔记/)
  if (Array.isArray(fm.research_docs)) {
    for (const rd of fm.research_docs) {
      if (!rd?.path) continue;
      const rel = resolveRelPathSafe(segDir, rd.path, rootPath);
      if (rel) {
        pushDoc({
          id: rel,
          title: rd.title || cleanDocTitle(path.basename(rel)),
          path: rel,
          category: 'research',
          stepIds: [stepId],
          segmentId: segId,
          scope: rel.includes('/笔记/') ? 'notes' : 'segment',
        });
      }
    }
  }

  return {
    id: segId,
    stepId,
    folder: segFolder,
    title,
    status,
    statusLabel,
    summary,
    resultSummary,
    promotedTo: typeof fm.promoted_to === 'string' ? fm.promoted_to : '',
    readmePath,
    planDoc,
    guideDoc,
    tasks,
    docs,
  };
}

async function parseStepDirectory(stepFolder, stepsRootAbs, rootPath) {
  const stepDir = path.join(stepsRootAbs, stepFolder);
  const stepId = parseInt(stepFolder.split('-')[0], 10);
  const fallbackTitle = stepFolder.replace(/^\d+-/, '');
  const readmeAbs = path.join(stepDir, 'README.md');

  let fm = {};
  let body = '';
  let readmePath = '';
  if (fsSync.existsSync(readmeAbs)) {
    const raw = await fs.readFile(readmeAbs, 'utf8');
    const parsed = parseFrontmatter(raw);
    fm = parsed.data || {};
    body = parsed.body || '';
    readmePath = toPosixRel(path.relative(rootPath, readmeAbs));
  }

  const statusLine = extractStatusLine(body);
  const hasExplicitStatus = Boolean(fm.status || fm.status_label || statusLine);
  let status = normalizeStepStatus(fm.status, fm.status_label || statusLine);
  let statusLabel =
    typeof fm.status_label === 'string' && fm.status_label.trim()
      ? fm.status_label.trim()
      : formatStatusLabel(statusLine, status);
  const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : fallbackTitle;
  const milestone = typeof fm.milestone === 'string' ? fm.milestone.trim() : '';
  const updatedAt = fm.updated_at ? String(fm.updated_at).trim() : '';

  let planSec = extractSection(body, '计划');
  const resultSec = extractSection(body, '结果');
  const summary =
    typeof fm.summary === 'string' && fm.summary.trim()
      ? fm.summary.trim()
      : stripMdInline(planSec.split(/\r?\n\r?\n/)[0] || '').slice(0, 140) ||
        extractOneLinerSummary(body);
  if (!planSec) {
    const fallbackParts = [];
    const oneLiner = extractOneLinerSummary(body);
    if (oneLiner) fallbackParts.push(oneLiner);
    const criteriaSec = extractSection(body, '(?:判定线[^\\r\\n]*|整步过关[^\\r\\n]*)');
    if (criteriaSec) fallbackParts.push(`### 验收标准\n\n${criteriaSec}`);
    const boundarySec = extractSection(body, '(?:边界[^\\r\\n]*|这一步不做啥)');
    if (boundarySec) fallbackParts.push(`### 边界\n\n${boundarySec}`);
    planSec = fallbackParts.join('\n\n');
  }

  // Discover segment subdirectories
  let entries = [];
  try {
    entries = await fs.readdir(stepDir, { withFileTypes: true });
  } catch {
    entries = [];
  }

  const segFolders = entries
    .filter((e) => e.isDirectory() && /^\d+\.\d+-/.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => {
      const ma = parseInt((a.match(/^\d+\.(\d+)/) || [])[1] || '0', 10);
      const mb = parseInt((b.match(/^\d+\.(\d+)/) || [])[1] || '0', 10);
      return ma - mb;
    });

  const parseInlineSegment = (s) => {
    const planDoc = s.plan_doc ? resolveRelPathSafe(stepDir, s.plan_doc, rootPath) : null;
    return {
      id: String(s.id || ''),
      stepId,
      folder: null,
      title: String(s.title || ''),
      status: normalizeSegmentStatus(s.status, s.status_label),
      statusLabel: String(s.status_label || s.status || '待开工'),
      summary: String(s.summary || ''),
      resultSummary: String(s.result_summary || ''),
      promotedTo: '',
      readmePath: null,
      planDoc,
      guideDoc: null,
      tasks: [],
      docs: planDoc
        ? [
            {
              id: planDoc,
              title: cleanDocTitle(path.basename(planDoc)),
              path: planDoc,
              category: 'plan',
              stepIds: [stepId],
              segmentId: String(s.id || ''),
              scope: 'step',
            },
          ]
        : [],
    };
  };

  const compareSegmentIds = (aId, bId) => {
    const pa = String(aId || '')
      .split('.')
      .map((x) => parseInt(x, 10));
    const pb = String(bId || '')
      .split('.')
      .map((x) => parseInt(x, 10));
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const va = Number.isFinite(pa[i]) ? pa[i] : 0;
      const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
      if (va !== vb) return va - vb;
    }
    return String(aId || '').localeCompare(String(bId || ''));
  };

  let segments = [];
  if (segFolders.length > 0 || (Array.isArray(fm.segments) && fm.segments.length > 0)) {
    const byId = new Map();
    if (Array.isArray(fm.segments)) {
      for (const s of fm.segments) {
        const inlineSeg = parseInlineSegment(s);
        if (inlineSeg.id) {
          byId.set(inlineSeg.id, inlineSeg);
        }
      }
    }
    if (segFolders.length > 0) {
      const folderSegs = await Promise.all(
        segFolders.map((sf) => parseSegmentDirectory(stepId, stepDir, sf, rootPath)),
      );
      for (const folderSeg of folderSegs) {
        const inlineFallback = byId.get(folderSeg.id);
        if (inlineFallback && !folderSeg.planDoc && inlineFallback.planDoc) {
          folderSeg.planDoc = inlineFallback.planDoc;
        }
        byId.set(folderSeg.id, folderSeg);
      }
    }
    segments = Array.from(byId.values()).sort((a, b) => compareSegmentIds(a.id, b.id));
  } else {
    const fallbackSegs = parseStepOrderTableFallback(body, stepDir, rootPath);
    segments = fallbackSegs.map((s) => ({
      id: s.id,
      stepId,
      folder: null,
      title: s.title,
      status: s.status,
      statusLabel: s.statusLabel,
      summary: s.summary,
      resultSummary: s.resultSummary,
      promotedTo: '',
      readmePath: s.readmePath,
      planDoc: null,
      guideDoc: null,
      tasks: [],
      docs: [],
    }));
  }

  // Build step-level docs list from frontmatter + top-level files + 材料/ + non-log segment docs
  const docs = [];
  const seenDocs = new Set();
  const addStepDoc = (titleVal, relPath, category, scope = 'step', segmentId = null) => {
    if (!relPath) return;
    const key = relPath.toLowerCase();
    if (seenDocs.has(key)) return;
    seenDocs.add(key);
    docs.push({
      id: relPath,
      title: titleVal || cleanDocTitle(path.basename(relPath)),
      path: relPath,
      category,
      stepIds: [stepId],
      segmentId,
      scope,
    });
  };

  if (fm.docs && typeof fm.docs === 'object') {
    const mapCat = [
      ['plans', 'plan'],
      ['designs', 'design'],
      ['research', 'research'],
      ['reports', 'report'],
    ];
    for (const [fmKey, cat] of mapCat) {
      if (!Array.isArray(fm.docs[fmKey])) continue;
      for (const item of fm.docs[fmKey]) {
        if (!item?.path) continue;
        const rel = resolveRelPathSafe(stepDir, item.path, rootPath);
        if (rel) {
          addStepDoc(item.title, rel, cat, rel.includes('/笔记/') ? 'notes' : 'step');
        }
      }
    }
  }

  // Auto-scan top-level .md files in stepDir
  for (const e of entries) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.md') || e.name.toLowerCase() === 'readme.md') {
      continue;
    }
    const rel = toPosixRel(path.relative(rootPath, path.join(stepDir, e.name)));
    addStepDoc(cleanDocTitle(e.name), rel, classifyDocFilename(e.name), 'step');
  }

  // Auto-scan 材料/ subfolder
  const matDir = path.join(stepDir, '材料');
  if (fsSync.existsSync(matDir)) {
    const matEntries = await fs.readdir(matDir, { withFileTypes: true }).catch(() => []);
    for (const me of matEntries) {
      if (!me.isFile() || !me.name.toLowerCase().endsWith('.md')) continue;
      const rel = toPosixRel(path.relative(rootPath, path.join(matDir, me.name)));
      addStepDoc(cleanDocTitle(me.name), rel, classifyDocFilename(me.name), 'step');
    }
  }

  // Roll up segment plans / designs / research / reports (excluding raw N.M.K task logs)
  for (const seg of segments) {
    for (const sd of seg.docs) {
      if (sd.category === 'log') continue;
      addStepDoc(sd.title, sd.path, sd.category, sd.scope, seg.id);
    }
  }

  // Compute segment status counts
  const counts = {
    total: segments.length,
    completed: 0,
    in_progress: 0,
    planned: 0,
    partial: 0,
    deferred: 0,
    promoted: 0,
  };
  for (const seg of segments) {
    if (counts[seg.status] !== undefined) counts[seg.status] += 1;
  }

  if (!hasExplicitStatus && counts.total > 0) {
    if (counts.completed === counts.total) {
      status = 'completed';
    } else if (counts.completed > 0 || counts.in_progress > 0 || counts.partial > 0) {
      status = 'in_progress';
    } else {
      status = 'planned';
    }
    statusLabel = formatStatusLabel('', status);
  }

  return {
    id: stepId,
    folder: stepFolder,
    title,
    milestone,
    status,
    statusLabel,
    summary,
    updatedAt,
    readmePath,
    planProse: clipProse(planSec, 2200),
    resultProse: clipProse(resultSec, 2200),
    counts,
    segments,
    docs,
  };
}

function summarizeStepForOverview(fullStep) {
  return {
    id: fullStep.id,
    folder: fullStep.folder,
    title: fullStep.title,
    milestone: fullStep.milestone,
    status: fullStep.status,
    statusLabel: fullStep.statusLabel,
    summary: fullStep.summary,
    updatedAt: fullStep.updatedAt,
    readmePath: fullStep.readmePath,
    counts: fullStep.counts,
    docCounts: {
      plan: fullStep.docs.filter((d) => d.category === 'plan').length,
      design: fullStep.docs.filter((d) => d.category === 'design' || d.category === 'guide').length,
      guide: fullStep.docs.filter((d) => d.category === 'guide').length,
      research: fullStep.docs.filter((d) => d.category === 'research').length,
      report: fullStep.docs.filter((d) => d.category === 'report').length,
      total: fullStep.docs.length,
    },
    segments: fullStep.segments.map((seg) => ({
      id: seg.id,
      stepId: seg.stepId,
      folder: seg.folder,
      title: seg.title,
      status: seg.status,
      statusLabel: seg.statusLabel,
      summary: seg.summary,
      promotedTo: seg.promotedTo,
      readmePath: seg.readmePath,
      planDoc: seg.planDoc,
      guideDoc: seg.guideDoc,
      taskCount: seg.tasks.length,
      docCount: seg.docs.length,
    })),
  };
}

export async function loadStepDetail(workspaceRoot, stepId) {
  const rootPath = await resolveDirectory(workspaceRoot);
  if (!rootPath) throw new Error(`无效的工作区目录：${workspaceRoot}`);
  const foundRoot = await discoverStepsRoot(rootPath);
  if (!foundRoot) throw new Error('未找到开发步骤目录');
  const entries = await fs.readdir(foundRoot.absPath, { withFileTypes: true });
  const targetFolder = entries.find(
    (e) => e.isDirectory() && parseInt(e.name.split('-')[0], 10) === Number(stepId) && /^\d+-/.test(e.name),
  );
  if (!targetFolder) throw new Error(`未找到步骤 ${stepId}`);
  return parseStepDirectory(targetFolder.name, foundRoot.absPath, rootPath);
}

// ---------------------------------------------------------------------------
// Fixes Ledger parser (待修复清单/待修复清单.md)
// ---------------------------------------------------------------------------

function resolveCodePathCandidate(rawLoc, rootPath) {
  const cleaned = String(rawLoc || '')
    .replace(/:\d+(-\d+)?$/, '')
    .replace(/（[^）]*）/g, '')
    .trim();
  if (!cleaned || cleaned.includes(' ') || cleaned.startsWith('~')) return null;

  const candidates = [
    cleaned,
    path.join('ash_renderer', 'src', cleaned),
    path.join('ash_renderer', cleaned),
  ];
  for (const cand of candidates) {
    try {
      const { absPath, relPath } = assertInsideRoot(rootPath, cand);
      if (fsSync.existsSync(absPath) && fsSync.statSync(absPath).isFile()) {
        return relPath;
      }
    } catch {
      // Skip
    }
  }
  return null;
}

function parseLocationsCell(cellText, rootPath) {
  const locations = [];
  const seen = new Set();
  const re = /`([^`]+)`/g;
  let m;
  while ((m = re.exec(String(cellText || ''))) !== null) {
    const raw = m[1].trim();
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    locations.push({
      text: raw,
      resolvedPath: resolveCodePathCandidate(raw, rootPath),
    });
  }
  if (locations.length === 0 && cellText.trim()) {
    locations.push({ text: stripMdInline(cellText), resolvedPath: null });
  }
  return locations;
}

function splitFixTitleAndDesc(cellText) {
  const raw = String(cellText || '').trim();
  const boldMatch = raw.match(/^\*\*([^*]+)\*\*[：:\s]*(.*)$/);
  if (boldMatch) {
    return {
      title: stripMdInline(boldMatch[1]),
      description: stripMdInline(boldMatch[2] || boldMatch[1]),
    };
  }
  const plain = stripMdInline(raw);
  // Avoid splitting inside file:line references (e.g. UICharacterBar.cs:54) or parentheticals
  const sepMatch = plain.match(/^([^（(]{2,46}?)(?:：|:(?!\d))\s*(.+)$/);
  if (sepMatch) {
    return {
      title: sepMatch[1].trim(),
      description: sepMatch[2].trim(),
    };
  }
  return { title: plain.slice(0, 64), description: plain };
}

function normalizeFixStatus(sectionKey, statusCell) {
  const s = String(statusCell || '');
  if (s.includes('🚧') || s.includes('施工中') || s.includes('进行中')) {
    return { status: 'in_progress', label: '施工中' };
  }
  if (s.includes('🟡') || s.includes('部分')) {
    return { status: 'partial', label: '部分闭环' };
  }
  if (s.includes('✅') || s.includes('关闭') || s.includes('已修复') || s.includes('已完成')) {
    return { status: 'closed', label: '已关闭' };
  }
  if (sectionKey === 'closed') return { status: 'closed', label: '已关闭' };
  if (sectionKey === 'partial') return { status: 'partial', label: '部分闭环' };
  return { status: 'open', label: '未修复' };
}

async function parseFixesLedger(ledgerAbs, rootPath) {
  if (!ledgerAbs || !fsSync.existsSync(ledgerAbs)) return null;
  const ledgerDir = path.dirname(ledgerAbs);
  const raw = await fs.readFile(ledgerAbs, 'utf8');
  const { data: fm, body } = parseFrontmatter(raw);

  const items = [];
  const sectionSpecs = [
    { heading: '未修复', key: 'open' },
    { heading: '部分闭环', key: 'partial' },
    { heading: '已关闭', key: 'closed' },
  ];

  for (const spec of sectionSpecs) {
    const sec = extractSection(body, spec.heading);
    if (!sec) continue;
    for (const line of sec.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('|')) continue;
      const cells = t
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length < 7) continue;
      if (/^[-:\s]+$/.test(cells[0]) || cells[0] === '编号') continue;
      const id = cells[0].replace(/`/g, '').trim();
      if (!id) continue;
      const priority = stripMdInline(cells[1]);
      const category = stripMdInline(cells[2]);
      const st = normalizeFixStatus(spec.key, cells[3]);
      const { title, description } = splitFixTitleAndDesc(cells[4]);
      const locations = parseLocationsCell(cells[5], rootPath);
      const resolution = stripMdInline(cells[6]);
      const links = [
        ...extractLinksFromText(cells[4], ledgerDir, rootPath),
        ...extractLinksFromText(cells[6], ledgerDir, rootPath),
      ];
      items.push({
        id,
        priority,
        category,
        status: st.status,
        statusLabel: st.label,
        title,
        description,
        locations,
        resolution,
        links,
      });
    }
  }

  // Fallback for legacy un-migrated 待修复清单.md (scan any F\d+ table rows)
  if (items.length === 0) {
    let curPriority = 'P2';
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim();
      const headMatch = t.match(/^##\s+.*\b(P[1-3])\b/i);
      if (headMatch) {
        curPriority = headMatch[1].toUpperCase();
        continue;
      }
      if (!t.startsWith('|')) continue;
      const cells = t
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length < 5) continue;
      const id = cells[0].replace(/`/g, '').trim();
      if (!/^F\d+$/i.test(id)) continue;
      const st = normalizeFixStatus('open', cells[cells.length - 1]);
      const { title, description } = splitFixTitleAndDesc(cells[1]);
      items.push({
        id,
        priority: curPriority,
        category: '缺陷',
        status: st.status,
        statusLabel: st.label,
        title,
        description,
        locations: parseLocationsCell(cells[2], rootPath),
        resolution: stripMdInline(cells[3]),
        links: extractLinksFromText(cells[cells.length - 1], ledgerDir, rootPath),
      });
    }
  }

  const archives = [];
  if (Array.isArray(fm.archives)) {
    for (const a of fm.archives) {
      const docPath = a.doc ? resolveRelPathSafe(ledgerDir, a.doc, rootPath) : null;
      archives.push({
        id: String(a.id || ''),
        title: String(a.title || a.folder || ''),
        folder: String(a.folder || ''),
        docPath,
        status: String(a.status || 'closed'),
        date: String(a.date || ''),
      });
    }
  }

  const relatedDocs = [];
  if (Array.isArray(fm.related_docs)) {
    for (const d of fm.related_docs) {
      const rel = d.path ? resolveRelPathSafe(ledgerDir, d.path, rootPath) : null;
      if (rel) {
        relatedDocs.push({
          title: String(d.title || cleanDocTitle(path.basename(rel))),
          path: rel,
          category: String(d.category || 'design'),
        });
      }
    }
  }

  const counts = { open: 0, in_progress: 0, partial: 0, closed: 0, total: items.length };
  for (const it of items) {
    if (counts[it.status] !== undefined) counts[it.status] += 1;
  }

  const readmeAbs = path.join(ledgerDir, 'README.md');
  return {
    title: typeof fm.title === 'string' ? fm.title : '待修复清单',
    subtitle: typeof fm.subtitle === 'string' ? fm.subtitle : '',
    updatedAt: fm.updated_at ? String(fm.updated_at) : '',
    ledgerPath: toPosixRel(path.relative(rootPath, ledgerAbs)),
    readmePath: fsSync.existsSync(readmeAbs)
      ? toPosixRel(path.relative(rootPath, readmeAbs))
      : null,
    counts,
    items,
    archives,
    relatedDocs,
    hasBatchArchive: body.includes('历史批量收账归档'),
  };
}

// ---------------------------------------------------------------------------
// Extensions Ledger parser (外置拓展需求/外置拓展需求.md)
// ---------------------------------------------------------------------------

function normalizeExtStatus(label) {
  const s = String(label || '').trim();
  if (s.includes('部分已落地')) return { status: 'partial_done', label: '部分已落地' };
  if (s.includes('部分已缓解')) return { status: 'partial_mitigated', label: '部分已缓解' };
  if (s.includes('暂无计划')) return { status: 'no_plan', label: '暂无计划' };
  if (s.includes('永久挂起')) return { status: 'frozen', label: '永久挂起' };
  return { status: 'backlog', label: s || '挂起' };
}

async function parseExtensionsLedger(ledgerAbs, rootPath) {
  if (!ledgerAbs || !fsSync.existsSync(ledgerAbs)) return null;
  const ledgerDir = path.dirname(ledgerAbs);
  const raw = await fs.readFile(ledgerAbs, 'utf8');
  const { data: fm, body } = parseFrontmatter(raw);

  const groups = [];
  const byStatus = {};
  let total = 0;

  // Split by ## headings
  const groupMatches = [...body.matchAll(/^##\s+([^\r\n]+)$/gm)];
  for (let gi = 0; gi < groupMatches.length; gi += 1) {
    const gStart = groupMatches[gi].index + groupMatches[gi][0].length;
    const gEnd = gi + 1 < groupMatches.length ? groupMatches[gi + 1].index : body.length;
    const groupTitle = groupMatches[gi][1].trim();
    const groupBody = body.slice(gStart, gEnd);

    const itemMatches = [...groupBody.matchAll(/^###\s+(#?\d+)\.?\s+([^\r\n]+)$/gm)];
    if (itemMatches.length === 0) continue;

    const introText = stripMdInline(groupBody.slice(0, itemMatches[0].index));
    const groupId = `group-${gi + 1}`;
    const items = [];

    for (let ii = 0; ii < itemMatches.length; ii += 1) {
      const iStart = itemMatches[ii].index + itemMatches[ii][0].length;
      const iEnd = ii + 1 < itemMatches.length ? itemMatches[ii + 1].index : groupBody.length;
      const rawId = itemMatches[ii][1].trim();
      const id = rawId.startsWith('#') ? rawId : `#${rawId}`;
      const num = parseInt(id.slice(1), 10);
      const rawTitle = itemMatches[ii][2].trim();
      const itemBody = groupBody.slice(iStart, iEnd);

      // Parse optional metadata blockquote: > 状态：... ｜ 关联：... ｜ 调研：...
      let statusLabel = '';
      let relationText = '';
      let metaDocs = [];
      const metaMatch = itemBody.match(/^>\s*状态：([^\r\n]+)/m);
      if (metaMatch) {
        const parts = metaMatch[1].split('｜').map((p) => p.trim());
        statusLabel = parts[0] || '';
        for (const part of parts.slice(1)) {
          if (part.startsWith('关联：')) {
            relationText = part.slice(3).trim();
          } else if (part.startsWith('调研：')) {
            metaDocs = extractLinksFromText(part, ledgerDir, rootPath);
          }
        }
      } else {
        // Fallback: infer status from title suffix
        if (rawTitle.includes('部分已落地')) statusLabel = '部分已落地';
        else if (rawTitle.includes('部分已缓解')) statusLabel = '部分已缓解';
        else if (rawTitle.includes('暂无计划')) statusLabel = '暂无计划';
        else if (rawTitle.includes('永久挂起')) statusLabel = '永久挂起';
        else statusLabel = '挂起';
      }

      const st = normalizeExtStatus(statusLabel);

      // Parse the 4 structured bullet blocks
      const extractBullet = (labelRegex) => {
        const re = new RegExp(
          `^-\\s+\\*\\*(?:${labelRegex})\\*\\*[：:]*\\s*([\\s\\S]*?)(?=^-\\s+\\*\\*|^---|$)`,
          'm',
        );
        const m = itemBody.match(re);
        return m ? m[1].trim() : '';
      };

      const pain = extractBullet('现状与痛点|来源');
      const goal = extractBullet('想做成什么[^*]*|内容');
      const when = extractBullet('什么时候值得做|恢复条件');
      const boundaries = extractBullet('明确先不碰[^*]*|边界');

      // Extract #N dependency chips from relationText + title
      const depMatches = `${relationText} ${rawTitle}`.match(/#\d+/g) || [];
      const deps = Array.from(new Set(depMatches.filter((d) => d !== id)));

      // Combine links from metaDocs + body links
      const allLinks = [...metaDocs, ...extractLinksFromText(itemBody, ledgerDir, rootPath)];
      const seenDoc = new Set();
      const docs = [];
      for (const lk of allLinks) {
        const k = lk.path.toLowerCase();
        if (seenDoc.has(k)) continue;
        seenDoc.add(k);
        docs.push({ title: lk.label, path: lk.path });
      }

      items.push({
        id,
        num,
        groupId,
        groupTitle,
        title: rawTitle,
        status: st.status,
        statusLabel: st.label,
        relationText,
        deps,
        pain,
        goal,
        when,
        boundaries,
        docs,
      });

      total += 1;
      byStatus[st.status] = (byStatus[st.status] || 0) + 1;
    }

    groups.push({
      id: groupId,
      title: groupTitle,
      description: introText,
      items,
    });
  }

  const promotedHistory = Array.isArray(fm.promoted_history)
    ? fm.promoted_history.map((p) => ({
        ids: Array.isArray(p.ids) ? p.ids.map(String) : [],
        title: String(p.title || ''),
        target: String(p.target || ''),
        step: typeof p.step === 'number' ? p.step : undefined,
      }))
    : [];

  const readmeAbs = path.join(ledgerDir, 'README.md');
  return {
    title: typeof fm.title === 'string' ? fm.title : '外置拓展需求',
    subtitle: typeof fm.subtitle === 'string' ? fm.subtitle : '',
    updatedAt: fm.updated_at ? String(fm.updated_at) : '',
    nextId: typeof fm.next_id === 'number' ? fm.next_id : null,
    ledgerPath: toPosixRel(path.relative(rootPath, ledgerAbs)),
    readmePath: fsSync.existsSync(readmeAbs)
      ? toPosixRel(path.relative(rootPath, readmeAbs))
      : null,
    groups,
    promotedHistory,
    counts: { total, byStatus },
  };
}

// ---------------------------------------------------------------------------
// Notes & Knowledge Base discovery (excludes construction plans)
// ---------------------------------------------------------------------------

export function discoverExtraNoteWatchDirs(stepsRootAbs, explicitNotesRoot = null) {
  if (!stepsRootAbs) return [];
  const out = [];
  const seen = new Set([normalizePathKey(stepsRootAbs)]);
  const pushDir = (abs) => {
    if (!abs) return;
    const key = normalizePathKey(abs);
    if (seen.has(key)) return;
    try {
      if (fsSync.statSync(abs).isDirectory()) {
        seen.add(key);
        out.push(abs);
      }
    } catch {
      // Ignore inaccessible dirs
    }
  };

  if (explicitNotesRoot) {
    pushDir(path.resolve(stepsRootAbs, String(explicitNotesRoot)));
  } else {
    for (const relCand of NOTES_ROOT_CANDIDATES) {
      const candAbs = path.resolve(stepsRootAbs, relCand);
      if (fsSync.existsSync(candAbs)) {
        pushDir(candAbs);
        break;
      }
    }
  }

  const docsParentAbs = path.dirname(stepsRootAbs);
  try {
    for (const e of fsSync.readdirSync(docsParentAbs, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === '_assets') continue;
      if (SIBLING_KNOWLEDGE_DIRS.has(e.name) || SIBLING_KNOWLEDGE_DIRS.has(e.name.toLowerCase())) {
        pushDir(path.join(docsParentAbs, e.name));
      }
    }
  } catch {
    // Non-fatal
  }
  return out;
}

const NOTES_ROOT_CANDIDATES = ['../笔记', '../notes', '../Notes', '../知识库', '../技术模块'];
const SIBLING_KNOWLEDGE_DIRS = new Set([
  '阅读路线',
  '错误处理',
  '审查与复盘',
  '复盘',
  '技术模块',
  '知识库',
  '架构设计',
  '参考文档',
  'notes',
  'guides',
  'architecture',
]);

async function walkMarkdownFiles(dirAbs, out = [], depth = 0) {
  if (!dirAbs || depth > 6) return out;
  let entries = [];
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '_assets' || e.name === 'node_modules') continue;
    const full = path.join(dirAbs, e.name);
    if (e.isDirectory()) {
      await walkMarkdownFiles(full, out, depth + 1);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

async function readMarkdownHeadMeta(fileAbs) {
  let fh;
  try {
    fh = await fs.open(fileAbs, 'r');
    const buf = Buffer.alloc(2048);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const raw = buf.subarray(0, bytesRead).toString('utf8');
    const { data: fm, body } = parseFrontmatter(raw);
    const h1 = body.match(/^#\s+([^\r\n]+)/m);
    const title =
      (typeof fm.title === 'string' && fm.title.trim()) ||
      (h1 ? stripMdInline(h1[1]) : '') ||
      '';
    let description = typeof fm.summary === 'string' && fm.summary.trim() ? fm.summary.trim() : '';
    if (!description) {
      const lines = body.split(/\r?\n/);
      for (const line of lines) {
        const t = line.trim();
        if (!t || t.startsWith('#') || t.startsWith('>') || t.startsWith('|') || t.startsWith('- ') || t.startsWith('```')) {
          continue;
        }
        const cleaned = stripMdInline(t);
        if (cleaned.length >= 6) {
          description = cleaned.slice(0, 96);
          break;
        }
      }
    }
    return { title, description };
  } catch {
    return { title: '', description: '' };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function parseNotesIndexDescriptions(readmeAbs) {
  const byDir = new Map();
  if (!readmeAbs || !fsSync.existsSync(readmeAbs)) return byDir;
  let raw = '';
  try {
    raw = await fs.readFile(readmeAbs, 'utf8');
  } catch {
    return byDir;
  }
  let order = 0;
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    if (/^[-:\s]+$/.test(cells[0])) continue;
    const linkMatch = cells[0].match(/\[([^\]]+)\]\(([^)]+)\)/);
    if (!linkMatch) continue;
    let href = linkMatch[2].trim().split('#')[0];
    try {
      href = decodeURIComponent(href);
    } catch {
      // keep raw
    }
    href = href.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!href || href.includes('/') || /\.md$/i.test(href)) continue;
    const displayName = stripMdInline(linkMatch[1]);
    const description = stripMdInline(cells[1]).slice(0, 110);
    if (!byDir.has(href.toLowerCase())) {
      byDir.set(href.toLowerCase(), {
        dirName: href,
        displayName: displayName || href,
        description,
        order,
      });
      order += 1;
    }
  }
  return byDir;
}

async function collectWorkspaceNotes({
  stepsRootAbs,
  stepsRootRel,
  notesRootAbs,
  researchIndexAbs,
  rootPath,
}) {
  const notes = [];
  const topicMetaById = new Map();
  let notesIndexDoc = null;
  const notesRootRel = notesRootAbs ? toPosixRel(path.relative(rootPath, notesRootAbs)) : null;

  const ensureTopicMeta = (id, name, section, patch = {}) => {
    const existing = topicMetaById.get(id);
    if (existing) {
      if (patch.description && !existing.description) existing.description = patch.description;
      if (patch.indexDoc && !existing.indexDoc) existing.indexDoc = patch.indexDoc;
      if (typeof patch.order === 'number' && patch.order < existing.order) existing.order = patch.order;
      if (patch.name && patch.name.length > existing.name.length) existing.name = patch.name;
      return existing;
    }
    const created = {
      id,
      name: name || id,
      section,
      description: patch.description || '',
      indexDoc: patch.indexDoc || null,
      order: typeof patch.order === 'number' ? patch.order : 500,
    };
    topicMetaById.set(id, created);
    return created;
  };

  // 1. Scan dedicated notesRootAbs (e.g. .agents/docs/笔记/ or .agents/docs/技术模块/)
  if (notesRootAbs && fsSync.existsSync(notesRootAbs)) {
    const rootReadmeAbs = path.join(notesRootAbs, 'README.md');
    const readmeMeta = await parseNotesIndexDescriptions(rootReadmeAbs);
    if (fsSync.existsSync(rootReadmeAbs)) {
      notesIndexDoc = toPosixRel(path.relative(rootPath, rootReadmeAbs));
    }

    const mdFiles = await walkMarkdownFiles(notesRootAbs);
    for (const abs of mdFiles) {
      const rel = toPosixRel(path.relative(rootPath, abs));
      const relInsideNotes = toPosixRel(path.relative(notesRootAbs, abs));
      if (relInsideNotes.toLowerCase() === 'readme.md') continue;
      if (isPlanDocument('design', '', rel)) continue;

      const parts = relInsideNotes.split('/');
      const isRootFile = parts.length === 1;
      const folderName = isRootFile ? '总览与索引' : parts[0];
      const subtopic = parts.length > 2 ? parts.slice(1, -1).join(' / ') : undefined;
      const metaFromIndex = isRootFile ? null : readmeMeta.get(folderName.toLowerCase());
      const topicName = metaFromIndex?.displayName || folderName;
      const topicId = `notes:${topicName}`;
      const isSubReadme = !isRootFile && parts[parts.length - 1].toLowerCase() === 'readme.md';

      let title = cleanDocTitle(parts[parts.length - 1]);
      let subDesc = '';
      if (isSubReadme) {
        const head = await readMarkdownHeadMeta(abs);
        title = head.title || `${topicName} 导览`;
        subDesc = head.description || '';
        ensureTopicMeta(topicId, topicName, 'notes', {
          description: metaFromIndex?.description || subDesc,
          indexDoc: rel,
          order: metaFromIndex ? metaFromIndex.order : 200,
        });
      } else {
        ensureTopicMeta(topicId, topicName, 'notes', {
          description: metaFromIndex?.description || '',
          order: isRootFile ? -1 : metaFromIndex ? metaFromIndex.order : 200,
        });
      }

      notes.push({
        title,
        path: rel,
        category: classifyNoteCategory(title, rel, isSubReadme ? 'guide' : 'design'),
        stepIds: [],
        segmentId: null,
        scope: 'notes',
        topic: topicName,
        subtopic,
        primaryStepId: null,
      });
    }
  }

  // 2. Scan curated sibling knowledge directories next to stepsRootAbs (e.g. 阅读路线/, 错误处理/, 审查与复盘/)
  const docsParentAbs = path.dirname(stepsRootAbs);
  const stepsKey = normalizePathKey(stepsRootAbs);
  const notesKey = notesRootAbs ? normalizePathKey(notesRootAbs) : '';
  let siblingDirs = [];
  try {
    siblingDirs = await fs.readdir(docsParentAbs, { withFileTypes: true });
  } catch {
    siblingDirs = [];
  }

  let siblingOrder = 300;
  for (const e of siblingDirs) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === '_assets') continue;
    const dirAbs = path.join(docsParentAbs, e.name);
    const dirKey = normalizePathKey(dirAbs);
    if (dirKey === stepsKey || (notesKey && dirKey === notesKey)) continue;
    if (!SIBLING_KNOWLEDGE_DIRS.has(e.name) && !SIBLING_KNOWLEDGE_DIRS.has(e.name.toLowerCase())) {
      continue;
    }

    const mdFiles = await walkMarkdownFiles(dirAbs);
    if (mdFiles.length === 0) continue;

    const topicName = e.name;
    const topicId = `project:${topicName}`;
    const dirReadmeAbs = path.join(dirAbs, 'README.md');
    let dirIndexDoc = null;
    let dirDesc = '';
    if (fsSync.existsSync(dirReadmeAbs)) {
      dirIndexDoc = toPosixRel(path.relative(rootPath, dirReadmeAbs));
      const head = await readMarkdownHeadMeta(dirReadmeAbs);
      dirDesc = head.description || '';
    }
    ensureTopicMeta(topicId, topicName, 'project', {
      description: dirDesc,
      indexDoc: dirIndexDoc,
      order: siblingOrder,
    });
    siblingOrder += 1;

    for (const abs of mdFiles) {
      const rel = toPosixRel(path.relative(rootPath, abs));
      const relInsideDir = toPosixRel(path.relative(dirAbs, abs));
      if (isPlanDocument('design', '', rel)) continue;
      // Skip folder root README when other docs exist (it is surfaced via topic indexDoc shortcut)
      if (relInsideDir.toLowerCase() === 'readme.md' && mdFiles.length > 1) continue;

      const parts = relInsideDir.split('/');
      const subtopic = parts.length > 1 ? parts.slice(0, -1).join(' / ') : undefined;
      const isSubReadme = parts[parts.length - 1].toLowerCase() === 'readme.md';
      const title = isSubReadme
        ? (await readMarkdownHeadMeta(abs)).title || `${topicName} 导览`
        : cleanDocTitle(parts[parts.length - 1]);

      notes.push({
        title,
        path: rel,
        category: classifyNoteCategory(title, rel, topicName.includes('复盘') ? 'report' : 'design'),
        stepIds: [],
        segmentId: null,
        scope: 'project',
        topic: topicName,
        subtopic,
        primaryStepId: null,
      });
    }
  }

  // 3. Parse optional research_index links (enriches titles & marks curated research docs)
  const curatedResearchPaths = new Set();
  if (researchIndexAbs && fsSync.existsSync(researchIndexAbs)) {
    const raw = await fs.readFile(researchIndexAbs, 'utf8');
    const idxDir = path.dirname(researchIndexAbs);
    const researchSec = extractSection(raw, '1\\.\\s*技术调研[^\\r\\n]*');
    const mechSec = extractSection(raw, '2\\.\\s*项目沉淀[^\\r\\n]*');
    for (const lk of extractLinksFromText(researchSec, idxDir, rootPath)) {
      if (isPlanDocument('research', lk.label, lk.path)) continue;
      curatedResearchPaths.add(lk.path.toLowerCase());
      notes.push({
        title: lk.label,
        path: lk.path,
        category: 'research',
        stepIds: [],
        segmentId: null,
        scope: 'notes',
        primaryStepId: null,
      });
    }
    for (const lk of extractLinksFromText(mechSec, idxDir, rootPath)) {
      if (isPlanDocument('design', lk.label, lk.path)) continue;
      notes.push({
        title: lk.label,
        path: lk.path,
        category: classifyNoteCategory(lk.label, lk.path, 'design'),
        stepIds: [],
        segmentId: null,
        scope: 'notes',
        primaryStepId: null,
      });
    }
  }

  return {
    notes,
    notesIndexDoc,
    notesRootRel,
    topicMetaById,
    curatedResearchPaths,
    watchedExtraDirs: [
      ...(notesRootAbs ? [notesRootAbs] : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Main Loader: loadStepsWorkspace
// ---------------------------------------------------------------------------

export async function loadStepsWorkspace(workspaceRoot) {
  const rootPath = await resolveDirectory(workspaceRoot);
  if (!rootPath) {
    throw new Error(`无效的工作区目录：${workspaceRoot}`);
  }

  const foundRoot = await discoverStepsRoot(rootPath);
  if (!foundRoot) {
    return {
      found: false,
      rootPath,
      stepsRootRel: null,
      stepsRootAbs: null,
      watchDirs: [],
      roadmap: null,
      stats: null,
      steps: [],
      fixes: null,
      extensions: null,
      docsHub: { items: [] },
    };
  }

  const { absPath: stepsRootAbs, relPath: stepsRootRel } = foundRoot;

  // Locate roadmap file (学习目标实现步骤.md or 开发目标实现步骤.md or ROADMAP.md or README.md)
  const roadmapCandidates = [
    '学习目标实现步骤.md',
    '开发目标实现步骤.md',
    'ROADMAP.md',
    'README.md',
  ];
  let roadmapAbs = null;
  for (const name of roadmapCandidates) {
    const p = path.join(stepsRootAbs, name);
    if (fsSync.existsSync(p)) {
      roadmapAbs = p;
      break;
    }
  }

  let roadmapFm = {};
  let roadmapBody = '';
  if (roadmapAbs) {
    const parsed = parseFrontmatter(await fs.readFile(roadmapAbs, 'utf8'));
    roadmapFm = parsed.data || {};
    roadmapBody = parsed.body || '';
  }

  const archiveDoc =
    roadmapFm.archive_doc
      ? resolveRelPathSafe(stepsRootAbs, roadmapFm.archive_doc, rootPath)
      : resolveRelPathSafe(stepsRootAbs, '学习目标执行记录归档.md', rootPath) ||
        resolveRelPathSafe(stepsRootAbs, '开发目标执行记录归档.md', rootPath);

  let notesRootAbs = null;
  if (roadmapFm.notes_root) {
    const explicitNotesAbs = path.resolve(stepsRootAbs, String(roadmapFm.notes_root));
    if (fsSync.existsSync(explicitNotesAbs)) notesRootAbs = explicitNotesAbs;
  } else {
    for (const relCand of NOTES_ROOT_CANDIDATES) {
      const candAbs = path.resolve(stepsRootAbs, relCand);
      if (fsSync.existsSync(candAbs)) {
        const st = await fs.stat(candAbs).catch(() => null);
        if (st?.isDirectory()) {
          notesRootAbs = candAbs;
          break;
        }
      }
    }
  }

  const researchIndexDoc = roadmapFm.research_index
    ? resolveRelPathSafe(stepsRootAbs, roadmapFm.research_index, rootPath)
    : resolveRelPathSafe(stepsRootAbs, '../笔记/参考索引/渲染调研索引.md', rootPath);
  const researchIndexAbs = researchIndexDoc ? path.join(rootPath, researchIndexDoc) : null;

  const fixesRel = roadmapFm.registries?.fixes || '待修复清单/待修复清单.md';
  const extensionsRel = roadmapFm.registries?.extensions || '外置拓展需求/外置拓展需求.md';
  const fixesAbs = path.resolve(stepsRootAbs, fixesRel);
  const extensionsAbs = path.resolve(stepsRootAbs, extensionsRel);

  // Discover all numbered step folders
  const entries = await fs.readdir(stepsRootAbs, { withFileTypes: true });
  const stepFolders = entries
    .filter((e) => e.isDirectory() && /^\d+-/.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

  const [steps, fixes, extensions, notesCollection] = await Promise.all([
    Promise.all(stepFolders.map((sf) => parseStepDirectory(sf, stepsRootAbs, rootPath))),
    parseFixesLedger(fixesAbs, rootPath),
    parseExtensionsLedger(extensionsAbs, rootPath),
    collectWorkspaceNotes({
      stepsRootAbs,
      stepsRootRel,
      notesRootAbs,
      researchIndexAbs,
      rootPath,
    }),
  ]);

  // Build aggregated Notes Hub (strictly excludes construction plans, raw task logs, and step READMEs)
  const roadmapDocRel = roadmapAbs ? toPosixRel(path.relative(rootPath, roadmapAbs)) : null;
  const excludedExactPaths = new Set(
    [
      roadmapDocRel,
      archiveDoc,
      notesCollection.notesIndexDoc,
      fixes?.ledgerPath,
      fixes?.readmePath,
      extensions?.ledgerPath,
      extensions?.readmePath,
    ]
      .filter(Boolean)
      .map((p) => p.toLowerCase()),
  );

  const stepsPrefix = `${stepsRootRel.toLowerCase()}/`;
  const notesPrefix = notesCollection.notesRootRel
    ? `${notesCollection.notesRootRel.toLowerCase()}/`
    : '';
  const docsParentRel = toPosixRel(path.relative(rootPath, path.dirname(stepsRootAbs)));
  const docsParentPrefix = docsParentRel ? `${docsParentRel.toLowerCase()}/` : '';

  const isStepOrSegmentReadme = (relPath) => {
    const low = relPath.toLowerCase();
    if (!low.startsWith(stepsPrefix)) return false;
    const sub = relPath.slice(stepsRootRel.length + 1);
    return /^\d+-[^/]+(?:\/\d+\.\d+-[^/]+)?\/readme\.md$/i.test(sub);
  };

  const inferLocationMeta = (relPath, rawScope, stepIds) => {
    const low = relPath.toLowerCase();
    if (notesPrefix && low.startsWith(notesPrefix)) {
      const sub = relPath.slice(notesCollection.notesRootRel.length + 1);
      const parts = sub.split('/');
      const topic = parts.length > 1 ? parts[0] : '总览与索引';
      const subtopic = parts.length > 2 ? parts.slice(1, -1).join(' / ') : undefined;
      return { scope: 'notes', topic, subtopic, primaryStepId: null };
    }
    if (low.startsWith(stepsPrefix)) {
      const sub = relPath.slice(stepsRootRel.length + 1);
      const mStep = sub.match(/^(\d+)-[^/]+\/(.+)$/);
      if (mStep) {
        const ownerStepId = parseInt(mStep[1], 10);
        const insideStep = mStep[2];
        const isSeg = /^\d+\.\d+-/.test(insideStep);
        const isMat = insideStep.startsWith('材料/');
        return {
          scope: isSeg ? 'segment' : 'step',
          topic: undefined,
          subtopic: isMat ? '材料' : undefined,
          primaryStepId: ownerStepId,
        };
      }
      return {
        scope: 'registry',
        topic: '台账归档与复盘',
        subtopic: undefined,
        primaryStepId: null,
      };
    }

    // External / sibling project doc outside 开发步骤 and notes_root
    const relFromDocs =
      docsParentPrefix && low.startsWith(docsParentPrefix)
        ? relPath.slice(docsParentRel.length + 1)
        : relPath;
    const parts = relFromDocs.split('/');
    let topic = parts.length > 1 ? parts[0] : '项目总览';
    let subtopic;
    if (parts.length >= 3 && !SIBLING_KNOWLEDGE_DIRS.has(parts[0])) {
      topic = `${parts[0]} · ${parts[1]}`;
      if (parts.length >= 4) subtopic = parts[2];
    } else if (parts.length >= 3) {
      subtopic = parts.slice(1, -1).join(' / ');
    }
    return {
      scope: rawScope === 'registry' ? 'registry' : 'project',
      topic,
      subtopic,
      primaryStepId: null,
    };
  };

  const topicMetaById = notesCollection.topicMetaById;
  const ensureExternalTopicMeta = (scope, topicName) => {
    if (!topicName || (scope !== 'notes' && scope !== 'project')) return;
    const id = `${scope}:${topicName}`;
    if (!topicMetaById.has(id)) {
      topicMetaById.set(id, {
        id,
        name: topicName,
        section: scope,
        description: '',
        indexDoc: null,
        order: scope === 'notes' ? 250 : 400,
      });
    }
  };

  const hubByPath = new Map();
  const upsertHubNote = (doc, { preferTitle = false } = {}) => {
    if (!doc?.path || doc.category === 'log') return;
    if (isPlanDocument(doc.category, doc.title, doc.path)) return;
    const key = doc.path.toLowerCase();
    if (excludedExactPaths.has(key)) return;
    if (isStepOrSegmentReadme(doc.path)) return;

    const loc = inferLocationMeta(doc.path, doc.scope, doc.stepIds);
    const resolvedTopic = doc.topic || loc.topic;
    const resolvedSubtopic = doc.subtopic || loc.subtopic;
    const resolvedScope = doc.scope === 'notes' && loc.scope === 'notes' ? 'notes' : loc.scope;
    const resolvedCategory = notesCollection.curatedResearchPaths.has(key)
      ? 'research'
      : classifyNoteCategory(doc.title, doc.path, doc.category);

    ensureExternalTopicMeta(resolvedScope, resolvedTopic);

    const existing = hubByPath.get(key);
    if (existing) {
      for (const sid of doc.stepIds || []) {
        if (!existing.stepIds.includes(sid)) existing.stepIds.push(sid);
      }
      existing.stepIds.sort((a, b) => a - b);
      if (!existing.segmentId && doc.segmentId) {
        existing.segmentId = doc.segmentId;
      }
      if (preferTitle && doc.title && doc.title.trim()) {
        existing.title = doc.title.trim();
      } else if (
        doc.title &&
        existing.title &&
        existing.title.toLowerCase() === 'readme' &&
        doc.title.toLowerCase() !== 'readme'
      ) {
        existing.title = doc.title.trim();
      }
      if (notesCollection.curatedResearchPaths.has(key)) {
        existing.category = 'research';
      } else if (existing.category === 'design' && (resolvedCategory === 'research' || resolvedCategory === 'report' || resolvedCategory === 'guide')) {
        existing.category = resolvedCategory;
      }
      return;
    }

    const entry = {
      title: doc.title || cleanDocTitle(path.basename(doc.path)),
      path: doc.path,
      category: resolvedCategory,
      stepIds: [...(doc.stepIds || [])],
      segmentId: doc.segmentId || null,
      scope: resolvedScope,
      ...(resolvedTopic ? { topic: resolvedTopic } : {}),
      ...(resolvedSubtopic ? { subtopic: resolvedSubtopic } : {}),
      ...(loc.primaryStepId != null ? { primaryStepId: loc.primaryStepId } : {}),
    };
    hubByPath.set(key, entry);
  };

  // Seed dedicated notes & sibling knowledge folders first so curated topic metadata wins
  for (const nd of notesCollection.notes) upsertHubNote(nd);
  // Merge step & segment non-plan notes (enriching stepIds & adding step-owned notes)
  for (const step of steps) {
    for (const d of step.docs) upsertHubNote(d);
  }
  if (fixes?.relatedDocs) {
    for (const rd of fixes.relatedDocs) {
      if (isPlanDocument(rd.category, rd.title, rd.path)) continue;
      upsertHubNote({
        title: rd.title,
        path: rd.path,
        category: rd.category === 'research' ? 'research' : 'report',
        stepIds: [],
        segmentId: null,
        scope: 'registry',
        topic: '台账归档与复盘',
      });
    }
  }
  if (fixes?.archives) {
    for (const ar of fixes.archives) {
      if (ar.docPath && !isPlanDocument('report', ar.title, ar.docPath)) {
        upsertHubNote({
          title: `${ar.title}（归档复盘）`,
          path: ar.docPath,
          category: 'report',
          stepIds: [],
          segmentId: null,
          scope: 'registry',
          topic: '台账归档与复盘',
        });
      }
    }
  }

  const hubItems = Array.from(hubByPath.values());
  const catOrder = { research: 0, guide: 1, design: 2, report: 3 };
  hubItems.sort((a, b) => {
    const scopeRank = { notes: 0, project: 1, step: 2, segment: 3, registry: 4 };
    const srA = scopeRank[a.scope] ?? 9;
    const srB = scopeRank[b.scope] ?? 9;
    if (srA !== srB) return srA - srB;
    if (a.scope === 'step' || a.scope === 'segment') {
      const sa = a.primaryStepId ?? (a.stepIds.length > 0 ? Math.max(...a.stepIds) : -1);
      const sb = b.primaryStepId ?? (b.stepIds.length > 0 ? Math.max(...b.stepIds) : -1);
      if (sa !== sb) return sb - sa;
      const aIsTop = a.segmentId ? 1 : 0;
      const bIsTop = b.segmentId ? 1 : 0;
      if (aIsTop !== bIsTop) return aIsTop - bIsTop;
    }
    const ca = catOrder[a.category] ?? 9;
    const cb = catOrder[b.category] ?? 9;
    if (ca !== cb) return ca - cb;
    return a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true });
  });

  // Only emit topic metadata for topics that actually have >= 1 note
  const activeTopicIds = new Set(
    hubItems
      .filter((d) => (d.scope === 'notes' || d.scope === 'project') && d.topic)
      .map((d) => `${d.scope}:${d.topic}`),
  );
  const topics = Array.from(topicMetaById.values())
    .filter((t) => activeTopicIds.has(t.id))
    .sort((a, b) => {
      if (a.section !== b.section) return a.section === 'notes' ? -1 : 1;
      if (a.order !== b.order) return a.order - b.order;
      return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true });
    });

  // Compute global stats & active nextFocus pointer
  let completedSteps = 0;
  let inProgressSteps = 0;
  let plannedSteps = 0;
  let totalSegments = 0;
  let completedSegments = 0;
  let inProgressSegments = 0;
  let plannedSegments = 0;
  let partialSegments = 0;
  let otherSegments = 0;

  for (const s of steps) {
    if (s.status === 'completed') completedSteps += 1;
    else if (s.status === 'in_progress') inProgressSteps += 1;
    else plannedSteps += 1;

    totalSegments += s.counts.total;
    completedSegments += s.counts.completed;
    inProgressSegments += s.counts.in_progress;
    plannedSegments += s.counts.planned;
    partialSegments += s.counts.partial;
    otherSegments += s.counts.deferred + s.counts.promoted;
  }

  const currentStepId =
    typeof roadmapFm.current_step === 'number'
      ? roadmapFm.current_step
      : steps.find((s) => s.status === 'in_progress')?.id ||
        steps.find((s) => s.status === 'planned')?.id ||
        steps[steps.length - 1]?.id ||
        null;

  const nextSegId = roadmapFm.next_segment ? String(roadmapFm.next_segment) : '';
  let nextFocus = null;
  if (nextSegId) {
    for (const s of steps) {
      const seg = s.segments.find((g) => g.id === nextSegId);
      if (seg) {
        nextFocus = {
          stepId: s.id,
          stepTitle: s.title,
          segmentId: seg.id,
          segmentTitle: seg.title,
          status: seg.status,
          statusLabel: seg.statusLabel,
          summary: seg.summary,
          planDoc: seg.planDoc || s.docs.find((d) => d.category === 'plan')?.path || null,
          readmeDoc: seg.readmePath || s.readmePath,
          tasks: (seg.tasks || []).map((t) => ({ id: t.id, plan: t.plan })),
        };
        break;
      }
    }
  }
  if (!nextFocus) {
    // Fallback: first in_progress or planned segment in order
    outer: for (const s of steps) {
      for (const seg of s.segments) {
        if (seg.status === 'in_progress' || seg.status === 'planned') {
          nextFocus = {
            stepId: s.id,
            stepTitle: s.title,
            segmentId: seg.id,
            segmentTitle: seg.title,
            status: seg.status,
            statusLabel: seg.statusLabel,
            summary: seg.summary,
            planDoc: seg.planDoc || s.docs.find((d) => d.category === 'plan')?.path || null,
            readmeDoc: seg.readmePath || s.readmePath,
            tasks: (seg.tasks || []).map((t) => ({ id: t.id, plan: t.plan })),
          };
          break outer;
        }
      }
    }
  }

  const currentPosSec = extractSection(roadmapBody, '当前位置');
  const watchDirs = [
    stepsRootAbs,
    ...discoverExtraNoteWatchDirs(stepsRootAbs, roadmapFm.notes_root || null),
  ];

  return {
    found: true,
    rootPath,
    stepsRootRel,
    stepsRootAbs,
    watchDirs,
    roadmap: {
      project: String(roadmapFm.project || path.basename(rootPath)),
      title: String(roadmapFm.title || '开发步骤'),
      subtitle: String(roadmapFm.subtitle || ''),
      updatedAt: roadmapFm.updated_at ? String(roadmapFm.updated_at) : '',
      currentStep: currentStepId,
      nextSegment: nextFocus?.segmentId || nextSegId || '',
      roadmapDoc: roadmapAbs ? toPosixRel(path.relative(rootPath, roadmapAbs)) : null,
      archiveDoc,
      researchIndexDoc,
      currentPositionMd: clipProse(currentPosSec, 1200),
    },
    stats: {
      totalSteps: steps.length,
      completedSteps,
      inProgressSteps,
      plannedSteps,
      totalSegments,
      completedSegments,
      inProgressSegments,
      plannedSegments,
      partialSegments,
      otherSegments,
      openFixes: fixes ? fixes.counts.open + fixes.counts.in_progress : 0,
      partialFixes: fixes ? fixes.counts.partial : 0,
      closedFixes: fixes ? fixes.counts.closed : 0,
      totalFixes: fixes ? fixes.counts.total : 0,
      totalExtensions: extensions ? extensions.counts.total : 0,
      totalDesignDocs: hubItems.filter((d) => d.category === 'design' || d.category === 'guide').length,
      totalResearchDocs: hubItems.filter((d) => d.category === 'research' || d.category === 'report').length,
      totalNotes: hubItems.length,
      nextFocus,
    },
    steps: steps.map(summarizeStepForOverview),
    fixes,
    extensions,
    docsHub: {
      items: hubItems,
      notesIndexDoc: notesCollection.notesIndexDoc,
      notesRootRel: notesCollection.notesRootRel,
      topics,
    },
  };
}

// ---------------------------------------------------------------------------
// On-demand Document & Local Asset Reader
// ---------------------------------------------------------------------------

export async function readWorkspaceDoc(rootPath, relPath, maxBytes = 512 * 1024) {
  const { absPath, relPath: normRel } = assertInsideRoot(rootPath, relPath);
  const st = await fs.stat(absPath);
  if (!st.isFile()) {
    throw new Error(`不是文件：${normRel}`);
  }
  const truncated = st.size > maxBytes;
  const buf = Buffer.alloc(Math.min(st.size, maxBytes));
  const fh = await fs.open(absPath, 'r');
  try {
    await fh.read(buf, 0, buf.length, 0);
  } finally {
    await fh.close();
  }
  const raw = buf.toString('utf8');
  const { data: frontmatter, body, hasFrontmatter } = parseFrontmatter(raw);

  // Extract headings for TOC
  const toc = [];
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^(#{1,3})\s+(.+)$/);
    if (!m) continue;
    const text = stripMdInline(m[2]);
    const slug = text
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-');
    toc.push({ depth: m[1].length, text, slug });
  }

  return {
    relPath: normRel,
    absPath,
    name: path.basename(normRel),
    size: st.size,
    mtimeMs: st.mtimeMs,
    truncated,
    hasFrontmatter,
    frontmatter,
    body,
    raw,
    toc: toc.slice(0, 80),
  };
}

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

export async function readLocalAsset(rootPath, baseFileRelPath, assetHref) {
  const { absPath: baseAbs } = assertInsideRoot(rootPath, baseFileRelPath);
  const baseDir = path.dirname(baseAbs);
  let decoded = String(assetHref || '').trim().split('#')[0];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw
  }
  const targetAbs = path.resolve(baseDir, decoded);
  const rel = toPosixRel(path.relative(path.resolve(rootPath), targetAbs));
  const { absPath: checkedAbs } = assertInsideRoot(rootPath, rel);

  const ext = path.extname(checkedAbs).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) {
    throw new Error(`不支持的资源类型：${ext}`);
  }
  const st = await fs.stat(checkedAbs);
  if (st.size > 4 * 1024 * 1024) {
    throw new Error('图片超过 4 MiB 上限');
  }
  const bytes = await fs.readFile(checkedAbs);
  return {
    relPath: rel,
    mimeType: mime,
    dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
  };
}

export async function summarizeStepsWorkspace(workspaceRoot) {
  const resolved = path.resolve(workspaceRoot);
  const name = path.basename(resolved) || resolved;
  const parentHint = getParentHint(resolved);
  const checkedAt = Date.now();

  const valid = await resolveDirectory(resolved);
  if (!valid) {
    return {
      path: resolved,
      name,
      parentHint,
      exists: false,
      hasSteps: false,
      health: 'missing',
      projectTitle: name,
      stepsRootRel: null,
      totalSteps: 0,
      completedSteps: 0,
      inProgressSteps: 0,
      plannedSteps: 0,
      totalSegments: 0,
      completedSegments: 0,
      inProgressSegments: 0,
      openFixes: 0,
      totalExtensions: 0,
      currentStepId: null,
      currentStepTitle: '',
      nextSegmentId: '',
      nextSegmentTitle: '',
      updatedAt: '',
      isGitRepo: false,
      gitBranch: '',
      gitDirtyCount: 0,
      checkedAt,
      error: '目录不存在或无法访问',
    };
  }

  try {
    const foundRoot = await discoverStepsRoot(valid);
    if (!foundRoot) {
      return {
        path: valid,
        name: path.basename(valid) || valid,
        parentHint: getParentHint(valid),
        exists: true,
        hasSteps: false,
        health: 'nosteps',
        projectTitle: path.basename(valid) || valid,
        stepsRootRel: null,
        totalSteps: 0,
        completedSteps: 0,
        inProgressSteps: 0,
        plannedSteps: 0,
        totalSegments: 0,
        completedSegments: 0,
        inProgressSegments: 0,
        openFixes: 0,
        totalExtensions: 0,
        currentStepId: null,
        currentStepTitle: '',
        nextSegmentId: '',
        nextSegmentTitle: '',
        updatedAt: '',
        isGitRepo: false,
        gitBranch: '',
        gitDirtyCount: 0,
        checkedAt,
        error: null,
      };
    }

    const ws = await loadStepsWorkspace(valid);
    const stats = ws.stats;
    const roadmap = ws.roadmap;
    const totalSteps = stats?.totalSteps || 0;
    const completedSteps = stats?.completedSteps || 0;
    const inProgressSteps = stats?.inProgressSteps || 0;
    const plannedSteps = stats?.plannedSteps || 0;
    const totalSegments = stats?.totalSegments || 0;
    const completedSegments = stats?.completedSegments || 0;
    const inProgressSegments = stats?.inProgressSegments || 0;
    const openFixes = stats?.openFixes || 0;
    const totalExtensions = stats?.totalExtensions || 0;

    let health = 'planned';
    if (inProgressSteps > 0 || inProgressSegments > 0) {
      health = 'in_progress';
    } else if (totalSteps > 0 && completedSteps >= totalSteps) {
      health = 'completed';
    } else if (plannedSteps > 0) {
      health = 'planned';
    } else {
      health = 'completed';
    }

    const curStepObj =
      (roadmap?.currentStep != null && ws.steps.find((s) => s.id === roadmap.currentStep)) ||
      ws.steps.find((s) => s.status === 'in_progress') ||
      ws.steps.find((s) => s.status === 'planned') ||
      null;

    return {
      path: valid,
      name: path.basename(valid) || valid,
      parentHint: getParentHint(valid),
      exists: true,
      hasSteps: true,
      health,
      projectTitle: roadmap?.project || path.basename(valid) || valid,
      stepsRootRel: ws.stepsRootRel || foundRoot.relPath,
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
      isGitRepo: false,
      gitBranch: '',
      gitDirtyCount: 0,
      checkedAt,
      error: null,
    };
  } catch (err) {
    return {
      path: valid,
      name: path.basename(valid) || valid,
      parentHint: getParentHint(valid),
      exists: true,
      hasSteps: false,
      health: 'missing',
      projectTitle: path.basename(valid) || valid,
      stepsRootRel: null,
      totalSteps: 0,
      completedSteps: 0,
      inProgressSteps: 0,
      plannedSteps: 0,
      totalSegments: 0,
      completedSegments: 0,
      inProgressSegments: 0,
      openFixes: 0,
      totalExtensions: 0,
      currentStepId: null,
      currentStepTitle: '',
      nextSegmentId: '',
      nextSegmentTitle: '',
      updatedAt: '',
      isGitRepo: false,
      gitBranch: '',
      gitDirtyCount: 0,
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
