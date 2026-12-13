import { flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { java, flex, player, frameworks } = flashCompiler(root);
const fixture = path.join(root, 'tests/expedition-reward-flash');
const output = path.join(root, '.test-artifacts/expedition-reward-flash/ExpeditionRewardFixture.swf');
const sources = [
  path.join(fixture, 'src'),
  path.join(root, 'tests/native-auto-battle/src'),
  path.join(root, 'flash-patches/cn-daily-wanted'),
];
fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-source-path=' + sources.join(path.delimiter),
  '-output=' + output,
  path.join(fixture, 'src/ExpeditionRewardFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });

const env = { ...process.env, EXPEDITION_REWARD_SWF: output };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env,
});
