// Run after the offline oracle has extracted and authenticated the four fixtures.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert').strict;
const outdir = process.argv[2];
const { WeeklyLocalizationCache } = require(path.join(outdir, 'weekly-localization-cache.js'));
const { WeeklyLocalizationResponses } = require(path.join(outdir, 'weekly-localization-response.js'));
const { readNinjaLocalizationRules } = require(path.join(outdir, 'localization-pack.js'));
const work = fs.mkdtempSync(path.join(outdir, 'run-'));
app.setPath('userData', path.join(work, 'profile'));
const worker = path.join(outdir, 'weekly-localization-worker.js');
const files = path.resolve('.test-artifacts/ninja-weekly-offline/original');
const hash = body => crypto.createHash('sha256').update(body).digest('hex');
const now = () => Number(process.hrtime.bigint()) / 1e6;

async function test() {
  const cacheDir = path.join(work, 'cache');
  const cache = new WeeklyLocalizationCache(cacheDir, worker);
  const win = new BrowserWindow({ show: false });
  let sample;
  const server = http.createServer((req, res) => {
    if (req.url !== '/fixture') return res.end('<html></html>');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(sample);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    const debug = win.webContents.debugger;
    debug.attach('1.3');
    await debug.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*/fixture', requestStage: 'Response' }] });
    const results = [];
    let handle;
    debug.on('message', (_event, method, params) => {
      if (method === 'Fetch.requestPaused') handle(params);
    });
    for (const kind of ['archive', 'detail']) {
      const rules = readNinjaLocalizationRules(path.resolve(process.env.NARUTO_WEEKLY_RULES_ROOT || 'assets/localization'), kind);
      const responses = new WeeklyLocalizationResponses([rules], cache, 5000);
      const resourcePath = kind === 'archive' ? 'archives/item1.pkg' : 'skill/SkillKeyDescCFG.cfg';
      const target = responses.match('https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.41Build300/config/' + resourcePath);
      for (const group of ['old', 'new']) {
        sample = fs.readFileSync(path.join(files, `${group}-${kind === 'archive' ? 'item1.pkg' : 'SkillKeyDescCFG.cfg'}`));
        const outputHashes = [];
        for (const mode of ['original', 'miss', 'hit']) {
          let completed, failed;
          const paused = new Promise((resolve, reject) => { completed = resolve; failed = reject; });
          handle = async pause => {
            const { requestId } = pause;
            const start = now();
            try {
              let result;
              if (mode === 'original') await debug.sendCommand('Fetch.continueRequest', { requestId });
              else {
                result = await responses.respond(debug, pause, target);
                assert.equal(result.outcome, 'applied', JSON.stringify(result));
                assert.equal(result.cache, mode);
                assert.equal(result.inputDigest, hash(sample));
              }
              results.push({ group, kind, mode, pauseMs: now() - start, timings: result && result.timings });
              completed();
            } catch (error) { failed(error); }
          };
          const read = win.webContents.executeJavaScript("fetch('/fixture').then(r=>r.arrayBuffer()).then(async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join(''))");
          const [received] = await Promise.all([read, paused]);
          if (mode === 'original') assert.equal(received, hash(sample));
          else { assert.notEqual(received, hash(sample)); outputHashes.push(received); }
        }
        assert.equal(outputHashes[0], outputHashes[1]);
      }
      // After CDP has read a malformed body, continuing must deliver every original byte.
      const valid = sample;
      sample = valid.subarray(0, valid.length - 1);
      const fallback = new Promise((resolve, reject) => {
        handle = pause => responses.respond(debug, pause, target).then(resolve, reject);
      });
      const original = win.webContents.executeJavaScript("fetch('/fixture').then(r=>r.arrayBuffer()).then(async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join(''))");
      const [receipt, received] = await Promise.all([fallback, original]);
      assert.equal(receipt.outcome, 'fallback'); assert.equal(receipt.stage, 'convert');
      assert.equal(received, hash(sample));
      sample = valid;
      if (kind === 'detail') {
        const entry = rules.entries[0];
        const modified = { ...rules, entries: [{ ...entry, source: entry.source + '!', translation: entry.translation + '?' }, ...rules.entries.slice(1)] };
        modified.digest = hash(JSON.stringify([1, kind, modified.entries]));
        const [one, two] = await Promise.all([cache.apply(sample, modified), cache.apply(sample, modified)]);
        assert.equal(one.cache, 'miss'); assert.equal(two.shared, true);
        assert.equal(one.report.skipped, 1);
        const loaded = await cache.apply(sample, modified);
        assert.equal(loaded.cache, 'hit'); assert.deepEqual(loaded.report.reviews, one.report.reviews);
        const v2 = new WeeklyLocalizationCache(cacheDir, worker, 2);
        assert.equal((await v2.apply(sample, modified)).cache, 'miss');
        const cacheFile = fs.readdirSync(cacheDir).find(f => f.endsWith(`${modified.digest}-v1`));
        fs.appendFileSync(path.join(cacheDir, cacheFile), 'damaged');
        const rebuilt = await cache.apply(sample, modified);
        assert.equal(rebuilt.cache, 'rebuilt'); assert.deepEqual(rebuilt.body, one.body);
        const blocked = path.join(work, 'regular-file');
        fs.writeFileSync(blocked, '');
        const uncached = await new WeeklyLocalizationCache(blocked, worker).apply(sample, modified);
        assert.equal(uncached.cacheWriteFailed, true); assert.deepEqual(uncached.body, one.body);
      }
    }
    fs.writeFileSync(path.join(work, 'measurements.json'), JSON.stringify(results, null, 2));
    console.table(results.map(({ group, kind, mode, pauseMs }) => ({ group, kind, mode, pauseMs: +pauseMs.toFixed(2) })));
    console.log('PASS Electron response timings, cache invalidation, concurrent generation, integrity and failed persistence', work);
  } finally { win.destroy(); server.close(); }
}
app.whenReady().then(test).then(() => app.quit(), error => { console.error(error); app.exit(1); });
