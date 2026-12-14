// Bundled next to a private copy of the normal game preload. No network entry.
const { app, BrowserWindow, ipcMain, screen, nativeImage } = require('electron');
const { GameSessions } = require('../src/main/game.ts');
const { Navigation } = require('../src/main/navigation.ts');
const { createHostToolbar } = require('../src/prototype/host/host-toolbar.ts');
const { pause, usage, pressure, delta } = require('./helpers/performance.cjs');
const { execFileSync } = require('child_process');
const { performance } = require('perf_hooks');
const path = require('path'), fs = require('fs'), assert = require('assert');
const root = process.env.PERF_ROOT, count = Number(process.env.PERF_TABS), long = process.env.PERF_LONG === '1';
assert([1,2,4].includes(count) && path.dirname(root) === path.resolve('.test-artifacts') &&
  /^native-core-perf-[a-zA-Z0-9]+$/.test(path.basename(root)) && fs.realpathSync(root) === root);
app.setPath('userData', root);
const fullDraw = process.env.PERF_FULL_DRAW === '1';
const now = () => performance.now();
const p95 = list => list.length ? [...list].sort((a,b) => a-b)[Math.ceil(list.length * .95)-1] : null;
const run = (tab, code) => tab.view.webContents.executeJavaScript(code);

// The control performs the same task and position updates, with only canvas drawing omitted.
function scene(index) {
  document.body.style.margin = '0';
  const canvas = document.body.appendChild(document.createElement('canvas'));
  canvas.width = 960; canvas.height = 540;
  const ctx = canvas.getContext('2d');
  let last = performance.now();
  const state = window.work = { index, ticks: 0, gaps: [], draw: true, frames: 0 };
  state.clicks=0;
  document.addEventListener('click',()=>state.clicks++);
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
  const context = { win, fixture:true, loginPages:new Map(), login:{hide(){}}, passwordSave:{},
    taskQueue:{tasks,isRecoveryQueued:()=>false}, prefs:{language:'zh-CN',theme:'light'},
    hostShutdown:{stopping:false,state:'running'}, speed:{toolbarState:()=>({available:false})} };
  const { paint, handler } = createHostToolbar(context);
  const games = context.games = new GameSessions(win, paint, message => { throw Error(message); }, 'about:blank');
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
  const report = { count, scale:screen.getPrimaryDisplay().scaleFactor, size:win.getContentSize(),
    electron:process.versions.electron, loading:[], stable:[], switches:[], closed:[] };
  const save = () => fs.writeFileSync(path.join(root,'game.json'), JSON.stringify(report));
  const memory = () => ({ processes:usage(roles()), pressure:pressure() });
  const begin=now();
  const loading = setInterval(() => {
    const processes=usage(roles());
    report.loading.push({ms:now()-begin,footprintMiB:processes.reduce((n,p)=>n+p.footprintMiB,0)});
  },200);
  for (let i=0;i<count;i++) {
    const id='game'+i;
    const tab=games.create({id,name:id,profileId:id,region:'br'});
    tasks.set(id,{profileId:id,tabId:id,status:'ready',profile:{id,name:id,region:'br'}});
    await games.waitForReady(id,10000);
    await run(tab, '('+scene.toString()+')('+i+')');
  }
  assert.strictEqual(new Set(games.tabs.map(t=>t.view.webContents.session)).size,count);
  context.navigation.selectGame('game0');
  win.setIgnoreMouseEvents(true);win.showInactive();
  const timer=setInterval(paint,500);
  await pause(1500);
  clearInterval(loading);
  if(long)await pause(118500);
  assert.strictEqual(await win.webContents.executeJavaScript('document.querySelectorAll(".tab").length'),count);
  const all = code => Promise.all(games.tabs.map(t=>run(t,code)));
  const observe = async (draw,ms) => {
    await all('work.draw='+draw+';0');
    await pause(300);
    const start=usage(roles()), stamp=now();
    const before=await all('work.gaps=[];[work.ticks,work.frames]');
    await pause(ms);
    const after=await all('[work.ticks,work.frames,work.gaps]');
    const end=usage(roles()), elapsed=now()-stamp;
    const pages=after.map(([ticks,frames,gaps],i)=>({ ticks:ticks-before[i][0],frames:frames-before[i][1],
      gapP95:p95(gaps),over50:gaps.filter(n=>n>50).length }));
    assert(pages.every(p=>p.ticks>0 && p.frames>0),'scene stalled '+JSON.stringify(pages));
    return { draw, elapsed, start, end, cpu:delta(start,end,elapsed),pages };
  };
  report.warm=memory();save();
  assert.strictEqual(report.warm.processes.filter(p=>p.role.startsWith('game')).length,count);
  for (const draw of fullDraw ? [true] : (process.env.PERF_REVERSE==='1' ? [false,true] : [true,false])) {
    report.stable.push(await observe(draw,long ? 300000 : 4000));
    report[draw?'loaded':'control']=memory();
    save();
  }
  await all('work.draw=true;0');
  await pause(300);
  // Keep the high-frequency layout diagnostic out of the CPU and switching samples.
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
    const image=await tab.view.webContents.capturePage({x:2,y:2,width:8,height:8});
    const red=image.toBitmap()[2];
    assert(Math.abs(red-(20+index*70))<25,'wrong canvas marker '+red);
    report.switches.push({index,selectMs:selected-stamp,callbackMs:callback-stamp,captureMs:now()-stamp});
  }
  clearInterval(timer);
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
  context.passwordSave.prompt={username:'synthetic'};paint();
  assert.strictEqual(active.view.getBounds().y,top+44);
  context.passwordSave.prompt=null;paint();
  assert.strictEqual(active.view.getBounds().y,top);
  const sum = rows => rows.reduce((n,p)=>n+p.footprintMiB,0);
  const cost = draw => report.stable.find(x=>x.draw===draw).cpu.reduce((n,p)=>n+p.secondsPerMinute,0);
  report.summary={
    footprintMiB:sum(report.loaded.processes),loadPeakMiB:Math.max(...report.loading.map(x=>x.footprintMiB)),
    cpuSecPerMin:cost(true),noDrawSecPerMin:fullDraw ? null : cost(false),
    selectP95:p95(report.switches.map(s=>s.selectMs)),callbackP95:p95(report.switches.map(s=>s.callbackMs)),
    captureP95:p95(report.switches.map(s=>s.captureMs))
  };
  save();
  while(games.tabs.length) {
    const tab=games.tabs[games.tabs.length-1], wc=tab.view.webContents;
    const pid=wc.getOSProcessId();
    games.close(tab.id); tasks.delete(tab.id);
    assert(wc.isDestroyed());
    const closedAt=now();
    if(games.active)assert.strictEqual(games.active.view.getBounds().x,0);
    for(const delay of (long?[30000,120000]:[1200])) {
      await pause(Math.max(0,delay-(now()-closedAt)));
      const sample=memory();
      assert(!sample.processes.some(p=>p.pid===pid),'renderer survived');
      report.closed.push({remaining:games.tabs.length,ms:now()-closedAt,...sample});
      save();
    }
  }
  games.destroy();
  report.complete=true;save();
}
app.whenReady().then(measure).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
