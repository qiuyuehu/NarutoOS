const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');

async function fixture() {
  const { fixtureDirectory } = await import('./helpers/artifacts.mjs');
  const { recordLauncherBuild, inputs, digest } = await import('../scripts/launcher-build.mjs');
  const project = fixtureDirectory('launcher-build-');
  const root = fixtureDirectory('native-core-launcher-', path.join(project,'.test-artifacts'));
  const native = path.join(project,'dist/prototype/native');
  const id = randomUUID();
  function write(name, value = 'fixture') {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, value, {mode:0o700});
  }
  for (const name of inputs) write(name);
  write('dist/prototype/launcher/index.html');
  write('src/prototype/launcher/bridge.ts');
  write('dist/prototype/native/game-speed.json', JSON.stringify({id,intel:false,status:'disabled'}));
  const executables = Object.fromEntries(['core','center'].map(role =>
    ['dist/prototype/native/' + role, digest(path.join(native,role))]));
  recordLauncherBuild(project,id,executables);
  return { project, root, native, id, write, executables };
}

test('窗口参数必须明确，首对和剩余组逐项还原原矩阵', async () => {
  const { launcherOptions } = await import('../scripts/launcher-run.mjs');
  for (const args of [['--candidate'],['--matrix','--unknown'],['--matrix','--pair','--remaining']])
    assert.throws(() => launcherOptions(args));
  assert.equal(launcherOptions([]).matrixOnly, false);
  const groups = flag => launcherOptions(['--matrix','--candidate',flag]).selected.map(item => item.name);
  assert.deepEqual(groups('--pair'), ['normal-dark-zh-CN','small-dark-zh-CN']);
  assert.deepEqual([...groups('--pair'), ...groups('--remaining')].sort(), ['zh-CN','en','pt-BR'].flatMap(lang =>
    ['normal-light-','small-light-','normal-dark-','small-dark-'].map(prefix => prefix + lang)).sort());
});

test('旧程序、未完成构建、未知模式和目录越界均在创建子进程之前失败', async () => {
  const { launcherProcesses } = await import('../scripts/launcher-run.mjs');
  for (const kind of ['old','building','unknown','outside','replaced','missing','source']) {
    const { project, root, native, write, id } = await fixture();
    let launches = 0;
    const file = 'dist/prototype/native/';
    if (kind === 'source') write('src/prototype/launcher/bridge.ts','changed');
    if (kind === 'old') write(file+'center','old executable');
    if (kind === 'building') write(file+'game-speed.json', JSON.stringify({id,intel:false,status:'building'}));
    if (kind === 'unknown') write(file+'launcher-tests.json', JSON.stringify({id,mode:'other'}));
    if (kind === 'missing') fs.renameSync(path.join(native,'center'),path.join(native,'old'));
    assert.throws(() => {
      const runner = launcherProcesses(project,kind === 'outside' ? project : root,'hidden',() => launches++);
      if (kind === 'replaced') fs.writeFileSync(path.join(root,'center'),'different');
      runner.start('center',{});
    });
    assert.equal(launches,0);
  }
});

test('启动失败、崩溃、超时及取消均停掉同组进程，绝不重试前台', async () => {
  const { launcherProcesses } = await import('../scripts/launcher-run.mjs');
  for (const failure of ['error','crash','timeout','cancel']) {
    const { project, root } = await fixture();
    const calls = [];
    const runner = launcherProcesses(project,root,'hidden',(file,args,{env}) => {
      const child = Object.assign(new EventEmitter(), {pid:100, stderr:new EventEmitter(), exitCode:null});
      child.kill = signal => {
        child.killed = true;
        queueMicrotask(() => { child.signalCode = signal; child.emit('exit',null,signal); child.emit('close',null,signal); });
      };
      calls.push({file,args,env});
      return child;
    });
    const core = runner.start('core',{});
    const center = runner.start('center',{});
    assert.deepEqual(calls[0].args,[]);
    assert.equal(calls[0].env.NARUTO_C_MATRIX_NO_PROMPT,'1');
    assert.equal(calls[0].env.NARUTO_C_MATRIX_MODE,undefined);
    assert.deepEqual(calls[1].args,['--matrix-hidden']);
    assert.equal(calls[1].env.NARUTO_C_MATRIX_MODE,'matrix-hidden-v1');
    if (failure === 'error') center.emit('error',Error('spawn'));
    if (failure === 'crash') center.emit('close',1);
    if (failure === 'timeout') await assert.rejects(runner.until(() => false,1,1), /timeout/);
    if (failure === 'cancel') runner.abort(Error('SIGINT'));
    assert.throws(() => runner.start('center',{}));
    await assert.rejects(runner.close());
    assert(core.killed);
    assert.equal(calls.length,2);
  }
});

