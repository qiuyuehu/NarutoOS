import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import { execFileSync as run } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import electron from 'electron';
import {buildSync} from 'esbuild';

const root=fixtureDirectory('native-core-diagnostics-');
const probe=path.join(root,'probe');
run('swiftc',['src/prototype/native/Diagnostics.swift','src/prototype/native/DiagnosticArchive.swift','tests/diagnostic-probe.swift','-o',probe],{stdio:'inherit'});
run(probe,[root],{stdio:'inherit'});
const reports=fs.readdirSync(root).filter(n=>n.endsWith('.zip')).map(name=>{
  const zip=path.join(root,name);
  assert.equal(run('unzip',['-Z1',zip]).toString().trim(),'report.json');
  const data=run('unzip',['-p',zip]).toString();
  assert(!data.includes('SECRET'));
  return JSON.parse(data);
});
assert.equal(reports.length,2);
const first=reports.find(r=>r.issue==='blackScreen');
assert.equal(first.priorSignal.event,'crash');
assert(first.previous.some(row=>row.rate===3 && row.gameSpeed===true && row.flash==='34'));
for(const mode of ['default','enhanced']){
  run(probe,[fixtureDirectory('native-core-diagnostics-'),'measure',mode],{stdio:'inherit'});
}
assert.deepEqual(first.hostEvents.map(x=>x.event),['network-dns',
  'br-home-200', 'br-home-403', 'br-server-200', 'br-server-403',
  'br-auth-403', 'br-session-403', 'br-servers-403', 'br-form',
  'br-handoff', 'br-status-unavailable', 'br-game-200', 'br-game-403',
  'br-resume-armed', 'br-resume-manual', 'br-resume-guard', 'br-resume-layout', 'br-resume-title', 'br-resume-link', 'br-resume-open',
  'br-login-aft', 'br-server-link', 'br-passport-unknown-403',
  'br-page-hint-auth-403', 'br-page-hint-auth-unavailable', 'br-page-hint-session-403',
  'br-page-hint-session-unavailable', 'br-page-hint-servers-403', 'br-page-hint-servers-unavailable',
  'br-page-hint-passport-unknown-403', 'br-page-hint-passport-unknown-unavailable']);
assert.equal(reports.find(r=>r.issue==='other').priorSignal.event,'oom');
console.log('diagnostic archives OK');
if(process.argv.includes('--panel')){
  const dir=fixtureDirectory('native-core-panel-');
  console.log(dir);
  const binary=path.join(dir,'panel');
  run('swiftc',['Transport','I18n','Diagnostics','DiagnosticArchive','DiagnosticPanel'].map(x=>'src/prototype/native/'+x+'.swift').concat(['tests/diagnostic-panel-probe.swift','-o',binary]),{stdio:'inherit'});
  run(binary,[],{timeout:60000,stdio:'inherit',env:{PATH:process.env.PATH,HOME:dir,CFFIXED_USER_HOME:dir,NARUTO_C_FIXTURE:'1',NARUTO_C_PROJECT:process.cwd(),NARUTO_C_ROOT:dir}});
}
if(process.argv.includes('--games') || process.argv.includes('--animation')){
  const scene=process.argv.includes('--animation')?'animation':'flash';
  const meter=path.join(root,'meter');
  run('clang',['tests/helpers/performance.c','-o',meter]);
  const modes=['off','default','enhanced'];
  if(process.argv.includes('--reverse')) modes.reverse();
  for(const mode of modes){
    const dir=fixtureDirectory('native-core-perf-');
    fs.mkdirSync(path.join(dir,'host'));
    fs.writeFileSync(path.join(dir,'host/events.log'),'');
    const outfile=path.join(dir,'main/performance.cjs');
    buildSync({entryPoints:['tests/performance-window.cjs'],outfile,platform:'node',bundle:true,target:'node12',external:['electron']});
    fs.mkdirSync(path.join(dir,'preload'));
    fs.copyFileSync('dist/preload/game.js',path.join(dir,'preload/game.js'));
    run(electron,[outfile,'-ApplePersistenceIgnoreState','YES'],{stdio:'inherit',timeout:120000,
      env:{PATH:process.env.PATH,HOME:dir,CFFIXED_USER_HOME:dir,TMPDIR:process.env.TMPDIR,PERF_ROOT:dir,
        PERF_METER:meter,PERF_SCENE:scene,PERF_TABS:'4',PERF_FULL_DRAW:'1',DIAG_PROBE:mode==='off'?'':probe,DIAG_MODE:mode}});
    const report=JSON.parse(fs.readFileSync(path.join(dir,'game.json')));
    assert(report.complete);
    if(mode==='off'){
      assert(!fs.existsSync(path.join(dir,'diagnostic-current.json')));
      console.log(mode,report.summary,report.stable[0].pages);
      continue;
    }
    const data=JSON.parse(fs.readFileSync(path.join(dir,'diagnostic-current.json')));
    const rows=data.filter(r=>r.event==='sample');
    console.log({samples:rows.length,writes:data.length,bytes:data.reduce((n,_,i)=>n+Buffer.byteLength(JSON.stringify(data.slice(0,i+1))),0)});
    assert(rows.length>=(mode==='default'?1:3));
    console.log(mode,report.summary,report.stable[0].pages,rows);
    assert(report.complete && rows.some(row=>(scene==='animation' || row.plugin) && row.gpu && row.renderer));
    assert(fs.readFileSync(path.join(dir,'host/events.log'),'utf8').includes('game-loaded'));
  }
}
