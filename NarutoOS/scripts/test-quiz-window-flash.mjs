import { fixtureDirectory, flashCompiler } from '../tests/helpers/artifacts.mjs';
import { prepareQuizSources } from '../tests/quiz-window-flash/sources.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values: options } = parseArgs({ options: {
  candidate: { type: 'boolean' }, 'source-only': { type: 'boolean' }, 'expiry-probe': { type: 'boolean' },
} });
const probe = !!options['expiry-probe'];
if (options['source-only'] && (!options.candidate || probe)) throw Error('--source-only 仅用于 --candidate');
const mode = options.candidate ? 'candidate' : 'baseline';
const artifacts = fixtureDirectory('quiz-window-' + mode + '-');
const daily = prepareQuizSources(path.join(root, 'flash-patches/cn-daily-wanted'), artifacts, options.candidate, probe);
console.log(mode, path.relative(root, daily), probe ? '模拟过期（900000ms 缩至 1500ms）' : '原计时');
if (options['source-only']) process.exit(0);

const { java, flex, player, frameworks } = flashCompiler(root);
const fixture = path.join(root, 'tests/quiz-window-flash');
const output = path.join(artifacts, 'QuizWindowFixture.swf');
const sources = [
  path.join(fixture, 'src'),
  daily,
  path.join(root, 'tests/grocery-native-flash/src'),
];
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-define=CONFIG::expiryProbe,' + probe,
  '-source-path=' + sources.join(path.delimiter),
  '-output=' + output,
  path.join(fixture, 'src/QuizWindowFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });

const env = { ...process.env, QUIZ_WINDOW_SWF: output, QUIZ_EXPIRY_PROBE: String(probe) };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env,
});
