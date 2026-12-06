// Contract tests for the bundled assist manifest: unknown builds, broken patches,
// conflicting targets and credential URLs must be rejected before any game session
// sees them. Runtime Flash behaviour is verified separately on a real session.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {buildSync}=require('esbuild');
const root=path.resolve(__dirname,'..'),work=path.join(root,'.test-artifacts/assist-pack-tests');
fs.rmSync(work,{recursive:true,force:true});fs.mkdirSync(work,{recursive:true});
const bundle=path.join(work,'pack.cjs');
buildSync({entryPoints:[path.join(root,'src/main/assist-pack.ts')],outfile:bundle,bundle:true,platform:'node',format:'cjs',target:'node12'});
const {readAssistPack}=require(bundle);
const swf=Buffer.concat([Buffer.from('FWS'),Buffer.from([10,0,0,0]),Buffer.alloc(64,1)]);
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function pack(modules,extra={}){
  const dir=fs.mkdtempSync(path.join(work,'pack-'));
  for(const file of new Set(modules.flatMap(item=>item.targets.map(target=>target.file)))){
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
    fs.writeFileSync(path.join(dir,file),swf);
  }
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({id:'naruto-assists-v1',version:1,modules,...extra}));
  return dir;
}
const target=(overrides={})=>({region:'cn',build:'NarutoBeta6.38Build302',
  url:'https://res.huoying.qq.com/NarutoBeta6.38Build302/flash/huntLife/HuntLifePlugin.swf',
  file:'huntlife/HuntLifePlugin.batch-assist.swf',sha256:digest(swf),baseSha256:digest(swf),
  contentType:'application/x-shockwave-flash',...overrides});
const assistModule=(targets)=>({id:'huntlife-batch',nameKey:'ui.assist_chakra_batch',targets});

test('valid pack loads the registered target',()=>{
  const result=readAssistPack(pack([assistModule([target()])]));
  assert.equal(result.rejected.length,0);
  assert.equal(result.modules.length,1);
  assert.equal(result.modules[0].targets[0].identity,'https://res.huoying.qq.com/NarutoBeta6.38Build302/flash/huntLife/HuntLifePlugin.swf');
});

test('wrong patch digest is rejected instead of loading unknown bytes',()=>{
  const result=readAssistPack(pack([assistModule([target({sha256:digest(Buffer.from('other'))})])]));
  assert.equal(result.modules.length,0);
  assert.match(result.rejected[0].reason,/摘要不匹配/);
});

test('credential-bearing URL is rejected',()=>{
  const result=readAssistPack(pack([assistModule([target({url:'https://user:pass@res.huoying.qq.com/a.swf'})])]));
  assert.equal(result.modules.length,0);
  assert.match(result.rejected[0].reason,/URL/);
});

test('path traversal is rejected',()=>{
  const result=readAssistPack(pack([assistModule([target({file:'../escape.swf'})])]));
  assert.equal(result.modules.length,0);
  assert.match(result.rejected[0].reason,/越界/);
});

test('non-SWF payload is rejected',()=>{
  const dir=fs.mkdtempSync(path.join(work,'pack-'));
  const html=Buffer.from('<html></html>');
  fs.mkdirSync(path.join(dir,'huntlife'),{recursive:true});
  fs.writeFileSync(path.join(dir,'huntlife/HuntLifePlugin.batch-assist.swf'),html);
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({id:'naruto-assists-v1',version:1,modules:[assistModule([target({sha256:digest(html)})])]}));
  const result=readAssistPack(dir);
  assert.equal(result.modules.length,0);
  assert.match(result.rejected[0].reason,/SWF/);
});

test('two modules claiming the same resource are both rejected, independent of order',()=>{
  const a=assistModule([target()]),b={id:'second',nameKey:'ui.assist_scripts',targets:[target()]};
  const independent={id:'independent',nameKey:'ui.assist_scripts',
    targets:[target({url:'https://example.com/independent.swf'})]};
  for(const modules of [[a,b,independent],[independent,b,a]]){
    const result=readAssistPack(pack(modules));
    assert.deepEqual(result.modules.map(item=>item.id),['independent']);
    assert.deepEqual(result.rejected.map(item=>item.moduleId).sort(),[a.id,b.id]);
    for(const item of result.rejected){
      assert.ok(item.reason.includes(target().url));
      assert.ok(item.reason.includes(a.id));
      assert.ok(item.reason.includes(b.id));
    }
  }
});

