const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { buildSync } = require('esbuild');
const { msg, resolveText } = require('./helpers/i18n.cjs');

const code = buildSync({
  entryPoints: ['src/prototype/launcher/bridge.ts'], bundle: true, platform: 'browser', write: false
}).outputFiles[0].text;
const tick = () => new Promise(resolve => setImmediate(resolve));
const ready = profileId => ({ profileId, status: 'ready', accepted: true });
const pending = profileId => ({ profileId, status: 'pending', accepted: false });
const cleaning = profileId => ({ profileId, status: 'rejected', accepted: false, reason: msg('ui.game_cache_cleaning_in_progress') });

function fixture(batches = [], initial = {}) {
  const profileViews = rows => rows.map(row => ({
    identityNeedsConfirmation: false, cleanupStatus: null, cleanupStage: '', deleteBlockedReason: '', ...row
  }));
  const view = extras => extras.profiles ? { ...extras, profiles: profileViews(extras.profiles) } : extras;
  const snapshot = {
    revision: 1, canCreateProfile: true,
    profiles: profileViews([
      { id: 'br-1', region: 'br', name: '甲' }, { id: 'br-2', region: 'br', name: '乙' },
      { id: 'br-3', region: 'br', name: '丙', cleanupStatus: 'pending' }, { id: 'cn-1', region: 'cn', name: '丁' }
    ]),
    selectedByRegion: { br: 'br-1', cn: 'cn-1' }, preferences: require('./fixtures/host-poll.json').response.preferences, batches
  };
  const calls = [], timers = new Set(), listeners = {};
  const autoClose = { setAttribute() {} };
  const document = {
    documentElement: { dataset: {}, style: { setProperty() {} } }, querySelectorAll: () => [],
    getElementById: id => id === 'center-auto-close' ? autoClose : null
  };
  const window = {
    __narutoInitialState: { ...snapshot, ...view(initial) },
    addEventListener: (event, fn) => { listeners[event] = fn; },
    webkit: { messageHandlers: { narutoCore: { postMessage: request => calls.push(structuredClone(request)) } } }
  };
  vm.runInNewContext(code, {
    window, document, console, MutationObserver: class { observe() {} },
    crypto: { getRandomValues: bytes => crypto.randomFillSync(bytes) },
    setTimeout(fn, ms) { fn.delay = ms; timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }
  });
  listeners.DOMContentLoaded();
  const api = window.naruto;
  return {
    calls, command: api.command, api, create: (name='合成档案') => api.command({type:"profile-create",name,serverNote:""}), select: id => api.command({type:'profile-select',id}), start: () => api.command({ type: 'profile-start' }), open: id => api.command({ type: 'profile-open', id }),
    app: api.state, autoClose: () => autoClose.onclick(),
    state: async () => (await api.state()).launch,
    timer(ms) {
      const active = [...timers].filter(fn => fn.delay === ms);
      assert.equal(active.length, 1);
      return active[0];
    },
    preferences: async () => (await api.state()).preferences,
    feedback: async () => (await api.state()).gameFeedback,
    notice: async () => (await api.state()).notice,
    toggle(id) { return api.command({ type: 'profile-toggle', id }); },
    all() { return api.command({ type: 'profiles-all' }); },
    clear() { return api.command({ type: 'profiles-clear' }); },
    region(value) { return api.command({ type: 'region', value }); },
    subscribe: api.onState,
    publish(batches, extras = {}) { return window.__narutoSnapshot({ ...snapshot, batches, ...view(extras) }); },
    snapshot(extras = {}) { return { ...snapshot, ...view(extras) }; },
    reply(index, value) { window.__narutoResponse(calls[index].id, { ok: true, value }); },
    fail(index, messageRef) { window.__narutoResponse(calls[index].id, { ok: false, messageRef }); },
    batch(index, ...items) { return { id: calls[index].payload.requestId, items }; },
    async timeout() {
      assert.equal(timers.size, 1);
      const [timer] = timers;
      timers.delete(timer);
      timer();
      await tick();
    }
  };
}

async function switchRegion(f, region) {
  const index = f.calls.length;
  const changed = f.region(region);
  await tick();
  const snapshot = f.snapshot({
    revision: 2,
    preferences: { ...f.snapshot().preferences, region }
  });
  f.reply(index, snapshot);
  await tick();
  f.reply(index + 1, snapshot);
  await changed;
}

