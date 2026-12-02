import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import electron from 'electron';

const outdir = resolve('.test-artifacts/weekly-cache-test');
await build({ entryPoints: ['src/main/weekly-localization-cache.ts', 'src/main/weekly-localization-worker.ts', 'src/main/weekly-localization-response.ts', 'src/main/localization-pack.ts'],
  outdir, bundle: true, platform: 'node', target: 'node12' });
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(electron, ['tests/weekly-localization-cache-window.cjs', outdir], { env, stdio: 'inherit', timeout: 180_000 });
process.exitCode = result.status === 0 ? 0 : 1;
