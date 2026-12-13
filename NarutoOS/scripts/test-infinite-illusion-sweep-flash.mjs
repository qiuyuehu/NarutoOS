import { flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { java, flex, player, frameworks } = flashCompiler(root);
const fixture = path.join(root, 'tests/infinite-illusion-sweep-flash');
const output = path.join(root, '.test-artifacts/infinite-illusion-sweep-flash');
fs.mkdirSync(output, { recursive: true });
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-source-path=' + [path.join(fixture, 'src'), path.join(root, 'flash-patches/cn-daily-wanted')].join(path.delimiter),
  '-output=' + path.join(output, 'InfiniteIllusionSweepFixture.swf'),
  path.join(fixture, 'src/InfiniteIllusionSweepFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });
const env = { ...process.env, INFINITE_SWEEP_FIXTURE_SWF: path.join(output, 'InfiniteIllusionSweepFixture.swf') };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env,
});
