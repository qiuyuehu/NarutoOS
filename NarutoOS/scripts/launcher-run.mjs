import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { candidateMode, stageCandidate } from './launcher-build.mjs';

export const matrix = ['zh-CN','en','pt-BR'].flatMap(language =>
  ['light','dark'].flatMap(theme => [false,true].map(small =>
    ({ language, theme, small, name: [small ? 'small' : 'normal', theme, language].join('-') }))));

export function launcherOptions(args) {
  const flags = new Set(args);
  const behind=flags.has('--behind'), reuse=flags.has('--reuse'), probe=flags.has('--probe');
  const hidden=flags.has('--candidate');
  const allowed=['--matrix','--candidate','--pair','--remaining','--behind','--reuse','--probe'];
  if ((hidden && (behind || reuse)) || (probe && !reuse) ||
      (reuse && (flags.has('--pair') || flags.has('--remaining'))) || args.length !== flags.size ||
      args.some(flag => !allowed.includes(flag)) ||
      (args.length && !flags.has('--matrix')) || (flags.has('--pair') && flags.has('--remaining'))) {
    throw Error('未知或冲突的启动中心检查参数');
  }
  const first = item => item.language === 'zh-CN' && item.theme === 'dark';
  const mode=hidden?'hidden':behind?(reuse?'behind-reuse':'behind'):reuse?'reuse':'reference';
  const pair=matrix.filter(first);
  let selected=matrix;
  if (flags.has('--pair')) selected=pair;
  if (flags.has('--remaining')) selected=matrix.filter(item=>!first(item));
  if (probe) selected=[...pair,pair[0],matrix.find(item=>item.name==='normal-light-en'),pair[0]];
  return { candidate:mode!=='reference', mode, reuse, probe, matrixOnly:flags.has('--matrix'), selected };
}

export function launcherProcesses(project, root, mode, launch = spawn) {
  const candidate=mode !== 'reference';
  if (candidate && !['hidden','behind','reuse','behind-reuse'].includes(mode)) throw Error('未知的窗口模式');
  const executable = candidate ? stageCandidate(project, root) : role => path.join(project,'dist/prototype/native',role);
  const children = new Set();
  let failure;
  function abort(error) {
    failure ??= error;
    for (const child of children) if (child.pid && !child.killed) child.kill('SIGTERM');
  }
  function check() { if (failure) throw failure; }
  function start(role, env) {
    check();
    const special = candidate && role === 'center';
    const child = launch(executable(role), special ? ['--matrix-'+mode] : [], {
      env: special ? { ...env, NARUTO_C_MATRIX_MODE: mode==='hidden'?candidateMode:'matrix-'+mode+'-v1' }
        : candidate ? { ...env, NARUTO_C_MATRIX_NO_PROMPT: '1' } : env, stdio: ['ignore','ignore','pipe'],
    });
    children.add(child);
    child.stderr.on('data', data => process.stderr.write(data));
    child.once('error', abort);
    child.once('close', (code, signal) => {
      if (children.delete(child)) abort(Error(role + ' 意外退出 ' + (signal || code)));
    });
    return child;
  }
  async function stop(child) {
    if (!children.delete(child)) return;
    if (child.exitCode !== null || child.signalCode || !child.pid) {
      abort(Error('测试进程提前退出'));
      return;
    }
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        abort(Error('停止测试进程超时'));
        child.kill('SIGKILL');
      }, 3000);
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (signal !== 'SIGTERM' && code !== 0) abort(Error('停止测试进程异常'));
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
  async function close() {
    for (const child of [...children].reverse()) await stop(child);
    check();
  }
  async function until(fn, attempts = 650, delay = 100) {
    for (let i = 0; i < attempts; i++) {
      check();
      try { const value = await fn(); if (value) return value; } catch {}
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    abort(Error('timeout'));
    check();
  }
  return { start, stop, check, close, abort, until };
}

// Foundation.Process starts new groups. Remember each verified child before a Core crash
// can reparent it, and recheck its start time before signaling a remembered PID.
export function coreChildren(inspect = spawnSync, signal = process.kill) {
  const known = new Map();
  function identity(pid) {
    const result = inspect('/bin/ps', ['-o','ppid=,lstart=','-p',String(pid)], {encoding:'utf8', timeout:500});
    if (result.status === 1 && !result.stdout?.trim()) return;
    const match = result.status === 0 && result.stdout.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) {
      console.error('无法核实测试子进程归属，未发送信号');
      process.exitCode = 1;
      return;
    }
    return { parent:Number(match[1]), started:match[2] };
  }
  function remember(core, ...pids) {
    if (!core?.pid || core.exitCode !== null || core.signalCode) return;
    for (const pid of pids) {
      if (!Number.isInteger(pid) || pid <= 1 || known.has(pid)) continue;
      const info = identity(pid);
      if (info?.parent === core.pid) known.set(pid, info);
    }
  }
  function stop() {
    for (const [pid, saved] of known) {
      const current = identity(pid);
      if (!current || current.started !== saved.started || ![1,saved.parent].includes(current.parent)) continue;
      try { signal(pid,'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
  return { remember, stop };
}
