import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { buildSync } from 'esbuild';
import electron from 'electron';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import { launcherBuild } from './launcher-build.mjs';
import { updateSourceFiles } from './update-sources.mjs';
import metrics from '../tests/helpers/performance.cjs';
const { pause, usage, pressure, delta } = metrics;
const project = process.cwd(), long = process.argv.includes('--long');
assert(!(process.argv.includes('--games') && process.argv.includes('--center')));
assert(process.argv.slice(2).every(arg=>['--long','--games','--center','--scenes','--flash-only','--full-draw','--four'].includes(arg)));
const scenes = process.argv.includes('--scenes');
const flashOnly=process.argv.includes('--flash-only');
assert(!flashOnly || scenes);
if(scenes)assert(process.argv.slice(2).every(x=>['--long','--scenes','--four','--flash-only'].includes(x)));
const fullDraw = scenes || process.argv.includes('--full-draw'), four = process.argv.includes('--four');
assert(scenes || !(fullDraw||four) || process.argv.includes('--games'));
const env = { PATH:process.env.PATH, HOME:process.env.HOME, TMPDIR:process.env.TMPDIR };
const base = fixtureDirectory('native-core-perf-');
env.PERF_METER = process.env.PERF_METER = path.join(base,'measure');
execFileSync('/usr/bin/xcrun',['clang','tests/helpers/performance.c','-o',env.PERF_METER]);
const build = launcherBuild(project).id;
const report = { build, head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
  long, fullDraw, four, power:execFileSync('/usr/bin/pmset',['-g','batt'],{encoding:'utf8'}).split('\n')[0],
  initial:pressure(), centers:[], games:[] };
const file = path.join(base,'report.json');
console.log(path.relative(project,file));
const save = () => fs.writeFileSync(file,JSON.stringify(report,null,2));
save();

function game(count, round, scenario) {
  const root = fixtureDirectory('native-core-perf-');
  const outfile = path.join(root,'main/performance.cjs');
  buildSync({ entryPoints:['tests/performance-window.cjs'], outfile, platform:'node', bundle:true,
    target:'node12',external:['electron'] });
  fs.mkdirSync(path.join(root,'preload'));
  fs.copyFileSync('dist/preload/game.js',path.join(root,'preload/game.js'));
  report.current.root=path.basename(root);save();
  const start=performance.now();
  const child=spawnSync(electron,[outfile,'-ApplePersistenceIgnoreState','YES'],{stdio:'inherit',timeout:long?1500000:120000,
    env:{...env,HOME:root,CFFIXED_USER_HOME:root,PERF_REOPEN:!long || round===2?'1':'0',PERF_SCENE:scenario,PERF_ROOT:root,PERF_FULL_DRAW:fullDraw?'1':'0',PERF_TABS:String(count),PERF_LONG:long?'1':'0',PERF_REVERSE:String(round%2)}});
  assert.equal(child.status,0,'Electron fixture failed '+(child.signal || child.error || ''));
  const result=JSON.parse(fs.readFileSync(path.join(root,'game.json')));
  assert(result.complete);
  console.log({count,round,...result.summary});
  return { round,wallSeconds:(performance.now()-start)/1000,...result };
}

