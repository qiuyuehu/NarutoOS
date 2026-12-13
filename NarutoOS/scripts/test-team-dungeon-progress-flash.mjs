import { flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { java, flex, player, frameworks } = flashCompiler(root);
const fixture = path.join(root, 'tests/team-dungeon-progress-flash');
const out = path.join(root, '.test-artifacts/team-dungeon-progress-flash');
fs.mkdirSync(out, { recursive: true });
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2',
  '-swf-version=13', '-debug=true', '-strict=true', '-theme=',
  '-external-library-path=' + player,
  '-source-path=' + [path.join(fixture, 'src'), path.join(root, 'flash-patches/cn-daily-wanted')].join(path.delimiter),
  '-output=' + path.join(out, 'TeamDungeonProgressFixture.swf'),
  path.join(fixture, 'src/TeamDungeonProgressFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });
const env = { ...process.env, TEAM_DUNGEON_PROGRESS_SWF: path.join(out, 'TeamDungeonProgressFixture.swf') };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(path.join(root, 'node_modules/.bin/electron'), [path.join(fixture, 'runtime.cjs')], {
  cwd: root, stdio: 'inherit', env,
});
