// Isolated Electron helper used by test-game-cache.mjs. It uses the same
// persistent partitions and userData directory as the real game host, but
// never starts the launcher or game process.
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');

const mode = process.argv[2];
const fixtureURL = process.env.NARUTO_CACHE_FIXTURE_URL;
const userData = process.env.NARUTO_CACHE_USER_DATA;
if (!fixtureURL || !userData || !['seed', 'inspect'].includes(mode)) {
  throw new Error('usage: seed|inspect with fixture URL and isolated userData');
}

fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.on('window-all-closed', () => {});

async function run() {
  await app.whenReady();
  const ids = ['br-1', 'br-2', 'cn-1'];
  const records = {};
  for (const id of ids) {
    const ses = session.fromPartition(`persist:naruto-${id}`);
    const win = new BrowserWindow({
      show: false,
      webPreferences: { partition: `persist:naruto-${id}`, nodeIntegration: false, contextIsolation: true },
    });
    const url = `${fixtureURL}${mode}/${id}`;
    await win.loadURL(url);
    await win.webContents.executeJavaScript('window.fixtureReady || Promise.resolve(true)');
    const result = await win.webContents.executeJavaScript(`({
      cookie: document.cookie,
      localStorage: localStorage.getItem('naruto-cache-fixture'),
      title: document.title
    })`);
    records[id] = { ...result, bytes: await ses.getCacheSize() };
    win.destroy();
  }
  process.stdout.write(JSON.stringify({ mode, records }) + '\n');
}

run().then(() => app.quit(), error => {
  process.stderr.write(String(error?.stack || error) + '\n');
  app.exit(1);
});
