import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/wanted-monitor-flash');
const speedTest = process.argv.includes('--10x');
const speedSwitchSmokeTest = process.argv.includes('--speed-switch-smoke');
const finalTimeoutTest = process.argv.includes('--final-timeout');
const finalTimeoutBRTest = process.argv.includes('--final-timeout-br');
const finalTimeoutRealTest = process.argv.includes('--final-timeout-real');
if ([speedTest, speedSwitchSmokeTest, finalTimeoutTest, finalTimeoutBRTest, finalTimeoutRealTest].filter(Boolean).length > 1)
  throw new Error('Choose one test mode');
const artifacts = path.join(root, '.test-artifacts', speedSwitchSmokeTest ? 'wanted-speed-switch-smoke' : finalTimeoutRealTest ? 'wanted-final-timeout-real-flash' : finalTimeoutBRTest ? 'wanted-final-timeout-br-flash' : finalTimeoutTest ? 'wanted-final-timeout-flash' : speedTest ? 'wanted-monitor-flash-10x' : 'wanted-monitor-flash');
const tools = path.join(root, '.test-artifacts/pure-timer-speed-probe/toolchain');
fs.mkdirSync(artifacts, { recursive: true });
const source = path.join(artifacts, 'source');
fs.rmSync(source, { recursive: true, force: true });
fs.cpSync(path.join(root, 'flash-patches/cn-daily-wanted'), source, { recursive: true });
// Shorten only the production regional implementation selected by the scenario.
function shorten(fileName, replacements) {
  const file = path.join(source, 'narutoos/daily', fileName);
  let text = fs.readFileSync(file, 'utf8');
  for (const [expected, replacement] of replacements) {
    if (text.split(expected).length !== 2)
      throw new Error(`Expected one production timer in ${fileName}: ${expected}`);
    text = text.replace(expected, replacement);
  }
  fs.writeFileSync(file, text);
}
if (finalTimeoutTest) {
  shorten('CnWantedRun.as', [
    // Put expiry just before the sixth nominal 1s sample, not on a scheduler tie.
    ['FINAL_ATTEMPT_TIMEOUT:int = 300000', 'FINAL_ATTEMPT_TIMEOUT:int = 5900'],
    ['MONITOR_TIMEOUT:int = 900000', 'MONITOR_TIMEOUT:int = 6000'],
  ]);
}
if (finalTimeoutBRTest) {
  shorten('BrWantedRun.as', [
    ['FINAL_ATTEMPT_TIMEOUT:int = 300000', 'FINAL_ATTEMPT_TIMEOUT:int = 10000'],
    ['NO_PROGRESS_TIMEOUT:int = 900000', 'NO_PROGRESS_TIMEOUT:int = 6000'],
    ['NETWORK_WAIT_MIN_MS:int = 900000', 'NETWORK_WAIT_MIN_MS:int = 6000'],
  ]);
}
const java = path.join(tools, 'java/jdk8u504-b01/Contents/Home/bin/java');
execFileSync(java, [
  '-jar', path.join(tools, 'flex/lib/mxmlc.jar'), '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-includes=def.BoxFlagDef,def.ModelDef,task.defs.TaskTypeDef,user.def.UserStateDef,serverProto.fight.FightStartType,def.PluginDef',
  '-external-library-path=' + path.join(tools, 'playerglobal/32.0/playerglobal.swc'),
  '-source-path=' + [source, path.join(fixture, 'src')].join(path.delimiter),
  '-output=' + path.join(artifacts, 'WantedFixture.swf'),
  path.join(fixture, 'src/WantedFixture.as'),
], { cwd: path.join(tools, 'flex/frameworks'), stdio: 'inherit' });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
if (speedTest) {
  Object.assign(env, {
    DYLD_INSERT_LIBRARIES: path.join(root, 'assets/game-speed/libgame-speed.dylib'),
    NARUTO_GSCALE_MODE: 'sites',
    NARUTO_GSCALE_SITES: 'PepperFlashPlayer@1a7143,PepperFlashPlayer@1a70f5',
    NARUTO_GSCALE_RATE: '10',
  });
}
if (finalTimeoutRealTest) {
  Object.assign(env, {
    DYLD_INSERT_LIBRARIES: path.join(root, 'assets/game-speed/libgame-speed.dylib'),
    NARUTO_GSCALE_MODE: 'sites',
    NARUTO_GSCALE_SITES: 'PepperFlashPlayer@1a7143,PepperFlashPlayer@1a70f5',
    NARUTO_GSCALE_RATE: '1',
    NARUTO_SIGNAL_SWITCH: '1',
    NARUTO_GSCALE_START: '1',
  });
}
if (speedSwitchSmokeTest) {
  Object.assign(env, {
    DYLD_INSERT_LIBRARIES: path.join(root, 'assets/game-speed/libgame-speed.dylib'),
    NARUTO_GSCALE_MODE: 'sites',
    NARUTO_GSCALE_SITES: 'PepperFlashPlayer@1a7143,PepperFlashPlayer@1a70f5',
    NARUTO_GSCALE_RATE: '1',
    NARUTO_SIGNAL_SWITCH: '1',
    NARUTO_GSCALE_START: '1',
  });
}
const electron = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const args = [path.join(fixture, 'runtime.cjs')];
if (speedTest) args.push('--10x');
if (speedSwitchSmokeTest) args.push('--speed-switch-smoke');
if (finalTimeoutTest) args.push('--final-timeout');
if (finalTimeoutBRTest) args.push('--final-timeout-br');
if (finalTimeoutRealTest) args.push('--final-timeout-real');
execFileSync(electron, args, {
  cwd: root, stdio: 'inherit', env,
});