test('each region retains independent selection, including explicit clear, across snapshots', async () => {
  const f = fixture();
  const switchTo = async value => {
    const index = f.calls.length;
    const changed = f.region(value);
    await tick();
    assert.equal(f.calls[index].command, 'preferences.patch');
    const snapshot = { revision: 2, canCreateProfile: true, profiles: [
      { id: 'br-1', region: 'br', name: '甲', identityNeedsConfirmation: false, cleanupStatus: null, cleanupStage: '', deleteBlockedReason: '' },
      { id: 'br-2', region: 'br', name: '乙', identityNeedsConfirmation: false, cleanupStatus: null, cleanupStage: '', deleteBlockedReason: '' },
      { id: 'br-3', region: 'br', name: '丙', identityNeedsConfirmation: false, cleanupStatus: 'pending', cleanupStage: '', deleteBlockedReason: '' },
      { id: 'cn-1', region: 'cn', name: '丁', identityNeedsConfirmation: false, cleanupStatus: null, cleanupStage: '', deleteBlockedReason: '' }
    ], selectedByRegion: { br: 'br-1', cn: 'cn-1' }, preferences: require('./fixtures/host-poll.json').response.preferences, batches: [] };
    f.reply(index, snapshot);
    await tick();
    assert.equal(f.calls[index + 1].command, 'snapshot');
    f.reply(index + 1, snapshot);
    await changed;
  };
  assert.deepEqual([...(await f.state()).selectedIds], ['br-1']);
  f.toggle('br-2');
  await switchTo('cn');
  assert.deepEqual([...(await f.state()).selectedIds], ['cn-1']);
  f.clear();
  await switchTo('br');
  assert.deepEqual([...(await f.state()).selectedIds], ['br-1', 'br-2']);
  await switchTo('cn');
  assert.deepEqual([...(await f.state()).selectedIds], []);
  f.publish([]);
  assert.deepEqual([...(await f.state()).selectedIds], []);
});

test('all selects every selectable profile and refuses to truncate over the batch limit', async () => {
  const f = fixture();
  f.all();
  assert.deepEqual([...(await f.state()).selectedIds], ['br-1', 'br-2']);
  f.clear();
  const profiles = Array.from({ length: 21 }, (_, i) => ({ id: `br-${i}`, region: 'br', name: `档案${i}` }));
  f.publish([], { profiles });
  f.all();
  assert.deepEqual([...(await f.state()).selectedIds], []);
  assert.equal(await f.notice(), msg('ui.launch_selection_limit_reached'));
  for (const profile of profiles.slice(0, 20)) f.toggle(profile.id);
  assert.equal((await f.state()).selectedIds.length, 20);
  f.toggle(profiles[20].id);
  assert.equal((await f.state()).selectedIds.length, 20);
  assert.equal(await f.notice(), msg('ui.launch_selection_limit_reached'));
});

test('cache clearing disables only the affected profile; cacheBusy alone does not', async () => {
  const f = fixture([], { profiles: [
    { id: 'br-1', region: 'br', name: '甲', runtimeStatus: 'idle' },
    { id: 'br-2', region: 'br', name: '乙', cacheBusy: true, runtimeStatus: 'idle' },
    { id: 'cn-1', region: 'cn', name: '丁' }
  ], gameCache: [{ profileId: 'br-1', status: 'clearing' }] });
  assert.deepEqual([...(await f.state()).selectedIds], []);
  f.toggle('br-1');
  f.toggle('br-2');
  assert.deepEqual([...(await f.state()).selectedIds], ['br-2']);
});

test('a removed selection is invalidated and does not return from a later stale default', async () => {
  const f = fixture();
  assert.deepEqual([...(await f.state()).selectedIds], ['br-1']);
  f.publish([], { profiles: [{ id: 'br-2', region: 'br', name: '乙' }] });
  assert.deepEqual([...(await f.state()).selectedIds], []);
  f.publish([], { profiles: [{ id: 'br-1', region: 'br', name: '甲' }] });
  assert.deepEqual([...(await f.state()).selectedIds], []);
});

test('confirmed profile creation only rereads after refresh failure and reports the saved state', async () => {
  const f = fixture();
  const create = f.create();
  assert.equal(f.calls[0].command, 'catalog.create');
  const saved = f.snapshot({ profiles: [
    { id: 'br-1', region: 'br', name: '甲' }, { id: 'br-2', region: 'br', name: '乙' },
    { id: 'br-3', region: 'br', name: '丙', cleanupStatus: 'pending' }, { id: 'cn-1', region: 'cn', name: '丁' },
    { id: 'br-new', region: 'br', name: '合成档案' }
  ] });
  f.reply(0, { id: 'br-new' });
  await tick();
  assert.equal(f.calls[1].command, 'snapshot');
  f.fail(1, 'offline');
  await create;
  assert.equal(await f.notice(), msg('ui.saved_refresh_pending'));

  const retry = f.create();
  assert.equal(f.calls[2].command, 'snapshot');
  f.reply(2, saved);
  await retry;
  assert.equal(f.calls.filter(call => call.command === 'catalog.create').length, 1);
  assert.equal(await f.notice(), '');
});

