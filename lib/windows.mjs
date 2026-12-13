import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
export const isWindows = process.platform === 'win32';
const psExe = isWindows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe') : '';
export async function exists(p) { try { return (await fs.stat(p)).isFile(); } catch { return false; } }
export async function powershell(script, data = null, timeout = 15000) {
  if (!isWindows) throw new Error('此操作需要 Windows');
  script = "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Text.UTF8Encoding]::new($false); " + script;
  return await new Promise((resolve, reject) => {
    const child = execFile(psExe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(new Error('Windows 操作未完成，请检查权限或后台程序。'));
      else resolve(stdout.replace(/^\uFEFF/, '').trim());
    });
    child.stdin.end(data === null ? '' : JSON.stringify(data));
  });
}
