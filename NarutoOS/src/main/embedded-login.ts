import { onLanguageChange, translate } from '../shared/i18n';
import { BrowserWindow, CookiesSetDetails } from 'electron';
import { credentialOrigin, webURL } from './policy';
import { cookieDetails } from '../../scripts/webkit-handoff.cjs';
import { validateHandoff } from '../../scripts/webkit-handoff.cjs';
interface NativeLogin { open(handle: Buffer, config: string, event: (json: string) => void): boolean; close(): void; dispose(): void; focus(): void; hide(hidden: boolean): void; reload(): void; respond(json: string): void; attached(): boolean; visible(): boolean }
type CredentialQuery = { documentId: string; page: number; requestId: string; origin: string; ids?: Set<string> };
export function startEmbeddedLogin(binary: string, window: BrowserWindow, options: {
  independent?: boolean; fixture?: string; initialCookies: unknown[]; timeout?: number; onSnapshot: (cookies: CookiesSetDetails[]) => Promise<void>;
  onStatus?: (code: string) => void;
  onCredentialQuery?: (page: number, origin: string, query: string, current: () => boolean) => Promise<Array<{ id: string; username: string }>>;
  onCredentialSelect?: (page: number, origin: string, id: string) => Promise<{ username: string; password: string }>;
}) {
  const addon = require(binary);
  const native: NativeLogin = options.independent ? addon.create() : addon;
  const copyKeys = ['password.trigger','password.siteAccounts','password.currentSite','password.savedAccounts','password.reading','password.noMatchShort','password.noneSite','error.passwordRead','error.passwordSelection'];
  const strings = () => Object.fromEntries(copyKeys.map(key => [key, translate(key)]));
  const unsubscribe = onLanguageChange(() => { if(!settled) native.respond(JSON.stringify({type:'language', strings:strings()})); });
  let checkpoint: Promise<void> = Promise.resolve();
  let settled = false, cancelled = false, cancelTimer: ReturnType<typeof setTimeout> | undefined;
  let latestPage = 0, pending: CredentialQuery | undefined;
  const fixtureOrigin = options.fixture && webURL(options.fixture)?.origin;

  async function credential(event: Record<string, unknown>) {
    const { documentId, page, requestId, origin, query, id } = event;
    if (settled || cancelled || typeof documentId !== 'string' || !/^[a-f0-9]{32}$/.test(documentId) ||
        typeof page !== 'number' || !Number.isSafeInteger(page) || page <= 0 ||
        typeof requestId !== 'string' || !/^p[1-9]\d{0,11}$/.test(requestId) ||
        typeof origin !== 'string' || !origin || !native.visible()) return;
    if (options.fixture ? origin !== fixtureOrigin : credentialOrigin(origin) !== origin) return;
    const site = options.fixture ? 'https://naruto.narutowebgame.com' : origin;
    const ref = { documentId, page, requestId };
    const listing = event.type === 'credential-query';
    const current = () => !settled && !cancelled && pending?.page === page;
    try {
      if (listing) {
        if (page <= latestPage || typeof query !== 'string' || !options.onCredentialQuery) return;
        // Swift enforces 320 graphemes before emitting the query. UTF-16 length is exact for printable ASCII only.
        if (query.length > 320 && /^[\x20-\x7e]+$/.test(query)) return;
        latestPage = page;
        const active: CredentialQuery = { ...ref, origin };
        pending = active;
        const records = await options.onCredentialQuery(page, site, query, current);
        if (!current()) return;
        const accounts = records.map(({ id, username }) => ({ id, username }));
        native.respond(JSON.stringify({ ...ref, type: 'list', query, accounts }));
        active.ids = new Set(accounts.map(item => item.id));
      } else {
        if (!pending?.ids || pending.page !== page || pending.documentId !== documentId ||
            pending.requestId !== requestId || pending.origin !== origin ||
            typeof id !== 'string' || !id || !pending.ids.has(id) || !options.onCredentialSelect) return;
        pending.ids = undefined;
        const { username, password } = await options.onCredentialSelect(page, site, id);
        if (current()) native.respond(JSON.stringify({ ...ref, type: 'fill', username, password }));
      }
    } catch {
      if (!current()) return;
      const failure = listing ? { type: 'list', errorKey: 'error.passwordRead' }
        : { type: 'fill', errorKey: 'error.passwordSelection' };
      try { native.respond(JSON.stringify({ ...ref, ...failure })); }
      catch { /* The native channel rejected even the short error. A new query can retry. */ }
    }
  }

  let finish: (error?: Error, value?: { url: string; cookies: CookiesSetDetails[] }, records?: unknown[]) => void;
  const result = new Promise<{ url: string; cookies: CookiesSetDetails[] }>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('timeout')), options.timeout ?? 900000);
    finish = (error, value, records) => {
      if (settled) return; settled = true; unsubscribe(); clearTimeout(timer); clearTimeout(cancelTimer);
      checkpoint.then(async () => {
        if (records !== undefined) await options.onSnapshot(cookieDetails(records, options.fixture));
      }).then(() => { native.dispose(); if (error) reject(error); else resolve(value!); }, failure => {
        const code = failure?.message;
        options.onStatus?.('SNAPSHOT_' + (/^[a-zA-Z0-9_-]{1,100}$/.test(code) ? code : 'FAILED'));
        native.dispose(); reject(new Error('snapshot-failed'));
      });
    };
    try {
      native.open(window.getNativeWindowHandle(), JSON.stringify({ strings: strings(), fixture: options.fixture, checkpointCookies: !!options.independent, cookies: options.initialCookies }), json => {
        if (settled) return;
        try {
          const event = JSON.parse(json);
          if (event.type === 'credential-query' || event.type === 'credential-select') {
            void credential(event);
            return;
          }
          if (event.type === 'cookie-snapshot' && options.independent) {
            const cookies = cookieDetails(event.cookies, options.fixture);
            checkpoint = checkpoint.then(() => options.onSnapshot(cookies)).catch(() => options.onStatus?.('SNAPSHOT_FAILED'));
            return;
          }
          if (event.type === 'cookie-scope' && Number.isInteger(event.partitionedExcluded) && event.partitionedExcluded > 0 && event.partitionedExcluded <= 256) {
            options.onStatus?.('PARTITIONED_EXCLUDED_' + event.partitionedExcluded);
            return;
          }
          if (event.type === 'result' && Number.isInteger(event.result?.status) && event.result.status >= 400 && event.result.status <= 599) {
            options.onStatus?.('HTTP_' + event.result.status);
            return;
          }
          if (event.type === 'handoff') {
            options.onStatus?.('HANDOFF_RECEIVED');
            const value = validateHandoff(event, options.fixture);
            if (!Array.isArray(event.sessionCookies)) throw new Error('missing-snapshot');
            finish(cancelled ? new Error('cancelled') : undefined, value, event.sessionCookies);
          } else if (event.type === 'cancelled') finish(new Error('cancelled'), undefined, event.cookies);
          else if (event.type === 'error' || (event.type === 'result' && !event.result?.ok)) {
            const code = Number.isInteger(event.result?.errorCode) ? 'NAVIGATION_' + event.result.errorCode
              : /^[a-z-]{1,40}$/.test(event.code || '') ? event.code : 'login-failed';
            finish(new Error(code));
          }
        } catch { finish(new Error('invalid-response')); }
      });
    } catch { finish(new Error('native-load-failed')); }
  });
  return { result, visible: () => native.visible(), focus: () => native.focus(),
    hide: (value: boolean) => { if (value) pending = undefined; native.hide(value); },
    reload: () => { pending = undefined; native.reload(); },
    cancel: () => { if (settled || cancelled) return; cancelled = true; native.close(); cancelTimer = setTimeout(() => finish(new Error('cancelled')), 4000); } };
}