test('delayed profile selection cannot overwrite a later clear', async () => {
  const f = fixture();
  const selected = f.select('br-2');
  assert.equal(f.calls[0].command, 'catalog.select');
  f.clear();
  f.reply(0, { id: 'br-2' });
  await tick();
  assert.equal(f.calls[1].command, 'snapshot');
  f.reply(1, f.snapshot());
  await selected;
  assert.deepEqual([...(await f.state()).selectedIds], []);
});

test('profile selection reply updates its captured region after a server switch', async () => {
  const f = fixture();
  const selecting = f.select('br-2');
  const regionChange = f.region('cn');
  await tick();
  assert.equal(f.calls[1].command, 'preferences.patch');
  const cnSnapshot = f.snapshot({ revision: 2, preferences: { ...f.snapshot().preferences, region: 'cn' } });
  f.reply(1, cnSnapshot);
  await tick();
  f.reply(2, cnSnapshot);
  await regionChange;
  f.reply(0, { id: 'br-2' });
  await tick();
  assert.equal(f.calls[3].command, 'snapshot');
  f.reply(3, cnSnapshot);
  await selecting;
  assert.deepEqual([...(await f.state()).selectedIds], ['cn-1']);
  await switchRegion(f, 'br');
  assert.deepEqual([...(await f.state()).selectedIds], ['br-2']);
});

test('region preference writes serialize revisions and rejection rolls back to the latest snapshot', async () => {
  const f = fixture();
  const toCn = f.region('cn');
  await tick();
  assert.equal(f.calls[0].command, 'preferences.patch');
  const toBr = f.region('br');
  const cnSnapshot = f.snapshot({ preferences: { ...f.snapshot().preferences, region: 'cn' }, revision: 2 });
  f.reply(0, cnSnapshot);
  await tick();
  assert.equal(f.calls[1].command, 'snapshot');
  f.reply(1, cnSnapshot);
  await toCn;
  await tick();
  assert.equal(f.calls[2].command, 'preferences.patch');
  assert.equal(f.calls[2].payload.revision, 2);
  f.fail(2, msg('error.preferenceConflict'));
  await tick();
  assert.equal(f.calls[3].command, 'snapshot');
  f.reply(3, cnSnapshot);
  await assert.rejects(toBr);
  assert.equal((await f.state()).selectedIds.length, 1);
  assert.equal((await f.preferences()).region, 'cn');
});

test('launch receipt feedback remains attached to the region that submitted it', async () => {
  const f = fixture();
  const launch = f.start();
  const submittedId = f.calls[0].payload.requestId;
  await switchRegion(f, 'cn');
  f.reply(0, { id: submittedId, items: [ready('br-1')] });
  assert.equal(await launch, true);
  assert.equal((await f.state()).phase, 'idle');
  await switchRegion(f, 'br');
  assert.equal((await f.state()).phase, 'accepted');
  assert.equal((await f.state()).notice, '');
  assert.equal(await f.notice(), '');
});

test('lobby and picker share a lock and reject hidden or cleaning profiles', async () => {
  const f = fixture();
  const launch = f.start();
  assert.equal((await f.state()).phase, 'submitting');
  assert.equal(await f.start(), false);
  assert.equal(await f.open('br-2'), false);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].payload.requestId, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  f.reply(0, f.batch(0, ready('br-1')));
  assert.equal(await launch, true);
  assert.equal(await f.open('cn-1'), false);
  assert.equal(await f.open('br-3'), false);
  const picker = f.open('br-2');
  assert.equal(await f.start(), false);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1].payload.profileIds, ['br-2']);
  assert.notEqual(f.calls[0].payload.requestId, f.calls[1].payload.requestId);
  f.reply(1, f.batch(1, ready('br-2')));
  assert.equal(await picker, true);
});

test('pending takeover blocks only that account across refresh and a fresh WebView', async () => {
  const f = fixture();
  const launch = f.start();
  const receipt = f.batch(0, pending('br-1'));
  f.reply(0, receipt);
  assert.equal(await launch, false);
  assert.equal((await f.state()).phase, 'pending');
  for (const page of [f, fixture([receipt])]) {
    page.publish([receipt]);
    assert.equal(await page.start(), false);
    assert.equal(await page.open('br-1'), false);
    const other = page.open('br-2'), index = page.calls.length - 1;
    assert.deepEqual(page.calls[index].payload.profileIds, ['br-2']);
    page.reply(index, page.batch(index, ready('br-2')));
    assert.equal(await other, true);
    page.publish([{ id: receipt.id, items: [ready('br-1')] }]);
    const fresh = page.start();
    assert.notEqual(page.calls[index + 1].payload.requestId, receipt.id);
    page.reply(index + 1, page.batch(index + 1, ready('br-1')));
    assert.equal(await fresh, true);
  }
});