test('a broken module does not block a healthy one that declares the same resource',()=>{
  const broken=assistModule([target(),target({url:'https://res.huoying.qq.com/other.swf',file:'other.swf',sha256:digest(Buffer.from('wrong'))})]);
  const healthy={id:'healthy',nameKey:'ui.assist_scripts',targets:[target()]};
  const result=readAssistPack(pack([broken,healthy]));
  assert.equal(result.modules.length,1,'the healthy module must still load');
  assert.equal(result.modules[0].id,'healthy');
  assert.equal(result.rejected.length,1);
  assert.equal(result.rejected[0].moduleId,'huntlife-batch');
});

test('unknown manifest version is rejected as a whole',()=>{
  const dir=pack([assistModule([target()])]);
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({id:'naruto-assists-v1',version:2,modules:[]}));
  assert.throws(()=>readAssistPack(dir),/版本不匹配/);
});

test('shipped pack matches its manifest',()=>{
  const result=readAssistPack(path.join(root,'assets/assists'));
  assert.equal(result.rejected.length,0);
  assert.ok(result.modules.length>=1);
});

test('Damo targets the weekend plugin in CN and the New Year plugin in BR', () => {
  const pack = readAssistPack(path.join(root, 'assets', 'assists'));
  const targets = id => pack.modules.find(module => module.id === id)?.targets.map(target => [target.region, target.url]);
  assert.deepEqual(targets('damo-round-cn'), [['cn',
    'https://res.huoying.qq.com/NarutoBeta11.40Build301/flash/operatingActivity/OperatingActivityPlugin.swf']]);
  const br = pack.modules.find(module => module.id === 'damo-round-br').targets;
  for (const build of ['PT_NarutoAlpha9.41Build300', 'PT_NarutoAlpha9.43Build300']) {
    assert.ok(br.some(target => target.build === build), `missing ${build}`);
  }
  for (const target of br) {
    assert.equal(target.region, 'br');
    assert.equal(target.url, `https://cdnnaruto-pt.oasgames.com/${target.build}/flash/operatingActivity/OperatingActivityPlugin.swf`);
  }
  assert.equal(new Set(br.map(target => target.url)).size, br.length);
  assert.equal(new Set(br.map(target => target.file)).size, br.length);
});

