const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { compileFunction } = require('node:vm');
const { buildSync } = require('esbuild');
const { REQUEST_LIMIT, RESPONSE_LIMIT, decodeJSON, mayStartCore } = require('../src/prototype/core-transport.cjs');
const { messageCode } = require('./helpers/i18n.cjs');

const source = buildSync({
  entryPoints: ['src/prototype/host/client.ts'], platform: 'node', target: 'node12',
  format: 'cjs', bundle: true, write: false,
}).outputFiles[0].text;
const load = compileFunction(source, ['module', 'exports', 'require', 'process', 'setTimeout', 'clearTimeout']);
const envelope = { v: 1, role: 'host', token: 'synthetic', command: 'snapshot', payload: {}, responseLimit: 8388608 };
const bytes = object => Buffer.from(JSON.stringify(object) + '\n');
const { request, response } = require('./fixtures/host-poll.json');
const sample = { preferences: response.preferences, profiles: [{ ...response.profiles[0], name: '忍者甲', serverNote: '测试𠮷🎯' }] };
const frame = bytes({ ok: true, value: sample });

// Drive the built Host entry with deterministic socket events. An actual OS
// socket may merge adjacent writes and leave some UTF-8 boundaries untested.
function fixture(connectError) {
  let onWrite;
  const timers = new Set();
  const state = { opened: 0, destroyed: 0, timers };
  const net = {
    createConnection() {
      state.opened++;
      const socket = new EventEmitter();
      socket.destroy = () => { state.destroyed++; };
      socket.write = data => {
        state.lastWrite = Buffer.from(data);
        onWrite(socket);
      };
      queueMicrotask(() => connectError ? socket.emit('error', connectError) : socket.emit('connect'));
      return socket;
    },
  };
  const mod = { exports: {} };
  load(mod, mod.exports, name => name === 'net' ? net : require(name), {
    env: { NARUTO_C_ROOT: '/synthetic', NARUTO_C_TOKEN: envelope.token }, getuid: () => 501,
  }, fn => { timers.add(fn); return fn; }, fn => timers.delete(fn));
  state.send = (handler, payload = {}, command = 'snapshot') => {
    onWrite = handler;
    return mod.exports.core(command, payload);
  };
  state.chunks = (parts, payload) => state.send(socket => {
    for (const part of parts) socket.emit('data', part);
    socket.emit('end');
    socket.emit('close');
  }, payload);
  state.settled = () => {
    assert.equal(timers.size, 0);
    assert.equal(state.destroyed, state.opened);
  };
  return state;
}

test('Host preserves UTF-8 at every split, including a detached LF and byte-at-a-time delivery', async () => {
  const f = fixture();
  assert.deepEqual(await f.chunks([frame]), sample);
  assert.deepEqual(JSON.parse(f.lastWrite), envelope);
  for (let i = 1; i < frame.length; i++) {
    assert.deepEqual(await f.chunks([frame.subarray(0, i), frame.subarray(i)]), sample);
  }
  assert.deepEqual(await f.chunks(Array.from(frame, byte => Buffer.of(byte))), sample);
  f.settled();
});

test('Host rejects oversize requests before connecting and counts the negotiation field and LF', async () => {
  assert.equal(REQUEST_LIMIT, 256 * 1024);
  const f = fixture();
  const payload = { note: '测试𠮷' };
  payload.note += 'a'.repeat(REQUEST_LIMIT - bytes({ ...envelope, payload }).length);
  assert.deepEqual(await f.chunks([frame], payload), sample);
  assert.equal(f.lastWrite.length, REQUEST_LIMIT);
  await assert.rejects(f.chunks([frame], { note: payload.note + 'a' }), error =>
    error.code === 'ERR_CORE_SIZE' && messageCode(error) === 'ui.message_too_large');
  assert.equal(f.opened, 1);
  f.settled();
});

test('Host enforces the negotiated 8 MiB response limit on raw bytes, including LF', async () => {
  assert.equal(RESPONSE_LIMIT, 8 * 1024 * 1024);
  const f = fixture();
  const prefix = frame.subarray(0, -1);
  for (const extra of [-1, 0, 1]) {
    const padding = Buffer.alloc(RESPONSE_LIMIT - prefix.length - 1 + extra, 32);
    const result = f.chunks([prefix, padding, Buffer.of(10)]);
    if (extra > 0) await assert.rejects(result, { code: 'ERR_CORE_SIZE' });
    else assert.deepEqual(await result, sample);
  }
  f.settled();
});

test('invalid byte sequences, JSON, reply shape, early close, truncation and missing LF are distinct', async () => {
  const f = fixture();
  for (const [parts, code] of [
    [[Buffer.from('{"ok":true,"value":{"name":"'), Buffer.of(0xc0, 0x80), Buffer.from('"}}\n')], 'ERR_CORE_ENCODING'],
    [[Buffer.from('{"password":"synthetic-only",}\n')], 'ERR_CORE_JSON'],
    [[bytes({ ok: true })], 'ERR_CORE_RESPONSE'],
    [[], 'ERR_CORE_CLOSED'],
    [[frame.subarray(0, -3)], 'ERR_CORE_TRUNCATED'],
    [[frame.subarray(0, -1)], 'ERR_CORE_MISSING_LF'],
  ]) {
    await assert.rejects(f.chunks(parts), error => error.code === code && !error.message.includes('synthetic-only'));
    f.settled();
  }
  assert.throws(() => decodeJSON(Buffer.of(0xff)), { code: 'ERR_CORE_ENCODING' });
  assert.deepEqual(decodeJSON(bytes(sample)), sample);
});