test('partial and full refusals retain the reason and retry only refused items', async () => {
  const f = fixture();
  f.toggle('br-2');
  const first = f.start();
  assert.deepEqual(f.calls[0].payload.profileIds, ['br-1', 'br-2']);
  const receipt = f.batch(0, pending('br-1'), cleaning('br-2'));
  f.reply(0, receipt);
  assert.equal(await first, false);
  const partial = await f.state();
  assert.deepEqual([...partial.selectedIds], ['br-2']);
  assert.deepEqual([...partial.pendingIds], ['br-1']);
  f.publish([{ id: receipt.id, items: [ready('br-1'), cleaning('br-2')] }]);
  assert.equal((await f.state()).phase, 'partial');
  assert.match(resolveText((await f.state()).notice), /乙.*正在清理缓存/);
  const retry = f.start();
  assert.deepEqual(f.calls[1].payload.profileIds, ['br-2']);
  f.reply(1, f.batch(1, cleaning('br-2')));
  assert.equal(await retry, false);
  assert.equal((await f.state()).phase, 'rejected');
  const recovered = f.start();
  assert.deepEqual(f.calls[2].payload.profileIds, ['br-2']);
  assert.equal(new Set(f.calls.map(c => c.payload.requestId)).size, 3);
  f.reply(2, f.batch(2, ready('br-2')));
  assert.equal(await recovered, true);
});

for (const code of [
  'error.hostStopping', 'ui.host_identity_or_window_is_not_ready', 'ui.request_id_was_reused',
  'ui.invalid_launch_parameters_or_reconciliation_state', 'update.in_progress'
]) {
  test(`an explicit ${code} refusal shows its reason and releases both launch paths`, async () => {
    const f = fixture();
    const first = f.start();
    f.fail(0, msg(code));
    await tick();
    assert.equal(f.calls.length, 1, 'pre-commit refusals do not need a receipt lookup');
    assert.equal(await first, false);
    assert.equal((await f.state()).phase, 'failed');
    assert.equal((await f.state()).notice, msg(code));
    const retry = f.open('br-1');
    assert.equal(f.calls[1].command, 'batch.start');
    assert.notEqual(f.calls[1].payload.requestId, f.calls[0].payload.requestId);
    f.reply(1, f.batch(1, ready('br-1')));
    assert.equal(await retry, true);
  });
}

test('an unready host snapshot explains the lock and recovery enables launch', async () => {
  const f = fixture();
  f.publish([], { reconciling: true });
  assert.equal(resolveText((await f.state()).notice), '宿主身份或窗口未就绪');
  assert.equal(await f.start(), false);
  assert.equal(await f.open('br-1'), false);
  assert.equal(f.calls.length, 0);
  f.publish([], { reconciling: false });
  const first = f.start();
  f.reply(0, f.batch(0, ready('br-1')));
  assert.equal(await first, true);
});

test('a dropped reply triggers immediate lookup and ignores a stale response', async () => {
  const f = fixture();
  const first = f.start();
  await f.timeout();
  assert.equal(f.calls[1].command, 'batch.get');
  assert.equal(f.calls[1].payload.id, f.calls[0].payload.requestId);
  assert.equal(await f.open('br-2'), false);
  f.reply(1, { found: true, batch: f.batch(0, ready('br-1')) });
  assert.equal(await first, true);
  f.reply(0, f.batch(0, pending('br-1')));
  assert.equal((await f.state()).phase, 'accepted');
  assert.equal(f.calls.length, 2);
});

test('an absent receipt only permits an explicit retry with the same identity', async () => {
  const f = fixture();
  const first = f.start();
  await f.timeout();
  f.reply(1, { found: false });
  assert.equal(await first, false);
  assert.equal((await f.state()).phase, 'unknown');
  const retry = f.start();
  assert.equal(f.calls[2].command, 'batch.get');
  f.reply(2, { found: false });
  await tick();
  assert.deepEqual(f.calls[3].payload, f.calls[0].payload);
  f.reply(3, f.batch(3, ready('br-1')));
  assert.equal(await retry, true);
});

