const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const outdir = path.join(root, '.test-artifacts/exit-guard-tests');
buildSync({
  entryPoints: ['exit-guard', 'shutdown'].map(name => path.join(root, 'src/prototype/host', name + '.ts')),
  outdir, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', target: 'node12',
});
const { createExitGuard } = require(path.join(outdir, 'exit-guard.cjs'));
const { confirmGameExit, createShutdown } = require(path.join(outdir, 'shutdown.cjs'));

test('the 60 second fallback only applies to a save that is still pending', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const exits = [];
  const guard = createExitGuard(() => exits.push(state));
  let state;
  for (state of ['running', 'confirming', 'save-failed', 'closed']) {
    guard.arm(() => state);
    t.mock.timers.tick(60_000);
    assert.deepEqual(exits, []);
  }
  state = 'saving';
  guard.arm(() => state);
  t.mock.timers.tick(59_999);
  assert.deepEqual(exits, []);
  t.mock.timers.tick(1);
  assert.deepEqual(exits, ['saving']);
});

test('clearing and re-arming a save never leave an earlier deadline active', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let exits = 0;
  const guard = createExitGuard(() => exits++);
  guard.arm(() => 'saving');
  guard.clear();
  t.mock.timers.tick(60_000);
  assert.equal(exits, 0);
  guard.arm(() => 'saving');
  t.mock.timers.tick(30_000);
  guard.arm(() => 'saving');
  t.mock.timers.tick(30_000);
  assert.equal(exits, 0);
  t.mock.timers.tick(30_000);
  assert.equal(exits, 1);
});

function fixture(t, overrides) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [], polls = [], reports = [];
  const host = createShutdown({
    confirmExit: () => undefined,
    poll: () => polls.push([host.state, host.stopping]),
    stopPolling: () => events.push('stop'),
    prepareExit: async () => events.push('prepare'),
    saveSessions: async () => events.push('save'),
    acknowledgeExit: async () => events.push('host.closed'),
    exit: () => events.push('exit'),
    paint() {},
    showSaveFailure: () => events.push('retry offered'),
    sendUpdateHandoff: async phase => reports.push(phase),
    ...overrides,
  });
  return { host, polls, events, reports };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('a long update confirmation shares one dialog and cancellation resumes polling for work', async t => {
  const dialog = Promise.withResolvers();
  const progress = Promise.withResolvers();
  let dialogs = 0;
  const { host, events, polls, reports } = fixture(t, {
    confirmExit() { dialogs++; return dialog.promise; },
    async sendUpdateHandoff(phase) {
      reports.push(phase);
      if (phase === 'confirming') await progress.promise;
    },
  });
  host.requestUpdateHandoff();
  host.requestUpdateHandoff();
  const attempt = host.shutdown();
  assert.equal(dialogs, 1);
  assert.deepEqual(polls, [['confirming', true]]);
  t.mock.timers.tick(65_000);
  assert.deepEqual(events, []);
  dialog.resolve(false);
  await attempt;
  assert.deepEqual(polls.at(-1), ['running', false]);
  assert.deepEqual(events, []);
  assert.deepEqual(reports, ['confirming']);
  progress.resolve();
  await settle();
  assert.deepEqual(reports, ['confirming', 'cancelled']);
});

test('a failed confirmation cannot strand the host in exit protection', async t => {
  const { host, polls, events } = fixture(t, {
    confirmExit() { throw new Error('dialog unavailable'); },
  });
  await host.shutdown();
  assert.deepEqual(polls, [['confirming', true], ['running', false]]);
  assert.deepEqual(events, []);
});

test('a slow failed save stays protected until retry, then drains polls before one close ACK', async t => {
  const save = Promise.withResolvers();
  const drain = Promise.withResolvers();
  let saves = 0;
  const { host, events, polls, reports } = fixture(t, {
    async saveSessions() {
      if (++saves === 1) await save.promise;
    },
    async stopPolling() { events.push('stop'); await drain.promise; },
  });
  host.requestUpdateHandoff();
  const first = host.shutdown();
  await settle();
  t.mock.timers.tick(20_000);
  assert.deepEqual(polls.at(-1), ['saving', true]);
  assert.deepEqual(events, ['prepare']);
  save.reject(new Error('synthetic save error'));
  await first;
  await settle();
  t.mock.timers.tick(65_000);
  assert.deepEqual(polls.at(-1), ['save-failed', true]);
  assert.deepEqual(events, ['prepare', 'retry offered']);
  assert.deepEqual(reports, ['confirming', 'saving', 'save-failed']);

  const retry = host.shutdown();
  assert.equal(retry, host.shutdown());
  await settle();
  assert.deepEqual(polls.at(-1), ['saving', true]);
  assert.equal(saves, 2);
  t.mock.timers.tick(65_000);
  assert.deepEqual(events, ['prepare', 'retry offered', 'stop']);
  drain.resolve();
  await retry;
  await host.shutdown();
  assert.equal(host.state, 'closed');
  assert.deepEqual(events, ['prepare', 'retry offered', 'stop', 'host.closed', 'exit']);
  assert.equal(saves, 2);
});

test('an update joining a pending normal save shares its deadline and close acknowledgement', async t => {
  const save = Promise.withResolvers();
  const { host, events, reports } = fixture(t, {
    saveSessions: () => save.promise,
  });
  const attempt = host.shutdown();
  await settle();
  t.mock.timers.tick(59_999);
  host.requestUpdateHandoff();
  host.requestUpdateHandoff();
  await settle();
  assert.deepEqual(reports, ['saving']);
  assert.deepEqual(events, ['prepare']);
  save.resolve();
  await attempt;
  t.mock.timers.tick(1);
  assert.deepEqual(events, ['prepare', 'stop', 'host.closed', 'exit']);
});

test('time spent confirming does not count towards the forced save deadline', async t => {
  const dialog = Promise.withResolvers();
  const { host, events } = fixture(t, {
    confirmExit: () => dialog.promise,
    saveSessions: () => new Promise(() => {}),
  });
  void host.shutdown();
  t.mock.timers.tick(70_000);
  dialog.resolve(true);
  await settle();
  t.mock.timers.tick(59_999);
  assert.deepEqual(events, ['prepare']);
  t.mock.timers.tick(1);
  assert.deepEqual(events, ['prepare', 'exit']);
});

for (const mode of ['packaged', 'missing', 'decode error']) {
  test('quit confirmation keeps cancellation and save protection with icon mode ' + mode, async t => {
    const project = path.join(outdir, 'Naruto OS.app/Contents/Resources/app');
    const icon = { isEmpty: () => mode === 'missing' };
    const paths = [], dialogs = [];
    const images = { createFromPath(file) {
      paths.push(file);
      if (mode === 'decode error') throw Error('invalid image');
      return icon;
    } };
    const dialog = { showMessageBox(options) {
      dialogs.push(options);
      return Promise.resolve({ response: dialogs.length - 1 });
    } };
    const { host, events } = fixture(t, { confirmExit: () => confirmGameExit(project, images, dialog) });
    await host.shutdown();
    assert.equal(host.state, 'running');
    assert.deepEqual(events, []);
    await host.shutdown();
    assert.deepEqual(events, ['prepare', 'save', 'stop', 'host.closed', 'exit']);
    const file = path.join(project, 'assets/game-icon.png');
    assert.deepEqual(paths, [file, file]);
    const expected = { message: '确定退出全部游戏？', buttons: ['取消', '退出'], cancelId: 0 };
    if (mode === 'packaged') expected.icon = icon;
    assert.deepEqual(dialogs, [expected, expected]);
  });
}
