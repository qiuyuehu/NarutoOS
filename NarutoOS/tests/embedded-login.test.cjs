const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: drain } = require('node:timers/promises');
const { loadHostModule } = require('./helpers/host-task-queue.cjs');

const origin = 'https://naruto.narutowebgame.com';

function fixture(t, { fixtureEntry, diagnostic, create, report = () => assert.fail('unexpected login failure') } = {}) {
  const opened = [], restored = [];
  // The addon's default route is reused on recovery. create() assigns a distinct route.
  function route() {
    let target, hidden = false;
    return {
      open(_handle, _options, send) {
        const emit = value => send(JSON.stringify(value));
        target = {
          emit, config: JSON.parse(_options),
        };
        opened.push(target);
        return true;
      },
      hide(value) { hidden = value; }, reload() {}, visible: () => !!target && !hidden,
      close() { queueMicrotask(() => target.emit({ type: 'cancelled' })); },
      dispose() { target = undefined; },
    };
  }
  const { HostLogin, loginDiagnostic } = loadHostModule('host-login', { 'fixture.node': { ...route(), create: route } });
  const original = {
    id: 'original', region: 'br', profile: { partition: 'fixture' },
    view: { webContents: { isDestroyed: () => false } },
  };
  const profile = () => ({ session: { cookies: { get: async () => [] } }, updateCookies(fn) { return fn(this.session); }, release() {} });
  const host = new HostLogin({
    binary: 'fixture.node', fixtureEntry, diagnostic: diagnostic && loginDiagnostic(diagnostic), window: { isDestroyed: () => false, getNativeWindowHandle: () => Buffer.alloc(8) },
    games: { lifecycle: new EventEmitter(), tabs: [original], create }, sessions: { acquireSlot: profile, retain: profile },
    navigation: { handoffGame: () => false, selectLogin() {}, isLoginForeground: () => true, restoreOriginal(id) { restored.push(id); return true; } },
    changed() {}, report,
  });
  t.after(() => host.close());
  async function start(id) {
    const index = opened.length;
    const task = id
      ? host.open({ operationId: id, profile: { slot: opened.length + 1 } }, { id, region: 'br' }, () => {})
      : host.recovery.recover(original);
    await drain();
    assert.ok(opened[index]);
    return { ...opened[index], page: id ? host.pages.get(id) : host.recovery, task };
  }
  return {
    start, restored,
  };
}

test('initial BR login stays usable past the recovery deadline and still closes on demand', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t), view = await f.start('initial');
  view.emit({ type: 'diagnostic', code: 'form' });
  t.mock.timers.tick(150);
  assert.equal(view.page.operation.restoring, true);
  t.mock.timers.tick(900001);
  assert.equal(view.page.operation.restoring, false);
  await drain();
  assert.equal(view.config.waitForUser, true);
  await view.page.cancel();
  await view.task;
  const recovery = await f.start();
  assert.equal(recovery.config.waitForUser, false);
  await recovery.page.cancel();
  await recovery.task;
});

test('concurrent initial login views retain independent lifetimes without password callbacks', async t => {
  const f = fixture(t), a = await f.start('A'), b = await f.start('B');
  assert.equal('strings' in a.config, false);
  a.emit({ type: 'credential-query' });
  await a.page.cancel();
  await a.task;
  assert.equal(b.page.operation.tabId, 'B');
  await b.page.cancel();
  await b.task;
});

test('only fixed login signals reach Host and cancelled routes stay silent', async t => {
  const seen = [];
  const f = fixture(t, { diagnostic: code => seen.push(code) });
  const a = await f.start('a');
  assert.equal(a.page.operation.restoring, true);
  for (const code of ['home-200', 'form', 'session-403', 'server-403']) a.emit({ type: 'diagnostic', code });
  assert.equal(a.page.operation.restoring, false);
  for (const code of ['handoff', 'game-403', 'auth-403-SECRET', ['form']]) a.emit({ type: 'diagnostic', code });
  a.emit({ type: 'diagnostic', code: 'auth-403', url: 'SECRET' });
  const closing = a.page.cancel();
  a.emit({ type: 'diagnostic', code: 'auth-403' });
  await closing;
  await a.task;
  const b = await f.start('b');
  a.emit({ type: 'diagnostic', code: 'servers-403' });
  b.emit({ type: 'diagnostic', code: 'home-403' });
  assert.deepEqual(seen,
    ['br-home-200', 'br-form', 'br-session-403', 'br-server-403', 'br-home-403']);
  await b.page.cancel();
  await b.task;
});

