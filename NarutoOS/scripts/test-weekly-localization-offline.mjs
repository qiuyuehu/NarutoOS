import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';
import { buildSync } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.resolve(process.argv[2] || path.join(root, '.test-artifacts/ninja-weekly-offline'));
const rulesDirectory = path.resolve(process.argv[3] || path.join(root, 'assets/localization/pack'));
const oracle = path.join(root, 'tests/helpers/weekly-localization-oracle.py');
const converterPath = path.join(root, 'src/main/weekly-localization-converter.ts');
const converterModule = new Module(converterPath);
const bundle = buildSync({
  entryPoints: [converterPath], bundle: true, platform: 'node', format: 'cjs', write: false,
}).outputFiles[0].text;
converterModule._compile(bundle, converterPath);
const { convertWeeklyResource } = converterModule.exports;

const files = { archive: 'item1.pkg', detail: 'SkillKeyDescCFG.cfg' };
const baselineFiles = { archive: 'item1.madara-zh-CN.pkg', detail: 'SkillKeyDescCFG.madara-zh-CN.cfg' };
const readOriginal = filename => fs.readFileSync(path.join(fixtures, 'original', filename));
const manifest = JSON.parse(fs.readFileSync(path.join(fixtures, 'baseline/manifest.json'), 'utf8'));
const historicalRules = Object.fromEntries(Object.entries(baselineFiles).map(([kind, filename]) => {
  const override = manifest.resourceOverrides.find(entry => entry.file === filename);
  assert.ok(override, `Missing historical rules for ${filename}`);
  return [kind, override.entries];
}));
const currentRules = Object.fromEntries(Object.keys(files).map(kind => {
  const name = path.join(rulesDirectory, `ninja-${kind}.zh-CN.json`);
  const resource = JSON.parse(fs.readFileSync(name, 'utf8'));
  assert.equal(resource.kind, kind);
  return [kind, resource.entries];
}));
const results = fs.mkdtempSync(path.join(os.tmpdir(), 'naruto-weekly-oracle-'));
const runOracle = action => execFileSync('python3', [oracle, action, fixtures, results], { stdio: 'inherit' });
const reports = {};

function convert(label, kind, body, entries, filename) {
  const start = performance.now();
  const result = convertWeeklyResource(kind, body, entries);
  console.log(`${label}: ${Math.round(performance.now() - start)} ms, ${result.report.rewritten} rewritten / ${result.report.unchanged} unchanged / ${result.report.skipped} skipped`);
  reports[label] = result.report;
  fs.writeFileSync(path.join(results, filename), result.body);
}

try {
  runOracle('prepare');

  const newArchive = readOriginal('new-item1.pkg');
  const newDetail = readOriginal('new-SkillKeyDescCFG.cfg');
  const truncatedArchive = deflateSync(inflateSync(newArchive).subarray(0, -1));
  assert.throws(() => convertWeeklyResource('archive', truncatedArchive, historicalRules.archive));
  assert.throws(() => convertWeeklyResource('detail', deflateSync(Buffer.from([10, 11, 1, 255])), historicalRules.detail));
  assert.throws(() => convertWeeklyResource('detail', newDetail.subarray(0, -1), historicalRules.detail));
  for (const [kind, filename] of [
    ['archive', 'missing-member.pkg'],
    ['archive', 'duplicate-member.pkg'],
    ['detail', 'duplicate-row.cfg'],
  ]) {
    const malformed = fs.readFileSync(path.join(results, filename));
    assert.throws(() => convertWeeklyResource(kind, malformed, historicalRules[kind]), filename);
  }
  console.log('Rejected truncated or malformed bodies, missing or duplicate target members, and a duplicate row.');

  for (const kind of Object.keys(files)) {
    fs.writeFileSync(path.join(results, `current-${kind}-rules.json`), JSON.stringify(currentRules[kind]));
  }
  for (const [suite, rules] of [['historical', historicalRules], ['current', currentRules]]) {
    for (const version of ['old', 'new']) {
      for (const [kind, file] of Object.entries(files)) {
        const filename = `${version}-${file}`;
        convert(`${suite}-${version}-${kind}`, kind, readOriginal(filename), rules[kind], `${suite}-${filename}`);
      }
    }
  }

  const changed = fs.readFileSync(path.join(results, 'changed-original.cfg'));
  convert('changed-detail', 'detail', changed, historicalRules.detail, 'changed-localized.cfg');
  convert('shared-reference', 'detail', newDetail, [
    { rowId: '88', field: 'keys', source: 'Violência', translation: '暴力' },
  ], 'shared-string-localized.cfg');
  const noChange = convertWeeklyResource('detail', newDetail, [
    { rowId: '88', field: 'keys', source: 'Violência', translation: 'Violência' },
  ]);
  assert.deepEqual(noChange.body, newDetail);
  assert.deepEqual(noChange.report, { matched: 1, rewritten: 0, unchanged: 1, skipped: 0, reviews: [] });
  fs.writeFileSync(path.join(results, 'reports.json'), JSON.stringify(reports));
  runOracle('check');
} finally {
  fs.rmSync(results, { recursive: true, force: true });
}
