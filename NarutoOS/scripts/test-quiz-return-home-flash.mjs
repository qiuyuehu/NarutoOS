import { prepareQuizSources } from '../tests/quiz-window-flash/sources.mjs';
import { fixtureDirectory, flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values: options } = parseArgs({ options: { candidate: { type: 'boolean' } } });
const { java, flex, player, frameworks } = flashCompiler(root);
const fixture = path.join(root, 'tests/quiz-return-home-flash');
const artifacts = fixtureDirectory('quiz-return-home-flash-');
console.log(options.candidate ? 'candidate' : 'baseline', path.relative(root, artifacts));

const output = path.join(artifacts, 'QuizReturnHomeFixture.swf');
const sources = [
  path.join(fixture, 'src'),
  // Native command/BoxManager stand-ins; the queue, factory, Wanted, and Quiz are production.
  path.join(root, 'tests/wanted-monitor-flash/src'),
  path.join(root, 'tests/player-visibility-flash/src'),
  prepareQuizSources(path.join(root, 'flash-patches/cn-daily-wanted'), artifacts, options.candidate),
];
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-source-path=' + sources.join(path.delimiter), '-output=' + output,
  path.join(fixture, 'src/QuizReturnHomeFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });

const env = { ...process.env, QUIZ_RETURN_HOME_SWF: output };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env,
});
