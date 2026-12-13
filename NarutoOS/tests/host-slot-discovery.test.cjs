const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { buildSync } = require('esbuild');

const code = buildSync({
  entryPoints: ['src/main/login-sessions.ts'], bundle: true, write: false,
  external: ['electron'], platform: 'node', format: 'cjs'
}).outputFiles[0].text;

function fixture(list, directories) {
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require(id) {
      if (id === 'electron') return {};
      if (id === 'fs') return { promises: { readdir: directories } };
      return require(id);
    }
  });
  const { LoginSessions, LoginSlotDiscovery } = module.exports;
  const actions = [];
  const sessions = new LoginSessions(async action => {
    actions.push(action);
    return list();
  }, () => assert.fail('slot discovery should never write session data'));
  const discovery = new LoginSlotDiscovery(sessions, '/synthetic/host');
  return { actions, discovery };
}

test('the first scan reads the Keychain immediately and coalesces retries during authorization', async () => {
  let finish;
  const slow = new Promise(resolve => { finish = resolve; });
  const { actions, discovery } = fixture(() => slow, async () => [
    { name: 'naruto-br-2', isDirectory: () => true },
    { name: 'naruto-cn-4', isDirectory: () => true },
    { name: 'naruto-br-6', isDirectory: () => false },
    { name: 'unknown-data', isDirectory: () => true }
  ]);
  assert.equal(discovery.runtime.slotDiscovery, 'idle');
  const scan = discovery.refresh();
  assert.deepEqual(actions, ['list-partitions']);
  assert.equal(discovery.refresh(), scan);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discovery.runtime.slotDiscovery, 'pending');
  finish('["persist:naruto-br-2","persist:naruto-br-3"]');
  await scan;
  assert.equal(discovery.runtime.slotDiscovery, 'ready');
  assert.deepEqual([...discovery.runtime.slots].sort(), ['persist:naruto-br-2', 'persist:naruto-br-3', 'persist:naruto-cn-4']);
  assert.deepEqual(actions, ['list-partitions']);
});

test('empty success, missing transport values, invalid data, and denied access stay distinguishable', async () => {
  let value = '[]';
  const { discovery } = fixture(() => {
    if (value === null) throw new Error('authorization denied');
    return value;
  }, async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
  await discovery.refresh();
  assert.equal(discovery.runtime.slotDiscovery, 'ready');
  assert.deepEqual([...discovery.runtime.slots], []);
  for (value of [null, '', 'not-json', '["persist:naruto-br-0"]']) {
    await discovery.refresh();
    assert.equal(discovery.runtime.slotDiscovery, 'failed');
  }
  value = '["persist:naruto-cn-8"]';
  await discovery.refresh();
  assert.equal(discovery.runtime.slotDiscovery, 'ready');
  assert.deepEqual([...discovery.runtime.slots], ['persist:naruto-cn-8']);
});

test('a disk error leaves the previous result incomplete and explicit retry recovers', async () => {
  let denied = false;
  const { discovery } = fixture(() => '[]', async () => {
    if (denied) throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return [{ name: 'naruto-br-5', isDirectory: () => true }];
  });
  await discovery.refresh();
  assert.deepEqual([...discovery.runtime.slots], ['persist:naruto-br-5']);
  denied = true;
  await discovery.refresh();
  assert.equal(discovery.runtime.slotDiscovery, 'failed');
  assert.deepEqual([...discovery.runtime.slots], ['persist:naruto-br-5']);
  denied = false;
  await discovery.refresh();
  assert.equal(discovery.runtime.slotDiscovery, 'ready');
});
