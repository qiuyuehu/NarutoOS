import fs from 'fs';
import path from 'path';

export function writeHostEvent(root: string, kind: string, detail: Record<string, unknown> = {}) {
  try {
    const file = path.join(root, 'host', 'events.log');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) fs.writeFileSync(file, '');
    fs.appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), kind, pid: process.pid, ...detail }) + '\n', { mode: 0o600 });
  } catch {}
}

export function logPollFailure(root: string, failures: number, phase: string, message: string, error: unknown) {
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), phase, failures, message,
      stack: error instanceof Error ? (error.stack || '').split('\n').slice(0, 3).join(' | ') : '' });
    const file = path.join(root, 'host', 'poll-errors.log');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (fs.existsSync(file) && fs.statSync(file).size > 256 * 1024) fs.writeFileSync(file, '');
    fs.appendFileSync(file, line + '\n', { mode: 0o600 });
  } catch { /* Diagnostics must never break polling. */ }
}
