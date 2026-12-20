import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isolated } from '../tests/fixtures/native-core/capacity.mjs';

function sample(pid, rounds) {
  const report = execFileSync('/usr/bin/vmmap', ['-summary', String(pid)], { encoding: 'utf8' });
  const [, size, unit] = report.match(/Physical footprint:\s+([\d.]+)([KMG])/);
  const footprintKiB = Number(size) * { K: 1, M: 1024, G: 1048576 }[unit];
  const zones = report.slice(report.lastIndexOf('MALLOC ZONE'));
  const blocks = Number(zones.match(/^TOTAL\s+(.+)$/m)[1].split(/\s+/)[4]);
  assert(blocks > 0);
  console.log({ rounds, footprintKiB, blocks });
  return { footprintKiB, blocks };
}

await isolated(null, async ({ pid, request, probe, envelope }) => {
  const instance = randomUUID();
  const profiles = Array.from({ length: 12 }, (_, i) => ({
    id: 'cn-' + (i + 1), region: 'cn', slot: i + 1, name: '合成档案' + i,
  }));
  const { revision } = await request('snapshot');
  await request('catalog.importLocal', { requestId: randomUUID(), revision, profiles, credentials: [] });
  let warm;
  for (let i = 1; i <= 2100; i++) {
    await request('host.poll', { pid: process.pid, instance, windowShown: true, tasks: [],
      cacheResults: [], runtime: { slotDiscovery: 'ready', slots: [] } }, 'host');
    const state = await request('center.open', { pid: process.pid });
    assert.equal(state.profiles.filter(p => p.region === 'cn').length, profiles.length);
    if (i % 10 === 0) assert.equal((await probe(envelope('invalid'))).reply.ok, false);
    if (i === 100) warm = sample(pid, i);
    if (i === 1100) sample(pid, i);
  }
  const end = sample(pid, 2100);
  assert(end.blocks - warm.blocks < 2000, 'Core retained malloc blocks across polls');
  assert(end.footprintKiB - warm.footprintKiB < 8192, 'Core footprint grew across polls');
});

const helper = path.join(fixtureDirectory('native-core-poll-'), 'center-polling');
execFileSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', 'dist/swift-module-cache',
    'src/prototype/native/CenterWindowLayout.swift', 'src/prototype/native/CenterSnapshot.swift', 'tests/center-polling.swift', '-o', helper], { stdio: 'inherit' });
execFileSync(helper, [], { stdio: 'inherit' });

// A SIGUSR1 arriving during a timer RPC cannot start another refresh.
// Check the native wiring without activating a window in the test session.
const center = readFileSync('src/prototype/native/Center.swift', 'utf8');
const failure = center.slice(center.indexOf('guard case .success(let state)=reply'), center.indexOf('self.failures+=1'));
const timeout = failure.indexOf('if self.pollNotice.receive');
assert(timeout > 0);
assert.match(failure.slice(0, timeout), /if self\.pendingReveal\s*\{\s*self\.pendingReveal=false;self\.revealRequestedAt=nil;self\.showWindow\(\)/);
assert.match(failure.slice(timeout), /presentIfNeeded[^\n]*\n\s*return\s*\}/);
assert.equal(center.match(/refresh\(periodic: true\)/g)?.length, 1);
assert.match(center, /Timer\.scheduledTimer[^\n]*refresh\(periodic: true\)/);

// The menu belongs to the single locked Center. Never install one for UI fixtures.
const menu = readFileSync('src/prototype/native/CenterMenu.swift', 'utf8');
assert.equal(center.match(/installStatusItem\(\)/g)?.length, 1);
assert.match(menu, /guard !matrixFixture, !recordsFixtureView, statusItem == nil/);
assert.match(menu, /image\.isTemplate = true/);
assert.match(menu, /rightMouseUp else \{showWindow\(\);return\}/);
assert.match(center, /if window\.isMiniaturized \{window\.deminiaturize\(nil\)\}/);
assert.deepEqual([...menu.slice(menu.indexOf('func statusMenu')).matchAll(/#selector\((\w+)/g)].map(m => m[1]),
  ['revealCenter', 'openSettings', 'checkForUpdates', 'NSApplication']);
assert.match(menu, /ui\.quit_naruto_os.*NSApplication\.terminate/);
assert.match(center, /if hostPid != 0 && !recordsFixtureView \{\s*if !hidden [^\n]+\s*return \.terminateCancel/);
