// Bundled next to a private copy of the normal game preload. No network entry.
const { app, BrowserWindow, ipcMain, screen, nativeImage } = require('electron');
const { GameSessions } = require('../src/main/game.ts');
const { Navigation } = require('../src/main/navigation.ts');
const { createHostToolbar } = require('../src/prototype/host/host-toolbar.ts');
const { pause, usage, pressure, delta, groups, breakdown } = require('./helpers/performance.cjs');
const { execFileSync } = require('child_process');
const { performance } = require('perf_hooks');
const path = require('path'), fs = require('fs'), assert = require('assert');
const root = process.env.PERF_ROOT, count = Number(process.env.PERF_TABS), long = process.env.PERF_LONG === '1';
assert([1,2,4].includes(count) && path.dirname(root) === path.resolve('.test-artifacts') &&
  /^native-core-perf-[a-zA-Z0-9]+$/.test(path.basename(root)) && fs.realpathSync(root) === root);
app.setPath('userData', root);
const scenario=process.env.PERF_SCENE || 'legacy', matrix=scenario!=='legacy';
const flash = require('../src/main/flash.ts').findFlash(process.cwd(),'34');
if(matrix){
  assert(flash.available);
  app.commandLine.appendSwitch('ppapi-flash-path',flash.path);
  app.commandLine.appendSwitch('ppapi-flash-version',flash.version);
  app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
}
const fullDraw = process.env.PERF_FULL_DRAW === '1';
const now = () => performance.now();
const p95 = list => list.length ? [...list].sort((a,b) => a-b)[Math.ceil(list.length * .95)-1] : null;
const run = (tab, code) => tab.view.webContents.executeJavaScript(code);

