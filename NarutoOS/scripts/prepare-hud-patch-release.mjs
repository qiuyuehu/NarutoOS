import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const sequence = Number(option('--sequence'));
const keyPath = option('--key');
const output = path.resolve(root, option('--out') || '.test-artifacts/hud-patch-release');
const stagingRoot = path.join(root, '.test-artifacts') + path.sep;
if (!Number.isSafeInteger(sequence) || sequence < 1 || !keyPath || !output.startsWith(stagingRoot)) {
  throw new Error('usage: node scripts/prepare-hud-patch-release.mjs --sequence N --key OUTSIDE_PROJECT.pem [--out .test-artifacts/hud-patch-release]');
}
const absoluteKey = path.resolve(keyPath);
if (absoluteKey === root || absoluteKey.startsWith(root + path.sep)) throw new Error('signing key must stay outside the project');
const manifestPath = path.join(root, 'assets/assists/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const wanted = new Set(['br-daily-wanted', 'cn-daily-wanted']);
const targets = [];
const files = new Map();
for (const module of manifest.modules.filter(item => wanted.has(item.id))) {
  for (const target of module.targets) {
    const file = path.join(root, 'assets/assists', target.file);
    const bytes = fs.readFileSync(file);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    if (digest !== target.sha256) throw new Error(`patch digest mismatch: ${target.build}`);
    const isCN = target.region === 'cn';
    const buildPattern = isCN ? /^NarutoBeta\d+\.\d+Build\d+$/ : /^PT_NarutoAlpha\d+\.\d+Build\d+$/;
    const host = isCN ? 'res.huoying.qq.com' : 'cdnnaruto-pt.oasgames.com';
    const url = new URL(target.url);
    if (!buildPattern.test(target.build) || url.protocol !== 'https:' || url.hostname !== host || url.port ||
        url.search || url.hash || url.username || url.password ||
        url.pathname !== `/${target.build}/flash/hud/HudPlugin.swf` || !/^[a-f0-9]{64}$/.test(target.baseSha256)) {
      throw new Error(`invalid signed HUD target: ${target.build}`);
    }
    const patchFile = `${digest}.swf`;
    if (!/^[a-f0-9]{64}\.swf$/.test(patchFile)) throw new Error(`invalid patch file: ${patchFile}`);
    files.set(patchFile, bytes);
    targets.push({ region: target.region, build: target.build, url: target.url, baseSha256: target.baseSha256,
      patchFile, patchSha256: digest, patchBytes: bytes.length });
  }
}
if (!targets.length) throw new Error('no daily HUD targets found');
const payload = Buffer.from(JSON.stringify({ schema: 1, sequence, targets }, null, 2) + '\n');
const signature = crypto.sign(null, payload, fs.readFileSync(absoluteKey)).toString('base64') + '\n';
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
for (const [name, bytes] of files) fs.writeFileSync(path.join(output, name), bytes, { flag: 'wx', mode: 0o644 });
fs.writeFileSync(path.join(output, 'catalog.json'), payload, { flag: 'wx', mode: 0o644 });
fs.writeFileSync(path.join(output, 'catalog.sig'), signature, { flag: 'wx', mode: 0o644 });
console.log(`Prepared signed HUD patch release ${sequence}: ${targets.length} targets at ${path.relative(root, output)}`);
