const { app } = require('electron');
const fs = require('fs'), path = require('path'), assert = require('assert');
const { createLocalizationExperiment, createGameLocalization } = require('../.test-artifacts/localization-test/factory.cjs');
const root = fs.mkdtempSync(path.join(path.resolve(__dirname, '../.test-artifacts'), 'localization-check-'));
app.setPath('userData', path.join(root, '.test-artifacts/profile'));
const pack = path.join(root, '.test-artifacts/localization-2026-11-03/pack');
fs.mkdirSync(pack, { recursive: true });
const source = path.resolve(__dirname, '../assets/localization/pack');
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
const writePack = value => {
  for (const file of fs.readdirSync(source)) fs.copyFileSync(path.join(source, file), path.join(pack, file));
  fs.writeFileSync(path.join(pack, 'manifest.json'), JSON.stringify(value));
};
const results = [];
const check = (name, value) => { assert(value, name); results.push(name); console.log('PASS', name); };
app.whenReady().then(() => {
  try {
    delete process.env.NARUTO_LOCALIZATION_EXPERIMENT;
    delete process.env.NARUTO_BATTLE_MEMORY_EXPERIMENT;
    delete process.env.NARUTO_LOCALIZATION_ORIGINAL;
    check('ordinary application creates no localization bridge or reads pack', createLocalizationExperiment(root, () => {}) === undefined);
    process.env.NARUTO_LOCALIZATION_EXPERIMENT = '1';
    check('missing pack falls back to an isolated observation bridge', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack(manifest);
    check('matching pack enables exact-version replacement', !createLocalizationExperiment(root, () => {}).observeOnly);
    writePack({ ...manifest, resourceURL: manifest.resourceURL.replace('9.19', '9.20') });
    check('different resource version falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack({ ...manifest, resourceOverrides: manifest.resourceOverrides.map(item => item.id === 'naruto-crew-ui-zh-CN-v1' ? { ...item, resourceURL: item.resourceURL.replace('9.18', '9.19') } : item) });
    check('different CrewUI version falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack({ ...manifest, resourceOverrides: manifest.resourceOverrides.map(item => item.id === 'naruto-role-profile-ui-zh-CN-v1' ? { ...item, resourceURL: item.resourceURL.replace('8.43', '8.44') } : item) });
    check('different role profile version falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack({ ...manifest, resourceOverrides: manifest.resourceOverrides.map(item => item.id === 'naruto-task-track-ui-zh-CN-v1' ? { ...item, resourceURL: item.resourceURL.replace('6.93', '6.94') } : item) });
    check('different task tracker version falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack({ ...manifest, resourceOverrides: manifest.resourceOverrides.map(item => item.id === 'naruto-task-detail-ui-zh-CN-v1' ? { ...item, resourceURL: item.resourceURL.replace('6.93', '6.94') } : item) });
    check('different task detail version falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack({ ...manifest, resourceOverrides: manifest.resourceOverrides.map(item => item.id === 'naruto-daily-training-zh-CN-v1' ? { ...item, resourceURL: item.resourceURL.replace('6.93', '6.94') } : item) });
    check('different Daily Training version falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    writePack(manifest);
    fs.appendFileSync(path.join(pack, 'mainUI.zh-CN.swf'), 'changed');
    check('corrupt bytes fall back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    fs.writeFileSync(path.join(pack, 'manifest.json'), '{');
    check('malformed manifest falls back to original', createLocalizationExperiment(root, () => {}).observeOnly);
    // Normal mode uses the bundled pack and must never require an experiment profile.
    writePack(manifest);
    const productionPack = path.join(root, 'assets/localization/pack');
    fs.mkdirSync(path.dirname(productionPack), { recursive: true });
    fs.mkdirSync(productionPack, { recursive: true });
    for (const file of fs.readdirSync(pack)) fs.copyFileSync(path.join(pack, file), path.join(productionPack, file));
    app.setPath('userData', path.join(root, 'regular-profile'));
    check('disabled production localization reads no pack', createGameLocalization(root, false, () => {}) === undefined);
    check('production localization loads with ordinary user data', !createGameLocalization(root, true, () => {}).observeOnly);
    fs.appendFileSync(path.join(productionPack, 'ninja-archive.zh-CN.json'), '!');
    const diagnostics = [];
    const partial = createGameLocalization(root, true, () => {}, [], item => diagnostics.push(item));
    check('corrupt archive rules leave static localization and the detail handler available',
      partial.options.weekly.patterns().length === 1 && partial.options.weekly.patterns()[0].urlPattern.endsWith('SkillKeyDescCFG.cfg*') &&
      diagnostics.some(item => item.moduleId === 'weekly-ninja-archive' && item.state === 'unavailable'));
    fs.appendFileSync(path.join(productionPack, 'CrewUI.zh-CN.swf'), 'corrupt');
    check('corrupt production pack falls back without preventing startup', createGameLocalization(root, true, () => {}) === undefined);
    app.setPath('userData', path.join(root, '.test-artifacts/profile'));
    process.env.NARUTO_LOCALIZATION_ORIGINAL = '1';
    check('original control needs no usable localization pack', createLocalizationExperiment(root, () => {}).observeOnly);
    process.env.NARUTO_BATTLE_MEMORY_EXPERIMENT = '1';
    assert.throws(() => createLocalizationExperiment(root, () => {}), /单独启动/);
    check('memory and localization experiments are mutually exclusive', true);
    delete process.env.NARUTO_BATTLE_MEMORY_EXPERIMENT;
    app.setPath('userData', root);
    assert.throws(() => createLocalizationExperiment(root, () => {}), /隔离/);
    check('non-isolated user data is rejected', true);
    fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify({ ok: true, results }, null, 2));
    app.quit();
  } catch (error) { console.error(error); app.exit(1); }
});
