const assert = require('assert').strict;
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const project = path.resolve(__dirname, '../..');
const speedTest = process.argv.includes('--10x');
const speedSwitchSmokeTest = process.argv.includes('--speed-switch-smoke');
const finalTimeoutTest = process.argv.includes('--final-timeout');
const finalTimeoutBRTest = process.argv.includes('--final-timeout-br');
const finalTimeoutRealTest = process.argv.includes('--final-timeout-real');
const artifacts = path.join(project, '.test-artifacts', speedSwitchSmokeTest ? 'wanted-speed-switch-smoke' : finalTimeoutRealTest ? 'wanted-final-timeout-real-flash' : finalTimeoutBRTest ? 'wanted-final-timeout-br-flash' : finalTimeoutTest ? 'wanted-final-timeout-flash' : speedTest ? 'wanted-monitor-flash-10x' : 'wanted-monitor-flash');
const fixtureSwf = path.join(artifacts, 'WantedFixture.swf');
const useFlash34 = speedTest || speedSwitchSmokeTest || finalTimeoutRealTest;
const plugin = path.join(project, 'runtime', useFlash34 ? 'flash-34' : 'flash-31', 'PepperFlashPlayer.plugin/Contents/MacOS/PepperFlashPlayer');
app.setPath('userData', path.join(artifacts, 'profile'));
app.commandLine.appendSwitch('ppapi-flash-path', plugin);
app.commandLine.appendSwitch('ppapi-flash-version', useFlash34 ? '34.0.0.384' : '31.0.0.148');
app.commandLine.appendSwitch('disable-background-networking');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, useContentSize: true, width: 500, height: 320,
    webPreferences: { plugins: true, backgroundThrottling: false },
  });
  try {
    const host = 'https://daily-wanted-fixture.test/';
    const html = '<!DOCTYPE html><style>html,body{margin:0;background:#123;width:100%;height:100%;overflow:hidden}object{display:block}</style>' +
      '<object id="fixture" type="application/x-shockwave-flash" data="/wanted.swf" width="500" height="320">' +
      '<param name="allowScriptAccess" value="sameDomain"></object>';
    await new Promise((resolve, reject) => {
      win.webContents.session.protocol.interceptBufferProtocol('https', (request, respond) => {
        if (request.url === host) respond({ mimeType: 'text/html', data: Buffer.from(html) });
        else if (request.url === host + 'wanted.swf') respond({ mimeType: 'application/x-shockwave-flash',
          data: fs.readFileSync(fixtureSwf) });
        else respond({ error: -6 });
      }, error => error ? reject(error) : resolve());
    });
    await win.loadURL(host);
    const call = async (action, arg = '') => JSON.parse(decodeURIComponent(await win.webContents.executeJavaScript(
      `document.getElementById('fixture').perform(${JSON.stringify(action)},${JSON.stringify(arg)})`)));
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const until = async (expectation, timeout = 4000) => {
      let last;
      const deadline = Date.now() + timeout;
      do {
        try {
          last = await call('state');
          if (expectation(last)) return last;
        } catch (error) { last = error.message; }
        await wait(50);
      } while (Date.now() < deadline);
      throw Error('Flash fixture did not reach expected state: ' + JSON.stringify(last));
    };
    const checks = [];
    const pass = name => { checks.push(name); console.log('PASS', name); };
    const setFlashSpeed = rate => {
      const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').map(line => {
        const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
        return match ? { pid: Number(match[1]), ppid: Number(match[2]), command: match[3] } : null;
      }).filter(Boolean);
      const descendants = new Set([process.pid]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const row of rows) if (descendants.has(row.ppid) && !descendants.has(row.pid)) {
          descendants.add(row.pid);
          changed = true;
        }
      }
      const metrics = app.getAppMetrics();
      const flashMetric = metrics.find(metric => metric.type === 'Pepper Plugin' &&
        metric.name === 'Shockwave Flash' && descendants.has(metric.pid));
      const plugin = flashMetric ? { pid: flashMetric.pid } :
        rows.find(row => descendants.has(row.pid) && /--type=ppapi(?:\s|$)/.test(row.command));
      if (!plugin) {
        const processRows = rows.filter(row => descendants.has(row.pid)).map(row => `${row.pid}<-${row.ppid} ${row.command}`);
        throw new Error(`Could not identify this fixture’s PepperFlash child process; Electron PID ${process.pid}; descendants=${JSON.stringify(processRows)}; appMetrics=${JSON.stringify(metrics)}`);
      }
      const signal = rate === 10 ? 'SIGXCPU' : rate === 2 ? 'SIGUSR1' : 'SIGUSR2';
      process.kill(plugin.pid, signal);
      console.log(`Flash clock signal ${signal} sent to fixture PPAPI process ${plugin.pid}`);
    };
    await until(state => state.entry, 12000);
    pass('Flash AVM2 loaded assistant and mounted activity-bar entry');
    const scenarios = finalTimeoutRealTest ? require('./final-timeout-real-scenario.cjs') : finalTimeoutBRTest ? require('./final-timeout-br-scenario.cjs') : finalTimeoutTest ? require('./final-timeout-scenario.cjs') : speedSwitchSmokeTest ? require('./speed-switch-smoke-scenario.cjs') : speedTest ? require('./speed-scenario.cjs') : require('./scenarios.cjs');
    const capture = async name => {
      const image = await win.capturePage();
      fs.writeFileSync(path.join(artifacts, name), image.toPNG());
    };
    const results = await scenarios({ call, wait, until, win, pass, assert, setFlashSpeed, capture });
    fs.writeFileSync(path.join(artifacts, 'results.json'), JSON.stringify({ checks, ...results }, null, 2));
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
