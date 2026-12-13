import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';

const cwd = path.resolve(import.meta.dirname, '..');
for (const script of ['check-assist-pack', 'check-activity-assist', 'check-localization-pack']) {
  execFileSync(process.execPath, ['scripts/' + script + '.mjs'], { cwd, stdio: 'inherit' });
}
console.log('以上仅确认资源完整性与汉化规则，以下单独核对补丁构建来源。');
const check = spawnSync('python3', ['-B', 'scripts/patch_provenance.py', ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
if (check.error) throw check.error;
process.exitCode = check.status ?? 1;
