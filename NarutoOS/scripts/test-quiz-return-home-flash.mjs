import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tools = path.join(root, '.test-artifacts/pure-timer-speed-probe/toolchain');
const fixture = path.join(root, 'tests/quiz-return-home-flash');
const output = path.join(root, '.test-artifacts/quiz-return-home-flash/QuizReturnHomeFixture.swf');
const sources = [
  path.join(fixture, 'src'),
  // Native command/BoxManager stand-ins; the queue, factory, Wanted, and Quiz are production.
  path.join(root, 'tests/wanted-monitor-flash/src'),
  path.join(root, 'tests/player-visibility-flash/src'),
  path.join(root, 'flash-patches/cn-daily-wanted'),
];
fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync(path.join(tools, 'java/jdk8u504-b01/Contents/Home/bin/java'), [
  '-jar', path.join(tools, 'flex/lib/mxmlc.jar'), '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + path.join(tools, 'playerglobal/32.0/playerglobal.swc'),
  '-source-path=' + sources.join(path.delimiter), '-output=' + output,
  path.join(fixture, 'src/QuizReturnHomeFixture.as'),
], { cwd: path.join(tools, 'flex/frameworks'), stdio: 'inherit' });

const env = { ...process.env, QUIZ_RETURN_HOME_SWF: output };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env,
});
