const { attachTaskQueue, loadTaskQueue, loadHostModule } = require('./helpers/host-task-queue.cjs');
const TaskQueue = loadTaskQueue();
const { createHostToolbar } = loadHostModule('host-toolbar');
const test = require('node:test');
const assert = require('node:assert/strict');

function fixture(operation, tabs = [], options = {}) {
  const calls = [];
  const task = { operationId: 'op', profileId: 'br-1', tabId: 'old', status: 'ready' };
  const wc = { send: (_channel, value) => { ctx.state = value; } };
  const ctx = {
    loginPages: new Map(), hostShutdown: { stopping: false, state: 'running' },
    win: { webContents: wc, isDestroyed: () => false }, prefs: {}, passwordSave: {},
    tasks: new Map([['op', task]]), recoveryQueue: [], fixture: false,
    speed: { applySpeed() {}, toolbarState: () => ({ available: false, rate: 1, allowRaise: false }) },
    games: { tabs, layout() {}, refresh: id => calls.push('reload:' + id) },
    login: {
      operation, hide() {}, focus: () => calls.push('native-focus'),
      refresh: () => calls.push('login-refresh'),
      completeRecovery(id) { calls.push('complete:' + id); return true; },
      cancelRecovery: async id => calls.push('cancel:' + id),
    },
    navigation: {
      isLoginForeground: () => !ctx.games.active,
      selectGame: id => calls.push('game:' + id), selectLogin: id => calls.push('login:' + id),
    },
    executeNext: () => calls.push('execute'),
    ...options,
  };
  attachTaskQueue(ctx, TaskQueue);
  const toolbar = createHostToolbar(ctx);
  const run = (type, id) => toolbar.handler({ sender: wc }, { type, id });
  return { ctx, calls, toolbar, run };
}

test('toolbar rejects other senders, unknown commands, missing and spurious identities', async () => {
  const { toolbar, calls, run } = fixture();
  await assert.rejects(toolbar.handler({ sender: {} }, { type: 'focus', id: 'old' }));
  for (const args of [['profile-delete', 'old'], ['unknown'], ['focus'], ['cancel', 3], ['refresh', 'old']]) {
    await assert.rejects(run(...args));
  }
  assert.deepEqual(calls, []);
});

test('recovery account reopens native login instead of focusing original game', async () => {
  const f = fixture({ profileId: 'br-1', stage: 'login', tabId: 'login' }, [{ id: 'old', profileId: 'br-1' }]);
  await f.run('focus', 'op');
  assert.deepEqual(f.calls, ['login:login', 'native-focus']);
});
test('recovery account focuses candidate when it exists', async () => {
  const f = fixture({ profileId: 'br-1', stage: 'confirming', tabId: 'new', candidateId: 'new' },
    [{ id: 'old', profileId: 'br-1' }, { id: 'new', profileId: 'br-1' }]);
  await f.run('focus', 'op');
  assert.deepEqual(f.calls, ['game:new']);
});
test('ordinary tab resolves the current instance even when receipt tabId is stale', async () => {
  const f = fixture(undefined, [{ id: 'current', profileId: 'br-1' }]);
  await f.run('focus', 'op');
  assert.deepEqual(f.calls, ['game:current']);
});
test('candidate stays visible during confirmation and its controls follow only the foreground candidate', () => {
  const { ctx, toolbar } = fixture({ profileId: 'br-1', stage: 'confirming', candidateId: 'new', tabId: 'new' });
  ctx.games.activeId = 'other';
  toolbar.paint();
  assert.equal(ctx.games.hidden, false);
  assert.equal(ctx.state.recovery, null);
  ctx.games.activeId = 'new';
  toolbar.paint();
  assert.equal(ctx.state.recovery.candidateId, 'new');
});

test('runtime events settle only finished recoveries and advance once', async () => {
  for (const [awaiting, operation, recovery, release] of [
    [false, undefined, true, true], [true, undefined, true, false],
    [false, { stage: 'confirming' }, true, false], [false, undefined, false, false],
  ]) {
    const { ctx, calls, toolbar } = fixture(operation, [], {
      executing: { profileId: 'br-1' }, executingRecovery: recovery, recoveryAwait: awaiting,
    });
    ctx.login.busy = !!operation;
    toolbar.runtimeChanged();
    toolbar.runtimeChanged();
    await Promise.resolve();
    assert.equal(ctx.taskQueue.active === undefined, release);
    assert.equal(calls.length, release ? 1 : 0);
  }
});

function refreshFixture(operation, active) {
  const f = fixture(operation, active ? [active] : [], {
    executing: { operationId: 'op', profileId: 'br-1', status: 'ready' }, executingRecovery: true, recoveryAwait: false,
  });
  Object.assign(f.ctx.games, { active, activeId: active?.id });
  return f;
}

