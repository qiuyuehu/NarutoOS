import { build } from 'esbuild';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import electron from 'electron';
import { webLoginSources } from './web-login-sources.mjs';
await build({ entryPoints: ['src/main/web-login.ts', 'src/main/navigation.ts', 'src/main/game.ts', 'src/main/login-sessions.ts', 'src/preload/game.ts', 'src/shared/i18n.ts'], outdir: 'dist/web-login-test', outbase: 'src',
  bundle: true, platform: 'node', target: 'node12', external: ['electron'] });
mkdirSync('.test-artifacts', { recursive: true });
const directory = mkdtempSync(path.resolve('.test-artifacts/web-login-'));
const scopeCheck = path.join(directory, 'cookie-scope-check');
execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-D', 'NARUTO_EMBEDDED', ...webLoginSources,
  'tests/web-login-cookie-scope.swift', 'tests/web-login-recent-server.swift', '-o', scopeCheck], { stdio: 'inherit' });
execFileSync(scopeCheck, [], { stdio: 'inherit' });
const home = '/pt/serverlist';
const scenarios = ['resume', 'denied', 'manual', 'hidden', 'cancel', 'navigate', 'redirect', 'normal', 'dispose', 'handoff', 'networkFirst', 'networkLast'];
const traces = scenarios.map(() => []);
const servers = scenarios.map((scenario, index) => createServer((req, res) => {
  const trace = traces[index];
  trace.push({ path: req.url, at: performance.now() });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if ((scenario === 'networkFirst' && trace.length === 1) || (scenario === 'networkLast' && trace.length === 2)) return;
  if (scenario === 'redirect' && trace.length === 1) return res.writeHead(302, { Location: home + '?other' }).end();
  if (scenario === 'normal' && req.url === home) return res.end('403<iframe src="/sub"></iframe>');
  if (scenario === 'resume' && trace.length === 2 && req.headers.cookie === 'fixture=1') {
    return res.end('<div class="login_aft"><div class="login_after_r"><p class="login_sv">Meus Servidores:</p><p class="login_button"><a href="/pt/serverlist/s17">Server</a></p></div></div>');
  }
  if (req.url === home + '/s17') return res.end('<script>location.href="/game"</script>');
  if (scenario === 'denied' && trace.length === 3) return res.end('manual');
  res.writeHead(403, { 'Set-Cookie': 'fixture=1; Path=/' }).end('denied');
}));
try {
  const urls = await Promise.all(servers.map(async server => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}${home}`;
  }));
  const { stdout } = await promisify(execFile)(scopeCheck, ['--home-retry', ...urls.map((url, i) => scenarios[i] + '=' + url)], { timeout: 30000, killSignal: 'SIGKILL' });
  const expected = [[home, home, home + '/s17'], [home, home, home], [home, home], [home], [home, home, home],
    [home, home + '/s19'], [home, home + '?other'], [home, '/sub'], [home], [home], [home, home], [home, home]];
  traces.forEach((trace, index) => {
    if (trace.map(item => item.path).join() !== expected[index].join()) throw Error('unexpected requests ' + scenarios[index]);
    if (index < 2 && trace[1].at - trace[0].at < 1000) throw Error('early retry');
    console.log(scenarios[index], trace.map(item => Math.round(item.at - trace[0].at)));
  });
  console.log(stdout.trim());
} finally {
  servers.forEach(server => { server.close(); server.closeAllConnections(); });
}
// A wrapper returns to the same home, then explicit refreshes get a denial and a fresh attempt.
const requests = [];
const recentPage = createServer((req, res) => {
  // A slow asset must not delay resuming an already restored account.
  if (req.url === '/pending.png') return;
  requests.push(req.url);
  if (req.url === '/pt/serverlist/s17') {
    res.writeHead(302, { Location: '/pt/serverlist' }).end();
    return;
  }
  res.writeHead(requests.length === 4 ? 403 : 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`${requests.length === 5 ? '<img src="/pending.png"><input type="password">' : ''}
    <div class="login_aft"><div class="login_after_r"><p class="login_sv">${requests.length === 1 ? 'Recomendação' : 'Meus Servidores'}:</p>
    <p class="login_button"><a target="_blank" href="/pt/serverlist/s17">Server</a></p></div></div>
    <p>Recomendação</p><a href="/pt/serverlist/s91">Other</a>
    <script>const titleNode=document.querySelector('.login_sv'),link=document.querySelector('a');
    setTimeout(()=>document.querySelector('input')?.remove(),400);</script>`);
});
try {
  recentPage.listen(0, '127.0.0.1');
  await once(recentPage, 'listening');
  const { stdout } = await promisify(execFile)(scopeCheck, ['--recent-server',
    `http://127.0.0.1:${recentPage.address().port}/pt/serverlist`], { timeout: 20000, killSignal: 'SIGKILL' });
  const home = '/pt/serverlist', wrapper = home + '/s17';
  if (requests.join() !== [home, wrapper, home, home, home, wrapper, home].join()) throw Error('unexpected recent server requests');
  console.log(stdout.trim());
} finally {
  recentPage.close();
  recentPage.closeAllConnections();
}
const env = { ...process.env, NARUTO_WEB_LOGIN_TEST: directory };
delete env.ELECTRON_RUN_AS_NODE;
for (const phase of ['seed', 'restore']) {
  const result = spawnSync(electron, ['tests/web-login-window.cjs', phase, '-ApplePersistenceIgnoreState', 'YES'], { env, stdio: 'inherit', timeout: 60000, killSignal: 'SIGKILL' });
  if (result.status !== 0) { process.exitCode = 1; break; }
}
console.log(`现代登录测试报告：${directory}`);
