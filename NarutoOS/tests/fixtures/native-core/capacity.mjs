// Synthetic profiles only. Each Core has a new private root. The registered
// host is this Node fixture, so no Electron window or game login is needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { REQUEST_LIMIT, RESPONSE_LIMIT, decodeJSON, requestCore } from '../../../src/prototype/core-transport.cjs';

const project = path.resolve(import.meta.dirname, '../../..');
const artifacts = path.join(project, '.test-artifacts');
fs.mkdirSync(artifacts, { recursive: true });
const frame = object => Buffer.from(JSON.stringify(object) + '\n');
assert.equal(REQUEST_LIMIT, 262144);
assert.equal(RESPONSE_LIMIT, 8388608);

// Read the original Swift encoding, including its envelope, escaping and LF.
// Use this independent reader to test legacy clients and malformed requests.
async function wire(socket, input) {
  const client = net.createConnection(socket);
  client.setTimeout(5000, () => client.destroy(Error('Core probe timeout')));
  client.write(input);
  const chunks = [];
  for await (const chunk of client) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  assert.equal(bytes.indexOf(10), bytes.length - 1);
  assert(bytes.length > 1 && bytes.length <= RESPONSE_LIMIT);
  return { reply: decodeJSON(bytes), bytes: bytes.length };
}

async function isolated(seed, run) {
  const root = fs.mkdtempSync(path.join(artifacts, 'native-core-capacity-'));
  if (seed) fs.writeFileSync(path.join(root, 'management.json'), JSON.stringify(seed), { mode: 0o600 });
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 16);
  const socket = `/tmp/naruto-c-${process.getuid()}-${hash}.sock`;
  const core = spawn(path.join(project, 'dist/prototype/native/core'), [], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, NARUTO_C_FIXTURE: '1',
      NARUTO_C_ROOT: root, NARUTO_C_PROJECT: project, NARUTO_C_ELECTRON: process.execPath,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const exited = once(core, 'exit');
  try {
    for (let i = 0; i < 500 && !fs.existsSync(socket) && core.exitCode === null; i++) await pause(20);
    assert(fs.existsSync(socket), 'Isolated Core did not start at ' + root);
    const tokens = JSON.parse(fs.readFileSync(path.join(root, 'capabilities.json'), 'utf8'));
    const envelope = (command, payload = {}, role = 'center') => ({ v: 1, role, token: tokens[role], command, payload });
    const request = (...args) => requestCore(socket, envelope(...args));
    const probe = (message, limit) => wire(socket, frame({ ...message, responseLimit: limit }));
    return await run({ root, socket, pid: core.pid, envelope, request, probe });
  } finally {
    if (core.exitCode === null && !core.signalCode) core.kill('SIGTERM');
    await exited;
  }
}

export { frame, wire, isolated };
