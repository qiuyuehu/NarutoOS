const {app,BrowserWindow,ipcMain}=require('electron');
const {BattleMemoryBridge}=require('../.test-artifacts/battle-memory-bridge-test/bridge.cjs');
const {createResourceDiagnostics}=require('../.test-artifacts/battle-memory-bridge-test/resource-diagnostics.cjs');
const {GameSessions}=require('../dist/main/game.battle-bridge-test.cjs');
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert').strict,zlib=require('zlib');
const {createHash}=require('crypto');
const {once}=require('events');
const root=path.resolve(__dirname,'..');
const out=fs.mkdtempSync(path.join(root,'.test-artifacts/battle-memory-bridge-check-'));
app.setPath('userData',path.join(out,'profile'));
app.commandLine.appendSwitch('ppapi-flash-path',path.join(root,'runtime/flash-34/PepperFlashPlayer.plugin'));
app.commandLine.appendSwitch('ppapi-flash-version','34.0.0.384');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn, description='PPAPI fixture') { for(let i=0;i<120;i++){try{const value=await fn();if(value)return value}catch{}await pause(100)}throw new Error(`${description} timeout`) }
const results=[];
const check=(name,value)=>{assert(value,name);results.push(name);console.log('PASS',name)};
let win,games,server,wc;
const requests=[],consoleMessages=[],requestCounts=new Map();
const diagnosticEvents=[];
const assistPath='/assets/ordinary-assist.swf';
const cfgxPath='/assets/assist.cfgx';
const swfType='application/x-shockwave-flash';
const originalAssist=fs.readFileSync(path.join(root,'tests/fixtures/native-core/quality.swf'));
const unreadableAssist=Buffer.from('5a575300ffffffff0000000000000000000000','hex');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const flashStatus=contents=>contents.executeJavaScript('document.getElementById("child").contentDocument.getElementById("probe").narutoExperimentStatus()');
const hostLog=path.join(out,'host','events.log');
const heldResponses=new Map();

