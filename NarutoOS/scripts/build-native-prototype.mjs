import { digest, recordLauncherBuild } from './launcher-build.mjs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { renameSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { distDir, gameSpeedArchArgs, installNameArgs, intelTest, swiftTargetArgs } from './build-target.mjs';
import { updateSourceFiles } from './update-sources.mjs';
import { beginNativeBuild, gameSpeedInputs } from './game-speed-artifact.mjs';
import { transformLauncherHtml, validateLauncherFiles } from './launcher-html-check.mjs';
const dist = (...parts) => path.join(distDir, ...parts);
const finishNativeBuild = beginNativeBuild(dist('prototype/native'), intelTest);
// Keep the Swift module cache inside the build output so sandboxed builds do not
// depend on the system temporary directory being writable.
const moduleCache = path.resolve(dist('swift-module-cache'));
mkdirSync(moduleCache, { recursive: true });
const targets = [
  ['core', ['Diagnostics.swift', 'Transport.swift', 'I18n.swift', 'Management.swift', 'ManagementValidation.swift', 'BatchHistory.swift', 'GameCache.swift', 'HostIdentity.swift', 'LoginSlots.swift',
    'CoreProtocol.swift', 'CoreState.swift', 'GameSpeedArtifact.swift', 'HostLifecycle.swift', 'ProfileCatalog.swift', 'BatchCoordinator.swift', 'Core.swift']],
  ['center', ['Transport.swift', 'I18n.swift', ...updateSourceFiles, 'UpdateProgressPanel.swift', 'UpdateReconciliation.swift', 'UpdateUI.swift', 'Management.swift', 'ManagementValidation.swift', 'Packaged.swift', 'CenterWindowLayout.swift', 'CenterSnapshot.swift', 'CenterFixture.swift', 'Diagnostics.swift', 'DiagnosticArchive.swift', 'DiagnosticPanel.swift', 'CenterMenu.swift', 'Center.swift']],
  ['updater', ['Transport.swift', 'I18n.swift', ...updateSourceFiles, 'Updater.swift']]
];
const executables = {};
for (const [name, files] of targets) {
  const target = dist(`prototype/native/${name}`);
  const output = intelTest ? target : target + '.' + randomUUID();
  execFileSync('/usr/bin/xcrun', ['swiftc', ...swiftTargetArgs, ...(intelTest ? ['-D', 'NARUTO_INTEL_TEST'] : []), '-O', '-module-cache-path', moduleCache, ...files.map(file => `src/prototype/native/${file}`), '-o', output], { stdio: 'inherit' });
  if (!intelTest) {
    if (name !== 'updater') executables[target] = digest(output);
    renameSync(output, target);
  }
}
await build({ entryPoints: ['src/prototype/host/main.ts'], outfile: dist('prototype/host.js'), bundle: true, platform: 'node', target: 'node12', external: ['electron'] });
await build({ entryPoints: ['src/prototype/host/preload.ts'], outfile: dist('prototype/host-preload.js'), bundle: true, platform: 'node', target: 'node12', external: ['electron'] });
await build({ entryPoints: ['src/prototype/host/toolbar.ts'], outfile: dist('prototype/toolbar.js'), bundle: true, platform: 'browser', target: 'chrome87' });
for (const file of ['toolbar.html', 'toolbar.css']) copyFileSync(`src/prototype/host/${file}`, dist(`prototype/${file}`));
copyFileSync('src/renderer/style.css', dist('prototype/host-style.css'));

mkdirSync(dist('prototype/launcher'),{recursive:true});
await build({entryPoints:['src/prototype/launcher/bridge.ts'],outfile:dist('prototype/launcher/bridge.js'),bundle:true,platform:'browser',target:'safari15'});
for (const file of ['app.js', 'style.css', 'lobby.css', 'roster.css', 'book.css', 'honey.png', 'zhiyan-avatar.png']) {
  copyFileSync(dist('renderer', file), dist('prototype/launcher', file));
}
copyFileSync('src/prototype/launcher/center.css', dist('prototype/launcher/center.css'));
const artwork = 'data:image/png;base64,' + readFileSync(dist('renderer/zhiyan.png')).toString('base64');
const html = transformLauncherHtml(readFileSync(dist('renderer/index.html'), 'utf8'), artwork);
writeFileSync(dist('prototype/launcher/index.html'), html);
validateLauncherFiles(dist('prototype/launcher'));

const buildID = finishNativeBuild(output => {
  const flags = [...gameSpeedArchArgs, '-shared', '-O2', '-fPIC', ...installNameArgs('libgame-speed.dylib')];
  const inputs = gameSpeedInputs(flags);
  execFileSync('/usr/bin/clang', [...flags, '-o', output, 'native/game-speed/hook.c', 'native/game-speed/fishhook/fishhook.c']);
  for (const arch of intelTest ? ['x86_64'] : ['x86_64', 'arm64']) {
    execFileSync('/usr/bin/lipo', ['-verify_arch', arch, output]);
  }
  return inputs;
});
if (!intelTest) recordLauncherBuild(process.cwd(), buildID, executables);
console.log('C架构：WK启动中心、原生核心与游戏宿主已构建（未打包安装）');
