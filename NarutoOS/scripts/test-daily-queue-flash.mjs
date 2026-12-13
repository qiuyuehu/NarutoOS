import { prepareQuizSources } from '../tests/quiz-window-flash/sources.mjs';
import { fixtureDirectory, flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values: options } = parseArgs({ options: {
  candidate: { type: 'boolean' }, '10x': { type: 'boolean' }, 'no-reward': { type: 'boolean' },
} });
const speedTest = options['10x'];
const noReward = options['no-reward'];
const artifacts = fixtureDirectory('daily-queue-flash-');
console.log(options.candidate ? 'candidate' : 'baseline', path.relative(root, artifacts));

const daily = prepareQuizSources(path.join(root, 'flash-patches/cn-daily-wanted'), artifacts, options.candidate);
const fixture = path.join(root, 'tests/daily-queue-flash');
const teamFixture = path.join(fixture, 'team-src');
const quizFixture = path.join(root, 'tests/quiz-window-flash/src');
const { java, flex, player, frameworks, speedLibrary } = flashCompiler(root);
const sharedFixture = path.join(fixture, 'src');
const compile = (entry, output, sourceRoot = sharedFixture, extraRoots = []) => execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-source-path=' + [...new Set([sourceRoot, sharedFixture, ...extraRoots, daily])].join(path.delimiter),
  '-output=' + path.join(artifacts, output),
  path.join(sourceRoot, entry),
], { cwd: frameworks, stdio: 'inherit' });
compile('StrongFixture.as', 'StrongFixture.swf', sharedFixture, [quizFixture]);
if (!noReward) {
  compile('DailyQueueFixture.as', 'DailyQueueFixture.swf');
  compile('TeamDungeonFixture.as', 'TeamDungeonFixture.swf', teamFixture);
}
const electronEnv = { ...process.env, DAILY_QUEUE_FIXTURE_SWF: path.join(artifacts, 'DailyQueueFixture.swf'),
  DAILY_STRONG_FIXTURE_SWF: path.join(artifacts, 'StrongFixture.swf'),
  DAILY_TEAM_DUNGEON_FIXTURE_SWF: path.join(artifacts, 'TeamDungeonFixture.swf') };
delete electronEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(fixture, 'runtime.cjs')];
if (noReward) args.push('--no-reward');
if (speedTest) {
  Object.assign(electronEnv, {
    DYLD_INSERT_LIBRARIES: speedLibrary,
    NARUTO_GSCALE_MODE: 'sites',
    NARUTO_GSCALE_SITES: 'PepperFlashPlayer@1a7143,PepperFlashPlayer@1a70f5',
    NARUTO_GSCALE_RATE: '10',
  });
  args.push('--10x');
}
execFileSync(path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), args, {
  cwd: root,
  stdio: 'inherit',
  env: electronEnv,
});