test('a timeout, a late frame, repeated close events and socket errors settle only once', async () => {
  const f = fixture();
  await assert.rejects(f.send(socket => {
    const [expire] = f.timers;
    expire();
    socket.emit('data', frame);
    socket.emit('error', Error('late error'));
    socket.emit('close');
  }), error => error.code === 'ERR_CORE_TIMEOUT' && messageCode(error) === 'error.coreTimeout');
  f.settled();
  assert.deepEqual(await f.send(socket => {
    socket.emit('data', frame);
    socket.emit('data', bytes({ ok: false }));
    socket.emit('error', Error('late error'));
    socket.emit('close');
  }), sample);
  f.settled();
});

test('Host retains structured Core refusals and network errors', async () => {
  const f = fixture();
  await assert.rejects(f.chunks([bytes({
    ok: false, message: 'synthetic', messageRef: '\uE000error.hostStopping\uE001', code: 'error.hostStopping',
  })]), error => messageCode(error) === 'error.hostStopping');
  await assert.rejects(f.send(socket => {
    socket.emit('error', Object.assign(Error('synthetic disconnect'), { code: 'ECONNREFUSED' }));
  }), { code: 'ECONNREFUSED' });
  f.settled();
});

test('only an absent first-run token and socket or a failed connect permit launching Core', async () => {
  const tokenFile = __filename + '.missing-token';
  const socketPath = __filename + '.missing-socket';
  const canLaunch = error => mayStartCore(error, tokenFile, socketPath);
  const missing = { syscall: 'open', code: 'ENOENT', path: tokenFile };
  assert.equal(canLaunch(missing), true);
  assert.equal(mayStartCore(missing, tokenFile, __filename), false);
  assert.equal(canLaunch({ ...missing, path: 'other-file' }), false);
  for (const code of ['ENOENT', 'ECONNREFUSED']) {
    const local = () => Object.assign(new Error('local error'), { syscall: 'connect', code });
    const offline = fixture(local());
    await assert.rejects(offline.chunks([]), canLaunch);
    offline.settled();
    const live = fixture();
    await assert.rejects(live.send(socket => socket.emit('error', local())), error => !canLaunch(error));
    await assert.rejects(live.chunks([bytes({
      ok: false, message: 'remote refusal', code, syscall: 'connect', coreConnectFailed: true,
    })]), error => error.code === code && !canLaunch(error));
    live.settled();
  }
  const denied = fixture(Object.assign(Error('permission denied'), { syscall: 'connect', code: 'EACCES' }));
  await assert.rejects(denied.chunks([]), error => !canLaunch(error));
  denied.settled();
});

test('keychainTransport preserves split multibyte credentials and rejects malformed UTF-8', async () => {
  const bundle = buildSync({
    entryPoints: ['src/main/credentials.ts'], platform: 'node', target: 'node12',
    format: 'cjs', bundle: true, write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  let output;
  const helper = {
    spawn() {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdin = new EventEmitter();
      child.stdin.end = () => {
        for (const byte of output) child.stdout.emit('data', Buffer.of(byte));
        child.emit('close', 0);
      };
      return child;
    },
  };
  compileFunction(bundle, ['module', 'exports', 'require'])(
    mod, mod.exports, name => name === 'child_process' ? helper : require(name));
  const transport = mod.exports.keychainTransport('synthetic-helper', 'cn.youye.naruto-os.test.synthetic');
  const value = JSON.stringify([{ username: '隔离𠮷', password: '合成🔑' }]);
  output = Buffer.from(JSON.stringify({ ok: true, value }));
  assert.equal(await transport('read'), value);
  output = Buffer.concat([Buffer.from('{"ok":true,"value":"'), Buffer.of(0xff), Buffer.from('"}')]);
  await assert.rejects(transport('read'), error => messageCode(error) === 'error.keychainAccess');
});

test('oversized first slot discovery keeps the original reports and sends one failed-discovery heartbeat', async () => {
  const f = fixture();
  const tasks = Array.from({length:1000}, (_,i) => ({
    profileId:'cn-'+(i+1), generation:1, status:'closed',
    batchId:require('node:crypto').randomUUID(), operationId:require('node:crypto').randomUUID()
  }));
  const payload = {...request, tasks, instance:'fixture', stopping:false, runtime:{slotDiscovery:'ready',
    slots:Array.from({length:13000},(_,i)=>'persist:naruto-cn-'+(100000+i))}};
  await f.send(socket => socket.emit('data',bytes({ok:true,value:response})),payload,'host.poll');
  assert.equal(f.opened,1);
  assert.deepEqual(JSON.parse(f.lastWrite).payload,{...payload,runtime:{slotDiscovery:'failed',slots:[]}});
  assert.equal(payload.runtime.slots.length,13000);
  f.settled();
});
