const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildSync } = require('esbuild');
const bundle = path.resolve('.test-artifacts/weekly-response-tests/response.cjs');
buildSync({ entryPoints: ['src/main/weekly-localization-response.ts'], outfile: bundle, bundle: true, platform: 'node' });
const { WeeklyLocalizationResponses } = require(bundle);
const origin = 'https://cdnnaruto-pt.oasgames.com';
const url = origin + '/PT_NarutoAlpha9.41Build300/config/archives/item1.pkg';
const rules = ['archive', 'detail'].map(kind => ({ kind, digest: 'example', entries: [] }));
const binary = Buffer.from([0x78, 0x9c, 0x80, 0xff]);
const result = { body: binary, report: { rewritten: 1 }, cache: 'miss' };
function setup(apply = async () => result, timeout = 1000) {
  const response = new WeeklyLocalizationResponses(rules, { apply }, timeout);
  const commands = [];
  const debug = { async sendCommand(command, params) {
    commands.push({ command, params });
    if (command === 'Fetch.getResponseBody') return { base64Encoded: true, body: binary.toString('base64') };
  } };
  const run = (fields = {}) => response.respond(debug, { requestId: '1', request: { url, method: 'GET' }, responseStatusCode: 200, ...fields }, response.match(url));
  return { commands, response, run };
}

test('weekly Fetch targets only the two official versioned paths', () => {
  const { response } = setup();
  assert.equal(response.patterns().length, 2);
  assert(response.patterns().every(p => p.requestStage === 'Response'));
  assert.equal(response.match(url + '?v=4').kind, 'archive');
  assert.equal(response.match(url.replace('9.41', '9.40')).kind, 'archive');
  assert.equal(response.match(url.replace('archives/item1.pkg', 'skill/SkillKeyDescCFG.cfg')).kind, 'detail');
  for (const invalid of [url + 'x', url.replace('https:', 'http:'), url.replace('.com/', '.com.invalid/'),
    url.replace('//cdn', '//name@cdn'), url.replace('9.41', '9/41'), url.replace('9.41', 'junk'), url.replace('archives/', 'archives/sub/')]) {
    assert.equal(response.match(invalid), undefined, invalid);
  }
});

test('complete binary reply retains cross-origin headers and replaces stale entity headers', async () => {
  const { run, commands } = setup(async input => { assert.deepEqual(input, binary); return result; });
  const summary = await run({ responseHeaders: [{ name: 'Etag', value: 'old' }, { name: 'Access-Control-Allow-Origin', value: '*' }] });
  assert.equal(summary.outcome, 'applied');
  assert.deepEqual(commands.map(c => c.command), ['Fetch.getResponseBody', 'Fetch.fulfillRequest']);
  const reply = commands[1].params;
  assert.deepEqual(Buffer.from(reply.body, 'base64'), binary);
  assert(reply.responseHeaders.some(h => h.name === 'Content-Length' && h.value === '4'));
  assert(reply.responseHeaders.some(h => h.name === 'Access-Control-Allow-Origin'));
  assert(!reply.responseHeaders.some(h => h.name === 'Etag'));
});

test('incomplete, error and range responses continue without reading the body', async () => {
  for (const fields of [{ responseStatusCode: 206 }, { responseStatusCode: 304 }, { responseErrorReason: 'Aborted' },
    { request: { url, method: 'POST' } }, { request: { url, method: 'GET', headers: { Range: 'bytes=0-9' } } },
    { responseHeaders: [{ name: 'Content-Range', value: 'bytes 0-9/50' }] }]) {
    const { run, commands } = setup();
    assert.equal((await run(fields)).outcome, 'fallback');
    assert.deepEqual(commands.map(c => c.command), ['Fetch.continueRequest']);
  }
});

test('read and conversion failures and an unchanged file keep the official response', async () => {
  const unchanged = setup(async () => ({ ...result, report: { rewritten: 0 } }));
  assert.equal((await unchanged.run()).outcome, 'original');
  const broken = setup(async () => { throw new Error('truncated member'); });
  assert.equal((await broken.run()).stage, 'convert');
  const short = setup();
  assert.equal((await short.run({ responseHeaders: [{ name: 'Content-Length', value: '88' }] })).stage, 'read-body');
  for (const { commands } of [unchanged, broken, short]) assert.deepEqual(commands.map(c => c.command), ['Fetch.getResponseBody', 'Fetch.continueRequest']);
});

test('a conversion finishing after its deadline never fulfills the paused request', async () => {
  let finish;
  const { run, commands } = setup(() => new Promise(resolve => { finish = resolve; }), 10);
  const summary = await run();
  assert.equal(summary.reason, 'deadline exceeded');
  finish(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands.map(c => c.command), ['Fetch.getResponseBody', 'Fetch.continueRequest']);
});