test('无窗口清单独立，漏项、失败、跨版和同数错项不能抵扣', async () => {
  const { launcherChecks } = await import('../scripts/tests-registry.mjs');
  const { coverage } = await import('../scripts/launcher-report.mjs');
  assert.deepEqual(launcherChecks.quiet.slice(1), [
    ['scripts/test-launcher-html.mjs'],['scripts/test-interface-languages.mjs','--data-only'],
    ['scripts/test-receipt-boundaries.mjs'],
  ]);
  assert.deepEqual(launcherChecks.wk.map(([file]) => file), ['scripts/test-launcher-center.mjs',
    'scripts/test-interface-languages.mjs','scripts/test-game-cache.mjs']);
  const run = { command:'node scripts/test-launcher-center.mjs --matrix',scenarios:['normal-light-zh-CN','unknown'],status:'passed' };
  const report = { build:'a', runs:[run] };
  assert.throws(() => coverage([report],'b'));
  const result = coverage([report],'a');
  assert.equal(result['normal-light-zh-CN'],'脚本通过');
  assert.equal(result['small-light-zh-CN'],'待前台');
  assert.equal(result['scripts/test-game-cache.mjs'],'待前台');
  assert.equal(result['scripts/test-interface-languages.mjs --data-only'],'未执行');
  assert.equal(coverage([report,{build:'a',runs:[{...run,status:'started'}]}],'a')['normal-light-zh-CN'],'失败或中断');
});

test('登记时拒绝编译后被另一批覆盖的 Center', async () => {
  const { recordLauncherBuild } = await import('../scripts/launcher-build.mjs');
  const { project, id, write, executables } = await fixture();
  write('dist/prototype/native/center','old');
  assert.throws(() => recordLauncherBuild(project,id,executables), /替换/);
});

test('取消时识别 Core 退出后留下的窗口，跳过其他进程、已退出及复用 PID', async () => {
  const { coreChildren } = await import('../scripts/launcher-run.mjs');
  const sent = [];
  const table = {101:'100 start-A',102:'100 start-B',103:'200 other',104:'100 start-C',105:'100 start-D'};
  const inspect = (_,args) => {
    const row = table[args.at(-1)];
    return row ? {status:0,stdout:row} : {status:1,stdout:''};
  };
  const owned = coreChildren(inspect,(...args) => sent.push(args));
  const core = {pid:100,exitCode:null};
  owned.remember(core,0,1,101,101,102,103,104,105,undefined);
  core.exitCode=1;
  table[101]='1 start-A';
  table[102]='1 reused';
  delete table[104];
  owned.stop();
  assert.deepEqual(sent, [[101,'SIGTERM'],[105,'SIGTERM']]);
});