test('daily wanted registers separate CN and BR HUD targets only with assists enabled', () => {
  const output = path.join(work, 'manager.cjs');
  buildSync({entryPoints: [path.join(root, 'src/main/assist-manager.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'cjs', external: ['electron']});
  const {createAssistManager} = require(output);
  const checkout = fs.mkdtempSync(path.join(work, 'checkout-'));
  fs.symlinkSync(path.join(root, 'assets'), path.join(checkout, 'assets'));
  for (const packaged of [false, true]) {
    assert.equal(createAssistManager(checkout, packaged, false, work, () => {}), undefined);
    const manager = createAssistManager(checkout, packaged, true, work, () => {});
    const module = manager.status().modules.find(item => item.id === 'cn-daily-wanted');
    assert.equal(module.state, 'ready');
    assert.deepEqual(module.regions, ['cn']);
    const hud = manager.resources.find(resource => resource.url ===
      'https://res.huoying.qq.com/NarutoBeta11.17Build302/flash/hud/HudPlugin.swf');
    // Verified against the complete CN response body and its cache record's size and CRC.
    assert.equal(hud?.baseSha256, '104b64041595404be4b6537023c97938deb9dd87d184db668633b3af6b0031bc');
    const brModule = manager.status().modules.find(item => item.id === 'br-daily-wanted');
    assert.equal(brModule.state, 'ready');
    assert.equal(brModule.nameKey, 'ui.assist_daily_wanted_br');
    assert.deepEqual(brModule.regions, ['br']);
    const brHud = manager.resources.find(resource => resource.url ===
      'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.39Build301/flash/hud/HudPlugin.swf');
    assert.equal(brHud?.baseSha256, '7b35a42bfde4a9323752afda7890ac425b11dc2eaf09732354f3abeeb0e112af');
    assert.notEqual(hud?.url, brHud?.url, 'each region keeps its own HUD resource target');
    assert.deepEqual(manager.localResources.filter(item => item.moduleId === 'br-daily-wanted').map(item =>
      [item.region, item.build, item.state]), [
      ['br', 'PT_NarutoAlpha9.39Build301', 'accepted'], ['br', 'PT_NarutoAlpha9.41Build300', 'accepted'],
      ['br', 'PT_NarutoAlpha9.43Build300', 'accepted'],
    ]);
    const hud943 = manager.resources.find(resource => resource.url ===
      'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.43Build300/flash/hud/HudPlugin.swf');
    assert.equal(hud943?.baseSha256, '080ee1f6abe81698d10a52bf47d59c40f2231a1650e871a71b8e848af04296f0');
    assert.equal(crypto.createHash('sha256').update(hud943?.bytes ?? Buffer.alloc(0)).digest('hex'),
      'a1c41eb178b3211df62e9a2d9ac48b387c045ba2c125c9697bf8641ddc4ecd28');
  }
});

test('daily HUD target gates accept both official hosts and reject mismatched paths', () => {
  const {spawnSync} = require('node:child_process');
  const scripts = path.join(root, 'scripts');
  const script = `import importlib.util,sys\nfrom pathlib import Path\nsys.path.insert(0, ${JSON.stringify(scripts)})\ns=importlib.util.spec_from_file_location('daily', Path(${JSON.stringify(path.join(root, 'scripts/prepare-daily-wanted.py'))}))\nm=importlib.util.module_from_spec(s); s.loader.exec_module(m)\nm.validate_br_hud_target('PT_NarutoAlpha9.45Build300', 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.45Build300/flash/hud/HudPlugin.swf')\nm.validate_injection_method('updateIcons', bytes.fromhex('62 0a 62 0b 47'), 12, 0)\nfor args in [('PT_NarutoAlpha9.45Build300', 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.44Build300/flash/hud/HudPlugin.swf'), ('PT_NarutoAlpha9.45Build300', 'https://example.com/PT_NarutoAlpha9.45Build300/flash/hud/HudPlugin.swf')]:\n try: m.validate_br_hud_target(*args)\n except ValueError: pass\n else: raise AssertionError('invalid target URL accepted')\nfor code, regs, exceptions in [(bytes.fromhex('62 0a 47'), 12, 0), (bytes.fromhex('62 0a 62 0b 47'), 11, 0), (bytes.fromhex('62 0a 62 0b 47'), 12, 1)]:\n try: m.validate_injection_method('updateIcons', code, regs, exceptions)\n except ValueError: pass\n else: raise AssertionError('incompatible HUD method accepted')`;
  const result = spawnSync('python3', ['-c', script], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const specPaths = script.slice(0,script.indexOf('m.validate_br_hud_target')) +
    "assert m.generated_spec_path(Path('/tmp/work/cn'),'cn') != m.generated_spec_path(Path('/tmp/work/br'),'br')";
  const specPathsResult = spawnSync('python3', ['-c', specPaths], {encoding: 'utf8'});
  assert.equal(specPathsResult.status, 0, specPathsResult.stderr || specPathsResult.stdout);
  const cnScript = script.replaceAll('m.validate_br_hud_target', 'm.validate_cn_hud_target')
    .replaceAll('PT_NarutoAlpha9.45Build300', 'NarutoBeta11.18Build302')
    .replaceAll('PT_NarutoAlpha9.44Build300', 'NarutoBeta11.17Build302')
    .replaceAll('cdnnaruto-pt.oasgames.com', 'res.huoying.qq.com');
  const cnResult = spawnSync('python3', ['-c', cnScript], {encoding: 'utf8'});
  assert.equal(cnResult.status, 0, cnResult.stderr || cnResult.stdout);
});

test('manager records extra resource acceptance, failure and conflict by source', () => {
  const output = path.join(work, 'manager-extra.cjs');
  buildSync({entryPoints:[path.join(root,'src/main/assist-manager.ts')],outfile:output,
    bundle:true,platform:'node',format:'cjs',external:['electron']});
  const {createAssistManager} = require(output);
  const checkout = fs.mkdtempSync(path.join(work,'checkout-extra-'));
  fs.symlinkSync(path.join(root,'assets'),path.join(checkout,'assets'));
  const resource = url => ({url,bytes:swf,contentType:'application/x-shockwave-flash',baseSha256:digest(swf)});
  const bundledURL = 'https://res.huoying.qq.com/NarutoBeta11.17Build302/flash/hud/HudPlugin.swf';
  const acceptedURL = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.40Build300/flash/other/OtherPlugin.swf';
  const speedURL = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.40Build300/flash/core/naruto.core.swf';
  const extra = [
    {moduleId:'activity-assist',region:'br',variant:'localized-assist',target:acceptedURL,resource:resource(acceptedURL)},
    {moduleId:'speed-assist',region:'cn',variant:'NarutoBeta11.17Build302',target:bundledURL,resource:resource(bundledURL)},
    {moduleId:'speed-assist',region:'br',variant:'NarutoAlpha9.40Build300',target:'https://speed.invalid/cn.swf',failure:'补丁摘要不匹配'},
    {moduleId:'speed-assist',region:'cn',variant:'cn-build',target:acceptedURL,resource:resource(acceptedURL)},
    {moduleId:'speed-assist',region:'br',variant:'br-build',target:speedURL,resource:resource(speedURL)},
  ];
  const manager = createAssistManager(checkout,true,true,work,()=>{},extra);
  const status = manager.status();
  assert.equal(status.extraResources[0].state,'accepted');
  assert.equal(status.extraResources[0].moduleId,'activity-assist');
  assert.equal(status.extraResources[0].variant,'localized-assist');
  assert.equal(status.extraResources[1].state,'conflict');
  assert.equal(status.extraResources[1].moduleId,'speed-assist');
  assert.equal(status.extraResources[1].occupiedBy,'cn-daily-wanted');
  assert.match(status.extraResources[1].reason,/HudPlugin\.swf/);
  assert.equal(status.extraResources[2].state,'unavailable');
  assert.equal(status.extraResources[2].region,'br');
  assert.match(status.extraResources[2].reason,/摘要不匹配/);
  assert.equal(status.extraResources[3].state,'conflict');
  assert.equal(status.extraResources[3].occupiedBy,'activity-assist');
  assert.match(status.extraResources[3].reason,/speed-assist.*activity-assist|activity-assist.*speed-assist/);
  assert.equal(status.extraResources[4].state,'accepted','the same source may keep its independent target');
  assert.ok(manager.resources.includes(extra[0].resource),'accepted resources retain identity for speed override filtering');
  assert.ok(!manager.resources.includes(extra[1].resource),'a conflicting resource is never registered');
  assert.ok(manager.resources.includes(extra[4].resource));
  assert.ok(manager.localResources.some(item => item.state === 'conflict' && item.target === bundledURL &&
    item.occupiedBy === 'cn-daily-wanted' && item.moduleId === 'speed-assist'));
  assert.ok(manager.localResources.some(item => item.state === 'unavailable' && item.moduleId === 'speed-assist' &&
    item.variant === 'NarutoAlpha9.40Build300' && item.reason === '补丁摘要不匹配'));
});

test('ordinary conflicts retain the registered target and an occupant without exposing untrusted input', () => {
  const output = path.join(work, 'manager-conflict.cjs');
  buildSync({entryPoints:[path.join(root,'src/main/assist-manager.ts')],outfile:output,
    bundle:true,platform:'node',format:'cjs',external:['electron']});
  const {createAssistManager} = require(output);
  const checkout = fs.mkdtempSync(path.join(work,'checkout-conflict-'));
  fs.mkdirSync(path.join(checkout, 'assets'));
  const first = assistModule([target({url: target().url + '?secret=value'})]);
  const second = {id: 'other-owner', nameKey: first.nameKey, targets: [target()]};
  const bad = {id: 'https://login.invalid/me?secret=value', nameKey: first.nameKey,
    targets: [target({url: 'https://user:pass@login.invalid/path.swf'})]};
  fs.symlinkSync(pack([first, second, bad]), path.join(checkout, 'assets/assists'));
  const manager = createAssistManager(checkout,true,true,work,()=>{});
  assert.deepEqual(manager.localResources.slice(0, 1),
    [{moduleId: '(unknown)', state: 'unavailable', reason: '资源 URL 无效'}]);
  assert.deepEqual(manager.localResources.filter(item => item.state === 'conflict').map(item =>
    [item.moduleId, item.target, item.occupiedBy]), [
    ['huntlife-batch', target().url, 'other-owner'], ['other-owner', target().url, 'huntlife-batch'],
  ]);
  assert.equal(manager.bridge, undefined);
});

test('extras remain diagnosable and register when the master assist switch is off', () => {
  const output = path.join(work, 'manager-disabled-extra.cjs');
  buildSync({entryPoints:[path.join(root,'src/main/assist-manager.ts')],outfile:output,
    bundle:true,platform:'node',format:'cjs',external:['electron']});
  const {createAssistManager} = require(output);
  const checkout = fs.mkdtempSync(path.join(work,'checkout-disabled-extra-'));
  const resource = {url:'https://speed.invalid/cn.swf',bytes:swf,contentType:'application/x-shockwave-flash'};
  const manager = createAssistManager(checkout,false,false,work,()=>{},[
    {moduleId:'game-speed',region:'cn',variant:'build-1',target:resource.url,resource},
  ]);
  assert.ok(manager);
  assert.equal(manager.status().enabled,false,'status.enabled reports the master assist switch');
  assert.equal(manager.status().modules.length,0);
  assert.equal(manager.status().extraResources[0].state,'accepted');
  assert.ok(manager.resources.includes(resource));
  assert.equal(createAssistManager(checkout,false,false,work,()=>{}),undefined);
});
