import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/escort-transit-native-flash');
const speedTest = process.argv.includes('--10x');
const artifacts = path.join(root, '.test-artifacts', speedTest ? 'escort-transit-native-flash-10x' : 'escort-transit-native-flash');
const rewardFixture = path.join(root, 'tests/escort-reward-evidence/src');
const tools = path.join(root, '.test-artifacts/pure-timer-speed-probe/toolchain');
fs.mkdirSync(artifacts, { recursive: true });
const java = path.join(tools, 'java/jdk8u504-b01/Contents/Home/bin/java');
const swf = path.join(artifacts, 'EscortTransitFixture.swf');
execFileSync(java, [
  '-jar', path.join(tools, 'flex/lib/mxmlc.jar'), '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + path.join(tools, 'playerglobal/32.0/playerglobal.swc'),
  '-source-path=' + [path.join(fixture, 'src'), rewardFixture, path.join(root, 'flash-patches/cn-daily-wanted')].join(path.delimiter),
  '-output=' + swf, path.join(fixture, 'src/EscortTransitFixture.as'),
], { cwd: path.join(tools, 'flex/frameworks'), stdio: 'inherit' });

const env = { ...process.env, ESCORT_TRANSIT_NATIVE_SWF: swf };
delete env.ELECTRON_RUN_AS_NODE;
if (speedTest) {
  Object.assign(env, {
    DYLD_INSERT_LIBRARIES: path.join(root, 'assets/game-speed/libgame-speed.dylib'),
    NARUTO_GSCALE_MODE: 'sites',
    NARUTO_GSCALE_SITES: 'PepperFlashPlayer@1a7143,PepperFlashPlayer@1a70f5',
    NARUTO_GSCALE_RATE: '10',
  });
}
execFileSync(path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  [path.join(fixture, 'runtime.cjs')], { cwd: root, stdio: 'inherit', env });
