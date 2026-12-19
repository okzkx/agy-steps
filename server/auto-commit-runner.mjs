import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeRepoKey } from './git-engine.mjs';

const execFileAsync = promisify(execFile);
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_STDERR_BYTES = 4096;
const MAX_SUMMARY_CHARS = 600;

let cachedCliInfo = null;

function isExecutableFile(filePath) {
  if (!filePath) return false;
  try {
    const st = fsSync.statSync(filePath);
    return st.isFile();
  } catch {
    return false;
  }
}

export async function detectAgyCli({ force = false } = {}) {
  const envBin = String(process.env.AGY_CLI_BIN || '').trim();
  if (envBin) {
    return {
      available: true,
      bin: envBin,
      source: 'env',
    };
  }

  if (!force && cachedCliInfo) {
    return cachedCliInfo;
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy.exe'));
  } else {
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy'));
    candidates.push('/usr/local/bin/agy');
    candidates.push('/opt/homebrew/bin/agy');
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      cachedCliInfo = { available: true, bin: candidate, source: 'known_path' };
      return cachedCliInfo;
    }
  }

  try {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await execFileAsync(locator, ['agy'], {
      timeout: 2500,
      windowsHide: true,
    });
    const first = String(stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (first && isExecutableFile(first)) {
      cachedCliInfo = { available: true, bin: first, source: 'path' };
      return cachedCliInfo;
    }
  } catch {
    // agy CLI not on PATH
  }

  cachedCliInfo = { available: false, bin: '', source: 'none' };
  return cachedCliInfo;
}

function buildAutoCommitPrompt({ repoPath, branch, split, push }) {
  const parts = ['/auto-commit'];
  if (split) parts.push('split');
  if (push) parts.push('push');
  const cmd = parts.join(' ');
  const actionDesc = split
    ? push
      ? '的全部本地变更按功能分步提交并推送到远端'
      : '的全部本地变更按功能分步提交（不自动推送）'
    : push
      ? '的全部本地变更生成中文提交信息并推送到远端'
      : '的全部本地变更生成中文提交信息提交（不自动推送）';

  return `${cmd} 请对当前仓库 \`${repoPath}\`（当前分支 \`${branch || 'HEAD'}\`）${actionDesc}。这是用户通过开发步骤 Git 页签点击按钮明确授权的自动提交请求，请直接完成变更分析、分组暂存、UTF-8 中文提交与复核${push ? '，并在提交完成后推送' : ''}，最后用简明中文汇总生成的提交哈希与摘要。`;
}

function cleanChildEnv() {
  const env = { ...process.env };
  delete env.ANTIGRAVITY_LS_ADDRESS;
  delete env.ANTIGRAVITY_CSRF_TOKEN;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.ANTIGRAVITY_PROJECT_ID;
  return env;
}

