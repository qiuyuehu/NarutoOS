const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto'),os=require('node:os'),{spawnSync}=require('node:child_process'),{buildSync}=require('esbuild');
const root=path.resolve(__dirname,'..');
fs.mkdirSync(path.join(root,'.test-artifacts'),{recursive:true});
const work=fs.mkdtempSync(path.join(root,'.test-artifacts/hud-patch-distribution-'));
const output=path.join(work,'bundle.cjs');
buildSync({entryPoints:[path.join(root,'src/main/hud-patch-catalog.ts'),path.join(root,'src/main/hud-patch-distribution.ts')],
  outdir:work,bundle:true,platform:'node',format:'cjs',target:'node12',external:['electron']});
const {verifyHudPatchCatalog}=require(path.join(work,'hud-patch-catalog.js'));
const {HudPatchDistribution,HUD_PATCH_RELEASE_BASE}=require(path.join(work,'hud-patch-distribution.js'));
const bridgeBundle=path.join(work,'bridge.cjs');
buildSync({entryPoints:[path.join(root,'src/main/battle-memory-experiment.ts')],outfile:bridgeBundle,
  bundle:true,platform:'node',format:'cjs',target:'node12',external:['electron']});
const {BattleMemoryBridge}=require(bridgeBundle),{EventEmitter}=require('node:events');
const keys=crypto.generateKeyPairSync('ed25519');
const publicKey=keys.publicKey.export({type:'spki',format:'pem'}).toString();
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const swf=Buffer.from('FWS\x0a\0\0\0test-hud');
const baseTarget={region:'cn',build:'NarutoBeta11.18Build302',url:'https://res.huoying.qq.com/NarutoBeta11.18Build302/flash/hud/HudPlugin.swf',
  baseSha256:'a'.repeat(64),patchFile:'HudPlugin.cn.swf',patchSha256:digest(swf),patchBytes:swf.length};
const signed=(sequence,targets=[baseTarget])=>{
  const payload=Buffer.from(JSON.stringify({schema:1,sequence,targets}));
  return {payload,signature:crypto.sign(null,payload,keys.privateKey).toString('base64')+'\n'};
};
test.after(()=>fs.rmSync(work,{recursive:true,force:true}));

test('signed HUD catalogs verify their exact bytes and target policy',()=>{
  const release=signed(3);const catalog=verifyHudPatchCatalog(release.payload,release.signature,publicKey);
  assert.equal(catalog.sequence,3);assert.equal(catalog.targets[0].url,baseTarget.url);
  assert.throws(()=>verifyHudPatchCatalog(Buffer.concat([release.payload,Buffer.from(' ')]),release.signature,publicKey),/catalog-signature-invalid/);
  assert.throws(()=>verifyHudPatchCatalog(release.payload,release.signature,publicKey,4),/catalog-schema-invalid/);
  const invalid=signed(4,[{...baseTarget,url:'https://example.com/NarutoBeta11.18Build302/flash/hud/HudPlugin.swf'}]);
  assert.throws(()=>verifyHudPatchCatalog(invalid.payload,invalid.signature,publicKey),/catalog-schema-invalid/);
  const duplicate=signed(4,[baseTarget,{...baseTarget}]);
  assert.throws(()=>verifyHudPatchCatalog(duplicate.payload,duplicate.signature,publicKey),/catalog-duplicate-target/);
});

