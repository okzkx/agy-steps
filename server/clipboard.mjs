import { spawn } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 5000;

function runClipboardCommand(cmd, args, text, { env, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(cmd, args, {
        env: env || process.env,
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      done({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }

    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 1024) stderr += chunk.toString('utf8');
    });

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
      done({ ok: false, error: '写入系统剪贴板超时' });
    }, timeoutMs);

    child.on('error', (err) => {
      done({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });

    child.on('close', (code) => {
      if (code === 0) {
        done({ ok: true });
      } else {
        done({ ok: false, error: stderr.trim() || `${cmd} exited with code ${code}` });
      }
    });

    child.stdin?.on('error', () => {
      // Ignore EPIPE when child exits early
    });
    child.stdin?.end(text, 'utf8');
  });
}

export async function writeSystemClipboard(
  text,
  { platform = process.platform, runner = runClipboardCommand } = {},
) {
  const str = typeof text === 'string' ? text : String(text ?? '');
  if (!str) {
    return { ok: false, error: '剪贴板内容为空' };
  }

  if (platform === 'win32') {
    const psScript =
      '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; ' +
      '$content = [Console]::In.ReadToEnd(); ' +
      'Set-Clipboard -Value $content';
    const res = await runner(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      str,
    );
    if (res.ok) return { ok: true, method: 'powershell' };
    return res;
  }

  if (platform === 'darwin') {
    const res = await runner('pbcopy', [], str, {
      env: { ...process.env, LC_ALL: 'en_US.UTF-8' },
    });
    if (res.ok) return { ok: true, method: 'pbcopy' };
    return res;
  }

  const linuxCandidates = [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
  ];
  let lastErr = '未找到可用的剪贴板工具（wl-copy / xclip / xsel）';
  for (const [cmd, args] of linuxCandidates) {
    const res = await runner(cmd, args, str);
    if (res.ok) return { ok: true, method: cmd };
    if (res.error) lastErr = res.error;
  }
  return { ok: false, error: lastErr };
}