// Center refreshes the targeted snapshot after batch.start, even on failure.
// A visible receipt from either path resolves the request without a takeover.
for (const source of ['batch.get', 'snapshot', 'retry']) {
  test(`a write error stays unresolved until an all-rejected receipt arrives via ${source}`, async () => {
    const f = fixture();
    const first = f.start();
    const { requestId } = f.calls[0].payload;
    const rejected = f.batch(0, { profileId: 'br-1', status: 'rejected', accepted: false, reason: 'unknown-profile' });
    f.fail(0, msg('ui.read_or_write_incomplete_original_data_was'));
    await tick();
    assert.equal(f.calls[1].command, 'batch.get');
    assert.equal(f.calls[1].payload.id, requestId);
    f.publish(source === 'snapshot' ? [rejected] : []);
    f.reply(1, source === 'batch.get' ? { found: true, batch: rejected } : { found: false });
    assert.equal(await first, false);
    assert.equal(f.calls.length, 2);

    if (source === 'retry') {
      const state = await f.state();
      assert.equal(state.phase, 'unknown');
      assert.equal(state.notice, msg('launch.unknown'));
      assert.equal(state.requestId, requestId);
      assert.equal(state.blocked, false);
      assert.deepEqual([...state.selectedIds], ['br-1']);
      assert.deepEqual([...state.pendingIds], []);
      const retry = f.start();
      assert.equal(f.calls[2].command, 'batch.get');
      assert.equal(f.calls[2].payload.id, requestId);
      f.reply(2, { found: false });
      await tick();
      assert.equal(f.calls[3].command, 'batch.start');
      assert.deepEqual(f.calls[3].payload, f.calls[0].payload);
      f.reply(3, rejected);
      assert.equal(await retry, false);
      assert.equal(f.calls.length, 4);
    }

    const result = await f.state();
    assert.equal(result.phase, 'rejected');
    assert.equal(result.requestId, requestId);
    assert.equal(resolveText(result.notice), '未接管：甲（档案不存在或正在清理）');
    assert.deepEqual([...result.pendingIds], []);
    assert.deepEqual([...result.selectedIds], ['br-1']);
  });
}

test('changing the selection checks the old receipt first and a failed query never replays', async () => {
  const f = fixture();
  const first = f.start();
  await f.timeout();
  await f.timeout();
  assert.equal(await first, false);
  const blocked = f.open('br-2');
  f.fail(2, 'offline');
  assert.equal(await blocked, false);
  assert.equal((await f.state()).phase, 'unknown');
  const retry = f.open('br-2');
  assert.deepEqual(f.calls.slice(1).map(c => c.command), ['batch.get', 'batch.get', 'batch.get']);
  assert(f.calls.slice(1).every(c => c.payload.id === f.calls[0].payload.requestId));
  f.reply(3, { found: true, batch: f.batch(0, ready('br-1')) });
  await tick();
  assert.deepEqual(f.calls[4].payload.profileIds, ['br-2']);
  assert.notEqual(f.calls[4].payload.requestId, f.calls[0].payload.requestId);
  f.reply(4, f.batch(4, ready('br-2')));
  assert.equal(await retry, true);
});

test('a late snapshot resolves a missing receipt without relaunching the old selection', async () => {
  const f = fixture();
  const first = f.start();
  await f.timeout();
  await f.timeout();
  await first;
  const retry = f.start();
  f.publish([f.batch(0, ready('br-1'))]);
  f.reply(2, { found: false });
  assert.equal(await retry, true);
  assert.equal(f.calls.length, 3);
});

test('only a ready renderer can acknowledge a complete snapshot for idle reuse', async () => {
  const f = fixture();
  assert.equal(f.publish([]), false);
  let renders = 0;
  const unsubscribe = f.subscribe(() => { renders++; });
  assert.equal(f.publish([]), true);
  assert.equal(f.publish([], { hostPID: 18, centerIntent: { id: 'open', page: 'settings' } }), true);
  assert.equal((await f.app()).settingsOpen, true);
  assert.equal(renders, 2);
  assert.equal(f.publish([], { revision: -1 }), false);
  const write = f.create();
  assert.equal(f.publish([]), false);
  f.fail(0, 'offline');
  await tick();
  f.reply(1, f.snapshot());
  await assert.rejects(write);
  unsubscribe();
  assert.equal(f.publish([]), false);
});

test('an older pending batch outside the snapshot window is checked before release', async () => {
  const f = fixture();
  f.subscribe(() => {});
  const first = f.start();
  f.reply(0, f.batch(0, pending('br-1')));
  await first;
  assert.equal(f.publish([]), false);
  assert.equal(f.publish([]), false);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].command, 'batch.get');
  assert.equal(f.calls[1].payload.id, f.calls[0].payload.requestId);
  assert.equal(await f.start(), false);
  f.fail(1, 'offline');
  await tick();
  assert.equal(await f.start(), false);
  assert.equal(f.publish([]), false);
  f.reply(2, { found: true, batch: f.batch(0, ready('br-1')) });
  await tick();
  assert.equal(f.publish([]), true);
  const fresh = f.start();
  assert.notEqual(f.calls[3].payload.requestId, f.calls[0].payload.requestId);
  f.reply(3, f.batch(3, ready('br-1')));
  assert.equal(await fresh, true);
});

