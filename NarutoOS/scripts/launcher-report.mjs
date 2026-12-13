import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import { launcherChecks } from './tests-registry.mjs';
import { digest, launcherBuild } from './launcher-build.mjs';
import { matrix, launcherOptions } from './launcher-run.mjs';

const project = path.resolve(import.meta.dirname, '..');
const scenarios = (group, args) => group === 'matrix' ? matrix.map(item => item.name) : [args.join(' ')];
const command = args => 'node ' + args.join(' ');

export function coverage(reports, build) {
  if (!build || reports.some(report => report.build !== build)) throw Error('不能合并不同或未知构建');
  const result = {};
  for (const [group, entries] of Object.entries(launcherChecks)) {
    for (const args of entries) {
      for (const name of scenarios(group, args)) {
        const runs = reports.flatMap(report => report.runs).filter(run =>
          run.command === command(args) && run.scenarios.includes(name));
        result[name] = runs.some(run => run.status !== 'passed') ? '失败或中断'
          : runs.length ? '脚本通过' : group === 'quiet' ? '未执行' : '待前台';
      }
    }
  }
  return result;
}

// Each child gets its own process group. A cancellation only targets that test and its descendants.
function execute(args, run) {
  return new Promise((resolve,reject) => {
    const child = spawn(process.execPath, args, { cwd: project, stdio: 'inherit', detached: true });
    const signals = ['SIGINT','SIGTERM','SIGHUP'];
    let failure, force;
    function terminate(signal) {
      if (failure || !child.pid) return;
      failure = Error(signal);
      const stop = sig => { try { process.kill(-child.pid, sig); } catch (error) { if (error.code !== 'ESRCH') reject(error); } };
      // Core starts Host and Center in separate groups. Let their owner query Core before shutting it down.
      const ownsWindows = ['scripts/test-game-cache.mjs','scripts/test-interface-languages.mjs'].includes(args[0]);
      if (ownsWindows) child.kill('SIGTERM');
      else stop('SIGTERM');
      force = setTimeout(() => stop('SIGKILL'), ownsWindows ? 10000 : 3000);
    }
    for (const name of signals) process.on(name, terminate);
    const timeout = setTimeout(() => terminate('timeout'), 15 * 60_000);
    child.once('error', error => { failure = error; });
    child.once('close', (code, signal) => {
      for (const name of signals) process.off(name, terminate);
      clearTimeout(timeout);
      clearTimeout(force);
      run.code = code;
      run.signal = signal;
      if (failure || code !== 0) reject(failure || Error(run.command + ' 失败或被中止'));
      else resolve();
    });
  });
}

export async function runGroup(group) {
  assert(['quiet','wk'].includes(group));
  const entries = launcherChecks[group];
  const root = fixtureDirectory('launcher-report-');
  const report = { group, build: null, runs: [], manual: '截图内容、输入干扰、真实交互和系统提示另验' };
  const save = () => {
    report.coverage = report.build ? coverage([report], report.build) : coverage([], 'unavailable');
    fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify(report, null, 2));
  };
  console.log('分流记录 ' + root);
  try {
    report.build = launcherBuild(project).id;
    for (const args of entries) {
      const run = { command: command(args), scenarios: scenarios(group, args), status: 'started' };
      report.runs.push(run);
      save();
      launcherBuild(project, report.build);
      console.log(run.command);
      const start = Date.now();
      try { await execute(args, run); }
      finally { run.ms = Date.now() - start; }
      launcherBuild(project, report.build);
      run.status = 'passed';
      save();
    }
  } catch (error) {
    if (report.runs.at(-1)?.status === 'started') report.runs.at(-1).status = 'failed';
    report.error = error.message;
    process.exitCode = 1;
    console.error(error.message);
  } finally {
    save();
    console.table(report.coverage);
  }
}

