import { fixtureDirectory, flashCompiler } from '../tests/helpers/artifacts.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { build } from 'esbuild';
import electron from 'electron';

const root = path.resolve(import.meta.dirname, '..');
const fixture = path.join(root, 'tests/assist-trace');
const artifacts = fixtureDirectory('assist-trace-');
const { java, flex, player, frameworks } = flashCompiler(root);
const swf = path.join(artifacts, 'DailyTraceFixture.swf');
const host = path.join(artifacts, 'game.cjs');
execFileSync(java, [
  '-jar', flex, '-load-config=', '-target-player=11.2', '-swf-version=13',
  '-external-library-path=' + player,
  '-source-path=' + path.join(root, 'flash-patches/cn-daily-wanted'),
  '-output=' + swf, path.join(fixture, 'DailyTraceFixture.as'),
], { cwd: frameworks, stdio: 'inherit' });
await build({ entryPoints: [path.join(root, 'src/main/game.ts')], outfile: host, bundle: true,
  platform: 'node', target: 'node12', external: ['electron'] });

const env = { ...process.env, DAILY_TRACE_HOST: host, DAILY_TRACE_SWF: swf };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(electron, [path.join(fixture, 'runtime.cjs')], { env, cwd: root, stdio: 'inherit', timeout: 25000 });
console.log('Trace fixture log: ' + path.join(artifacts, 'host/assist-trace.log'));
