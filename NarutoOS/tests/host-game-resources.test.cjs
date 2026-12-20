const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { buildSync } = require('esbuild');

const project = path.resolve(__dirname, '..');
const entry = path.join(project, 'src/prototype/host/game-resources.ts');
const bundle = buildSync({entryPoints: [entry], bundle: true, platform: 'node',
  format: 'cjs', external: ['electron'], write: false}).outputFiles[0].text;

function fixture(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'naruto-host-resources-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const module = new Module(entry);
  module.require = id => id === 'electron' ? {app: {isPackaged: true, getPath: () => profile}} : require(id);
  module._compile(bundle, entry);
  return {profile, load: module.exports.loadGameResources};
}

for (const [name, localization, assists, speed, variant] of [
  ['localization', true, false, false, 'localization-only'],
  ['assists', false, true, false, 'assist'],
  ['speed', false, false, true, undefined],
  ['all', true, true, true, 'localized-assist'],
]) {
  test('host registers ' + name + ' resources through one bridge per page', async t => {
    const {load} = fixture(t);
    const {bridge, status, localizationActive, speedOverrides, localResources, diagnosticTargets} =
      load(project, {localization, assists, speed}, () => {});
    const activity = status.extraResources.find(item => item.moduleId === 'naruto-activity-assist-v1');
    assert.equal(localizationActive, localization);
    assert.equal(activity?.variant, variant);
    assert.deepEqual(status.rejected, []);
    assert.deepEqual([...speedOverrides.keys()].sort(), speed ? ['br','cn'] : []);
    const targetSources = new Map(diagnosticTargets.map(item => [item.target, item.source]));
    assert.deepEqual(diagnosticTargets, bridge.diagnosticTargets());
    assert.equal(localResources.some(item => item.moduleId === 'naruto-hud-zh-CN-v1' && item.state === 'accepted'), localization);
    assert.equal(localResources.some(item => item.moduleId === 'cn-daily-wanted' && item.state === 'accepted'), assists);
    for (const item of localResources.filter(item => item.target)) {
      assert.equal(item.state, 'accepted');
      const {target, state, ...source} = item;
      assert.deepEqual(targetSources.get(target), source);
    }
    for (const [id, region] of ['cn', 'br'].entries()) {
      const debug = new EventEmitter();
      const commands = [];
      let attachments = 0;
      debug.attach = () => attachments++;
      debug.sendCommand = async (method, params) => commands.push({method, params});
      const page = Object.assign(new EventEmitter(), {id, debugger: debug, getURL: () => 'about:blank',
        session: {webRequest: {onHeadersReceived() {}}}});
      await bridge.attach(page, speedOverrides.get(region), {onEvent() {}, getNavigationGeneration: () => 1});
      await bridge.attach(page, speedOverrides.get(region));
      assert.equal(attachments, 1);
      const fetch = commands.filter(call => call.method === 'Fetch.enable');
      assert.equal(fetch.length, 1);
      const urls = fetch[0].params.patterns.map(pattern => pattern.urlPattern);
      const brHud = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.39Build301/flash/hud/HudPlugin.swf*';
      const liveBrHud = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.41Build300/flash/hud/HudPlugin.swf*';
      const brMainUI = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.19Build301/flash/hud/mainUI.swf*';
      assert.equal(urls.includes(brHud), assists, 'the BR daily assistant follows the assist switch');
      assert.equal(urls.includes(liveBrHud), assists, 'the HUD requested by the 9.42 client follows the assist switch');
      assert.equal(urls.includes(brMainUI), localization, 'the translated BR HUD artwork follows the localization switch');
      assert.equal(urls.includes('https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha*/flash/hud/HudPlugin.swf*'), assists,
        'signed BR HUD targets reach the active bridge, including when localization owns it');
      assert.equal(urls.includes('https://res.huoying.qq.com/NarutoBeta*/flash/hud/HudPlugin.swf*'), assists,
        'signed CN HUD targets reach the active bridge, including when localization owns it');
      const weekly = fetch[0].params.patterns.filter(p => p.urlPattern.includes('PT_NarutoAlpha*Build*'));
      assert.equal(weekly.length, localization ? 2 : 0);
      assert(weekly.every(p => p.requestStage === 'Response'));
      assert(!urls.some(url => /Alpha[\d.]+Build\d+\/config\/(archives\/item1.pkg|skill\/SkillKeyDescCFG.cfg)/.test(url)));
      for (const item of status.extraResources) {
        assert.equal(item.state, 'accepted');
        assert.ok(urls.includes(item.target + '*'));
      }
      assert.ok(commands.some(call => call.method === 'Page.enable'));
      assert.ok(commands.some(call => call.method === 'Network.enable'));
      assert.equal(bridge.trackedOverrideStatus(page), 'pending');
    }
  });
}

test('BR 9.43 synthetic response matches only its declared digest', t => verifyActivity(t));
require('./helpers/original-samples.cjs')('BR 9.43 uses one verified combination with either localization setting',
  ['activity943'], (t, file) => verifyActivity(t, file));

