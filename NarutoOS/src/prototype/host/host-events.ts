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

import type { BrowserWindow } from 'electron';
import type { GameSessions } from '../../main/game';

export function observeDiagnostics(win: BrowserWindow, root: string, games: GameSessions) {
  const last = new Map<string,number>();
  function emit(kind:string) {
    const now=Date.now();
    if(now-(last.get(kind) ?? 0)<5000) return;
    last.set(kind,now);
    const file=path.join(root,'host','events.log');
    void fs.promises.lstat(file).then(async info=>{
      if(!info.isFile() || info.size>512*1024 || info.nlink!==1) return;
      const handle=await fs.promises.open(file,fs.constants.O_APPEND|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW);
      try { await handle.write(JSON.stringify({time:new Date().toISOString(),kind})+'\n'); }
      finally { await handle.close(); }
    }).catch(()=>{});
  }
  win.on('focus',()=>emit('window-focus'));
  win.on('blur',()=>emit('window-blur'));
  games.lifecycle.on('opened',({id})=>{
    const page=games.tabs.find(tab=>tab.id===id)?.view.webContents;
    if(!page) return;
    page.on('did-finish-load',()=>emit('game-loaded'));
    page.on('did-fail-load',(_,code,_description,_url,main)=>{
      if(main && code!==-3) emit(code===-105?'network-dns':code===-7 || code===-118?'network-timeout':
        code<=-200 && code>=-299?'network-tls':'network-other');
    });
  });
}