test('a fresh WebView respects pending profiles missing from the bounded receipt list', async () => {
  const otherBatches = Array.from({ length: 16 }, (_, i) => ({ id: String(i), items: [ready('br-2')] }));
  const f = fixture(otherBatches, { profiles: [
    { id: 'br-1', region: 'br', name: '甲', runtimeStatus: 'pending' },
    { id: 'br-2', region: 'br', name: '乙', runtimeStatus: 'ready' }
  ] });
  assert.deepEqual([...((await f.state()).pendingIds)], ['br-1']);
  assert.equal(await f.start(), false);
  assert.equal(await f.open('br-1'), false);
  assert.equal(f.calls.length, 0);
  const other = f.open('br-2');
  f.reply(0, f.batch(0, ready('br-2')));
  assert.equal(await other, true);
  f.publish(otherBatches, { profiles: [{ id: 'br-1', region: 'br', name: '甲', runtimeStatus: 'ready' }] });
  const launch = f.start();
  assert.deepEqual(f.calls[1].payload.profileIds, ['br-1']);
  f.reply(1, f.batch(1, ready('br-1')));
  assert.equal(await launch, true);
});

test('pending discovery preserves the request and a confirmed creation survives a failed refresh', async () => {
  const f=fixture([], {revision:9});
  f.subscribe(() => {});
  const created=f.create();
  assert.equal(f.calls[0].command,'catalog.create');
  f.fail(0,msg('error.slotsPending'));
  await tick();
  await f.timeout();
  assert.deepEqual(f.calls[1].payload,f.calls[0].payload);
  f.reply(1,{id:'br-4'});
  await tick();
  assert.equal(f.calls[2].command,'snapshot');
  f.fail(2,msg('ui.message_too_large'));
  await created;
  assert.equal(f.publish([], {revision:9}), false);
  assert.equal(f.calls.length,3);
  const retry=f.create();
  assert.equal(f.calls[3].command,'snapshot');
  f.reply(3,f.snapshot({revision:10}));
  await retry;
  assert.equal(f.publish([], {revision:10}), true);
  assert.equal(f.calls.length,4);
});

test('capacity refusal remains visible after lookup, but a committed batch wins', async () => {
  for (const found of [true,false]) {
    const f = fixture();
    const launch = f.start();
    f.fail(0,msg('ui.message_too_large'));
    await tick();
    assert.equal(f.calls[1].command,'batch.get');
    f.reply(1,found ? {found,batch:f.batch(0,ready('br-1'))} : {found});
    assert.equal(await launch,found);
    const state=await f.state();
    assert.equal(state.phase,found?'accepted':'failed');
    if (!found) assert.equal(state.notice,msg('ui.message_too_large'));
    assert.equal(f.calls.length,2);
  }
});


test('Center rejects commands from other roles and malformed edits before posting', async () => {
  const f = fixture();
  for (const input of [{ type: 'host.poll' }, { type: 'close', id: 'a' }, { type: 'profile-update' },
    { type: 'region', value: 'unknown' }, { type: 'game-speed', value: 1 }, null]) {
    await assert.rejects(f.command(input), /command_or_role_is_not_available/);
  }
  assert.equal(f.calls.length, 0);
});

test('unknown and contradictory receipt states cannot unblock or confirm a launch', async () => {
  for (const item of [{ ...ready('br-1'), status: 'future' }, { ...pending('br-1'), accepted: true },
    { profileId: 'br-1', status: 'ready' }]) {
    const f = fixture();
    const start = f.start();
    f.reply(0, f.batch(0, item));
    await tick();
    assert.equal(f.calls[1].command, 'batch.get');
    f.reply(1, { found: true, batch: f.batch(0, item) });
    assert.equal(await start, false);
    assert.equal((await f.state()).phase, 'unknown');
    f.publish([f.batch(0, item)]);
    assert.equal((await f.state()).phase, 'unknown');
    f.publish([f.batch(0, ready('br-1'))]);
    assert.equal((await f.state()).phase, 'accepted');
  }
});


test('retired password methods and commands cannot reach Core', async () => {
  const f = fixture();
  for (const method of ['credentials', 'credentialSites', 'addCredential', 'reveal', 'edit', 'remove']) {
    assert.equal(f.api[method], undefined);
  }
  for (const type of ['save-password', 'dismiss-prompt']) await assert.rejects(f.command({ type }));
  assert.equal(f.calls.length, 0);
});

test('legacy title color is readable but the retired control cannot write it', async () => {
  for (const titleBarColor of [null, '#234567']) {
    const preferences = { ...require('./fixtures/host-poll.json').response.preferences, titleBarColor };
    const f = fixture([], { preferences });
    assert.equal((await f.preferences()).titleBarColor, titleBarColor);
    await assert.rejects(f.command({ type: 'title-color', value: '#ff0000' }));
    assert.equal(f.calls.length, 0);
    assert.equal((await f.preferences()).titleBarColor, titleBarColor);
  }
});

