import type { WeeklyLocalizationCache, WeeklyRules } from './weekly-localization-cache';

const origin = 'https://cdnnaruto-pt.oasgames.com';
const paths = { archive: 'config/archives/item1.pkg', detail: 'config/skill/SkillKeyDescCFG.cfg' } as const;
type Kind = keyof typeof paths;
type Header = { name: string; value: string };
type Pause = { requestId: string; request: { url: string; method: string; headers?: Record<string, string> };
  responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: Header[] };

export function matchWeeklyResource(value: string) {
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password) return;
    const match = /^\/PT_NarutoAlpha(\d+(?:\.\d+)+Build\d+)\/(.+)$/.exec(url.pathname);
    if (!match) return;
    for (const kind of ['archive', 'detail'] as const) {
      if (match[2] === paths[kind]) return { kind, version: match[1], resourceURL: origin + url.pathname };
    }
  } catch { /* An invalid URL cannot belong to a game resource. */ }
}

type Target = NonNullable<ReturnType<typeof matchWeeklyResource>>;
export class WeeklyLocalizationResponses {
  private rules: Map<Kind, WeeklyRules>;
  constructor(rules: WeeklyRules[], private cache: Pick<WeeklyLocalizationCache, 'apply'>, private timeoutMs: number) {
    this.rules = new Map(rules.map(rule => [rule.kind, rule]));
  }
  patterns() {
    return Array.from(this.rules.keys(), kind => ({ urlPattern: `${origin}/PT_NarutoAlpha*Build*/${paths[kind]}*`, requestStage: 'Response' }));
  }
  match(url: string) {
    const target = matchWeeklyResource(url);
    return target && this.rules.has(target.kind) ? target : undefined;
  }
  async respond(debug: Pick<Electron.Debugger, 'sendCommand'>, pause: Pause, target: Target) {
    const start = process.hrtime.bigint();
    const elapsed = () => Number(process.hrtime.bigint() - start) / 1e6;
    const { requestId } = pause;
    const headers = pause.responseHeaders || [];
    const rules = this.rules.get(target.kind)!;
    const base = { ...target, rulesDigest: rules.digest };
    let inputDigest: string | undefined;
    let stage = 'response';
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const prepare = async () => {
      if (pause.request.method !== 'GET' || pause.responseStatusCode !== 200 || pause.responseErrorReason ||
          headers.some(h => h.name.toLowerCase() === 'content-range') ||
          Object.keys(pause.request.headers || {}).some(name => name.toLowerCase() === 'range')) throw new Error('incomplete response');
      stage = 'read-body';
      const raw = await debug.sendCommand('Fetch.getResponseBody', { requestId });
      if (expired) throw new Error('expired');
      if (!raw.base64Encoded || typeof raw.body !== 'string') throw new Error('binary response unavailable');
      const input = Buffer.from(raw.body, 'base64');
      const length = headers.find(h => h.name.toLowerCase() === 'content-length');
      if (!input.length || (length && !headers.some(h => h.name.toLowerCase() === 'content-encoding' && h.value !== 'identity') &&
          Number(length.value) !== input.length)) throw new Error('incomplete body');
      stage = 'convert';
      return this.cache.apply(input, rules, digest => { inputDigest = digest; });
    };
    try {
      const result = await Promise.race([prepare(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { expired = true; reject(new Error('deadline exceeded')); }, this.timeoutMs);
      })]);
      const { body, ...summary } = result;
      if (!result.report.rewritten) {
        stage = 'continue';
        await debug.sendCommand('Fetch.continueRequest', { requestId });
      } else {
        stage = 'fulfill';
        const replaced = /^(?:content-(?:type|length|encoding|range|md5)|transfer-encoding|etag|digest|last-modified|cache-control)$/i;
        await debug.sendCommand('Fetch.fulfillRequest', { requestId, responseCode: 200,
          responseHeaders: [...headers.filter(h => !replaced.test(h.name)), { name: 'Content-Type', value: 'application/octet-stream' },
            { name: 'Content-Length', value: String(body.length) }, { name: 'Cache-Control', value: 'no-store' }], body: body.toString('base64') });
      }
      return { ...base, ...summary, outcome: result.report.rewritten ? 'applied' : 'original', pauseMs: elapsed() };
    } catch (error) {
      if (stage !== 'continue') await debug.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {});
      return { ...base, inputDigest, outcome: 'fallback', stage, reason: error instanceof Error ? error.message : String(error), pauseMs: elapsed() };
    } finally { if (timer) clearTimeout(timer); }
  }
}