async function verifyActivity(t, filePath) {
  const {profile, load} = fixture(t);
  const original = filePath ? fs.readFileSync(filePath) : Buffer.from('synthetic BR 9.43 original');
  const dir = path.join(project, 'assets/assists');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const targets = manifest.modules.flatMap(module => module.targets).filter(target =>
    target.build === 'PT_NarutoAlpha9.43Build300' && target.url.endsWith('/OperatingActivityPlugin.swf'));
  assert.equal(targets.length, 1);
  const [{url, file}] = targets;
  const expected = fs.readFileSync(path.join(dir, file));
  if (!filePath) {
    // Substitute only the original digest in an isolated manifest, never the production verifier.
    const assets = path.join(profile, 'assets');
    fs.cpSync(dir, path.join(assets, 'assists'), {recursive: true});
    targets[0].baseSha256 = require('node:crypto').createHash('sha256').update(original).digest('hex');
    fs.writeFileSync(path.join(assets, 'assists/manifest.json'), JSON.stringify(manifest));
    for (const name of ['activity-assist-9.40Build300', 'localization']) {
      fs.symlinkSync(path.join(project, 'assets', name), path.join(assets, name));
    }
  }

  for (const [localization, assists] of [[false, true], [true, true], [true, false], [false, false]]) {
    const {bridge, diagnosticTargets} = load(filePath ? project : profile, {localization, assists, speed: false}, () => {});
    assert.equal(diagnosticTargets.filter(target => target.target === url).length, assists ? 1 : 0);
    if (!bridge) {
      assert(!assists && !localization);
      continue;
    }
    const debug = new EventEmitter();
    const commands = [];
    const mismatch = Buffer.from('different original');
    let body = mismatch;
    debug.attach = () => {};
    debug.sendCommand = async (method, params) => {
      commands.push({method, params});
      if (method === 'Fetch.getResponseBody') return {body: body.toString('base64'), base64Encoded: true};
    };
    const page = Object.assign(new EventEmitter(), {id: 1, debugger: debug, getURL: () => 'about:blank',
      session: {webRequest: {onHeadersReceived() {}}}});
    await bridge.attach(page);
    const patterns = commands.find(call => call.method === 'Fetch.enable').params.patterns;
    assert.equal(patterns.filter(pattern => pattern.urlPattern === url + '*').length, assists ? 1 : 0);
    const replies = [[mismatch, 200], [original, 206], [original, 200]];
    for (const [input, status] of replies) {
      body = input;
      commands.length = 0;
      debug.emit('message', {}, 'Fetch.requestPaused', {requestId: 'activity', request: {url, method: 'GET'},
        responseStatusCode: status, responseHeaders: [{name: 'Content-Length', value: String(body.length)}]});
      await new Promise(setImmediate);
      const finals = commands.filter(call => /^Fetch\.(fulfill|continue)Request$/.test(call.method));
      assert.equal(finals.length, 1);
      if (assists && input === original && status === 200) {
        assert.equal(finals[0].method, 'Fetch.fulfillRequest');
        assert.deepEqual(Buffer.from(finals[0].params.body, 'base64'), expected);
      } else {
        assert.equal(finals[0].method, 'Fetch.continueRequest');
      }
    }
  }
}

test('speed-only host reports a bad CN patch and still tracks the BR patch', t => {
  const {profile, load} = fixture(t);
  const dir = 'assets/assists/global2x';
  fs.cpSync(path.join(project, dir), path.join(profile, dir), {recursive: true});
  fs.appendFileSync(path.join(profile, dir, 'naruto-core-patched.swf'), 'damaged');
  const {bridge, status, speedOverrides, localResources, diagnosticTargets} =
    load(profile, {localization: false, assists: false, speed: true}, () => {});
  assert.ok(bridge);
  assert.deepEqual([...speedOverrides.keys()], ['br']);
  const bad = status.extraResources.find(item => item.region === 'cn');
  assert.equal(bad.moduleId, 'game-speed-v1');
  assert.match(bad.target, /res\.huoying\.qq\.com\/.*\/naruto\.core\.swf$/);
  assert.equal(bad.state, 'unavailable');
  assert.match(bad.reason, /摘要|SHA-256/);
  assert.deepEqual(localResources.find(item => item.region === 'cn'), {
    moduleId: 'game-speed-v1', region: 'cn', build: 'NarutoBeta11.38Build301', target: bad.target,
    state: 'unavailable', reason: '补丁 SHA-256 与内置值不匹配',
  });
  assert.deepEqual(diagnosticTargets.map(item => item.source.region), ['br']);
});