test('game feedback follows persisted changes against a running game window', async () => {
  const f = fixture();
  const start = await f.preferences();
  const runtime = { cacheOnly: false, preferences: start, flash: '34',
    localizationActive: false, assistsActive: false, speedActive: false };
  const running = { hostPID: 42, runtime };
  const changes = { ...start, localization: true, assistsEnabled: true, gameSpeed: true };
  for (const partial of [{}, { hostPID: 42 }, { ...running, hostPID: 0 },
    { ...running, hostStopping: true }, { ...running, reconciling: true },
    { ...running, runtime: { ...runtime, cacheOnly: true } }, { ...running, runtime: { flash: '34' } }]) {
    f.publish([], { ...partial, preferences: changes });
    assert.equal(await f.feedback(), undefined);
  }
  for (const [patch, expected] of [
    [{localization:true}, ['localization']], [{assistsEnabled:true}, ['assistsEnabled']],
    [{gameSpeed:true}, ['gameSpeed']], [{flash:'31'}, ['flash']],
    [changes, ['localization','assistsEnabled','gameSpeed']],
    [{...changes, flash:'31'}, ['localization','assistsEnabled','flash']],
    [{...changes, localization:false}, ['assistsEnabled','gameSpeed']]
  ]) {
    f.publish([], { ...running, preferences: { ...start, ...patch } });
    assert.deepEqual([...(await f.feedback()).restart], expected);
    f.publish([], running);
    assert.deepEqual([...(await f.feedback()).restart], []);
  }
  f.publish([], { ...running, preferences: { ...start, quality: 'low', muted: true, cnEntry: 'official' } });
  assert.deepEqual([...(await f.feedback()).restart], []);
  const reopened = { ...runtime, preferences: changes, localizationActive: true, assistsActive: true,
    assists: { bridge: false, modules: [{ state: 'ready' }],
      extraResources: [{ moduleId: 'game-speed-v1', state: 'accepted' }] }, speedActive: true };
  f.publish([], { hostPID: 43, preferences: changes, runtime: reopened });
  assert.deepEqual([...(await f.feedback()).restart], []);
  assert.equal((await f.feedback()).unavailable, '');
  const speedOnly = { ...reopened, assists: { ...reopened.assists, bridge: true, modules: [] } };
  f.publish([], { hostPID: 43, preferences: changes, runtime: speedOnly });
  assert.match(resolveText((await f.feedback()).unavailable), /辅助脚本/);
  f.publish([], { hostPID: 43, preferences: { ...changes, assistsEnabled: false }, runtime: speedOnly });
  assert.deepEqual([...(await f.feedback()).restart], []);
  f.publish([], { hostPID: 43, runtime: reopened });
  assert.deepEqual([...(await f.feedback()).restart], ['localization','assistsEnabled','gameSpeed']);
  f.publish([], { ...running, preferences: changes, runtime: { ...runtime, preferences: changes, assistsActive: true, assists: null } });
  assert.deepEqual([...(await f.feedback()).restart], []);
  assert.match(resolveText((await f.feedback()).unavailable), /巴西服汉化.*辅助脚本.*游戏变速/);
  f.publish([], { ...running, preferences: { ...start, gameSpeed: true, flash: '31' },
    runtime: { ...runtime, flash: '31', preferences: { ...start, flash: '31' } } });
  assert.deepEqual([...(await f.feedback()).restart], []);
  assert.equal((await f.feedback()).unavailable, '');
  f.publish([], running);
  const failed = f.command({ type: 'game-speed', value: true });
  await tick();
  f.fail(0, 'ui.operation_incomplete');
  await tick();
  f.reply(1, f.snapshot(running));
  await assert.rejects(failed);
  assert.deepEqual([...(await f.feedback()).restart], []);
});

test('one multi-account acknowledgement per request, even after refresh, language or page changes', async () => {
  const f = fixture();
  await f.toggle('br-2');
  const start = f.start();
  f.reply(0, f.batch(0, ready('br-1'), pending('br-2')));
  await start;
  assert.equal((await f.state()).notice, msg('ui.starting_selected_accounts'));
  const success = f.batch(0, ready('br-1'), ready('br-2'));
  f.publish([success]);
  assert.equal(resolveText((await f.state()).notice), '已启动 2 个账号');
  assert.equal(await f.notice(), '');
  const fade = f.timer(4750);
  f.publish([success], {preferences:{...await f.preferences(), language:'pt-BR'}});
  assert.equal(f.timer(4750), fade);
  await f.timeout();
  assert.equal((await f.state()).success, 'fading');
  f.timer(250);
  await f.timeout();
  f.publish([success]);
  assert.equal((await f.state()).notice, '');

  const next = f.start();
  const receipt = f.batch(1, ready('br-1'), ready('br-2'));
  f.reply(1, receipt);
  await next;
  assert.equal((await f.state()).success, 'visible');
  f.publish([receipt], {centerIntent:{id:'settings', page:'settings'}});
  assert.equal((await f.app()).settingsOpen, true);
  assert.equal(await f.notice(), '');
  await f.command({type:'home'});
  f.publish([receipt]);
  assert.equal((await f.state()).notice, '');
});

