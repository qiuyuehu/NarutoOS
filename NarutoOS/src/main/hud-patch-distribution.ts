import { net } from 'electron';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { hudPatchCatalogDigest, verifyHudPatchCatalog, type HudPatchCatalog, type HudPatchTarget } from './hud-patch-catalog';
import type { ResourceOverride } from './battle-memory-experiment';

export const HUD_PATCH_RELEASE_BASE = 'https://github.com/qiuyuehu/NarutoOS/releases/download/hud-patches';
const CATALOG_LIMIT = 512 * 1024;
const SIGNATURE_LIMIT = 256;
const PATCH_LIMIT = 10 * 1024 * 1024;
const contentType = 'application/x-shockwave-flash';

function sha256(bytes: Buffer) { return createHash('sha256').update(bytes).digest('hex'); }

function atomicWrite(file: string, bytes: Buffer) {
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, file);
}

function download(urlText: string, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try { url = new URL(urlText); } catch { reject(new Error('download-url-invalid')); return; }
    if (url.protocol !== 'https:' || url.username || url.password) { reject(new Error('download-url-invalid')); return; }
    let settled = false;
    let redirects = 0;
    let timer: NodeJS.Timeout;
    const request = net.request({ url: url.href, method: 'GET', redirect: 'manual', useSessionCookies: false });
    const fail = (error: Error) => { if (settled) return; settled = true; clearTimeout(timer); reject(error); };
    timer = setTimeout(() => { request.abort(); fail(new Error('download-timeout')); }, 20000);
    request.setHeader('User-Agent', 'NarutoOS-HUD-Patches/1');
    request.setHeader('Accept', 'application/octet-stream');
    request.on('error', error => fail(error));
    request.on('redirect', (_status, _method, redirectURL) => {
      let redirected: URL;
      try { redirected = new URL(redirectURL); } catch { request.abort(); fail(new Error('redirect-url-invalid')); return; }
      if (++redirects > 5 || redirected.protocol !== 'https:' || redirected.username || redirected.password) {
        request.abort(); fail(new Error('redirect-rejected')); return;
      }
      request.followRedirect();
    });
    request.on('response', response => {
      if (response.statusCode !== 200) { request.abort(); fail(new Error(`download-http-${response.statusCode}`)); return; }
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > limit) { request.abort(); fail(new Error('download-too-large')); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', chunk => {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > limit) { request.abort(); fail(new Error('download-too-large')); return; }
        chunks.push(bytes);
      });
      response.on('error', (error: Error) => fail(error));
      response.on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(Buffer.concat(chunks, size));
      });
    });
    request.end();
  });
}

export class HudPatchDistribution {
  private targets = new Map<string, { target: HudPatchTarget; bytes: Buffer }>();

  constructor(private directory: string, private publicKey: string,
    private downloader: (url: string, limit: number) => Promise<Buffer> = download) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  canRefresh() { return typeof net?.request === 'function'; }

  private cachedCatalog() {
    const envelope = JSON.parse(fs.readFileSync(path.join(this.directory, 'catalog.json'), 'utf8'));
    const payload = Buffer.from(envelope.payload, 'base64');
    const signature = Buffer.from(envelope.signature, 'base64');
    const digest = hudPatchCatalogDigest(payload);
    const state = this.sequenceState();
    const catalog = verifyHudPatchCatalog(payload, signature, this.publicKey, state.sequence);
    if (catalog.sequence === state.sequence && state.digest && digest !== state.digest) throw new Error('catalog-sequence-reused');
    return { payload, signature, catalog, digest, highest: catalog.sequence };
  }

