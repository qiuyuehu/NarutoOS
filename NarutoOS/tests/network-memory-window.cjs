// Real Electron 11 CDP and production bridge. Only the Network.enable budget differs.
const {app,BrowserWindow,BrowserView}=require('electron');
const {BattleMemoryBridge}=require('../src/main/battle-memory-experiment.ts');
const {WeeklyLocalizationResponses}=require('../src/main/weekly-localization-response.ts');
const {usage,groups,pause}=require('./helpers/performance.cjs');
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert').strict;
const {createHash}=require('crypto');
const {performance}=require('perf_hooks');
const root=process.env.HOME;
assert(path.dirname(root)===__dirname && fs.realpathSync(root)===root && path.dirname(__dirname)===path.resolve('.test-artifacts'));
app.setPath('userData',root);
const small=process.env.SMALL==='1', chunk=Buffer.alloc(1024*1024,71);
const rejected=Buffer.alloc(chunk.length,72);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const budget={maxTotalBufferSize:65536,maxResourceBufferSize:16384};
const server=http.createServer((req,res)=>{
  if(req.url==='/fail'){req.socket.destroy();return;}
  res.writeHead(200,{'Content-Type':req.url==='/'?'text/html':'application/octet-stream','Cache-Control':'no-store'});
  res.end(req.url==='/'?'<!doctype html><body>local</body>':req.url==='/fallback'?rejected:chunk);
});
async function stream(){
  for(let i=0;i<32;i++){
    const a=new Uint8Array(await (await fetch('/stream/'+i)).arrayBuffer());
    if(a.length!==1048576||a[0]!==71)throw Error('stream');
  }
  const replies=[];
  for(const name of ['speed.swf','wrong.swf','weekly','fallback']){
    const a=new Uint8Array(await (await fetch('/'+name)).arrayBuffer());
    const digest=await crypto.subtle.digest('SHA-256',a);
    replies.push(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join(''));
  }
  try{await fetch('/fail');throw Error('expected failure');}catch(e){if(e.name!=='TypeError')throw e;}
  return replies;
}
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const speed={url:origin+'/speed.swf',bytes:Buffer.from('S'),baseSha256:hash(chunk),contentType:'application/octet-stream',
    source:{moduleId:'speed',region:'br'}};
  const wrong={...speed,url:origin+'/wrong.swf',baseSha256:'0'.repeat(64)};
  // Only fixture URLs and conversion output are synthetic. Exercise the real
  // response reader, fulfillment and conversion failure fallback over CDP.
  const weekly=new WeeklyLocalizationResponses([{kind:'archive',digest:'fixture'}],{apply(input){
    if(input.equals(rejected))throw Error('synthetic conversion failure');
    assert(input.equals(chunk));return {body:Buffer.from('L'),report:{rewritten:1}};
  }},5000);
  const routes=[origin+'/weekly',origin+'/fallback'];
  const bridge=new BattleMemoryBridge(origin+'/entry.swf',Buffer.from('unused'),root,undefined,{
    resourceOverrides:[speed,wrong],weekly:{
      patterns:()=>routes.map(urlPattern=>({urlPattern,requestStage:'Response'})),
      match:url=>routes.includes(url)?{kind:'archive',version:'fixture',resourceURL:url}:undefined,
      respond:(debug,pause,target)=>weekly.respond(debug,pause,target)
    }});
  const win=new BrowserWindow({show:false,width:1100,height:760,webPreferences:{sandbox:true,contextIsolation:true}});
  const pages=[];
  for(let i=0;i<4;i++){
    const view=new BrowserView({webPreferences:{partition:'page'+i,sandbox:true,contextIsolation:true,backgroundThrottling:false}});
    win.addBrowserView(view);view.setBounds({x:i?-10000:0,y:42,width:1100,height:690});
    const wc=view.webContents,debug=wc.debugger,send=debug.sendCommand.bind(debug);
    const stats={enabled:0,read:0,requests:0,finished:0,failed:0,responses:0,diagnostics:[]};
    const ids=new Set(),seen=new Set(),ended=new Set();
    debug.sendCommand=(method,...args)=>{
      if(method==='Network.enable'){
        stats.enabled++;
        assert.deepEqual(args,[budget]);
        if(!small)return send(method); // Baseline only. Pass production arguments through untouched otherwise.
      }
      if(method==='Fetch.getResponseBody')stats.read++;
      return send(method,...args);
    };
    debug.on('message',(_,method,p)=>{
      if(method==='Network.requestWillBeSent'&&p.type==='Fetch'){ids.add(p.requestId);stats.requests++;}
      if(!ids.has(p.requestId))return;
      if(method==='Network.responseReceived'){seen.add(p.requestId);stats.responses++;}
      if(method==='Network.loadingFinished'){ended.add(p.requestId);stats.finished++;}
      if(method==='Network.loadingFailed'){ended.add(p.requestId);stats.failed++;}
    });
    const tracked=i%2===0;
    await bridge.attach(wc,tracked?speed:undefined,{onEvent:e=>{if(e.kind==='result')stats.diagnostics.push([e.outcome,e.navigationGeneration]);}});
    await wc.loadURL(origin+'/');
    pages.push({wc,stats,tracked,ids,seen,ended});
  }
  win.setIgnoreMouseEvents(true);win.showInactive();
  await pause(6000);
  const start=performance.now();
  const sample=()=>{
    const roles=Object.fromEntries(app.getAppMetrics().map(({pid,type})=>[pid,pid===process.pid?'Host':
      pages.some(({wc})=>wc.getOSProcessId()===pid)?'Renderer':type]));
    const rows=usage(roles);
    return {ms:performance.now()-start,rows,groups:groups(rows),total:rows.reduce((n,p)=>n+p.footprintMiB,0)};
  };
  const baseline=sample(),samples=[baseline],timer=setInterval(()=>samples.push(sample()),100);
  const states=await Promise.all(pages.map(async({wc,stats,tracked,ids,seen,ended})=>{
    const result=await wc.executeJavaScript('('+stream.toString()+')()');
    assert.deepEqual(result,[hash('S'),hash(chunk),hash('L'),hash(rejected)]);
    const loadMs=performance.now()-start;
    await pause(100);
    assert.deepEqual(ids,ended);assert.equal(seen.size,36);assert.equal(ids.size,37);
    assert.equal(bridge.trackedOverrideStatus(wc),tracked?'verified':'pending');
    assert.deepEqual(stats,{enabled:1,read:4,requests:37,finished:36,failed:1,responses:36,diagnostics:[['applied',1],['original-mismatch',1]]});
    return {tracked,loadMs,...stats};
  }));
  clearInterval(timer);
  const elapsed=Math.max(...states.map(s=>s.loadMs));
  samples.push(sample());
  const peak=samples.reduce((a,b)=>a.total>b.total?a:b);
  await pause(5000);
  const after5=sample();
  await pause(25000);
  const resident=sample();
  assert.equal(new Set(pages.map(p=>p.wc.session)).size,4);
  const pagePids=pages.map(p=>p.wc.getOSProcessId());
  assert.equal(new Set(pagePids).size,4);
  assert(pagePids.every(pid=>[baseline,resident].every(point=>point.rows.some(p=>p.pid===pid))));
  fs.writeFileSync(path.join(root,'run.json'),JSON.stringify({small,budget:small?budget:null,electron:process.versions.electron,
    elapsed,states,baseline,peak,samples,after5,resident}));
  win.destroy();
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