test('a late success cannot replay from settings or erase a later refusal or host failure', async () => {
  const f = fixture();
  await f.toggle('br-2');
  const start = f.start();
  await f.command({type:'settings'});
  f.reply(0, f.batch(0, ready('br-1'), ready('br-2')));
  await start;
  await f.command({type:'home'});
  assert.equal((await f.state()).notice, '');
  const next = f.start();
  f.reply(1, f.batch(1, ready('br-1'), ready('br-2')));
  await next;
  const stale = f.timer(4750);
  f.publish([f.batch(1, ready('br-1'), {...ready('br-2'), status:'failed', reason:'fixture failure'})]);
  stale();
  assert.match(resolveText((await f.state()).notice), /乙.*fixture failure/);
  const retry = f.start();
  f.reply(2, f.batch(2, ready('br-1'), cleaning('br-2')));
  await retry;
  await f.command({type:'settings'});
  assert.equal(await f.notice(), '');
  await f.command({type:'home'});
  stale();
  assert.match(resolveText((await f.state()).notice), /已启动 1 个账号.*乙.*正在清理缓存/);
  assert.deepEqual([...(await f.state()).selectedIds], ['br-2']);
});

test('CN entry feedback requires a changed, confirmed save and cannot replace a refresh retry', async () => {
  const f = fixture();
  await f.command({type:'settings'});
  const entry = value => f.command({type:'cn-entry', value});
  const saved = cnEntry => f.snapshot({preferences:{...f.snapshot().preferences,cnEntry}});
  async function save(value) {
    const i = f.calls.length, operation = entry(value);
    f.reply(i, saved(value));
    await tick();
    f.reply(i+1, saved(value));
    await operation;
  }
  await save('qq');
  assert.equal((await f.app()).entryNotice, undefined);
  await save('official');
  const stale = f.timer(4750);
  f.publish([], saved('official'));
  assert.equal(f.timer(4750), stale);
  await save('qq');
  stale();
  assert.equal((await f.app()).entryNotice, 'visible');
  await f.timeout();
  const end = f.timer(250);
  await save('official');
  end();
  assert.equal((await f.app()).entryNotice, 'visible');
  const blocked = entry('qq');
  f.fail(8, 'fixture-save-blocked');
  await tick();
  f.reply(9, saved('official'));
  await assert.rejects(blocked);
  assert.equal((await f.app()).entryNotice, undefined);
  const pending = entry('qq');
  f.reply(10, saved('qq'));
  await tick();
  f.fail(11, 'offline');
  await pending;
  assert.equal((await f.app()).entryNotice, undefined);
  assert.equal((await f.app()).refreshPending, true);
  assert.equal(await f.notice(), msg('ui.saved_refresh_pending'));
  const retry = f.command({type:'profiles-retry'});
  f.reply(12, saved('qq'));
  await retry;
  assert.equal((await f.app()).refreshPending, false);
  assert.equal((await f.app()).entryNotice, undefined);
});

test('settings errors stay out of launch feedback and clear on successful recovery', async () => {
  const f = fixture();
  const start = f.start();
  f.reply(0, f.batch(0, {profileId:'br-1', status:'interrupted', accepted:false}));
  await start;
  assert.equal(resolveText((await f.state()).notice), '启动未完成，请重试 · 甲');
  await f.command({type:'settings'});
  const blocked = f.autoClose();
  f.fail(1, 'fixture-save-blocked');
  await tick();
  f.reply(2, f.snapshot());
  await blocked;
  assert.equal(await f.notice(), 'fixture-save-blocked');
  await f.command({type:'home'});
  assert.equal(await f.notice(), '');
  assert.match(resolveText((await f.state()).notice), /甲/);
  await f.command({type:'settings'});
  const retry = f.autoClose();
  f.reply(3, f.snapshot());
  await tick();
  f.reply(4, f.snapshot());
  await retry;
  assert.equal(await f.notice(), '');
  f.publish([], {revision:-1});
  assert.equal(await f.notice(), msg('ui.operation_incomplete'));
  f.publish([]);
  assert.equal(await f.notice(), '');
});

test('session clear needs explicit acceptance from Core and defaults to cache alone', async () => {
  for (const choice of [undefined, true]) for (const supported of [false, true]) {
    const f = fixture();
    const command = f.command({ type: 'cache-clear', id: 'br-1', clearLoginSession: choice });
    await tick();
    assert.equal(f.calls[0].payload.clearLoginSession, choice ?? false);
    const row = { profileId: 'br-1', status: 'clearing', ...(supported && { clearLoginSession: choice ?? false }) };
    f.reply(0, f.snapshot({ gameCache: [row] }));
    await tick();
    f.reply(1, f.snapshot({ gameCache: [row] }));
    if (choice && !supported) await assert.rejects(command);
    else await command;
  }
});
