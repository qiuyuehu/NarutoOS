import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { requiredLauncherMarkers, transformLauncherHtml, validateLauncherFiles, validateLauncherHtml } from './launcher-html-check.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const built = fs.readFileSync(project + 'dist/prototype/launcher/index.html', 'utf8');
let passes = 0;
const check = (name, fn) => { fn(); passes += 1; console.log('PASS ' + name); };

check('built launcher HTML and resources pass validation', () => validateLauncherFiles(project + 'dist/prototype/launcher'));
check('release entry points exclude retired password management', () => {
  const retired = /credentials\.(metadata|reveal|addManual|edit|remove|list|select|needsSave|stageSave)|game:(candidates|choose|submit)|narutoCredentials|naruto_login_credentials|LoginCredential(Script|Bridge|Layout)|CoreVault|credential-create|edit-password|save-prompt|password\.(savePrompt|trigger)|cn\.youye\.naruto-os\.(credentials|test\.native-core\.credentials)/;
  for (const file of [
    'prototype/launcher/index.html', 'prototype/launcher/app.js', 'prototype/launcher/bridge.js',
    'prototype/host.js', 'prototype/host-preload.js', 'prototype/toolbar.html', 'prototype/toolbar.js',
    'preload/game.js', 'shared/messages.json', 'prototype/native/core', 'prototype/native/center',
    'native/keychain', 'native/libnaruto-login.dylib', 'native/embedded-login.node',
  ]) {
    const content = fs.readFileSync(project + 'dist/' + file).toString('latin1');
    assert(!retired.test(content), file + ' contains a retired password entry point');
  }
});
const template = fs.readFileSync(project + 'dist/renderer/index.html', 'utf8');
for (const [step, marker] of [
  ['样式', '</head>'], ['Bridge', '<script src="app.js"></script>'], ['状态栏', '<div class="lobby-status-area">'],
  ['自动关闭', '<!--center-auto-close-->'], ['立绘', 'src="zhiyan.png"'],
]) {
  check(step + ' target inside a comment is unavailable', () => {
    const changed = template.replace(marker, '<!-- ' + marker + ' -->');
    assert.throws(() => transformLauncherHtml(changed, 'data:image/png;base64,AA=='), new RegExp('变换 ' + step + ' .*实际 0 次'));
  });
  for (const copies of [0, 2]) check(step + ' target count ' + copies, () => {
    const changed = template.replace(marker, marker.repeat(copies));
    assert.throws(() => transformLauncherHtml(changed, 'data:image/png;base64,AA=='), new RegExp('变换 ' + step + ' .*实际 ' + copies + ' 次'));
  });
}
check('commented output cannot satisfy Bridge or node requirements', () => {
  for (const marker of ['<script src="bridge.js"></script>', '<div id="selection-summary"></div>']) {
    assert.throws(() => validateLauncherHtml(built.replace(marker, '<!--' + marker + '-->')), /启动页输出/);
  }
});
check('app before bridge is rejected', () => {
  const reversed = built.replace('src="app.js"', 'src="swap.js"').replace('src="bridge.js"', 'src="app.js"').replace('src="swap.js"', 'src="bridge.js"');
  assert.throws(() => validateLauncherHtml(reversed), /先加载 Bridge/);
});
check('duplicate generated nodes are rejected', () => {
  assert.throws(() => validateLauncherHtml(built.replace('id="runtime-summary"', 'id="runtime-summary" id="runtime-summary"')), /runtime-summary/);
});
check('truncated-content marker is rejected', () => {
  const broken = built.replace('id="profile-deck"', 'id="profile-deck" ... (line truncated to 2000 chars)');
  assert.throws(() => validateLauncherHtml(broken), /truncated-content marker/);
});
check('missing profile-deck is rejected', () => {
  const broken = built.replace('id="profile-deck"', 'id="profile-deck-removed"');
  assert.throws(() => validateLauncherHtml(broken), /profile-deck/);
});
check('missing check-update button is rejected', () => {
  const broken = built.replace('id="about-check-update"', 'id="about-check-update-removed"');
  assert.throws(() => validateLauncherHtml(broken), /about-check-update/);
});
for(const id of ['book-chapters','dialog-mark','game-cache','moonrise','theme-toggle','settings-region','profiles-all']){
  const marker='id="'+id+'"';
  check(id+' is present exactly once',()=>{
    assert.throws(()=>validateLauncherHtml(built.replace(marker,'')),new RegExp(id));
    assert.throws(()=>validateLauncherHtml(built.replace(marker,marker+' '+marker)),new RegExp(id));
  });
}
check('empty document is rejected', () => {
  assert.throws(() => validateLauncherHtml(''), /empty/);
});
check('all required markers are declared', () => {
  assert(requiredLauncherMarkers.includes('id="profile-deck"') && requiredLauncherMarkers.includes('id="about-check-update"'));
});
console.log('启动页完整性检查通过：' + passes + ' 项');