test('置后和复用必须显式选择，往返探针与完整连续矩阵分开', async () => {
  const {launcherOptions, launcherProcesses} = await import('../scripts/launcher-run.mjs');
  const options = (...args) => launcherOptions(['--matrix',...args]);
  for (const flags of [['--candidate','--behind'],['--candidate','--reuse'],['--probe'],['--reuse','--remaining'],['--reuse','--pair']])
    assert.throws(()=>options(...flags));
  assert.equal(options('--behind').mode,'behind');
  assert.equal(options('--reuse').mode,'reuse');
  assert.equal(options('--behind','--reuse').selected.length,12);
  assert.deepEqual(options('--reuse','--probe').selected.map(item=>item.name),
    ['normal-dark-zh-CN','small-dark-zh-CN','normal-dark-zh-CN','normal-light-en','normal-dark-zh-CN']);
  for (const mode of ['behind','reuse','behind-reuse']) {
    const {project,root}=await fixture();
    let call;
    const runner=launcherProcesses(project,root,mode,(file,args,{env})=>{
      call={file,args,env};
      const child=Object.assign(new EventEmitter(),{stderr:new EventEmitter()});
      return child;
    });
    runner.start('center',{});
    assert.equal(call.file,path.join(root,'center'));
    assert.deepEqual(call.args,['--matrix-'+mode]);
    assert.equal(call.env.NARUTO_C_MATRIX_MODE,'matrix-'+mode+'-v1');
  }
});

test('矩阵报告拒绝同 PID 的旧回执、错误窗口、过期截图、缺页和伪装的冷启动',async()=>{
  const {readReport}=await import('../scripts/launcher-report.mjs');
  const {matrix}=await import('../scripts/launcher-run.mjs');
  const {digest}=await import('../scripts/launcher-build.mjs');
  const {root,id}=await fixture();
  const screenshots=path.join(root,'screenshots');
  fs.mkdirSync(screenshots);
  const pages=['home','picker','settings-game','settings-appearance','settings-accounts','settings-cache','settings-about'];
  const report={build:id,ok:true,session:randomUUID(),candidate:true,route:'behind-reuse',args:['--matrix','--reuse','--behind'],
    frames:[],matrix:matrix.map(x=>x.name)};
  const file=path.join(root,'results.json');
  const save=(name,data)=>fs.writeFileSync(path.join(root,name+'.json'),JSON.stringify(data));
  for (const [sequence,{name,language,theme,small}] of matrix.entries()) {
    const frame={name,sequence,pid:123,window:456,activationRequests:0,ticket:randomUUID()};
    report.frames.push(frame);
    const view={...frame,mode:report.route,session:report.session,language,width:small?700:1000,height:small?490:700,hashes:{}};
    for(const page of pages){
      const png=path.join(screenshots,name+'-'+page+'.png');
      fs.writeFileSync(png,Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from(frame.ticket+page)]));
      view.hashes[page]=digest(png);
    }
    save(name+'-window',view);
    save(name,{...view,ok:true,theme,native:view,screenshots:pages});
  }
  save('results',report);
  assert.equal(readReport(file).mode,'behind-reuse');
  const observer=randomUUID().toUpperCase();
  const evidence=path.join(root,'..','observer-'+observer+'.json');
  save('results',{...report,observer});
  assert.throws(()=>readReport(file));
  for(const ok of [false,true]){
    fs.writeFileSync(evidence,JSON.stringify({ok,id:observer,scope:'--all',mode:'--behind-reuse'}));
    if(ok)assert(readReport(file).observed);
    else assert.throws(()=>readReport(file));
  }
  for(const change of [{candidate:false},{route:'reference'},{matrix:report.matrix.slice(1)},
    {frames:report.frames.map((f,i)=>i!==1?f:{...f,window:999})},
    {frames:report.frames.map((f,i)=>i!==1?f:{...f,ticket:report.frames[0].ticket})}]){
    save('results',{...report,...change});
    assert.throws(()=>readReport(file));
  }
  save('results',report);
  const first=report.matrix[0];
  const ui=JSON.parse(fs.readFileSync(path.join(root,first+'.json')));
  for(const change of [{ticket:randomUUID()},{screenshots:[pages[0],...pages.slice(0,-1)]},{screenshots:pages.slice(1)}]){
    save(first,{...ui,...change});
    assert.throws(()=>readReport(file));
  }
  save(first,ui);
  const home=path.join(screenshots,first+'-home.png');
  fs.renameSync(home,home+'.held');
  assert.throws(()=>readReport(file));
  fs.copyFileSync(path.join(screenshots,report.matrix[1]+'-home.png'),home);
  assert.throws(()=>readReport(file));
});