// The control performs the same task and position updates, with only canvas drawing omitted.
function scene(index,kind) {
  document.body.style.background='rgb('+[1,1,1].map(()=>20+index*70).join(',')+')';
  const state = window.work = { index, ticks: 0, gaps: [], draw: true, frames: 0, clicks:0 };
  document.addEventListener('click',()=>state.clicks++);
  if(kind==='blank' || kind==='flash')return;
  document.body.style.margin = '0';
  const canvas = document.body.appendChild(document.createElement('canvas'));
  canvas.width = 960; canvas.height = 540;
  const ctx = canvas.getContext('2d');
  let last = performance.now();
  setInterval(() => state.ticks++, 50);
  function frame(time) {
    state.frames++;
    state.gaps.push(time-last); last=time;
    if (state.draw) {
      ctx.fillStyle = 'rgb(' + [1,1,1].map(()=>20+index*70).join(',') + ')';
      ctx.fillRect(0,0,960,540);
      ctx.fillStyle = '#efdab3';
    }
    for (let i=0; i<300; i++) {
      const x=(state.frames*3+i*31)%930, y=260+210*Math.sin((i+state.frames)/30);
      if (state.draw) ctx.fillRect(x,y,24,24);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

// A BrowserView capture alone does not establish that it reached the window.
// Restrict the independent composite check to our own synthetic CGWindowID.
async function checkWindow(win, games, target) {
  const id=win.getMediaSourceId().split(':')[1];
  assert(/^[1-9]\d*$/.test(id) && win.isVisible() && !win.isMinimized());
  const file=path.join(root,'synthetic-'+target.id+'.png');
  const index=games.tabs.indexOf(target);
  for(let i=0;i<4;i++){
    await pause(100);
    execFileSync('/usr/sbin/screencapture',['-x','-o','-l',id,file],{timeout:5000});
    const image=nativeImage.createFromPath(file);
    const {width,height}=image.getSize();
    const [w,h]=win.getContentSize(), scale=width/w;
    const y=height-Math.round((h-games.top-8)*scale);
    const pixel=image.toBitmap()[(y*width+Math.round(8*scale))*4+2];
    if(Math.abs(pixel-(20+index*70))<25)return pixel;
  }
  throw Error('selected canvas missing from window composite');
}

async function measure() {
  const win = new BrowserWindow({ show:false, width:1100, height:760, webPreferences:{
    sandbox:true, contextIsolation:true, preload:path.resolve('dist/prototype/host-preload.js') } });
  const tasks = new Map();
  const context = { win, fixture:true, loginPages:new Map(), login:{hide(){}},
    taskQueue:{tasks,isRecoveryQueued:()=>false}, prefs:{language:'zh-CN',theme:'light'},
    hostShutdown:{stopping:false,state:'running'}, speed:{toolbarState:()=>({available:false})} };
  const { paint, handler } = createHostToolbar(context);
  const prepared=new WeakSet();
  const games = context.games = new GameSessions(win, paint, message => { throw Error(message); }, matrix?'https://fixture.invalid/game':'about:blank',false,undefined,undefined,
    matrix ? async wc=>{
      if(prepared.has(wc.session))return;
      const bytes=fs.readFileSync('tests/fixtures/native-core/quality.swf');
      const object='<object style="margin:80px" id="flash" type="application/x-shockwave-flash" data="https://fixture.invalid/fixture.swf" width="400" height="250"><param name="allowscriptaccess" value="always"></object>';
      await wc.session.protocol.interceptBufferProtocol('https',(req,reply)=>{
        if(req.url==='https://fixture.invalid/fixture.swf')reply({mimeType:'application/x-shockwave-flash',data:bytes});
        else reply({mimeType:'text/html',data:Buffer.from('<!doctype html><body>'+(scenario==='flash'?object:''))});
      });
      prepared.add(wc.session);
    }:undefined);
  if(process.env.DIAG_PROBE){
    require('../src/prototype/host/host-events.ts').observeDiagnostics(win,root,games);
    require('child_process').spawn(process.env.DIAG_PROBE,[root,process.env.DIAG_MODE],{stdio:'ignore'}).unref();
  }
  context.navigation = new Navigation(games);
  ipcMain.handle('prototype:command', handler);
  ipcMain.handle('game:quality', () => ({ok:true,value:'high'}));
  ipcMain.handle('game:language', () => 'zh-CN');
  ipcMain.handle('game:form-state', () => ({ok:true,value:null}));
  await win.loadFile(path.resolve('dist/prototype/toolbar.html'));
  const roles = () => Object.fromEntries(app.getAppMetrics().map(({pid,type}) => {
    const tab = games.tabs.find(t => t.view.webContents.getOSProcessId() === pid);
    return [pid, tab ? tab.id : pid === process.pid ? 'Host' : pid === win.webContents.getOSProcessId() ? 'toolbar' : type];
  }));
  const report = { count, scenario, flashVersion:flash.version, scale:screen.getDisplayMatching(win.getBounds()).scaleFactor, size:win.getContentSize(),
    electron:process.versions.electron, loading:[], stable:[], switches:[], closed:[] };
  const save = () => fs.writeFileSync(path.join(root,'game.json'), JSON.stringify(report));
  const memory = () => {
    const processes=usage(roles());
    return { processes, groups:matrix?groups(processes):undefined, pressure:pressure() };
  };
  if(matrix)report.empty=memory();
  const begin=now();
  const loading = setInterval(() => {
    const processes=usage(roles());
    report.loading.push({processes:matrix?processes:undefined,ms:now()-begin,footprintMiB:processes.reduce((n,p)=>n+p.footprintMiB,0)});
  },200);
  async function openPages(){
    for (let i=0;i<count;i++) {
      const id='game'+i;
      const tab=games.create({id,name:id,profileId:id,region:'br'});
      tasks.set(id,{profileId:id,tabId:id,status:'ready',profile:{id,name:id,region:'br'}});
      await games.waitForReady(id,10000);
      await run(tab, '('+scene.toString()+')('+i+','+JSON.stringify(scenario)+')');
    }
    assert.strictEqual(new Set(games.tabs.map(t=>t.view.webContents.session)).size,count);
    context.navigation.selectGame('game0');
  }
  await openPages();
  win.setIgnoreMouseEvents(true);win.showInactive();
  const timer=setInterval(paint,500);
  await pause(1500);
  const all = code => Promise.all(games.tabs.map(t=>run(t,code)));
  const quality=()=>all('document.getElementById("flash")?.readQuality?.() ?? null');
  if(scenario==='flash'){
    for(let i=0;i<100 && !(await quality()).every(v=>v==='HIGH');i++)await pause(100);
    report.quality=await quality();save();
    assert(report.quality.every(v=>v==='HIGH'),JSON.stringify(report.quality));
  }
  clearInterval(loading);
  if(matrix){
    report.viewport=await all('[innerWidth,innerHeight,devicePixelRatio]');
    assert(report.viewport.every(([w,h,d])=>w===report.size[0] && h===report.size[1]-games.top && d===report.scale));
    report.viewPixels=report.viewport[0].slice(0,2).map(n=>n*report.scale);
    report.speed=1;
    report.loadingPeak=groups(report.loading.reduce((a,b)=>a.footprintMiB>b.footprintMiB?a:b).processes);
    save();
  }
  if(long && matrix){
    const warm=now();
    while(now()-warm<120000){
      await pause(Math.min(15000,120000-(now()-warm)));
      const p=pressure();
      assert(p.query===0 && p.level<4 && p.freePercent>15,'warm-up pressure');
    }
  } else if(long)await pause(118500);
  else if(matrix)await pause(6000);
  assert.strictEqual(await win.webContents.executeJavaScript('document.querySelectorAll(".tab").length'),count);
  const observe = async (draw,ms) => {
    await all('work.draw='+draw+';0');
    await pause(300);
    const start=usage(roles()), stamp=now();
    const before=await all('work.gaps=[];[work.ticks,work.frames]');
    const samples=[];
    do {
      await pause(Math.min(15000,Math.max(0,ms-(now()-stamp))));
      if(matrix && long){
        const point=memory();
        const progress=await all('[work.frames,work.ticks]');
        if(scenario==='animation'){
          const prior=samples.length?samples[samples.length-1].progress:before.map(([ticks,frames])=>[frames,ticks]);
          assert(progress.every(([f,t],i)=>f>prior[i][0] && t>prior[i][1]),'background animation stalled');
        }
        samples.push({ms:now()-stamp,progress,...point});
        report.progress=samples;save();
        assert(point.pressure.query===0 && point.pressure.level<4 && point.pressure.freePercent>15,'memory pressure');
        assert.equal(screen.getDisplayMatching(win.getBounds()).scaleFactor,report.scale);
        assert.deepStrictEqual(win.getContentSize(),report.size);
      }
    }while(now()-stamp<ms);
    const after=await all('[work.ticks,work.frames,work.gaps]');
    const end=usage(roles()), elapsed=now()-stamp;
    const pages=after.map(([ticks,frames,gaps],i)=>({ ticks:ticks-before[i][0],frames:frames-before[i][1],
      gapP95:p95(gaps),over50:gaps.filter(n=>n>50).length }));
    if(['legacy','animation'].includes(scenario))assert(pages.every(p=>p.ticks>0 && p.frames>0),'scene stalled '+JSON.stringify(pages));
    delete report.progress;
    return { samples, draw, elapsed, start, end, cpu:delta(start,end,elapsed),pages };
  };
  report.warm=memory();save();
  assert.strictEqual(report.warm.processes.filter(p=>p.role.startsWith('game')).length,count);
  for (const draw of fullDraw ? [true] : (process.env.PERF_REVERSE==='1' ? [false,true] : [true,false])) {
    report.stable.push(await observe(draw,long ? 300000 : process.env.DIAG_MODE ? 24000 : 4000));
    report[draw?'loaded':'control']=memory();
    if(matrix)report.byRole=breakdown(report.stable[0]);
    save();
  }
  if(matrix){
    assert.strictEqual(report.loaded.processes.some(p=>p.role==='Pepper Plugin'),scenario==='flash',JSON.stringify(roles()));
    if(scenario==='flash')assert.deepStrictEqual(await quality(),report.quality);
  }
  await all('work.draw=true;0');
  await pause(300);
  // Keep the high-frequency layout diagnostic out of the CPU and switching samples.
  if(!matrix){
    const layout=games.layout;
    report.paintMs=[];
    for (const enabled of [true,false,false,true]) {
      games.layout=enabled?layout:()=>{};
      const start=now();
      for(let i=0;i<500;i++)paint();
      report.paintMs.push({enabled,msPerCall:(now()-start)/500});
    }
    games.layout=layout;
    let reads=0,writes=0,raises=0;
    const raise=win.setTopBrowserView;
    win.setTopBrowserView=function(view){raises++;return raise.call(this,view);};
    const restore=[];
    for(const tab of games.tabs)for(const method of ['getBounds','setBounds']){
      const original=tab.view[method];
      tab.view[method]=function(...args){if(method==='getBounds')reads++;else writes++;return original.apply(this,args);};
      restore.push(()=>{tab.view[method]=original;});
    }
    for(let i=0;i<100;i++)paint();
    report.idleLayout={reads,writes,raises};
    assert.deepStrictEqual(report.idleLayout,{reads:0,writes:0,raises:0});
    win.setTopBrowserView=raise;
    restore.forEach(fn=>fn());
  }
  await pause(300);
  for(let i=1;count>1 && i<=100;i++) {
    const index=i%count, tab=games.tabs[index];
    const stamp=now();
    await handler({sender:win.webContents},{type:'focus',id:tab.id});
    const selected=now();
    assert(games.active===tab && tab.view.getBounds().x===0);
    await run(tab,'work.ack=-1;requestAnimationFrame(()=>{work.ack=work.index});0');
    let target=-1;
    while(target<0 && now()-stamp<2000) { await pause(2); target=await run(tab,'work.ack'); }
    const callback=now();
    assert.strictEqual(target,index);
    if(matrix){report.switches.push({index,selectMs:selected-stamp,callbackMs:callback-stamp});continue;}
    const image=await tab.view.webContents.capturePage({x:2,y:2,width:8,height:8});
    const red=image.toBitmap()[2];
    assert(Math.abs(red-(20+index*70))<25,'wrong canvas marker '+red);
    report.switches.push({index,selectMs:selected-stamp,callbackMs:callback-stamp,captureMs:now()-stamp});
  }
  clearInterval(timer);
  if(matrix){
    report.maps=[];
    for(const {role,pid} of report.loaded.processes.filter(p=>['GPU','Pepper Plugin'].includes(p.role))){
      const result=require('child_process').spawnSync('/usr/bin/vmmap',['-summary',String(pid)],{encoding:'utf8',timeout:8000});
      const regions=(result.stdout||'').split('\n').filter(l=>/^ *(IOSurface|IOAccelerator|MALLOC |MALLOC_|VM_ALLOCATE |CG raster data )/.test(l));
      report.maps.push({role,pid,status:result.status,regions});
    }
  }
  // Keep input diagnostics outside the switching and CPU samples.
  report.windowMarkers=[];
  for(const target of games.tabs){
    await handler({sender:win.webContents},{type:'focus',id:target.id});
    // Electron 11 enumerates attached views in insertion order, even after a raise.
    assert.strictEqual(games.active,target);
    assert(win.getBrowserViews().includes(target.view));
    for(const tab of games.tabs){
      const bounds=tab.view.getBounds();
      assert.strictEqual(bounds.width,report.size[0]);
      assert.strictEqual(bounds.height,report.size[1]-games.top);
      assert.strictEqual(tab.view.webContents.isAudioMuted(),tab!==target);
      assert(tab===target ? bounds.x===0 : bounds.x+bounds.width<=0);
    }
    if(fullDraw) report.windowMarkers.push(await checkWindow(win,games,target));
    const before=await all('work.clicks');
    for(const type of ['mouseDown','mouseUp'])target.view.webContents.sendInputEvent({type,x:45,y:45,button:'left',clickCount:1});
    for(let i=0;i<50 && await run(target,'work.clicks')===0;i++)await pause(20);
    assert.deepStrictEqual(await all('work.clicks'),games.tabs.map((tab,i)=>before[i]+Number(tab===target)));
  }
  if(scenario==='flash')assert.deepStrictEqual(await quality(),report.quality);
  if(!matrix){
    const active=games.active;
    const top=games.top;
    active.view.setBounds({...active.view.getBounds(),x:-10000});
    if(count>1)win.setTopBrowserView(games.tabs[0].view);
    games.layout();
    assert.strictEqual(active.view.getBounds().x,0);
    if(fullDraw)await checkWindow(win,games,active);
    win.setContentSize(940,620);games.layout();
    assert(games.tabs.every(t=>t.view.getBounds().width===win.getContentSize()[0]));
    win.setContentSize(...report.size);games.layout();
    games.hidden=true;games.layout(true);
    assert(active.view.getBounds().x<0);
    games.hidden=false;games.layout(true);
    assert.strictEqual(active.view.getBounds().x,0);
    active.state='crashed';paint();
    assert(active.view.getBounds().x<0);
    active.state='ready';paint();
    assert.strictEqual(active.view.getBounds().x,0);
    assert.strictEqual(active.view.getBounds().y,top);
  }
  const sum = rows => rows.reduce((n,p)=>n+p.footprintMiB,0);
  const cost = draw => report.stable.find(x=>x.draw===draw).cpu.reduce((n,p)=>n+p.secondsPerMinute,0);
  report.summary={
    footprintMiB:sum(report.loaded.processes),loadPeakMiB:Math.max(...report.loading.map(x=>x.footprintMiB)),
    cpuSecPerMin:cost(true),noDrawSecPerMin:fullDraw ? null : cost(false),
    selectP95:p95(report.switches.map(s=>s.selectMs)),callbackP95:p95(report.switches.map(s=>s.callbackMs)),
    captureP95:matrix?null:p95(report.switches.map(s=>s.captureMs))
  };
  save();
  async function closePages(closed){
    const retired=[];
    while(games.tabs.length) {
      const tab=games.tabs[games.tabs.length-1], wc=tab.view.webContents;
      const pid=wc.getOSProcessId();
      games.close(tab.id); tasks.delete(tab.id);
      assert(wc.isDestroyed());
      retired.push(pid);
      const closedAt=now();
      if(games.active)assert.strictEqual(games.active.view.getBounds().x,0);
      if(matrix && games.tabs.length){
        // Let the compositor finish the detach before closing the next view.
        await pause(150);
        continue;
      }
      for(const delay of (long?[30000,120000]:[1200])) {
        await pause(Math.max(0,delay-(now()-closedAt)));
        const sample=memory();
        assert(!sample.processes.some(p=>retired.includes(p.pid)),'renderer survived');
        const ms=now()-closedAt;
        const prior=closed[closed.length-1];
        if(matrix && prior){
          for(const p of sample.processes){
            const old=prior.processes.find(x=>x.pid===p.pid);
            if(old)p.idleSecondsPerMinute=(p.cpuSeconds-old.cpuSeconds)*60000/(ms-prior.ms);
          }
        }
        closed.push({remaining:games.tabs.length,ms,...sample});
        save();
      }
    }
  }
  await closePages(report.closed);
  // Same Host, same four partitions. These extra cycles measure residual
  // memory only and never enter the steady-state, CPU or switch samples.
  if(matrix && count===4 && process.env.PERF_REOPEN==='1'){
    report.reopen=[];
    for(let i=0;i<2;i++){
      await openPages();
      await pause(long?10000:2500);
      if(scenario==='flash')assert.deepStrictEqual(await quality(),report.quality);
      const cycle={loaded:memory(),closed:[]};
      report.reopen.push(cycle);
      await closePages(cycle.closed);
    }
  }
  games.destroy();
  report.complete=true;save();
}
app.whenReady().then(measure).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