async function testOrdinaryAssist(origin, fixture) {
 const entry=origin+'/diagnostics';
 const target=origin+assistPath;
 const source={moduleId:'fixture-assist',region:'br',build:'fixture-1'};
 const resource={url:target,bytes:fixture,contentType:swfType,baseSha256:hash(originalAssist),source};
 const receipts=path.join(out,'ordinary-receipts');
 const bridge=new BattleMemoryBridge(origin+'/assets/entry.swf',fixture,receipts,undefined,{
  resourceOverrides:[resource,{...resource,bytes:originalAssist,source:{...source,moduleId:'shadowed'}}],
  cfgxOverrides:[{url:origin+cfgxPath,bytes:Buffer.from('localized-config'),contentType:'application/octet-stream'}]
 });
 fs.mkdirSync(path.dirname(hostLog));
 const prepareGame=createResourceDiagnostics('fixture-host',{assists:true,localization:false,speed:false},{
  bridge:{attach:(contents,tracked,options)=>bridge.attach(contents,tracked,{...options,onEvent:event=>{
   diagnosticEvents.push(event);
   options.onEvent(event);
  }})},
  diagnosticTargets:bridge.diagnosticTargets(),
  localResources:[
   {...source,target,state:'accepted'},
   {moduleId:'fixture-missing',region:'br',state:'unavailable',reason:'ENOENT'}
  ],
  speedOverrides:new Map()
 },undefined,(kind,detail)=>fs.appendFileSync(hostLog,JSON.stringify({kind,...detail})+'\n'));
 let holdFulfillmentFor,releaseOldFulfillment,rejectFulfillmentFor;
 const makeGames=(withoutNetworkObservation=false)=>new GameSessions(win,()=>{},()=>{},entry,false,undefined,()=>{},(contents,tab)=>{
  const debug=contents.debugger;
  debug.prependListener('message',(_event,method,params)=>{
   if(method==='Fetch.requestPaused'&&params.request.url===target+'?case=missing-id')delete params.networkId;
  });
  const send=debug.sendCommand.bind(debug);
  debug.sendCommand=async(method,...args)=>{
   if(withoutNetworkObservation&&method==='Network.enable')throw new Error('Fixture unavailable observation');
   if(method==='Fetch.fulfillRequest'&&rejectFulfillmentFor===contents.id){
    rejectFulfillmentFor=undefined;
    throw new Error('Fixture replacement command failed');
   }
   if(method!=='Fetch.fulfillRequest'||holdFulfillmentFor!==contents.id)return send(method,...args);
   holdFulfillmentFor=undefined;
   const response=await send(method,...args);
   // Delay the bridge's acknowledgement of one actual CDP fulfillment past a reload.
   await new Promise(resolve=>{releaseOldFulfillment=resolve});
   return response;
  };
  return prepareGame(contents,tab);
 });
 const observed=makeGames();
 const degraded=makeGames(true);
 try {
  const open=async(sessions,id,page=entry)=>{
   const tab=sessions.create({id,name:'diagnostics',region:'br'},page);
   await until(()=>tab.view.webContents.getURL()===page,'ordinary fixture navigation');
   await sessions.waitForReady(tab.id,12000);
   return tab.view.webContents;
  };
  const first=await open(observed,'ordinary-first');
  const second=await open(observed,'ordinary-second');
  const matching=(id,kind)=>diagnosticEvents.filter(event=>event.webContentsId===id&&event.kind===kind);
  const generation=id=>matching(id,'navigation').slice(-1)[0]?.navigationGeneration;
  const originalGeneration=await until(()=>generation(first.id),'first ordinary page generation');
  const secondGeneration=await until(()=>generation(second.id),'second ordinary page generation');
  const hostEvents=()=>fs.readFileSync(hostLog,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const hostResults=(id,pageGeneration)=>hostEvents().filter(event=>event.kind==='resource-result'
   &&event.webContentsId===id&&event.navigationGeneration===pageGeneration);
  const readAssist=async(contents,name)=>{
   await contents.executeJavaScript(`
    window.fixtureDigest = '';
    void fetch(${JSON.stringify(assistPath+'?case='+name)}).then(async response=>
     [...new Uint8Array(await crypto.subtle.digest('SHA-256',await response.arrayBuffer()))]
      .map(byte=>byte.toString(16).padStart(2,'0')).join(''))
     .then(digest=>{window.fixtureDigest=digest},error=>{window.fixtureDigest=String(error)});
   `);
   return until(()=>contents.executeJavaScript('window.fixtureDigest'),name);
  };
  const readResponse=async(contents,name,headers={})=>{
   await contents.executeJavaScript(`window.fixtureResponse=null;void (async()=>{
    try{
     const response=await fetch(${JSON.stringify(assistPath+'?case='+name)},{headers:${JSON.stringify(headers)}});
     const bytes=new Uint8Array(await response.arrayBuffer());
     window.fixtureResponse={status:response.status,url:response.url,digest:[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
      .map(byte=>byte.toString(16).padStart(2,'0')).join(''),length:bytes.length};
    }catch(error){window.fixtureResponse={error:String(error)}}
   })()`);
   return until(()=>contents.executeJavaScript('window.fixtureResponse'),name);
  };
  const expectResult=async(contents,name,expectedBytes,outcome,pageGeneration,reason)=>{
   const resultIndex=matching(contents.id,'result').length;
   assert.equal(await readAssist(contents,name),hash(expectedBytes));
   const result=await until(()=>matching(contents.id,'result')[resultIndex],name);
   assert.deepEqual(
    [result.target,result.source,result.outcome,result.navigationGeneration,result.reason],
    [target,source,outcome,pageGeneration,reason]
   );
  };
  check('the Host log distinguishes a missing module and a page with no recorded response',
   hostEvents().some(event=>event.kind==='resource-local'&&event.moduleId==='fixture-missing'
    &&event.state==='unavailable'&&event.reason==='ENOENT')
   &&hostEvents().some(event=>event.kind==='resource-page'&&event.webContentsId===first.id
    &&event.navigationGeneration===originalGeneration&&event.defaultResult==='no-result')
   &&hostResults(first.id,originalGeneration).length===0);
  await expectResult(first,'normal',fixture,'applied',originalGeneration);
  check('ordinary SWF switches to the first matching patch and only reports its own tab',
   matching(first.id,'request').some(event=>event.target===target&&event.navigationGeneration===originalGeneration)
   &&matching(second.id,'result').length===0&&bridge.trackedOverrideStatus(first)==='pending');
  assert(hostResults(first.id,originalGeneration).some(event=>event.instance==='fixture-host'&&event.outcome==='applied'
   &&event.bridge==='assist'&&event.moduleId===source.moduleId&&event.build===source.build&&event.target===target));
  await expectResult(second,'second',fixture,'applied',secondGeneration);
  check('the same target in another tab receives its own result',matching(second.id,'result').length===1);

  const navigatedWithinPage=once(first,'did-navigate-in-page');
  await first.executeJavaScript('location.hash = "same-document"');
  await navigatedWithinPage;
  await expectResult(first,'mismatch',Buffer.from('unexpected-original'),'original-mismatch',originalGeneration);
  await expectResult(first,'unreadable',unreadableAssist,'original-unreadable',originalGeneration);
  await expectResult(first,'recovered',fixture,'applied',originalGeneration);
  await expectResult(first,'repeat',fixture,'applied',originalGeneration);
  check('anchor navigation preserves the generation and failed digest checks leave the original response',
   generation(first.id)===originalGeneration);
  assert.deepEqual(hostResults(first.id,originalGeneration).map(event=>event.outcome),
   ['waiting','applied','original-mismatch','original-unreadable','applied']);

  const beforeRange=requestCounts.get(assistPath)||0;
  const rangeResultIndex=matching(first.id,'result').length;
  const range=await readResponse(first,'range',{Range:'bytes=0-3'});
  assert.equal(range.status,206);
  assert.equal(range.digest,hash(originalAssist.subarray(0,4)));
  assert.equal(requestCounts.get(assistPath)-beforeRange,1);
  await until(()=>matching(first.id,'result').slice(rangeResultIndex).some(event=>event.outcome==='original-unreadable'),'partial response fallback');
  check('206 Range response is delivered unchanged without a second request',true);

  const beforeNotModified=requestCounts.get(assistPath)||0;
  const notModifiedIndex=matching(first.id,'result').length;
  const notModified=await readResponse(first,'not-modified');
  assert(notModified.error || notModified.status===304,JSON.stringify(notModified));
  await until(()=>matching(first.id,'result').slice(notModifiedIndex)
   .some(event=>event.outcome==='original-unreadable'||event.outcome==='network-error'),'304 fallback');
  assert.equal(requestCounts.get(assistPath)-beforeNotModified,1);
  check('304 response is never patched and does not trigger a second request',true);

  const beforeRedirect=requestCounts.get(assistPath)||0;
  const redirectResultIndex=matching(first.id,'result').length;
  const redirect=await readResponse(first,'redirect');
  assert.equal(redirect.status,200);
  assert.equal(redirect.url,origin+'/redirected-hud');
  assert.equal(redirect.digest,hash(Buffer.from('redirect-original')));
  assert.equal(requestCounts.get(assistPath)-beforeRedirect,1);
  await until(()=>matching(first.id,'result').slice(redirectResultIndex)
   .some(event=>event.outcome==='original-unreadable'||event.outcome==='network-error'),'redirect HUD fallback');
  check('redirect response follows its original destination without replacing the redirect body',true);

  const beforeCompressed=requestCounts.get(assistPath)||0;
  const compressedResultIndex=matching(first.id,'result').length;
  const compressed=await readResponse(first,'compressed');
  assert.equal(requestCounts.get(assistPath)-beforeCompressed,1);
  const compressedResult=await until(()=>matching(first.id,'result').slice(compressedResultIndex)
   .find(event=>event.outcome==='applied'||event.outcome==='original-mismatch'),'compressed response result');
  assert.equal(compressed.digest,hash(compressedResult.outcome==='applied'?fixture:originalAssist));
  check('HTTP-compressed response stays readable and any replacement uses a verified body',true);

  const beforeSlow=requestCounts.get(assistPath)||0;
  const slow=await readResponse(first,'slow');
  assert.equal(slow.digest,hash(fixture));
  assert.equal(requestCounts.get(assistPath)-beforeSlow,1);
  check('slow response body is read once before the verified replacement is fulfilled',true);

  const beforeTruncated=requestCounts.get(assistPath)||0;
  const truncatedResultIndex=matching(first.id,'result').length;
  const truncated=await readResponse(first,'truncated');
  assert(truncated.error || (truncated.digest && truncated.digest!==hash(fixture)),JSON.stringify(truncated));
  await until(()=>matching(first.id,'result').slice(truncatedResultIndex)
   .some(event=>event.outcome==='network-error'||event.outcome==='original-unreadable'),'truncated response failure');
  assert.equal(requestCounts.get(assistPath)-beforeTruncated,1);
  check('truncated HTTP body fails open as a network error without a replacement request',true);

  const missingId=await open(observed,'ordinary-without-network-id');
  const missingIdGeneration=await until(()=>generation(missingId.id),'page generation without Fetch network ID');
  let requestId,loadingFinished;
  missingId.debugger.on('message',(_event,method,params)=>{
   if(method==='Network.requestWillBeSent'&&params.request.url===target+'?case=missing-id')requestId=params.requestId;
   if(method==='Network.loadingFinished'&&requestId&&params.requestId===requestId)loadingFinished=true;
  });
  await expectResult(missingId,'missing-id',fixture,'applied',undefined,'missing-network-id');
  await until(()=>loadingFinished,'Network completion without Fetch network ID');
  assert.deepEqual(hostResults(missingId.id,missingIdGeneration).map(event=>event.outcome),['waiting','no-result']);
  check('first SWF without a Fetch network ID keeps its replacement unattributed and clears waiting on completion',
   hostEvents().some(event=>event.kind==='resource-unattributed'&&event.webContentsId===missingId.id
    &&event.reason==='missing-network-id'&&event.navigationGeneration===undefined));

  const oldResultCount=matching(first.id,'result').length;
  holdFulfillmentFor=first.id;
  const oldRead=readAssist(first,'before-refresh').catch(()=>undefined);
  await until(()=>releaseOldFulfillment,'old fulfillment paused');
  assert.equal(await oldRead,hash(fixture));
  const refreshed=once(first,'did-finish-load');
  observed.refresh('ordinary-first');
  const newGeneration=await until(()=>{
   const current=generation(first.id);
   return current!==originalGeneration&&current;
  },'refreshed ordinary page generation');
  await refreshed;
  const newRead=readAssist(first,'after-refresh');
  // Avoid an unhandled rejection if an assertion fails while the request is pending.
  void newRead.catch(()=>{});
  const releaseNewResponse=await until(()=>heldResponses.get('after-refresh'),'new generation original response paused');
  await until(()=>matching(first.id,'request').some(event=>event.navigationGeneration===newGeneration),
   'new generation request evidence');
  releaseOldFulfillment();
  const late=await until(()=>matching(first.id,'result')[oldResultCount],'old fulfillment result');
  check('a late old response leaves the refreshed page waiting for its own result',
   late.outcome==='applied'&&late.navigationGeneration===originalGeneration&&late.reason==='late-response'
   &&!matching(first.id,'result').some(event=>event.navigationGeneration===newGeneration));
  assert.deepEqual(hostResults(first.id,newGeneration).map(event=>event.outcome),['waiting']);
  releaseNewResponse();
  assert.equal(await newRead,hash(fixture));
  const current=await until(()=>matching(first.id,'result').find(event=>event.navigationGeneration===newGeneration),
   'refreshed ordinary page result');
  check('the refreshed ordinary page receives its own applied result',current.outcome==='applied');
  assert.deepEqual(hostResults(first.id,newGeneration).map(event=>event.outcome),['waiting','applied']);

  assert.match(await readAssist(first,'network-failure'),/^TypeError: Failed to fetch$/);
  await until(()=>hostResults(first.id,newGeneration).some(event=>event.outcome==='network-error'),
   'Host network failure result');
  check('a connection closed before the SWF response reports a page network failure',
   matching(first.id,'result').some(event=>event.navigationGeneration===newGeneration&&event.outcome==='network-error'));
  rejectFulfillmentFor=first.id;
  await expectResult(first,'replacement-failure',originalAssist,'replacement-failed',newGeneration);
  check('a failed replacement command releases the unchanged original SWF',
   hostResults(first.id,newGeneration).some(event=>event.outcome==='replacement-failed'));

  const plugin=await open(observed,'ordinary-flash',origin+'/diagnostics-flash');
  const pluginResult=await until(()=>matching(plugin.id,'result')[0],'ordinary PPAPI replacement result');
  const pluginStatus=await until(()=>flashStatus(plugin),'ordinary PPAPI callback');
  check('ordinary SWF is replaced in a nested PPAPI frame and reports its page evidence',
   pluginStatus.loaderURL===target+'?case=plugin'&&pluginResult.outcome==='applied'
   &&pluginResult.navigationGeneration===generation(plugin.id));
  assert.deepEqual(hostResults(plugin.id,generation(plugin.id)).map(event=>event.outcome),['waiting','applied']);

  const observedResultCount=matching(first.id,'result').length;
  const hostResultCount=hostEvents().filter(event=>event.kind==='resource-result').length;
  await first.executeJavaScript('console.log("[ASSIST-TRACE] fixture.step")');
  const trace=path.join(app.getPath('userData'),'assist-trace.log');
  await until(()=>fs.readFileSync(trace,'utf8').includes('fixture.step'),'Flash trace record');
  check('CFGX prefetch and assist trace stay outside SWF diagnostics',
   fs.readdirSync(receipts).some(file=>file.endsWith('-cfgx-prefetch-response.json'))
   &&!diagnosticEvents.some(event=>event.target===origin+cfgxPath)
   &&matching(first.id,'result').length===observedResultCount
   &&hostEvents().filter(event=>event.kind==='resource-result').length===hostResultCount
   &&!hostEvents().some(event=>event.target===origin+cfgxPath));

  const closingId=second.id;
  await second.executeJavaScript(`void fetch("${assistPath}?case=destroyed").catch(()=>{})`);
  const releaseDestroyed=await until(()=>heldResponses.get('destroyed'),'closing tab original response paused');
  await until(()=>matching(closingId,'request').length===2,'closing tab request evidence');
  const destroyed=once(second,'destroyed');
  observed.close('ordinary-second');
  await destroyed;
  releaseDestroyed();
  check('destroying a tab with an in-flight request closes its Host diagnostics',
   hostEvents().some(event=>event.kind==='resource-page'&&event.webContentsId===closingId
    &&event.attachment==='closed'&&event.defaultResult==='no-page-evidence')
   &&matching(closingId,'result').length===1);

  const gap=await open(degraded,'ordinary-without-network');
  await expectResult(gap,'network-not-observed',fixture,'applied',undefined,'observation-unavailable');
  check('unavailable Network observation keeps genuine replacement and reports the observation gap',
   matching(gap.id,'observation').some(event=>event.outcome==='unavailable'&&event.reason==='network-enable-failed'));
  first.debugger.detach();
  await until(()=>matching(first.id,'observation').some(event=>event.outcome==='detached'),'ordinary debugger detach');
  check('after detach the ordinary SWF follows the original network path',
   await readAssist(first,'detached')===hash(originalAssist)&&matching(first.id,'result').length===observedResultCount);
 } finally {
  releaseOldFulfillment?.();
  for (const release of heldResponses.values()) release();
  observed.destroy();
  degraded.destroy();
 }
}

app.whenReady().then(async()=>{
 const watchdog=setTimeout(()=>{console.error('bridge test watchdog');app.exit(1)},45000);
 try{
  ipcMain.handle('game:form-state',()=>({ok:true,value:null}));
  ipcMain.handle('game:language',()=> 'zh-CN');
  ipcMain.handle('game:quality',()=>({ok:true,value:null}));
  const fixture=fs.readFileSync(path.join(root,'.test-artifacts/battle-memory-experiment-2026-11-03/patched/bridge-fixture.swf'));
  let holdChildResource=false,heldChildResource,mismatchChildResource=false;
  server=http.createServer((req,res)=>{
   const url=new URL(req.url,'http://127.0.0.1');
   const pathname=url.pathname;requests.push(pathname);
   requestCounts.set(pathname,(requestCounts.get(pathname)||0)+1);
   if(pathname.endsWith('/relative.txt')){
    const reply=()=>res.end(mismatchChildResource?'unexpected-original':'relative-ok');
    if(holdChildResource)heldChildResource=reply;
    else reply();
    return;
   }
   if(pathname==='/assets/entry.swf'){res.setHeader('content-type','application/x-shockwave-flash');res.end(fixture);return}
   if(pathname==='/unrelated'){res.end('normal-network');return}
   if(pathname===assistPath){
    const name=url.searchParams.get('case');
    if(name==='network-failure'){req.socket.destroy();return}
    if(name==='range'){
     const bytes=originalAssist.subarray(0,4);
     res.writeHead(206,{'content-type':swfType,'content-range':`bytes 0-3/${originalAssist.length}`,'content-length':bytes.length,'cache-control':'no-store'});
     res.end(bytes);return;
    }
    if(name==='redirect'){res.writeHead(302,{location:'/redirected-hud','cache-control':'no-store'});res.end();return}
    if(name==='compressed'){
     const bytes=zlib.gzipSync(originalAssist);
     res.writeHead(200,{'content-type':swfType,'content-encoding':'gzip','content-length':bytes.length,'cache-control':'no-store'});
     res.end(bytes);return;
    }
    if(name==='slow'){
     res.writeHead(200,{'content-type':swfType,'content-length':originalAssist.length,'cache-control':'no-store'});
     res.flushHeaders();setTimeout(()=>res.end(originalAssist),250);return;
    }
    if(name==='truncated'){
     res.writeHead(200,{'content-type':swfType,'content-length':originalAssist.length+32,'cache-control':'no-store'});
     res.flushHeaders();res.write(originalAssist);setImmediate(()=>res.socket.destroy());return;
    }
    if(name==='not-modified'){res.writeHead(304,{'etag':'"fixture"','cache-control':'no-store'});res.end();return}
    const bytes=name==='mismatch'?Buffer.from('unexpected-original'):name==='unreadable'?unreadableAssist:originalAssist;
    res.setHeader('content-type',swfType);
    res.setHeader('cache-control','no-store');
    if(name==='after-refresh'||name==='destroyed')heldResponses.set(name,()=>{
     heldResponses.delete(name);
     res.end(bytes);
    });
    else res.end(bytes);
    return;
   }
   if(pathname==='/redirected-hud'){res.setHeader('content-type',swfType);res.end('redirect-original');return}
   if(pathname===cfgxPath){res.end('original-config');return}
   res.setHeader('content-type','text/html');
   if(pathname==='/diagnostics'){res.end('<!doctype html><title>Resource diagnostics fixture</title>');return}
   if(pathname==='/diagnostics-flash'){
    res.end('<iframe id="child" src="/diagnostics-flash-frame" width="600" height="400"></iframe>');
    return;
   }
   if(pathname==='/diagnostics-flash-frame'){
    res.end(`<object id="probe" type="${swfType}" data="${assistPath}?case=plugin" width="400" height="200"><param name="allowScriptAccess" value="always"></object>`);
    return;
   }
   res.end(pathname==='/frame'
    ? '<object id="probe" type="application/x-shockwave-flash" data="/assets/entry.swf" width="400" height="200"><param name="allowScriptAccess" value="always"></object>'
    : '<iframe id="child" src="/frame" width="600" height="400"></iframe>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const childBytes=Buffer.from('relative-ok');
  const tracked={url:origin+'/relative.txt',bytes:childBytes,contentType:'text/plain',
   baseSha256:createHash('sha256').update(childBytes).digest('hex')};
  const bridge=new BattleMemoryBridge(origin+'/assets/entry.swf',fixture,path.join(out,'receipts'),
   undefined,{resourceOverrides:[tracked]});
  win=new BrowserWindow({show:false,width:800,height:600,webPreferences:{contextIsolation:true,sandbox:true}});
  const control=new GameSessions(win,()=>{},()=>{},origin);
  const controlTab=control.create({id:'bridge-control',name:'fixture'});control.select(controlTab.id);
  const controlStatus=await until(async()=>{const value=await flashStatus(controlTab.view.webContents);return value.childText==='relative-ok'&&value});
  const relativePath=requests.find(p=>p.endsWith('/relative.txt'));
  const originalLoads=requests.filter(p=>p==='/assets/entry.swf').length;
  check('unmodified PPAPI control loads and resolves a relative resource',originalLoads===1&&!!relativePath);
  control.destroy();
  games=new GameSessions(win,()=>{},()=>{},origin,false,undefined,()=>{},wc=>bridge.attach(wc,tracked));
  const tab=games.create({id:'bridge-test',name:'fixture'});games.select(tab.id);
  wc=tab.view.webContents;
  wc.on('console-message',(_event,_level,message)=>consoleMessages.push(message));
  const raw=()=>flashStatus(wc);
  const status=await until(async()=>{const value=await raw();return value.childText==='relative-ok'&&value});
  check('response-stage replacement of a Flash URLLoader request verifies this page',bridge.trackedOverrideStatus(wc)==='verified');
  check('actual PPAPI entry retains original loaderInfo.url',status.loaderURL===controlStatus.loaderURL&&status.loaderURL===origin+'/assets/entry.swf');
  check('relative resource resolves identically to unmodified control',requests.filter(p=>p===relativePath).length===2);
  check('matching SWF bypasses original server response',requests.filter(p=>p==='/assets/entry.swf').length===originalLoads);
  check('no automatic cleanup on load or inspect',status.calls===0&&(await bridge.inspect(wc)).ready&&(await raw()).calls===0);
  check('single explicit call reaches nested-frame ExternalInterface', (await bridge.inspect(wc,true)).called&&(await raw()).calls===1);
  const unrelated=await wc.debugger.sendCommand('Runtime.evaluate',{expression:'fetch("/unrelated").then(r=>r.text())',awaitPromise:true,returnByValue:true});
  check('unrelated requests use original Chromium network',unrelated.result.value==='normal-network');
  holdChildResource=true;
  const sameRegion=games.create({id:'bridge-same-region',name:'fixture',region:tab.region});
  await until(()=>heldChildResource);
  check('same-region tab waits for its own replacement',bridge.trackedOverrideStatus(wc)==='verified'
   &&bridge.trackedOverrideStatus(sameRegion.view.webContents)==='pending');
  holdChildResource=false;heldChildResource();heldChildResource=undefined;
  await until(()=>bridge.trackedOverrideStatus(sameRegion.view.webContents)==='verified');
  games.close(sameRegion.id);
  holdChildResource=true;
  wc.reload();
  await until(()=>heldChildResource);
  check('reload invalidates the old replacement while its response is pending',bridge.trackedOverrideStatus(wc)==='pending');
  holdChildResource=false;heldChildResource();heldChildResource=undefined;
  await until(async()=>{const value=await raw();return value.childText==='relative-ok'&&value.calls===0});
  check('reload verifies its own replacement',bridge.trackedOverrideStatus(wc)==='verified'
   &&bridge.available(wc)&&requests.filter(p=>p==='/assets/entry.swf').length===originalLoads);
  mismatchChildResource=true;
  wc.reload();
  await until(()=>bridge.trackedOverrideStatus(wc)==='mismatch');
  check('base mismatch invalidates current-page verification',bridge.trackedOverrideStatus(wc)==='mismatch');
  wc.debugger.detach();
  check('debugger detach disables experimental controls',!bridge.available(wc)&&bridge.trackedOverrideStatus(wc)==='pending');
  await assert.rejects(()=>bridge.inspect(wc,true));
  games.destroy();
  mismatchChildResource=false;
  await testOrdinaryAssist(origin,fixture);
  win.destroy();
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({ok:true,results,requests,diagnosticEvents},null,2));
  await new Promise(resolve=>server.close(resolve));clearTimeout(watchdog);app.quit();
 }catch(error){
  const diagnostic=wc&&!wc.isDestroyed()?await wc.executeJavaScript('({url:location.href,html:document.body.innerHTML,child:document.getElementById("child")?.contentDocument?.body?.innerHTML,callback:typeof document.getElementById("child")?.contentDocument?.getElementById("probe")?.narutoExperimentStatus})').catch(()=>null):null;
  console.error(error);console.log(JSON.stringify({requests,consoleMessages,diagnostic,diagnosticEvents}));
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({ok:false,results,error:String(error),requests,consoleMessages,diagnostic,diagnosticEvents},null,2));if(games)games.destroy();if(win&&!win.isDestroyed())win.destroy();if(server)server.close();app.exit(1)
 }
});