test('refresh targets foreground game while another account is logging in', async () => {
  const f = refreshFixture({ stage: 'login', profileId: 'br-2', tabId: 'login' }, { id: 'A', region: 'br' });
  await f.run('refresh');
  assert.deepEqual(f.ctx.recoveryQueue, ['A']);
  assert.equal(f.calls.includes('login-refresh'), false);
  await f.run('refresh');
  assert.equal(f.ctx.recoveryQueue.length, 1);
});
test('foreground login refreshes in place and CN keeps ordinary reload', async () => {
  const a = refreshFixture({ stage: 'login', tabId: 'login' });
  await a.run('refresh');
  assert.deepEqual(a.calls, ['login-refresh']);
  const b = refreshFixture(undefined, { id: 'cn', region: 'cn' });
  await b.run('refresh');
  assert.deepEqual(b.calls, ['reload:cn']);
});
test('loading and confirming candidates and original cannot requeue recovery', async () => {
  for (const stage of ['loading', 'confirming']) for (const original of [false, true]) {
    const f = refreshFixture({ stage, originalId: 'old', candidateId: 'new', tabId: 'new' },
      { id: original ? 'old' : 'new', region: 'br', ...(!original ? { recoveryStage: stage } : {}) });
    await f.run('refresh');
    assert.deepEqual(f.ctx.recoveryQueue, []);
  }
});
test('confirmation actions reject background and stale candidate identities', async () => {
  for (const type of ['complete', 'cancel-recovery']) {
    const operation = { stage: 'confirming', profileId: 'br-1', tabId: 'new', candidateId: 'new' };
    const f = refreshFixture(operation, { id: 'other', region: 'br' });
    await f.run(type, 'new');
    assert.equal(f.calls.length, 0);
    f.ctx.games.activeId = 'new';
    await f.run(type, 'stale');
    assert.equal(f.calls.length, 0);
    await f.run(type, 'new');
    assert.equal(f.calls[0], type === 'complete' ? 'complete:new' : 'cancel:new');
  }
});
test('recovery runtime binds candidate state and returns to original after cancellation', () => {
  for (const stage of ['loading', 'confirming']) {
    const task = { operationId: 'op', profileId: 'br-1', status: 'ready', tabId: 'old', recoveryOriginalId: 'old' };
    const { ctx, toolbar } = fixture({ profileId: 'br-1', stage, tabId: 'new' },
      [{ id: 'old', profileId: 'br-1', state: 'ready' }, { id: 'new', profileId: 'br-1', state: 'loading' }],
      { executing: task, tasks: new Map([['op', task]]) });
    toolbar.runtimeChanged();
    assert.equal(task.tabId, 'new');
    assert.equal(task.status, stage === 'loading' ? 'loading' : 'ready');
    ctx.login.operation = undefined;
    ctx.games.tabs.pop();
    toolbar.runtimeChanged();
    assert.equal(task.tabId, 'old');
    assert.equal(task.status, 'ready');
  }
});

test('new notices replace old timers and all expire after five seconds', () => {
  let now = 0, seq = 0;
  const timers = new Map();
  const clock = {
    setTimeout(fn, delay) { const id = ++seq; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const toolbar = loadHostModule('host-toolbar', {}, clock).createHostToolbar(fixture().ctx);
  const advance = ms => {
    now += ms;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  };
  toolbar.report('已静音', 'info');
  advance(4999); assert.equal(toolbar.notice, '已静音');
  advance(1); assert.equal(toolbar.notice, '');
  toolbar.report('已保存', 'info');
  toolbar.report('保存失败', 'error');
  advance(4999);
  assert.equal(toolbar.notice, '保存失败');
  assert.equal(toolbar.noticeKind, 'error');
  toolbar.clearNotice('connection');
  assert.equal(toolbar.notice, '保存失败');
  advance(1); assert.equal(toolbar.notice, '');
});

test('cancelled recovery waits for candidate teardown before releasing ownership', () => {
  const task = { operationId: 'op', profileId: 'br-1', tabId: 'candidate', status: 'ready', recoveryOriginalId: 'original' };
  const { ctx, toolbar } = fixture(undefined, [{ id: 'original', state: 'failed' }, { id: 'candidate', state: 'ready' }],
    { executing: task, executingRecovery: true, recoveryAwait: false, tasks: new Map([['op', task]]) });
  ctx.login.busy = true;
  toolbar.runtimeChanged();
  assert.equal(ctx.taskQueue.active, task);
  assert.equal(task.recoveryOriginalId, 'original');
  ctx.games.tabs.pop();
  ctx.login.busy = false;
  toolbar.runtimeChanged();
  assert.equal(task.tabId, 'original');
  assert.equal(ctx.taskQueue.active, undefined);
  assert.equal(task.status, 'failed');
});
