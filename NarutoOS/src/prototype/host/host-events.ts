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
