// Validates the shipped localization pack before it is packaged, using the same
// contract reader the game host runs. A stale manifest entry fails here instead
// of silently disabling every replacement at runtime.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, '.test-artifacts/localization-pack-check/pack.cjs');
await mkdir(path.dirname(output), { recursive: true });
await build({ entryPoints: [path.join(root, 'src/main/localization-pack.ts')], outfile: output, bundle: true, platform: 'node', format: 'cjs', target: 'node12' });
const { NINJA_LOCALIZATION_KINDS, readLocalizationPack, readNinjaLocalizationRules } = await import(pathToFileURL(output).href);
try {
  const directory = path.join(root, 'assets/localization');
  const pack = readLocalizationPack(directory);
  const rules = NINJA_LOCALIZATION_KINDS.map(kind => readNinjaLocalizationRules(directory, kind));
  execFileSync('python3', [path.join(root, 'scripts/prepare-ninja-pilot-localization.py'), '--check'], { stdio: 'inherit' });
  console.log(`汉化资源清单校验通过：${pack.resources.length + 1} 项静态资源，mainUI ${pack.entryBytes.length} 字节`);
  console.log(`忍者汉化规则校验通过：${rules.map(item => `${item.kind} ${item.entries.length} 条`).join('，')}`);
} catch (error) {
  console.error(`汉化资源清单校验失败：${error.message}`);
  process.exitCode = 1;
}