test('distribution installs verified patches atomically and rejects catalog rollback',async()=>{
  const release=signed(3);const files=new Map([
    [`${HUD_PATCH_RELEASE_BASE}/catalog.json`,release.payload],
    [`${HUD_PATCH_RELEASE_BASE}/catalog.sig`,Buffer.from(release.signature)],
    [`${HUD_PATCH_RELEASE_BASE}/${baseTarget.patchFile}`,swf]
  ]);
  const downloader=async url=>{
    const value=files.get(url);
    if(!value) throw new Error('fixture-missing');
    return Buffer.from(value);
  };
  const cache=path.join(work,'cache');
  const distribution=new HudPatchDistribution(cache,publicKey,downloader);
  await distribution.refresh();
  const [resource]=distribution.loadCached();
  assert.equal(resource.url,baseTarget.url);assert.deepEqual(resource.bytes,swf);assert.equal(resource.baseSha256,baseTarget.baseSha256);
  assert.equal(distribution.resolve(baseTarget.url)?.bytes.equals(swf),true);
  assert.equal(distribution.resolve(baseTarget.url+'?cache=1'),undefined);
  fs.writeFileSync(path.join(cache,`${baseTarget.patchSha256}.swf`),Buffer.from('corrupt'));
  assert.equal(distribution.loadCached().length,0);
  await distribution.refresh();
  assert.equal(distribution.loadCached().length,1);
  fs.unlinkSync(path.join(cache,'sequence'));
  const afterInterruptedCommit=new HudPatchDistribution(cache,publicKey,downloader);
  assert.equal(afterInterruptedCommit.loadCached().length,1);
  const old=signed(2);files.set(`${HUD_PATCH_RELEASE_BASE}/catalog.json`,old.payload);files.set(`${HUD_PATCH_RELEASE_BASE}/catalog.sig`,Buffer.from(old.signature));
  await assert.rejects(()=>afterInterruptedCommit.refresh(),/catalog-schema-invalid/);
  const sameSequence=signed(3,[{...baseTarget,baseSha256:'b'.repeat(64)}]);
  files.set(`${HUD_PATCH_RELEASE_BASE}/catalog.json`,sameSequence.payload);files.set(`${HUD_PATCH_RELEASE_BASE}/catalog.sig`,Buffer.from(sameSequence.signature));
  await assert.rejects(()=>afterInterruptedCommit.refresh(),/catalog-sequence-reused/);
});