export function readReport(file) {
  const data = JSON.parse(fs.readFileSync(file));
  if (!data.matrix) return data;
  const root = path.dirname(file);
  assert(data.ok && data.build && data.matrix.length, '矩阵中断、没有构建记录或未执行');
  const expected = ['home','picker','settings-game','settings-appearance','settings-accounts','settings-cache','settings-about'];
  const { mode, reuse, probe, selected, matrixOnly } = launcherOptions(data.args);
  assert(matrixOnly && !probe && mode === data.route && data.candidate === (mode !== 'reference'), '探针或模式不符');
  if (data.observer) {
    assert.match(data.observer,/^[A-F0-9-]{36}$/);
    const evidence=JSON.parse(fs.readFileSync(path.join(root,'..','observer-'+data.observer+'.json')));
    const scope=data.args.find(arg=>['--pair','--remaining'].includes(arg))??'--all';
    assert(evidence.ok && evidence.id===data.observer && evidence.scope===scope &&
      evidence.mode==='--'+(mode==='hidden'?'candidate':mode),'观察中断或归属不符');
  }
  assert.deepEqual(data.matrix, selected.map(item => item.name));
  assert.equal(data.frames.length, selected.length);
  const identity = data.frames.map(frame => frame.pid + '/' + frame.window);
  assert.equal(new Set(identity).size, reuse ? 1 : selected.length);
  assert.equal(new Set(data.frames.map(frame => frame.pid)).size, reuse ? 1 : selected.length);
  assert.equal(new Set(data.frames.map(frame => frame.ticket)).size, selected.length);
  for (const [index,item] of selected.entries()) {
    const {name} = item;
    const frame = data.frames[index];
    const ui = JSON.parse(fs.readFileSync(path.join(root,name + '.json')));
    assert(ui.ok && ui.theme === item.theme && ui.language === item.language);
    assert.deepEqual([ui.width,ui.height],item.small ? [700,490] : [1000,700]);
    assert.deepEqual(ui.screenshots,expected);
    const view=JSON.parse(fs.readFileSync(path.join(root,name+'-window.json')));
    assert.deepEqual(view,ui.native);
    assert.equal(view.mode,mode);
    assert.equal(view.session,data.session);
    assert.equal(view.name,name);
    assert.equal(view.language,item.language);
    assert.equal(view.width,ui.width);
    assert.equal(view.height,ui.height);
    assert.equal(view.ticket,ui.ticket);
    assert.deepEqual(frame,{name,ticket:ui.ticket,pid:view.pid,window:view.window,
      sequence:reuse?index:0,activationRequests:['reference','reuse'].includes(mode)?1:0});
    assert.equal(view.sequence,frame.sequence);
    assert.equal(view.activationRequests,frame.activationRequests);
    for (const page of expected) {
      const file=path.join(root,'screenshots',name+'-'+page+'.png');
      const png = fs.readFileSync(file);
      assert.equal(digest(file),view.hashes[page],name+'-'+page+' 内容不符');
      assert(png.length > 32 && png.subarray(0,8).toString('hex') === '89504e470d0a1a0a', '缺少 PNG ' + name + '-' + page);
    }
  }
  return { build:data.build, mode, observed:!!data.observer, candidate:data.candidate, runs:[{
    command:command(launcherChecks.matrix[0]), scenarios:data.matrix, status:'passed',
  }] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, ...files] = process.argv.slice(2);
  if (action === '--merge' && files.length) {
    const reports = files.map(readReport);
    const build = launcherBuild(project).id;
    for (const report of reports.filter(r=>r.mode)) console.log(report.mode,report.observed?'有观察记录':'未监测干扰');
    console.log('前台和无窗口脚本。截图内容、干扰和交互仍须人工核对。');
    console.table(coverage(reports.filter(report => !report.candidate), build));
    const candidates = reports.filter(report => report.candidate);
    for (const mode of new Set(candidates.map(report=>report.mode))) {
      const group=candidates.filter(report=>report.mode===mode);
      console.log(mode+' 单列，不抵扣前台。复用不证明重启。');
      console.table(coverage(group, build));
    }
  } else if (!files.length && action === '--foreground-wk') {
    await runGroup('wk');
  } else throw Error('需要明确指定 --merge 记录文件或 --foreground-wk');
}