// Instrument private source copies only. Fail closed if the production hooks move.
function compileCenter() {
  const native='src/prototype/native/';
  const files=['Transport.swift','I18n.swift',...updateSourceFiles,'UpdateProgressPanel.swift',
    'UpdateReconciliation.swift','UpdateUI.swift','Management.swift','ManagementValidation.swift',
    'Packaged.swift','CenterWindowLayout.swift','CenterSnapshot.swift','CenterFixture.swift','Diagnostics.swift', 'DiagnosticArchive.swift', 'DiagnosticPanel.swift', 'CenterMenu.swift', 'Center.swift'];
  const paths=files.map(name=>{
    let source=fs.readFileSync(native+name,'utf8');
    function insert(marker, code) {
      assert.equal(source.split(marker).length,2,marker);
      source=source.replace(marker,()=>code);
    }
    if(name==='Transport.swift') {
      insert('guard let response =', 'if command=="center.open"{ print("rpc",bytes.count);fflush(stdout) }\n    guard let response =');
    } else if(name==='Center.swift') {
      insert('var pendingReveal=false', 'func applicationDidHide(_ notification:Notification){ print("hidden",NSApp.isHidden ? 1 : 0);fflush(stdout) };var probe:DispatchSourceSignal?;var pendingReveal=false');
      insert('refresh();timer=Timer',`
  signal(SIGUSR2,SIG_IGN)
  probe=DispatchSource.makeSignalSource(signal:SIGUSR2,queue:.main)
  probe?.setEventHandler{ [weak self] in self?.fadeAndHide() }
  probe?.resume()
  refresh();timer=Timer`);
      insert('self.showWindow("reveal")','self.showWindow("reveal");print("awake",self.window.isVisible ? 1 : 0);fflush(stdout)');
      insert('web.evaluateJavaScript("window.__narutoSnapshot?', 'print("snapshot",text.utf8.count);fflush(stdout);web.evaluateJavaScript("window.__narutoSnapshot?');
    } else if(name==='CenterFixture.swift') {
      insert('let checkMode=',`
  webView.evaluateJavaScript("!!window.naruto && !document.getElementById('lobby-current').disabled && !document.getElementById('open-game').disabled"){ value,_ in
   print("ready",value as? Bool == true ? 1 : 0);fflush(stdout)
  }
  let checkMode=`);
    } else return native+name;
    fs.writeFileSync(path.join(base,name),source);
    return path.join(base,name);
  });
  execFileSync('/usr/bin/xcrun',['swiftc','-O','-module-cache-path','dist/swift-module-cache',...paths,'-o',path.join(base,'center')],{stdio:'inherit'});
}

