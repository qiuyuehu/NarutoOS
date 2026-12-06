import { createHash, verify } from 'crypto';

export type HudPatchTarget = { region: 'br' | 'cn'; build: string; url: string; baseSha256: string;
  patchFile: string; patchSha256: string; patchBytes: number };
export type HudPatchCatalog = { schema: 1; sequence: number; targets: HudPatchTarget[] };

const digestPattern = /^[a-f0-9]{64}$/;

function validTarget(value: any): value is HudPatchTarget {
  if (!value || (value.region !== 'br' && value.region !== 'cn') || typeof value.build !== 'string' ||
      !digestPattern.test(value.baseSha256) || !digestPattern.test(value.patchSha256) ||
      typeof value.patchFile !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.swf$/.test(value.patchFile) ||
      !Number.isSafeInteger(value.patchBytes) || value.patchBytes < 1 || value.patchBytes > 10 * 1024 * 1024) return false;
  const cn = value.region === 'cn';
  const buildPattern = cn ? /^NarutoBeta\d+\.\d+Build\d+$/ : /^PT_NarutoAlpha\d+\.\d+Build\d+$/;
  const host = cn ? 'res.huoying.qq.com' : 'cdnnaruto-pt.oasgames.com';
  try {
    const url = new URL(value.url);
    return buildPattern.test(value.build) && url.protocol === 'https:' && url.hostname === host && !url.port &&
      !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === `/${value.build}/flash/hud/HudPlugin.swf`;
  } catch { return false; }
}

export function verifyHudPatchCatalog(payload: Buffer, signature: Buffer | string, publicKey: string,
  minimumSequence = 0): HudPatchCatalog {
  let catalog: any;
  try { catalog = JSON.parse(payload.toString('utf8')); }
  catch { throw new Error('catalog-json-invalid'); }
  const signatureBytes = Buffer.isBuffer(signature) ? Buffer.from(signature.toString('utf8').trim(), 'base64')
    : Buffer.from(signature.trim(), 'base64');
  if (!signatureBytes.length || !verify(null, payload, publicKey, signatureBytes)) throw new Error('catalog-signature-invalid');
  if (!catalog || catalog.schema !== 1 || !Number.isSafeInteger(catalog.sequence) || catalog.sequence < 1 ||
      catalog.sequence < minimumSequence || !Array.isArray(catalog.targets) || catalog.targets.length < 1 || catalog.targets.length > 20 ||
      !catalog.targets.every(validTarget) || catalog.targets.reduce((sum: number, target: HudPatchTarget) => sum + target.patchBytes, 0) > 50 * 1024 * 1024) {
    throw new Error('catalog-schema-invalid');
  }
  const identities = new Set<string>();
  const urls = new Set<string>();
  for (const target of catalog.targets as HudPatchTarget[]) {
    const identity = `${target.region}\n${target.build}`;
    if (identities.has(identity) || urls.has(target.url)) throw new Error('catalog-duplicate-target');
    identities.add(identity); urls.add(target.url);
  }
  return { schema: 1, sequence: catalog.sequence, targets: catalog.targets };
}

export function hudPatchCatalogDigest(payload: Buffer) {
  return createHash('sha256').update(payload).digest('hex');
}