test('release producer signs the registered CN and BR HUD patches without touching the source pack',()=>{
  const keyDir=fs.mkdtempSync(path.join(os.tmpdir(),'naruto-hud-test-key-'));
  const keyFile=path.join(keyDir,'private.pem');
  const outputDir=path.join(work,'release');
  try {
    fs.writeFileSync(keyFile,keys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    const result=spawnSync(process.execPath,[path.join(root,'scripts/prepare-hud-patch-release.mjs'),
      '--sequence','1','--key',keyFile,'--out',outputDir],{cwd:root,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr||result.stdout);
    const payload=fs.readFileSync(path.join(outputDir,'catalog.json'));
    const signature=fs.readFileSync(path.join(outputDir,'catalog.sig'));
    const catalog=verifyHudPatchCatalog(payload,signature,publicKey);
    assert.equal(catalog.targets.length,4);
    for(const target of catalog.targets){
      const bytes=fs.readFileSync(path.join(outputDir,target.patchFile));
      assert.equal(bytes.length,target.patchBytes);assert.equal(digest(bytes),target.patchSha256);
    }
  } finally { fs.rmSync(keyDir,{recursive:true,force:true}); }
});

test('live signed target resolves through the pre-registered HUD response pattern',async()=>{
  const commands=[];const debug=new EventEmitter();
  debug.attach=()=>{};
  debug.sendCommand=async(command,params={})=>{
    commands.push({command,params});
    if(command==='Fetch.getResponseBody') return {body:Buffer.from('original-hud').toString('base64'),base64Encoded:true};
    return {};
  };
  class Contents extends EventEmitter {
    constructor(){super();this.id=9001;this.debugger=debug;}
    getURL(){return 'https://game.example/'}
  }
  const original=Buffer.from('original-hud'),patch=Buffer.from('patched-hud');
  const url=baseTarget.url;
  const events=[];
  const bridge=new BattleMemoryBridge('https://game.example/entry.swf',Buffer.from('entry'),path.join(work,'bridge-receipts'),()=>{},
    {resourceOverrides:[{url:'https://res.huoying.qq.com/NarutoBeta11.17Build302/flash/other/static.swf',bytes:patch,
      contentType:'application/x-shockwave-flash',source:{moduleId:'static-test',region:'cn'}}],
      hudOverride:value=>value===url?{url,bytes:patch,contentType:'application/x-shockwave-flash',baseSha256:digest(original),
        source:{moduleId:'hud-daily-wanted',region:'cn',build:baseTarget.build}}:undefined});
  const contents=new Contents();await bridge.attach(contents,undefined,{onEvent:event=>events.push(event),getNavigationGeneration:()=>1});
  const patterns=commands.find(item=>item.command==='Fetch.enable').params.patterns;
  assert(patterns.some(item=>item.urlPattern==='https://res.huoying.qq.com/NarutoBeta*/flash/hud/HudPlugin.swf*'));
  contents.emit('did-start-navigation',{},'https://game.example/',false,true);
  debug.emit('message',{},'Network.requestWillBeSent',{requestId:'document',frameId:'main',loaderId:'loader',type:'Document',
    request:{url:'https://game.example/',method:'GET'}});
  debug.emit('message',{},'Page.frameNavigated',{frame:{id:'main',loaderId:'loader',url:'https://game.example/'}});
  debug.emit('message',{},'Network.requestWillBeSent',{requestId:'hud-network',frameId:'main',loaderId:'loader',type:'Script',
    request:{url,method:'GET'}});
  const request=(requestId,requestURL,options={})=>debug.emit('message',{},'Fetch.requestPaused',{requestId,
    request:{url:requestURL,method:'GET',headers:{}},networkId:options.networkId,responseStatusCode:options.status??200,
    responseHeaders:[{name:'Content-Length',value:String(original.length)},{name:'Content-Encoding',value:'gzip'},
      {name:'ETag',value:'stale'},{name:'Access-Control-Allow-Origin',value:'https://game.example'},{name:'Vary',value:'Origin'}]});
  request('signed-target',url,{networkId:'hud-network'});
  await testPoll(()=>commands.some(item=>item.command==='Fetch.fulfillRequest'&&item.params.requestId==='signed-target'));
  const fulfilled=commands.find(item=>item.command==='Fetch.fulfillRequest'&&item.params.requestId==='signed-target');
  assert.deepEqual(Buffer.from(fulfilled.params.body,'base64'),patch);
  assert(fulfilled.params.responseHeaders.some(header=>header.name==='Access-Control-Allow-Origin'));
  assert(fulfilled.params.responseHeaders.some(header=>header.name==='Vary'));
  assert(!fulfilled.params.responseHeaders.some(header=>['Content-Encoding','ETag'].includes(header.name)));
  assert(events.some(event=>event.kind==='request'&&event.source.moduleId==='hud-daily-wanted'&&event.source.build===baseTarget.build),JSON.stringify(events));
  assert(events.some(event=>event.kind==='result'&&event.outcome==='applied'&&event.source.moduleId==='hud-daily-wanted'),JSON.stringify(events));
  request('query-target',url+'?cache=1');
  await testPoll(()=>commands.some(item=>item.command==='Fetch.continueRequest'&&item.params.requestId==='query-target'));
  const writeFileSync=fs.writeFileSync;
  fs.writeFileSync=()=>{throw new Error('disk full')};
  try {
    request('receipt-failure',url,{status:304});
    await testPoll(()=>commands.some(item=>item.command==='Fetch.continueRequest'&&item.params.requestId==='receipt-failure'));
  } finally { fs.writeFileSync=writeFileSync; }
});

function testPoll(predicate){
  return new Promise((resolve,reject)=>{
    const started=Date.now();
    const poll=()=>predicate()?resolve():Date.now()-started>3000?reject(new Error('bridge request timeout')):setTimeout(poll,10);
    poll();
  });
}