async function center(round) {
  const root=fixtureDirectory('native-core-perf-');
  const config={...env,NARUTO_C_PREFERRED_LANGUAGES:'["zh-CN"]',NARUTO_C_PROJECT:project,NARUTO_C_ROOT:root,NARUTO_C_FIXTURE:'1',NARUTO_C_ELECTRON:'/usr/bin/true'};
  const origin=performance.now();
  const core=spawn('dist/prototype/native/core',[],{env:config,stdio:'ignore'});
  let child;
  const events=[];
  const until=async predicate=>{
    const deadline=performance.now()+15000;
    while(!predicate()){
      assert(core.exitCode===null && (!child || child.exitCode===null) && performance.now()<deadline,'Center fixture timeout '+JSON.stringify(events.slice(-3)));
      await pause(10);
    }
  };
  try {
    await until(()=>fs.existsSync(path.join(root,'core-runtime.json')));
    const token=JSON.parse(fs.readFileSync(path.join(root,'capabilities.json'))).center;
    const started=performance.now();
    // Only the isolated Core owns the synthetic data. Exercise the normal Center
    // path without fixture diagnostics. Other UI checks retain fixture mode.
    const launch=()=>spawn(path.join(base,'center'),[],{env:{...config,NARUTO_C_FIXTURE:'0',NARUTO_C_TOKEN:token},stdio:['ignore','pipe','inherit']});
    child=launch();
    let buffer='';
    child.stdout.on('data',chunk=>{
      buffer+=chunk;
      const lines=buffer.split('\n');buffer=lines.pop();
      for(const line of lines){
        const [kind,n]=line.split(' ');
        if(['rpc','ready','hidden','awake','snapshot'].includes(kind))events.push({kind,n:Number(n),at:performance.now()-origin});
      }
    });
    const event=kind=>events.find(e=>e.kind===kind);
    await until(()=>event('ready'));
    assert.equal(event('ready').n,1);
    const roles={[core.pid]:'Core',[child.pid]:'Center'};
    const observe=async()=>{
      await pause(800);
      const start=usage(roles),stamp=performance.now(),index=events.length;
      const view=path.join(root,'center-view.json');
      let mtime=fs.existsSync(view)?fs.statSync(view).mtimeMs:0,writes=0,bytes=0;
      while(performance.now()-stamp<(long?60000:4200)){
        await pause(60);
        if(!fs.existsSync(view))continue;
        const stat=fs.statSync(view);
        if(stat.mtimeMs!==mtime){writes++;bytes+=stat.size;mtime=stat.mtimeMs;}
      }
      const end=usage(roles),ms=performance.now()-stamp;
      const rows=events.slice(index);
      const stats=kind=>rows.filter(e=>e.kind===kind).reduce((a,e)=>({count:a.count+1,bytes:a.bytes+e.n}),{count:0,bytes:0});
      assert(stats('rpc').count>0,'missing Center heartbeat');
      return {ms,start,end,cpu:delta(start,end,ms),writes,bytes,rpc:stats('rpc'),snapshot:stats('snapshot')};
    };
    const visible=await observe();
    child.kill('SIGUSR2');await until(()=>event('hidden'));assert.equal(event('hidden').n,1);
    const hidden=await observe();
    const wake=performance.now()-origin;
    child.kill('SIGUSR1');await until(()=>event('awake'));assert.equal(event('awake').n,1);
    assert(events.some(e=>e.kind==='rpc' && e.at>=wake));
    assert(events.some(e=>e.kind==='snapshot' && e.at>=wake),'wake must deliver fresh state');
    assert(!fs.existsSync(path.join(root,'center-view.json')),'normal Center wrote fixture diagnostics');
    assert(events.some(e=>e.kind==='snapshot' && e.at<wake),'missing initial snapshot');
    assert.equal(hidden.snapshot.count,0,'idle hidden polls repeated the same snapshot');
    const exited=once(child,'exit');child.kill();await exited;
    const restart=performance.now();
    child=launch();
    let output='';
    child.stdout.on('data',chunk=>{output+=chunk;});
    await until(()=>output.includes('ready 1'));
    return {round,readyMs:event('ready').at,centerMs:event('ready').at-(started-origin),
      warmCoreMs:performance.now()-restart,wakeMs:event('awake').at-wake,visible,hidden,events};
  } finally {
    for(const proc of [child,core]) if(proc && proc.exitCode===null && !proc.signalCode){
      const exited=once(proc,'exit');proc.kill();await exited;
    }
  }
}

try {
  if(!scenes && !process.argv.includes('--games')){
    compileCenter();
    for(let i=0;i<3;i++){report.centers.push(await center(i));save();}
  }
  if(!process.argv.includes('--center')){
    const counts=four?[4]:[1,2,4];
    const rounds=scenes && !long?[0]:[0,1,2];
    const kinds=flashOnly?['flash']:['blank','animation','flash'];
    const cases=scenes
      ? rounds.flatMap(i=>kinds.flatMap(scenario=>counts.map(count=>({i,scenario,count}))))
      : counts.flatMap(count=>rounds.map(i=>({i,scenario:'legacy',count})));
    for(const {i,scenario,count} of cases){
      assert.equal(execFileSync('/usr/bin/pmset',['-g','batt'],{encoding:'utf8'}).split('\n')[0],report.power);
      const p=pressure();
      assert(p.query===0 && p.level<4 && p.freePercent>15 && p.swapMiB<report.initial.swapMiB+512,'memory pressure');
      report.current={scenario,count,round:i,pressure:p};save();console.log(report.current);
      const sample=game(count,i,scenario);
      report.games.push(sample);save();
      assert.equal(sample.scale,report.games[0].scale);
      assert.deepEqual(sample.size,report.games[0].size);
      assert.equal(execFileSync('/usr/bin/pmset',['-g','batt'],{encoding:'utf8'}).split('\n')[0],report.power);
      delete report.current;save();
    }
  }
  launcherBuild(project,build);
  report.complete=true;
} finally {report.final=pressure();save();}
