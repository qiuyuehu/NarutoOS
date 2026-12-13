import { flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = path.join(root, '.test-artifacts/native-auto-battle');
const fixture = path.join(root, 'tests/native-auto-battle');
const { java, flex, player, frameworks } = flashCompiler(root);
fs.mkdirSync(artifacts, { recursive: true });
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-source-path=' + [path.join(fixture, 'src'), path.join(root, 'flash-patches/cn-daily-wanted')].join(path.delimiter),
  '-output=' + path.join(artifacts, 'NativeAutoBattleFixture.swf'),
  path.join(fixture, 'src', 'NativeAutoBattleFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });

const electronEnv = { ...process.env,
  NATIVE_AUTO_BATTLE_SWF: path.join(artifacts, 'NativeAutoBattleFixture.swf') };
delete electronEnv.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env: electronEnv,
});