  private sequenceState() {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(this.directory, 'sequence'), 'utf8'));
      return { sequence: Number(state.sequence) || 0, digest: typeof state.digest === 'string' ? state.digest : undefined };
    } catch { return { sequence: 0, digest: undefined as string | undefined }; }
  }

  private install(catalog: HudPatchCatalog) {
    const next = new Map<string, { target: HudPatchTarget; bytes: Buffer }>();
    for (const target of catalog.targets) {
      const file = path.join(this.directory, `${target.patchSha256}.swf`);
      try {
        const bytes = fs.readFileSync(file);
        if (bytes.length === target.patchBytes && sha256(bytes) === target.patchSha256) next.set(target.url, { target, bytes });
      } catch { /* A missing or broken patch is skipped; the original HUD stays available. */ }
    }
    this.targets = next;
  }

  private prune(catalog: HudPatchCatalog) {
    const keep = new Set(catalog.targets.map(target => `${target.patchSha256}.swf`));
    for (const name of fs.readdirSync(this.directory)) {
      if (/^[a-f0-9]{64}\.swf$/.test(name) && !keep.has(name)) {
        try { fs.unlinkSync(path.join(this.directory, name)); } catch { /* Cache cleanup is best-effort. */ }
      }
    }
  }

  private hasCachedPatch(target: HudPatchTarget) {
    try {
      const bytes = fs.readFileSync(path.join(this.directory, `${target.patchSha256}.swf`));
      return bytes.length === target.patchBytes && sha256(bytes) === target.patchSha256;
    } catch { return false; }
  }

  loadCached(): ResourceOverride[] {
    try {
      const catalog = this.cachedCatalog().catalog;
      this.install(catalog);
      this.prune(catalog);
    }
    catch { this.targets.clear(); }
    return [...this.targets.values()].map(({ target, bytes }) => this.resource(target, bytes));
  }

  resolve(url: string): ResourceOverride | undefined {
    const cached = this.targets.get(url);
    return cached && this.resource(cached.target, cached.bytes);
  }

  private resource(target: HudPatchTarget, bytes: Buffer): ResourceOverride {
    return { url: target.url, bytes, contentType, baseSha256: target.baseSha256,
      source: { moduleId: 'hud-daily-wanted', region: target.region, build: target.build } };
  }

  async refresh() {
    const [payload, signature] = await Promise.all([
      this.downloader(`${HUD_PATCH_RELEASE_BASE}/catalog.json`, CATALOG_LIMIT),
      this.downloader(`${HUD_PATCH_RELEASE_BASE}/catalog.sig`, SIGNATURE_LIMIT)
    ]);
    let current: ReturnType<HudPatchDistribution['cachedCatalog']> | undefined;
    try { current = this.cachedCatalog(); } catch { /* First install or a damaged cache. */ }
    const state = this.sequenceState();
    const floor = Math.max(current?.highest ?? 0, state.sequence);
    const catalog = verifyHudPatchCatalog(payload, signature, this.publicKey, floor);
    const digest = hudPatchCatalogDigest(payload);
    if ((current && catalog.sequence === current.highest && digest !== current.digest) ||
        (catalog.sequence === state.sequence && state.digest && digest !== state.digest)) throw new Error('catalog-sequence-reused');
    const unchanged = current && catalog.sequence === current.catalog.sequence && digest === current.digest;
    const targets = unchanged ? catalog.targets.filter(target => !this.hasCachedPatch(target)) : catalog.targets;
    if (!targets.length && unchanged) return;

    await Promise.all(targets.map(async target => {
      const bytes = await this.downloader(`${HUD_PATCH_RELEASE_BASE}/${encodeURIComponent(target.patchFile)}`, PATCH_LIMIT);
      if (bytes.length !== target.patchBytes || sha256(bytes) !== target.patchSha256) throw new Error(`patch-digest-invalid:${target.build}`);
      atomicWrite(path.join(this.directory, `${target.patchSha256}.swf`), bytes);
    }));
    if (!unchanged) {
      const envelope = Buffer.from(JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }) + '\n');
      atomicWrite(path.join(this.directory, 'catalog.json'), envelope);
      atomicWrite(path.join(this.directory, 'sequence'), Buffer.from(JSON.stringify({ sequence: catalog.sequence, digest }) + '\n'));
    }
    this.install(catalog);
    this.prune(catalog);
  }
}
