'use strict';

const { execFileSync } = require('child_process');

/** 解析 ps 的 etime 字段（[[DD-]hh:]mm:ss）为秒数；无法解析时返回 0。 */
function parseEtime(value) {
  const s = String(value || '').trim();
  if (!s) return 0;
  let days = 0;
  let rest = s;
  const dash = s.indexOf('-');
  if (dash !== -1) {
    days = Number(s.slice(0, dash)) || 0;
    rest = s.slice(dash + 1);
  }
  const parts = rest.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  let seconds = days * 86400;
  if (parts.length === 3) seconds += parts[0] * 3600 + parts[1] * 60 + parts[2];
  else if (parts.length === 2) seconds += parts[0] * 60 + parts[1];
  else seconds += parts[0];
  return seconds;
}

function listPosix() {
  const isMac = process.platform === 'darwin';
  const marker = isMac
    ? 'Antigravity.app/Contents/MacOS/Antigravity'
    : undefined;
  let output;
  try {
    output = execFileSync('/bin/ps', ['-axo', 'etime=,pid=,command='], { encoding: 'utf8' });
  } catch {
    return null; // 环境无 ps 或被限制时返回 null，调用方按未知处理。
  }
  const procs = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\S+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const [, etime, pid, command] = match;
    if (command.includes('cli.js') || command.includes('antigravity-zh-bridge')) continue;
    let hit;
    if (isMac) {
      hit = command.includes(marker);
    } else {
      // Linux：二进制通常为 ~/.local/bin/antigravity；按路径段精确匹配，
      // 避免把仓库名（antigravity-zh-bridge）等误判进来。
      hit = /(^|\s|\/)antigravity(\s|$)/.test(command) && !command.includes('zh-bridge');
    }
    if (hit) procs.push({ pid: Number(pid), uptimeSec: parseEtime(etime), commandLine: command });
  }
  return procs;
}

function listWindows() {
  const script = [
    "$procs = Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\"",
    'if (-not $procs) { $procs = @() }',
    'foreach ($p in $procs) {',
    '  $up = 0',
    '  if ($p.CreationDate) { $up = [int]((Get-Date) - $p.CreationDate).TotalSeconds }',
    '  "$($p.ProcessId)`t$up`t$($p.CommandLine)"',
    '}'
  ].join('\n');
  let output;
  try {
    output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  } catch {
    return null;
  }
  const procs = [];
  for (const line of output.split('\r\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [pid, up, ...rest] = trimmed.split('\t');
    if (!pid || rest.length === 0) continue;
    procs.push({ pid: Number(pid), uptimeSec: Number(up) || 0, commandLine: rest.join('\t') });
  }
  return procs;
}

/** 返回 Antigravity 进程列表 [{pid, uptimeSec, commandLine}]；环境不支持时返回 null。 */
function listAntigravityProcesses() {
  if (process.platform === 'win32') return listWindows();
  if (process.platform === 'darwin' || process.platform === 'linux') return listPosix();
  return null;
}

module.exports = { listAntigravityProcesses, parseEtime };