function summarizeOutput(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const compact = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  if (compact.length <= MAX_SUMMARY_CHARS) return compact;
  return `${compact.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

function killChildProcess(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    }
  } catch {
    // Fallback
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // Already exited
  }
}

export class AutoCommitRunner {
  constructor(options = {}) {
    this.onJobFinished = typeof options.onJobFinished === 'function' ? options.onJobFinished : null;
    this.jobsByRepo = new Map();
    this.childrenByRepo = new Map();
    this.seq = 0;
  }

  async isAvailable() {
    const info = await detectAgyCli();
    return Boolean(info.available);
  }

  getJob(repoPath) {
    if (!repoPath) return null;
    const rec = this.jobsByRepo.get(normalizeRepoKey(repoPath));
    return rec ? this._serialize(rec) : null;
  }

  _serialize(rec) {
    return {
      id: rec.id,
      repoPath: rec.repoPath,
      branch: rec.branch,
      status: rec.status,
      split: rec.split,
      push: rec.push,
      startedAt: rec.startedAt,
      finishedAt: rec.finishedAt,
      phase: rec.phase,
      stepCount: rec.stepCount,
      commitsCreated: rec.commitsCreated,
      remainingDirty: rec.remainingDirty,
      summary: rec.summary,
      error: rec.error,
      conversationId: rec.conversationId,
    };
  }

  async start({ repoPath, branch = '', beforeHead = '', split = true, push = false }) {
    const key = normalizeRepoKey(repoPath);
    const existing = this.jobsByRepo.get(key);
    if (existing && existing.status === 'running') {
      return this._serialize(existing);
    }

    const cli = await detectAgyCli();
    if (!cli.available || !cli.bin) {
      throw new Error('未检测到本地 agy CLI，请先安装或登录 Antigravity CLI，或在对话右侧栏使用自动提交');
    }

    const id = `ac-${Date.now()}-${++this.seq}`;
    const prompt = buildAutoCommitPrompt({ repoPath, branch, split, push });

    const rec = {
      id,
      repoPath,
      branch: branch || 'HEAD',
      beforeHead: beforeHead || '',
      status: 'running',
      split: Boolean(split),
      push: Boolean(push),
      startedAt: Date.now(),
      finishedAt: null,
      phase: '正在启动 AI 自动分步提交...',
      stepCount: 0,
      commitsCreated: 0,
      remainingDirty: null,
      summary: '',
      error: null,
      conversationId: null,
    };
    this.jobsByRepo.set(key, rec);

    const args = [
      '--dangerously-skip-permissions',
      '--output-format',
      'stream-json',
      '-p',
      prompt,
    ];

    let child;
    try {
      const isNodeScript = /\.(?:m?js|cjs)$/i.test(cli.bin);
      const spawnCmd = isNodeScript ? process.execPath : cli.bin;
      const spawnArgs = isNodeScript ? [cli.bin, ...args] : args;
      child = spawn(spawnCmd, spawnArgs, {
        cwd: repoPath,
        env: cleanChildEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      rec.status = 'failed';
      rec.finishedAt = Date.now();
      rec.error = err instanceof Error ? err.message : String(err);
      rec.phase = '启动失败';
      throw err;
    }

    let stdoutBuf = '';
    let stderrBuf = '';
    let responseText = '';
    let resultStatus = '';
    let resultResponse = '';
    let resultError = '';
    let settled = false;

    const timeoutHandle = setTimeout(() => {
      if (settled || rec.status !== 'running') return;
      rec.error = '自动提交超时（超过 10 分钟），已自动中止';
      rec.phase = '执行超时';
      killChildProcess(child);
    }, JOB_TIMEOUT_MS);

    this.childrenByRepo.set(key, { id, child, timeoutHandle });

    const handleStreamLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let ev;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!ev || typeof ev !== 'object') return;

      if (typeof ev.conversation_id === 'string' && ev.conversation_id) {
        rec.conversationId = ev.conversation_id;
      }

      if (ev.event === 'init') {
        rec.phase = '正在读取仓库变更与差异...';
      } else if (ev.event === 'step_update' && ev.step_update) {
        const su = ev.step_update;
        if (typeof su.step_index === 'number' && su.step_index > rec.stepCount) {
          rec.stepCount = su.step_index;
        }
        const st = String(su.step_type || '').toLowerCase();
        if (st.includes('tool') || st.includes('command')) {
          rec.phase = push
            ? '正在执行 Git 分组提交与推送...'
            : '正在执行 Git 分组暂存与提交...';
        } else if (st.includes('think') || st.includes('reason')) {
          rec.phase = '正在分析代码改动与功能分组...';
        } else if (st.includes('agent_response') || st.includes('response')) {
          if (typeof su.text_delta === 'string') {
            responseText += su.text_delta;
          }
          rec.phase = '正在整理提交结果摘要...';
        }
      } else if (ev.event === 'result' && ev.result) {
        resultStatus = String(ev.result.status || '').toUpperCase();
        if (typeof ev.result.response === 'string' && ev.result.response.trim()) {
          resultResponse = ev.result.response;
        }
        if (typeof ev.result.error === 'string' && ev.result.error.trim()) {
          resultError = ev.result.error;
        }
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) handleStreamLine(line);
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      stderrBuf += chunk;
      if (stderrBuf.length > MAX_STDERR_BYTES) {
        stderrBuf = stderrBuf.slice(-MAX_STDERR_BYTES);
      }
    });

    const finalize = async (exitCode, spawnErr = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      const tracked = this.childrenByRepo.get(key);
      if (tracked?.id === id) {
        this.childrenByRepo.delete(key);
      }
      if (stdoutBuf.trim()) {
        handleStreamLine(stdoutBuf);
        stdoutBuf = '';
      }

      let metrics = null;
      if (this.onJobFinished) {
        try {
          metrics = await this.onJobFinished(repoPath, rec);
        } catch {
          // Non-fatal
        }
      }
      if (metrics && typeof metrics === 'object') {
        if (typeof metrics.commitsCreated === 'number') {
          rec.commitsCreated = metrics.commitsCreated;
        }
        if (typeof metrics.remainingDirty === 'number') {
          rec.remainingDirty = metrics.remainingDirty;
        }
      }

      rec.finishedAt = Date.now();
      if (rec.status === 'cancelled') {
        rec.phase = '已取消';
        return;
      }

      const failedByResult =
        resultStatus === 'ERROR' || resultStatus === 'FAILED' || resultStatus === 'CANCELLED';
      if (!spawnErr && exitCode === 0 && !failedByResult) {
        rec.status = 'succeeded';
        rec.summary = summarizeOutput(resultResponse || responseText);
        rec.error = null;
        rec.phase =
          rec.commitsCreated > 0
            ? `已完成，新增 ${rec.commitsCreated} 笔提交`
            : '自动提交已完成';
      } else {
        rec.status = 'failed';
        rec.summary = summarizeOutput(resultResponse || responseText);
        rec.error =
          rec.error ||
          (spawnErr instanceof Error ? spawnErr.message : spawnErr ? String(spawnErr) : '') ||
          resultError ||
          stderrBuf.trim() ||
          `agy CLI 退出异常（code ${exitCode ?? 'unknown'}）`;
        rec.phase = '执行失败';
      }
    };

    child.once('error', (err) => {
      void finalize(null, err);
    });
    child.once('close', (code) => {
      void finalize(code, null);
    });

    return this._serialize(rec);
  }

  cancel(repoPath) {
    if (!repoPath) return { cancelled: false, job: null };
    const key = normalizeRepoKey(repoPath);
    const rec = this.jobsByRepo.get(key);
    const tracked = this.childrenByRepo.get(key);
    if (!rec || rec.status !== 'running') {
      return { cancelled: false, job: rec ? this._serialize(rec) : null };
    }
    rec.status = 'cancelled';
    rec.phase = '正在取消...';
    rec.finishedAt = Date.now();
    if (tracked) {
      clearTimeout(tracked.timeoutHandle);
      killChildProcess(tracked.child);
      this.childrenByRepo.delete(key);
    }
    return { cancelled: true, job: this._serialize(rec) };
  }

  dispose() {
    for (const tracked of this.childrenByRepo.values()) {
      clearTimeout(tracked.timeoutHandle);
      killChildProcess(tracked.child);
    }
    this.childrenByRepo.clear();
  }
}
