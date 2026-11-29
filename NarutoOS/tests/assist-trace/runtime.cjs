const { strict: assert } = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');
const { GameSessions } = require(process.env.DAILY_TRACE_HOST);

const profile = path.join(path.dirname(process.env.DAILY_TRACE_SWF), 'host');
app.setPath('userData', profile);
app.commandLine.appendSwitch('ppapi-flash-path', path.resolve(
  'runtime/flash-34/PepperFlashPlayer.plugin/Contents/MacOS/PepperFlashPlayer'));
app.commandLine.appendSwitch('ppapi-flash-version', '34.0.0.384');
app.commandLine.appendSwitch('disable-background-networking');

const site = 'https://daily-trace.fixture.test/';
const prefix = '[ASSIST-TRACE] ';
const html = '<!doctype html><object id="trace" type="application/x-shockwave-flash" data="/fixture.swf" width="64" height="64">' +
  '<param name="allowScriptAccess" value="sameDomain"></object>';
const swf = fs.readFileSync(process.env.DAILY_TRACE_SWF);
const serveFixture = contents => new Promise((resolve, reject) => {
  contents.session.protocol.interceptBufferProtocol('https', (request, reply) => {
    if (request.url === site) reply({ mimeType: 'text/html', data: Buffer.from(html) });
    else if (request.url === site + 'fixture.swf') reply({ mimeType: 'application/x-shockwave-flash', data: swf });
    else reply({ error: -6 });
  }, error => error ? reject(error) : resolve());
});

async function waitFor(check, description) {
  const expires = Date.now() + 7000;
  while (Date.now() < expires) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error('Did not observe ' + description);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  const games = new GameSessions(win, () => {}, () => {}, site, false, undefined, undefined, serveFixture);
  try {
    const tabs = ['cn', 'br'].map(region => games.create({ id: region, name: '', region }));
    for (const tab of tabs) {
      games.select(tab.id);
      await games.waitForReady(tab.id, 7000);
      const wc = tab.view.webContents;
      await waitFor(() => wc.executeJavaScript(
        `typeof document.getElementById('trace')?.replay === 'function' && document.getElementById('trace').replay(${JSON.stringify(tab.region)})`),
      tab.region + ' Flash trace');
    }

    const max = prefix + 'x'.repeat(240 - prefix.length);
    const messages = [max + 'x', prefix + 'reject\nforged', 'ignore normal console', max, prefix + 'start grade=3 items=2'];
    await tabs[1].view.webContents.executeJavaScript(`${JSON.stringify(messages)}.forEach(x => console.log(x))`);
    const log = path.join(profile, 'assist-trace.log');
    const lines = await waitFor(() => {
      if (!fs.existsSync(log)) return;
      const rows = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
      if (rows.length >= 8) return rows;
    }, 'both Flash traces and valid legacy console lines');
    assert.equal(lines.length, 8);
    for (const [i, tab] of tabs.entries()) {
      const source = `${prefix}win=${win.id} tab=${tab.view.webContents.id} gen=${tab.generation} `;
      const own = lines.filter(line => line.includes(source)).map(line => {
        const match = line.match(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /);
        assert.ok(match, 'each trace is timestamped');
        assert.ok(line.startsWith(source, match[0].length));
        return line.slice(match[0].length + source.length);
      });
      assert.equal(own.length, i === 0 ? 3 : 5);
      assert.equal(own.filter(line => line.match(
        new RegExp(`^daily region=${tab.region} round=0 task=hud event=loaded rev=[a-z0-9-]+$`))).length, 1);
      assert.ok(own.includes(`daily region=${tab.region} round=1 task=strong event=showResult from=fighting to=returning reason=awardPending flags=1f`));
      assert.ok(own.includes(`daily region=${tab.region} round=2 task=quiz event=navigate from=entering to=waiting reason=- flags=0`));
      if (i === 1) {
        assert.ok(own.includes(max.slice(prefix.length)));
        assert.ok(own.includes('start grade=3 items=2'));
      }
    }
    console.log('PASS Flash daily traces reach the host log, grouped by view; oversized and multiline records are dropped');
  } finally {
    games.destroy();
    win.destroy();
  }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