test('localization can serve accepted extras when the assist receipt directory is unusable', t => {
  const {profile, load} = fixture(t);
  fs.writeFileSync(path.join(profile, 'assists'), 'occupied');
  const {bridge, localizationActive, status, speedOverrides, diagnosticTargets, localResources} = load(project,
    {localization: true, assists: false, speed: true}, () => {});
  assert.ok(bridge && localizationActive);
  assert.equal(status.bridge, false);
  assert.equal(status.extraResources.filter(item => item.state === 'accepted').length, 3);
  assert.ok(status.rejected.some(item => item.moduleId === 'naruto-assists-v1'));
  assert.deepEqual([...speedOverrides.keys()].sort(), ['br', 'cn']);
  assert.equal(diagnosticTargets.length, 3);
  assert.deepEqual(localResources.find(item => item.moduleId === 'naruto-assists-v1'),
    {moduleId: 'naruto-assists-v1', state: 'unavailable', reason: 'EEXIST'});
});

test('host keeps an accepted assist source local when the localization bridge serves that address first', t => {
  const {profile, load} = fixture(t);
  const checkout = path.join(profile, 'project');
  const assets = path.join(checkout, 'assets');
  const assists = path.join(assets, 'assists');
  fs.mkdirSync(assists, {recursive: true});
  fs.symlinkSync(path.join(project, 'assets/localization'), path.join(assets, 'localization'));
  const activity = 'activity-assist-9.40Build300';
  fs.symlinkSync(path.join(project, 'assets', activity), path.join(assets, activity));
  const manifest = require('../assets/assists/manifest.json');
  const installedTarget = manifest.modules[0].targets[0];
  const target = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.19Build301/flash/hud/mainUI.swf';
  fs.mkdirSync(path.dirname(path.join(assists, installedTarget.file)), {recursive: true});
  fs.copyFileSync(path.join(project, 'assets/assists', installedTarget.file), path.join(assists, installedTarget.file));
  fs.writeFileSync(path.join(assists, 'manifest.json'), JSON.stringify({...manifest, modules: [{
    ...manifest.modules[0], targets: [{...installedTarget, region: 'br', build: 'PT_NarutoAlpha9.19Build301', url: target + '?version=secret'}],
  }]}));
  const assistsOnly = load(checkout, {localization: false, assists: true, speed: false}, () => {});
  assert.deepEqual(assistsOnly.diagnosticTargets.filter(item => item.target === target), [{
    target, source: {moduleId: manifest.modules[0].id, region: 'br', build: 'PT_NarutoAlpha9.19Build301'},
  }]);
  const combined = load(checkout, {localization: true, assists: true, speed: false}, () => {});
  assert.ok(combined.localizationActive);
  assert.ok(combined.localResources.some(item => item.state === 'accepted' && item.target === target &&
    item.moduleId === manifest.modules[0].id));
  assert.ok(!combined.diagnosticTargets.some(item => item.target === target));
});

test('resource summary records missing requested packs without exposing installation paths', t => {
  const {profile, load} = fixture(t);
  const off = load(profile, {localization: false, assists: false, speed: false}, () => {});
  assert.deepEqual(off.localResources, []);
  assert.deepEqual(off.diagnosticTargets, []);
  const missing = load(profile, {localization: true, assists: false, speed: false}, () => {});
  assert.deepEqual(missing.localResources.map(({moduleId, state, reason}) => [moduleId, state, reason]), [
    ['naruto-activity-assist-v1', 'unavailable', 'ENOENT'],
    ['naruto-hud-zh-CN-v1', 'unavailable', 'ENOENT'],
  ]);
  assert.ok(!JSON.stringify(missing.localResources).includes(profile));
  assert.deepEqual(missing.diagnosticTargets, []);
});

for (const speed of [false, true]) {
  test('Network budget rejection retries once without parameters, speed=' + speed, async t => {
    const {load} = fixture(t);
    const {bridge, speedOverrides} = load(project, {localization:true, assists:true, speed}, () => {});
    for (const unavailable of [false,true]) {
      const debug = new EventEmitter(), calls = [], events = [];
      let detached = false;
      debug.attach = () => {};
      debug.detach = () => { detached = true; };
      debug.sendCommand = async (method, params) => {
        calls.push({method,params});
        if (method === 'Network.enable' && (params || unavailable)) throw Error('unsupported');
      };
      const page = Object.assign(new EventEmitter(), {id:Number(unavailable)+1, debugger:debug, getURL:()=> 'about:blank',
        session:{webRequest:{onHeadersReceived(){}}}});
      const attached = bridge.attach(page,speedOverrides.get('br'),{onEvent:e=>events.push(e)});
      if (speed && unavailable) await assert.rejects(attached,/unsupported/);
      else await attached;
      assert.deepEqual(calls.filter(c=>c.method==='Network.enable').map(c=>c.params),
        [{maxTotalBufferSize:65536,maxResourceBufferSize:16384},undefined]);
      assert.equal(detached,speed && unavailable);
      assert.equal(calls.filter(c=>c.method==='Fetch.enable').length,detached?0:1);
      if (!detached) assert.equal(events.find(e=>e.kind==='observation')?.outcome,unavailable?'unavailable':'active');
    }
  });
}
