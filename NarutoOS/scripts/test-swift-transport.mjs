// Exercise the production Swift RPC against a synthetic, single-request Unix
// socket peer. Never connect to the development or installed Core.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { REQUEST_LIMIT, RESPONSE_LIMIT } from '../src/prototype/core-transport.cjs';

const project = path.resolve(import.meta.dirname, '..');
const artifacts = path.join(project, '.test-artifacts');
fs.mkdirSync(artifacts, { recursive: true });
const root = fs.mkdtempSync(path.join(artifacts, 'native-core-swift-transport-'));
const hash = value => createHash('sha256').update(value).digest('hex');
const socketPath = `/tmp/naruto-c-${process.getuid()}-${hash(root).slice(0, 16)}.sock`;
const binary = path.join(root, 'transport-probe');
const env = { ...process.env, NARUTO_C_ROOT: root, NARUTO_C_PROJECT: project, NARUTO_C_FIXTURE: '1' };
execFileSync('/usr/bin/xcrun', ['swiftc', '-O', 'src/prototype/native/Transport.swift',
  'src/prototype/native/I18n.swift', 'tests/TransportProbe.swift', '-o', binary],
  { cwd: project, env, stdio: 'inherit' });

const request = {
  v: 1, role: 'center', token: 'synthetic', command: 'snapshot', responseLimit: 8388608,
  payload: { label: '隔离𠮷', padding: '' },
};
const requestBytes = Buffer.byteLength(JSON.stringify(request) + '\n');
const basic = Buffer.from('{"ok":true,"value":{"text":"角色𠮷"}}\n');
const text = '角色𠮷';
const invalid = 'ui.invalid_response';

async function probe(name, respond, { error, expected = text, padding = 0, unsent = false } = {}) {
  const sockets = new Set();
  const requests = [];
  let bytes = 0;
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {}); // The over-limit client can close before the server finishes writing.
    const parts = [];
    socket.on('data', chunk => {
      bytes += chunk.length;
      parts.push(chunk);
      if (chunk.includes(10)) {
        requests.push(Buffer.concat(parts));
        respond(socket);
      }
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  try {
    const { stdout } = await promisify(execFile)(binary, [String(padding)], { env, timeout: 20000 });
    const result = JSON.parse(stdout);
    assert.equal(result.requestLimit, REQUEST_LIMIT);
    assert.equal(result.responseLimit, RESPONSE_LIMIT);
    assert.equal(result.ok, !error, name);
    assert.equal(result.code, error, name);
    assert(result.peakKiB > 0);
    if (unsent) assert.equal(bytes, 0);
    else {
      assert.equal(requests.length, 1, name);
      assert.equal(bytes, requestBytes + padding);
      assert.deepEqual(JSON.parse(requests[0]), {
        ...request, payload: { ...request.payload, padding: 'x'.repeat(padding) },
      });
    }
    if (!error) {
      assert.equal(result.length, Buffer.byteLength(expected));
      assert.equal(result.digest, hash(expected));
    }
    console.log('PASS', name, { elapsedMs: result.elapsedMs, peakKiB: result.peakKiB, code: result.code });
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
}

await probe('new client reads a legacy response', socket => socket.end(basic));
await probe('one-byte writes and separate LF preserve Unicode', socket => {
  let i = 0;
  function write() {
    if (socket.destroyed) return;
    if (i === basic.length) return socket.end();
    socket.write(basic.subarray(i, i + 1));
    i++;
    setImmediate(write);
  }
  write();
});
await probe('request fills 256 KiB including LF', socket => socket.end(basic),
  { padding: REQUEST_LIMIT - requestBytes });
await probe('oversized request sends no bytes', socket => socket.end(basic),
  { padding: REQUEST_LIMIT - requestBytes + 1, error: 'ui.message_too_large', unsent: true });

const prefix = Buffer.from('{"ok":true,"value":{"text":"');
const suffix = Buffer.from('"}}\n');
for (const delta of [-1, 0, 1]) {
  const length = RESPONSE_LIMIT + delta - prefix.length - suffix.length;
  const pattern = Buffer.from('中𠮷');
  const remainder = length % pattern.length;
  const body = Buffer.concat([Buffer.alloc(length - remainder, pattern), Buffer.alloc(remainder, 120)]);
  const frame = Buffer.concat([prefix, body, suffix]);
  assert.equal(frame.length, RESPONSE_LIMIT + delta);
  await probe('response bytes including LF ' + frame.length, socket => socket.end(frame),
    delta > 0 ? { error: 'ui.message_too_large' } : { expected: body });
}

for (const [name, reply, error] of [
  ['empty close', Buffer.alloc(0), 'error.coreClosed'],
  ['missing LF', basic.subarray(0, -1), invalid],
  ['truncated frame', basic.subarray(0, -4), invalid],
  ['invalid UTF-8', Buffer.concat([prefix, Buffer.of(0xc0, 0x80), suffix]), invalid],
  ['invalid JSON', Buffer.from('{"ok":true,]\n'), invalid],
  ['invalid envelope', Buffer.from('[]\n'), invalid],
  ['structured refusal', Buffer.from('{"ok":false,"messageRef":"\\uE000ui.message_too_large\\uE001"}\n'), 'ui.message_too_large'],
]) await probe(name, socket => socket.end(reply), { error });
await probe('silent peer expires', () => {}, { error: 'error.coreTimeout' });