test('diagnostic handoff requires validated target and complete snapshot', async t => {
  const seen = [];
  const f = fixture(t, {
    diagnostic: code => seen.push(code), report: () => seen.push('failed'),
    create: saved => { seen.push('created'); return saved; },
  });
  const event = { type: 'handoff', cookies: [], url: 'https://s1-narutobr.oasgames.com/?token=SECRET' };
  const a = await f.start('missing');
  a.emit(event);
  await a.task;
  const b = await f.start('valid');
  b.emit({ type: 'diagnostic', code: 'resume-open' });
  b.emit({ type: 'diagnostic', code: 'resume-secret' });
  b.emit({ type: 'diagnostic', code: 'page-hint-auth-403' });
  b.emit({ ...event, sessionCookies: [] });
  await b.task;
  assert.deepEqual(seen, ['failed', 'br-resume-open', 'br-page-hint-auth-403', 'br-handoff', 'created']);
});

function scriptFixture(page, href = origin + '/pt/serverlist', nodes = {}) {
  const source = require('node:fs').readFileSync('native/LoginDiagnostics.swift', 'utf8');
  const [classifier, hint, isolated] = Array.from(source.matchAll(/#"""([\s\S]*?)"""#/g), m => m[1]);
  const script = (page ? hint : isolated).replace(/\\#\((?:Self\.)?classifier\)/, classifier).replace('\\#(generation)', 'fixture');
  const messages = [];
  let resources, ajax, timer, changed;
  const channel = { postMessage: message => messages.push(message) };
  const window = {
    addEventListener() {}, webkit: { messageHandlers: page ? { narutoPageHint: channel } : { narutoDiagnostics: channel } },
    jQuery: () => ({ on: (name, cb) => { if (name.startsWith('ajaxError.')) ajax = cb; } }),
  };
  window.top = window;
  require('node:vm').runInNewContext(script, {
    URL, window, location: new URL(href), crypto: require('node:crypto').webcrypto,
    document: { addEventListener() {}, removeEventListener() {}, querySelectorAll: key => nodes[key] || [] },
    innerWidth: 800, innerHeight: 600, getComputedStyle: node => node.style,
    setTimeout(cb, delay) { assert.equal(delay, 250); assert(!timer); timer = cb; return 1; },
    MutationObserver: class { constructor(cb) { changed = cb; } observe() {} },
    PerformanceObserver: class { constructor(cb) { resources = cb; } observe() {} },
  });
  return { resources, ajax, nodes, messages, inspect() { changed(); changed(); const run = timer; timer = undefined; run?.(); },
    codes: () => messages.map(m => m.code).filter(Boolean) };
}

test('DOM observations require visible elements and same-site server links', () => {
  const f = scriptFixture(false);
  const node = (width, href) => ({ href, style: { visibility: 'visible', opacity: 1 },
    getBoundingClientRect: () => ({ width, height: 10, bottom: 10, top: 0, left: 0, right: width }) });
  const initial = scriptFixture(false, origin + '/pt/serverlist', {
    '.login_aft': [node(10)], 'a[href]': [node(10, origin + '/pt/serverlist/s1')],
  });
  assert.deepEqual(initial.codes(), ['login-aft', 'server-link']);
  f.nodes['.login_aft'] = [node(0), { ...node(10), parentElement: { style: { visibility: 'visible', opacity: 0 } } }];
  f.nodes['a[href]'] = [node(10, 'https://invalid.example/pt/serverlist/s1'), node(10, origin + '/pt/serverlist/s1/other')];
  f.nodes['input[type=password],input[name=oaspd]'] = [node(10)];
  f.nodes['.login_btn'] = [node(10)];
  f.inspect();
  assert.deepEqual(f.codes(), ['form']);
  f.nodes['.login_aft'].push(node(10));
  f.nodes['a[href]'].push(node(10, origin + '/pt/serverlist/s1?token=SECRET'));
  f.inspect(); f.inspect();
  assert.deepEqual(f.codes(), ['form', 'login-aft', 'server-link']);
  assert(!JSON.stringify(f.messages).includes('SECRET'));
  assert.equal(scriptFixture(false, 'https://invalid.example/pt/serverlist').messages.length, 0);
});

test('page ajaxError hints never read bodies or infer a JSONP 403', () => {
  const f = scriptFixture(true);
  const emit = (url, status, dataType) => f.ajax({}, { status }, { url, dataType, get data() { throw Error('body'); } });
  const passport = 'https://passport.oasgames.com/';
  emit(passport + '?m=login', 200);
  emit(passport + '?m=login', 403);
  emit(passport + '?m=login', 403);
  emit(passport + '?m=getLoginUser', 0);
  emit(passport + '?token=SECRET', 403);
  emit('https://odp3.oasgames.com/api/game/get-user-servers', 404, 'jsonp');
  emit('https://invalid.example/?m=login', 403);
  assert.deepEqual(f.codes(), ['auth-403', 'session-unavailable', 'passport-unknown-403', 'servers-unavailable']);
  assert(f.messages.every(m => Object.keys(m).sort().join() === 'code,generation'));
  assert.equal(scriptFixture(true, 'https://invalid.example/pt/serverlist').ajax, undefined);
});

test('resource timing uses exposed HTTP status and unambiguous endpoint only', () => {
  const f = scriptFixture(false);
  const callback = f.resources;
  const auth = 'https://passport.oasgames.com/index.php?m=login&token=SECRET';
  const row = (name, responseStatus = 403, initiatorType = 'fetch') => ({ name, responseStatus, initiatorType });
  callback({ getEntries: () => [
    row(auth, 200), row(auth, 0), row(auth + '&m=getLoginUser'), row(auth, 403, 'img'),
    row(auth.replace('.com/', '.com.invalid/')), row('https://passport.oasgames.com/'),
    row(auth), row('https://passport.oasgames.com/?m=getLoginUser', 403, 'xmlhttprequest'),
    row('https://odp3.oasgames.com/api/game/get-user-servers', 403, 'script'),
  ] });
  assert.deepEqual(f.codes(), ['status-unavailable', 'passport-unknown-403', 'auth-403', 'session-403', 'servers-403']);
});

test('game diagnostics distinguish committed Brazil entry from other pages and subresources', () => {
  const noop = () => {};
  const session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: noop, setPermissionCheckHandler: noop,
    webRequest: { onErrorOccurred: noop, onResponseStarted(_, cb) { this.response = cb; } },
  });
  const contents = Object.assign(new EventEmitter(), {
    id: 1, session, isDestroyed: () => false, setAudioMuted: noop, loadURL: async () => {}, getURL: () => '',
  });
  class BrowserView {
    webContents = contents;
    setBounds() {}
    setBackgroundColor() {}
  }
  const { GameSessions } = loadHostModule('../../main/game', { electron: { BrowserView, nativeTheme: {} } }, { __dirname: 'fixture' });
  const seen = [];
  const games = new GameSessions({ addBrowserView: noop }, noop, noop, undefined, false, undefined, code => seen.push(code));
  const url = 'https://s1-narutobr.oasgames.com/?token=SECRET';
  const tab = games.create({ id: 'synthetic', region: 'br' }, url);
  contents.emit('did-navigate', {}, url, 200);
  session.webRequest.response({ webContentsId: 1, resourceType: 'image', url, statusCode: 403 });
  contents.emit('did-navigate', {}, url + '&other', 403);
  contents.emit('did-navigate', {}, url, 403);
  contents.emit('dom-ready');
  assert.equal(tab.state, 'failed');
  assert.deepEqual(seen.filter(code => code.startsWith('br-')), ['br-game-200', 'br-game-403']);
});

test('synchronous BR slot refusal leaves no login page or lifecycle listener', async () => {
  const { HostLogin } = loadHostModule('host-login', { 'fixture.node': {} });
  const lifecycle = new EventEmitter();
  const host = new HostLogin({
    games: { lifecycle }, window: { isDestroyed: () => false }, navigation: { selectLogin() {} },
    sessions: { acquireSlot() { throw Error('slot unavailable'); } },
  });
  const listeners = lifecycle.listenerCount('changed');
  await assert.rejects(host.open({ profile: { slot: 1 } }, { id: 'a', region: 'br' }, assert.fail), /slot unavailable/);
  assert.equal(host.pages.size, 0);
  assert.equal(lifecycle.listenerCount('changed'), listeners);
  await host.close();
});

test('late BR handoff after cancellation cannot create a page for the next login', async t => {
  const created = [];
  const f = fixture(t, { create(saved) { created.push(saved.id); return saved; } });
  const a = await f.start('old');
  await a.page.cancel();
  await a.task;
  const b = await f.start('new');
  const event = { type: 'handoff', cookies: [], sessionCookies: [], url: 'https://s1-narutobr.oasgames.com/?token=SECRET' };
  a.emit(event);
  b.emit(event);
  b.emit(event);
  await b.task;
  assert.deepEqual(created, ['new']);
});
