const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { buildSync } = require('esbuild');

const entry = path.resolve(__dirname, '../src/main/resource-bridge-diagnostics.ts');
const compiled = new Module(entry);
compiled._compile(buildSync({ entryPoints: [entry], bundle: true, platform: 'node', write: false }).outputFiles[0].text, entry);
const { ResourceBridgeDiagnostics } = compiled.exports;

const source = { moduleId: 'fixture-assist', region: 'br', build: 'fixture-1' };
const first = { target: 'https://assets.example/first.swf', source };
const second = { target: 'https://assets.example/second.swf', source };

function fixture() {
  const events = [];
  const bridge = new ResourceBridgeDiagnostics(11, { onEvent: event => events.push(event) });
  bridge.observe();
  function navigate(generation) {
    const url = 'https://game.example/';
    const loader = 'loader-' + generation;
    bridge.navigate(generation, url);
    bridge.requestStarted('document-' + generation, 'frame', loader, true);
    bridge.frameNavigated({ id: 'frame', loaderId: loader, url });
    return (id, target) => bridge.requestStarted(id, 'frame', loader, false, target);
  }
  return { bridge, events, navigate, start: navigate(1) };
}

test('the last unassociated network completion retires a target waiting for a response', () => {
  const { bridge, events, start } = fixture();
  start('a', first);
  start('b', first);
  bridge.result(first, bridge.pause(first), 'applied');
  bridge.requestFinished('a', false);
  assert.equal(events.filter(event => event.kind === 'request-ended').length, 0);
  bridge.requestFinished('b', false);
  assert.deepEqual(events.filter(event => event.kind === 'request-ended'), [
    { kind: 'request-ended', webContentsId: 11, navigationGeneration: 1, ...first },
  ]);
});

test('a paused request remains pending and a matching response settles concurrent requests', () => {
  for (const resultFirst of [true, false]) {
    const { bridge, events, start } = fixture();
    start('a', first);
    start('b', first);
    const pause = bridge.pause(first, 'a');
    bridge.requestFinished('a', false);
    if (resultFirst) bridge.result(first, pause, 'applied');
    bridge.requestFinished('b', false);
    if (!resultFirst) {
      assert.equal(events.filter(event => event.kind === 'result' || event.kind === 'request-ended').length, 0);
      bridge.result(first, pause, 'applied');
    }
    assert.deepEqual(events.filter(event => event.kind === 'result' || event.kind === 'request-ended').map(event => event.kind), ['result']);
  }
});

test('redirects with a reused network ID retire only hops whose target has no more pending requests', () => {
  const { bridge, events, start } = fixture();
  start('redirect', first);
  start('redirect', first);
  assert.equal(events.filter(event => event.kind === 'request-ended').length, 0);
  start('redirect', second);
  assert.deepEqual(events.filter(event => event.kind === 'request-ended').map(event => event.target), [first.target]);
  start('redirect');
  bridge.requestFinished('redirect', false);
  assert.deepEqual(events.filter(event => event.kind === 'request-ended').map(event => event.target), [first.target, second.target]);
});

test('a late paused result leaves the next generation free to retire an unassociated request', () => {
  const { bridge, events, navigate, start } = fixture();
  start('old', first);
  const pause = bridge.pause(first, 'old');
  navigate(2)('new', first);
  bridge.result(first, pause, 'applied');
  bridge.requestFinished('new', false);
  assert.deepEqual(events.filter(event => event.kind === 'result' || event.kind === 'request-ended').map(event => [
    event.kind, event.navigationGeneration, event.reason,
  ]), [['result', 1, 'late-response'], ['request-ended', 2, undefined]]);
});
