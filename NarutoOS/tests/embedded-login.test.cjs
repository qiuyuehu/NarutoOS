const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: drain } = require('node:timers/promises');
const { loadHostModule } = require('./helpers/host-task-queue.cjs');

const origin = 'https://naruto.narutowebgame.com';
const first = { requestId: 'p1', page: 1, documentId: 'a'.repeat(32) };
const reloaded = { ...first, page: 3, documentId: 'b'.repeat(32) };
const account = { id: 'c'.repeat(32), username: 'Synthetic' };
const selected = { username: account.username, password: 'synthetic-only' };
const offer = offerId => ({ offerId, records: [account] });

function fixture(t, { rejectReplies = 0, fixtureEntry, poll = async () => {} } = {}) {
  const opened = [], requests = [], restored = [];
  // The addon's default route is reused on recovery. create() assigns a distinct route.
  function route() {
    let target, hidden = false;
    return {
      open(_handle, _options, send) {
        const emit = value => send(JSON.stringify(value));
        target = {
          replies: [], emit,
          query: ref => emit({ type: 'credential-query', origin, query: 'Syn', ...ref }),
          select: ref => emit({ type: 'credential-select', origin, id: account.id, ...ref }),
        };
        opened.push(target);
        return true;
      },
      respond(json) {
        if (rejectReplies > 0) { rejectReplies--; throw Error('native channel rejected reply'); }
        target.replies.push(JSON.parse(json));
      },
      hide(value) { hidden = value; }, reload() {}, visible: () => !!target && !hidden,
      close() { queueMicrotask(() => target.emit({ type: 'cancelled' })); },
      dispose() { target = undefined; },
    };
  }
  const { HostLogin } = loadHostModule('host-login', { 'fixture.node': { ...route(), create: route } });
  const original = {
    id: 'original', region: 'br', profile: { partition: 'fixture' },
    view: { webContents: { isDestroyed: () => false } },
  };
  const profile = () => ({ session: { cookies: { get: async () => [] } }, release() {} });
  let active = { operationId: 'recover' };
  const host = new HostLogin({
    binary: 'fixture.node', fixtureEntry, window: { isDestroyed: () => false, getNativeWindowHandle: () => Buffer.alloc(8) },
    games: { lifecycle: new EventEmitter(), tabs: [original] }, sessions: { acquireSlot: profile, retain: profile },
    navigation: { selectLogin() {}, isLoginForeground: () => true, restoreOriginal(id) { restored.push(id); return true; } },
    changed() {}, report() { assert.fail('unexpected login failure'); }, poll, activeTask: () => active,
    core(command, payload) {
      const gate = Promise.withResolvers();
      requests.push({ ...gate, command, payload });
      return gate.promise;
    },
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
  async function request(command) {
    await drain();
    const next = requests.shift();
    assert.equal(next?.command, command);
    return next;
  }
  return {
    start, restored, requests, list: () => request('credentials.list'), fill: () => request('credentials.select'),
    changeTask() { active = { operationId: 'other' }; },
  };
}

test('a delayed list cannot replace the new offer when a reload reuses the request number', async t => {
  const f = fixture(t), view = await f.start('initial');
  view.query(first);
  const old = await f.list();
  view.query(reloaded);
  (await f.list()).resolve(offer('current'));
  await drain();
  old.resolve(offer('old'));
  await drain();
  view.select(reloaded);
  const choice = await f.fill();
  assert.equal(choice.payload.offerId, 'current');
  choice.resolve(selected);
  await drain();
  assert.equal(view.replies.length, 2);
  assert.deepEqual(view.replies[0], { ...reloaded, type: 'list', query: 'Syn', accounts: [account] });
  const { password, ...fields } = view.replies[1];
  assert.ok(password === selected.password);
  assert.deepEqual(fields, { ...reloaded, type: 'fill', username: account.username });
});

test('cancelling recovery and reopening the default route discards a pending fill', async t => {
  const f = fixture(t), old = await f.start();
  old.query(first);
  (await f.list()).resolve(offer('old'));
  await drain();
  old.select(first);
  const pending = await f.fill();
  await old.page.cancel();
  await old.task;
  assert.deepEqual(f.restored, ['original']);
  const current = await f.start();
  current.query(first);
  (await f.list()).resolve(offer('current'));
  await drain();
  pending.resolve(selected);
  await drain();
  assert.equal(current.replies.length, 1);
  current.select(first);
  const choice = await f.fill();
  assert.equal(choice.payload.offerId, 'current');
  choice.resolve(selected);
  await drain();
  assert.ok(current.replies[1]?.password === selected.password);
});

test('concurrent initial login views retain independent offers and task ownership', async t => {
  const f = fixture(t), a = await f.start('A'), b = await f.start('B');
  a.query(first);
  b.query(first);
  const older = await f.list(), newer = await f.list();
  newer.resolve(offer('offer-B'));
  older.resolve(offer('offer-A'));
  await drain();
  for (const [view, owner] of [[a, 'A'], [b, 'B']]) {
    view.select(first);
    const { payload, resolve } = await f.fill();
    assert.equal(payload.operationId, owner);
    assert.equal(payload.offerId, 'offer-' + owner);
    resolve({ ...selected, username: 'Synthetic ' + owner });
    await drain();
    assert.equal(view.replies.length, 2);
    assert.equal(view.replies[1].username, 'Synthetic ' + owner);
  }
});

test('only current query and selection failures reach the picker, without internal error details', async t => {
  const f = fixture(t), view = await f.start('initial');
  view.query(first);
  const old = await f.list();
  const next = { ...first, page: 2, requestId: 'p2' };
  view.query(next);
  (await f.list()).reject(Error('private failure'));
  old.reject(Error('obsolete failure'));
  await drain();
  assert.deepEqual(view.replies, [{ ...next, type: 'list', errorKey: 'error.passwordRead' }]);
  view.query(reloaded);
  (await f.list()).resolve(offer('retry'));
  await drain();
  view.select(reloaded);
  (await f.fill()).reject(Error('private failure'));
  await drain();
  assert.deepEqual(view.replies[2], { ...reloaded, type: 'fill', errorKey: 'error.passwordSelection' });
});

test('malformed messages, old selections and repeated clicks cannot consume a current choice', async t => {
  const f = fixture(t), view = await f.start('initial');
  view.query(reloaded);
  (await f.list()).resolve(offer('current'));
  await drain();
  for (const change of [{ page: undefined }, { page: true }, { page: 0 }, { page: 2 ** 53 },
    { documentId: undefined }, { documentId: 'invalid' }, { requestId: '' },
    { origin: 'https://example.invalid' }, { query: 'a'.repeat(321) }]) {
    view.query({ ...reloaded, page: 4, ...change });
  }
  view.select(first);
  view.select({ ...reloaded, origin: 'https://example.invalid' });
  view.select({ ...reloaded, documentId: first.documentId });
  view.query(first);
  view.query(reloaded);
  await drain();
  assert.equal(f.requests.length, 0);
  view.select(reloaded);
  view.select(reloaded);
  (await f.fill()).resolve(selected);
  await drain();
  assert.equal(view.replies.length, 2);
  assert.ok(view.replies[1]?.password === selected.password);
});

test('hiding and refreshing invalidate outstanding work even before the next query', async t => {
  const f = fixture(t), view = await f.start('initial');
  view.query(first);
  const old = await f.list();
  view.page.hide(true);
  view.query({ ...first, page: 2, requestId: 'p2' });
  await drain();
  assert.equal(f.requests.length, 0);
  view.page.hide(false);
  old.resolve(offer('hidden'));
  await drain();
  view.query(reloaded);
  (await f.list()).resolve(offer('shown'));
  await drain();
  view.select(reloaded);
  const pending = await f.fill();
  view.page.refresh();
  pending.reject(Error('obsolete'));
  await drain();
  assert.equal(view.replies.length, 1);
  assert.equal(view.replies[0].documentId, reloaded.documentId);
});

test('the picker receives only display fields and can choose an offered Core UUID alongside imported IDs', async t => {
  const f = fixture(t), view = await f.start('initial');
  const uuid = { id: '89174B1C-81D8-4654-AC62-2E77FA49542A', username: 'Synthetic UUID' };
  const legacy = { id: 'legacy-id', username: 'Synthetic legacy' };
  view.query(first);
  (await f.list()).resolve({
    offerId: 'private', records: [uuid, legacy].map(item => ({ ...item, origin, version: 'v1', updatedAt: 'fixture' })),
  });
  await drain();
  assert.deepEqual(view.replies[0].accounts, [uuid, legacy]);
  view.select(first); // Valid 32-hex shape, absent from this offer.
  await drain();
  assert.equal(f.requests.length, 0);
  view.select({ ...first, id: uuid.id });
  const choice = await f.fill();
  assert.equal(choice.payload.id, uuid.id);
  choice.resolve({ ...selected, username: uuid.username });
  await drain();
  assert.equal(view.replies[1].username, uuid.username);
});

test('a recovery task change while selecting cannot disclose the selected credential', async t => {
  const f = fixture(t), view = await f.start();
  view.query(first);
  (await f.list()).resolve(offer('old'));
  await drain();
  view.select(first);
  const choice = await f.fill();
  f.changeTask();
  choice.resolve(selected);
  await drain();
  assert.ok(view.replies.every(reply => !('password' in reply)));
});

test('a fixture login accepts only its configured origin and maps it to the approved site', async t => {
  const local = 'http://127.0.0.1:43210';
  const f = fixture(t, { fixtureEntry: local + '/pt/serverlist' }), view = await f.start('initial');
  view.query({ ...first, origin: local });
  const list = await f.list();
  assert.equal(list.payload.origin, origin);
  list.resolve(offer('fixture'));
  await drain();
  view.query(reloaded);
  view.select({ ...first, origin: local });
  const choice = await f.fill();
  assert.equal(choice.payload.origin, origin);
  choice.resolve(selected);
  await drain();
  assert.ok(view.replies[1]?.password === selected.password);
});

test('synchronous native refusal of a list and its short error still permits retry', async t => {
  const f = fixture(t, { rejectReplies: 2 }), view = await f.start('initial');
  view.query(first);
  (await f.list()).resolve(offer('old'));
  await drain();
  view.select(first);
  await drain();
  assert.equal(f.requests.length, 0);
  view.query(reloaded);
  (await f.list()).resolve(offer('retry'));
  await drain();
  assert.deepEqual(view.replies, [{ ...reloaded, type: 'list', query: 'Syn', accounts: [account] }]);
});

test('a query superseded during poll never reaches Core and the current Unicode query completes', async t => {
  const held = Promise.withResolvers();
  let polls = 0;
  const f = fixture(t, { poll: () => ++polls === 1 ? held.promise : Promise.resolve() });
  const view = await f.start('initial');
  const query = 'S' + '𠮷'.repeat(319); // 320 Swift characters, more than 320 UTF-16 code units.
  view.query(first);
  view.query({ ...reloaded, query });
  const current = await f.list();
  held.resolve();
  await drain();
  assert.equal(f.requests.length, 0);
  current.resolve({ offerId: 'unicode', records: [{ ...account, username: query }] });
  await drain();
  assert.equal(view.replies.length, 1);
  assert.equal(view.replies[0].accounts[0].username, query);
});
