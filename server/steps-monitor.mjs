import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

const MAX_WATCHED = 3;
const IDLE_EVICT_MS = 120_000;
const CLEANUP_INTERVAL_MS = 30_000;
const DEBOUNCE_MS = 180;

function normalizeKey(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

function sha1Short(parts) {
  const h = crypto.createHash('sha1');
  for (const part of parts) {
    h.update(part);
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

async function collectDirSig(absDir, depth = 0, maxDepth = 3, out = []) {
  if (depth > maxDepth) return;
  let dirents;
  try {
    dirents = await fs.readdir(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  dirents.sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dirents) {
    if (d.name === '_assets' || d.name === 'node_modules' || d.name === '.git') continue;
    const full = path.join(absDir, d.name);
    if (d.isDirectory()) {
      out.push(`D:${full}`);
      await collectDirSig(full, depth + 1, maxDepth, out);
    } else if (d.isFile() && /\.(md|json|ya?ml)$/i.test(d.name)) {
      try {
        const st = await fs.stat(full);
        out.push(`F:${full}:${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {
        // Skip vanished file
      }
    }
  }
}

export class StepsMonitor {
  constructor() {
    this.entries = new Map();
    this.cleanupTimer = setInterval(() => this._evictIdle(), CLEANUP_INTERVAL_MS);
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
    for (const w of entry.watchers) {
      try {
        w.close();
      } catch {
        // Ignore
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
    if (this.entries.size <= MAX_WATCHED) return;
    const candidates = Array.from(this.entries.entries())
      .filter(([k]) => k !== keepKey)
      .sort((a, b) => a[1].lastAccessAt - b[1].lastAccessAt);
    while (this.entries.size > MAX_WATCHED && candidates.length > 0) {
      const [evictKey, evictEntry] = candidates.shift();
      this._closeEntry(evictEntry);
      this.entries.delete(evictKey);
    }
  }

  _scheduleBump(entry) {
    if (entry.closed) return;
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      if (!entry.closed) {
        entry.dirtyHintSeq += 1;
      }
    }, DEBOUNCE_MS);
    if (typeof entry.debounceTimer.unref === 'function') {
      entry.debounceTimer.unref();
    }
  }

  _attachWatchers(entry, dirs) {
    let attached = false;
    for (const dir of dirs) {
      if (!dir || !fsSync.existsSync(dir)) continue;
      try {
        const w = fsSync.watch(dir, { recursive: true }, (_event, filename) => {
          if (entry.closed) return;
          if (filename && /(_assets|node_modules|\.git)/i.test(String(filename))) return;
          this._scheduleBump(entry);
        });
        w.on('error', () => {
          entry.watcherActive = false;
        });
        if (typeof w.unref === 'function') w.unref();
        entry.watchers.push(w);
        attached = true;
      } catch {
        // Fallback polling remains active
      }
    }
    entry.watcherActive = attached;
  }

  async _ensureEntry(watchDirs) {
    const validDirs = watchDirs
      .filter((d) => typeof d === 'string' && d.trim() && fsSync.existsSync(d))
      .map((d) => path.resolve(d));
    if (validDirs.length === 0) return null;

    const key = validDirs.map(normalizeKey).join('|');
    const existing = this.entries.get(key);
    if (existing && !existing.closed) {
      existing.lastAccessAt = Date.now();
      return existing;
    }

    const entry = {
      watchDirs: validDirs,
      watchers: [],
      watcherActive: false,
      dirtyHintSeq: 0,
      lastComputedSeq: -1,
      lastSignature: null,
      lastCheckAt: 0,
      lastAccessAt: Date.now(),
      debounceTimer: null,
      closed: false,
    };
    this._attachWatchers(entry, validDirs);
    this.entries.set(key, entry);
    this._enforceCapacity(key);
    return entry;
  }

  async inspect(watchDirs, { forceCheck = false, watchDocPath = '' } = {}) {
    const entry = await this._ensureEntry(watchDirs);
    if (!entry) {
      return {
        stepsSignature: 'none',
        docSignature: '',
        watcherActive: false,
        checkedAt: Date.now(),
      };
    }

    const now = Date.now();
    const safetyIntervalMs = entry.watcherActive ? 12_000 : 3_000;
    const needsScan =
      forceCheck ||
      entry.lastSignature === null ||
      entry.dirtyHintSeq !== entry.lastComputedSeq ||
      now - entry.lastCheckAt >= safetyIntervalMs;

    if (needsScan) {
      const seq = entry.dirtyHintSeq;
      const parts = [];
      for (const dir of entry.watchDirs) {
        await collectDirSig(dir, 0, 3, parts);
      }
      entry.lastSignature = sha1Short(parts);
      entry.lastComputedSeq = seq;
      entry.lastCheckAt = Date.now();
    }

    let docSignature = '';
    if (watchDocPath) {
      try {
        const st = await fs.stat(watchDocPath);
        docSignature = `${st.size}:${Math.floor(st.mtimeMs)}`;
      } catch {
        docSignature = 'missing';
      }
    }

    return {
      stepsSignature: entry.lastSignature || 'empty',
      docSignature,
      watcherActive: entry.watcherActive,
      checkedAt: Date.now(),
    };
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
