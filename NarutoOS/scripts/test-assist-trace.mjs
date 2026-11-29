import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import electron from 'electron';

const root = path.resolve(import.meta.dirname, '..');
const fixture = path.join(root, 'tests/assist-trace');
const artifacts = mkdtempSync(path.join(root, '.test-artifacts/assist-trace-'));
const tools = path.join(root, '.test-artifacts/pure-timer-speed-probe/toolchain');
const swf = path.join(artifacts, 'DailyTraceFixture.swf');
const host = path.join(artifacts, 'game.cjs');
execFileSync(path.join(tools, 'java/jdk8u504-b01/Contents/Home/bin/java'), [
  '-jar', path.join(tools, 'flex/lib/mxmlc.jar'), '-load-config=', '-target-player=11.2', '-swf-version=13',
  '-external-library-path=' + path.join(tools, 'playerglobal/32.0/playerglobal.swc'),
  '-source-path=' + path.join(root, 'flash-patches/cn-daily-wanted'),
  '-output=' + swf, path.join(fixture, 'DailyTraceFixture.as'),
], { cwd: path.join(tools, 'flex/frameworks'), stdio: 'inherit' });
await build({ entryPoints: [path.join(root, 'src/main/game.ts')], outfile: host, bundle: true,
  platform: 'node', target: 'node12', external: ['electron'] });

const env = { ...process.env, DAILY_TRACE_HOST: host, DAILY_TRACE_SWF: swf };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(electron, [path.join(fixture, 'runtime.cjs')], { env, cwd: root, stdio: 'inherit', timeout: 25000 });
console.log('Trace fixture log: ' + path.join(artifacts, 'host/assist-trace.log'));
