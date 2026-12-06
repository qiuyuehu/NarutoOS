import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import type { WeeklyLocalizationResponses } from './weekly-localization-response';
import { decodeGameSwf } from './game-swf';
import { prefetchCfgx, registerCfgxWebRequestOverrides, resourceKey, type CfgxResource } from './localization-cfgx-webrequest';
import { ResourceBridgeDiagnostics, type ResourceBridgeDiagnosticOptions, type ResourceDiagnosticOutcome,
  type ResourceDiagnosticTarget, type ResourceOverrideSource } from './resource-bridge-diagnostics';
import { resourceDiagnosticTarget } from './resource-local-diagnostic';

export type { ResourceBridgeDiagnosticEvent, ResourceBridgeDiagnosticOptions, ResourceDiagnosticTarget, ResourceOverrideSource } from './resource-bridge-diagnostics';
import type { HudLocalAdapter } from './hud-local-adapter';

export const BATTLE_PATCH_ID = 'naruto-load-manager-gc-v2';
type BridgeState = { contents: Electron.WebContents; attached: boolean; overrides: number; contexts: Set<number>; busy: boolean; eligible: boolean;
  trackedStatus: ResourceOverrideStatus };
export type ResourceOverride = { url: string; bytes: Buffer; contentType: string; baseSha256?: string; source?: ResourceOverrideSource;
  hudLocal?: { cacheHit: boolean; timings: Record<string, number> } };
export type ResourceOverrideStatus = 'pending' | 'verified' | 'mismatch';
type ResourceBridgeOptions = { weekly?: WeeklyLocalizationResponses; patchId?: string; observeOnly?: boolean; observeTiming?: boolean; observeNinjaRequests?: boolean;
  entryBaseSha256?: string; entrySource?: ResourceOverrideSource; resourceOverrides?: ResourceOverride[]; cfgxOverrides?: CfgxResource[];
  hudOverride?: (url: string) => ResourceOverride | undefined; hudLocalAdapter?: HudLocalAdapter };

// Replaces selected game-resource responses while Chromium handles every other
// request normally and the original resource URL remains unchanged.
export class BattleMemoryBridge {
  private states = new Map<number, BridgeState>();
  private sequence = 0;
  private readonly digest: string;
  private readonly resources: ResourceOverride[];
  private readonly diagnosticResources = new Map<string, ResourceDiagnosticTarget>();
  get observeOnly() { return this.options.observeOnly === true; }
  constructor(entryURL: string, swf: Buffer, private output: string,
    private changed: () => void = () => {}, private options: ResourceBridgeOptions = {}) {
    this.digest = createHash('sha256').update(swf).digest('hex');
    // The entry resource is the first module of an assist pack; it must go through
    // the same original-artifact check as the remaining overrides.
    this.resources = [{ url: entryURL, bytes: swf, contentType: 'application/x-shockwave-flash', baseSha256: options.entryBaseSha256, source: options.entrySource },
      ...(options.resourceOverrides ?? [])];
    for (const resource of this.resources) {
      if (!resource.source) continue;
      const target = resourceDiagnosticTarget(resource.url);
      // The first matching override owns the response, even if it has no assist source.
      if (target && this.resource(target) === resource) this.diagnosticResources.set(target, { target, source: resource.source });
    }
    fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  }
  private resource(value: string): ResourceOverride | undefined {
    try {
      const request = new URL(value);
      if (request.username || request.password) return undefined;
      if (/^\/(?:PT_NarutoAlpha[^/]+|NarutoBeta[^/]+)\/flash\/hud\/HudPlugin\.swf$/i.test(request.pathname) && request.search) return undefined;
      const registered = this.resources.find(item => {
        const target = new URL(item.url);
        return request.origin === target.origin && request.pathname === target.pathname;
      });
      if (!request.search) {
        const signedHud = this.options.hudOverride?.(request.origin + request.pathname);
        if (signedHud) return signedHud;
      }
      return registered;
    } catch { return undefined; }
  }
  diagnosticTargets(): ResourceDiagnosticTarget[] { return Array.from(this.diagnosticResources.values()); }
  private diagnosticTarget(value: string, resource?: ResourceOverride) {
    const target = resourceDiagnosticTarget(value);
    if (!target) return undefined;
    const matched = resource ?? this.resource(value);
    if (matched?.source) return { target, source: matched.source };
    if (this.options.hudOverride || this.options.hudLocalAdapter) {
      try {
        const url = new URL(value);
        const br = url.hostname === 'cdnnaruto-pt.oasgames.com' && /^\/(PT_NarutoAlpha\d+\.\d+Build\d+)\/flash\/hud\/HudPlugin\.swf$/i.exec(url.pathname);
        const cn = url.hostname === 'res.huoying.qq.com' && /^\/(NarutoBeta\d+\.\d+Build\d+)\/flash\/hud\/HudPlugin\.swf$/i.exec(url.pathname);
        const match = br || cn;
        if (match) return { target, source: { moduleId: 'hud-daily-wanted', region: cn ? 'cn' as const : 'br' as const, build: match[1] } };
      } catch { /* Invalid URLs cannot receive HUD diagnostics. */ }
    }
    return this.diagnosticResources.get(target);
  }
  // Compares the live server reply (decoded) with the digest recorded for the target.
  // A mismatch keeps the original response: never substitute a patch onto a build it
  // was not produced from.
  private async verifyOriginal(debug: Electron.Debugger, pause: { requestId: string; request: { headers?: Record<string, string> };
    responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: { name: string; value: string }[] }, resource: ResourceOverride, contentsId: number):
  Promise<'verified' | 'original-mismatch' | 'original-unreadable'> {
    try {
      const requestHeaders = pause.request.headers || {};
      const responseHeaders = pause.responseHeaders || [];
      const ranged = Object.keys(requestHeaders).some(name => name.toLowerCase() === 'range') ||
        responseHeaders.some(header => header.name.toLowerCase() === 'content-range');
      if (pause.responseStatusCode !== 200 || pause.responseErrorReason || ranged) {
        this.save('original-unreadable', { webContentsId: contentsId,
          resourceURL: new URL(resource.url).origin + new URL(resource.url).pathname,
          reason: ranged ? 'partial-response' : pause.responseErrorReason || `http-${pause.responseStatusCode ?? 'unknown'}` });
        await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
        return 'original-unreadable';
      }
      const response = await debug.sendCommand('Fetch.getResponseBody', { requestId: pause.requestId });
      const raw = Buffer.from(response.body, response.base64Encoded ? 'base64' : 'latin1');
      const lengthHeader = responseHeaders.find(header => header.name.toLowerCase() === 'content-length');
      const contentEncoded = responseHeaders.some(header => header.name.toLowerCase() === 'content-encoding' &&
        header.value.toLowerCase() !== 'identity');
      if (lengthHeader && !contentEncoded && Number(lengthHeader.value) !== raw.length) {
        this.save('original-unreadable', { webContentsId: contentsId,
          resourceURL: new URL(resource.url).origin + new URL(resource.url).pathname,
          reason: 'content-length-mismatch', declaredLength: lengthHeader.value, receivedLength: raw.length });
        await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
        return 'original-unreadable';
      }
      const digest = createHash('sha256').update(decodeGameSwf(raw)).digest('hex');
      if (digest === resource.baseSha256) return 'verified';
      this.save('original-mismatch', { webContentsId: contentsId,
        resourceURL: new URL(resource.url).origin + new URL(resource.url).pathname,
        expected: resource.baseSha256, actual: digest });
      await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
      return 'original-mismatch';
    } catch {
      // An unreadable reply cannot prove the original, so the substitution is skipped.
      this.save('original-unreadable', { webContentsId: contentsId,
        resourceURL: new URL(resource.url).origin + new URL(resource.url).pathname });
      await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
      return 'original-unreadable';
    }
  }
  private async readHudOriginal(debug: Electron.Debugger, pause: { requestId: string; request: { headers?: Record<string, string> };
    responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: { name: string; value: string }[] }, url: string, contentsId: number):
  Promise<{ body: Buffer; readyAt: number } | undefined> {
    try {
      const requestHeaders = pause.request.headers || {};
      const responseHeaders = pause.responseHeaders || [];
      const ranged = Object.keys(requestHeaders).some(name => name.toLowerCase() === 'range') ||
        responseHeaders.some(header => header.name.toLowerCase() === 'content-range');
      if (pause.responseStatusCode !== 200 || pause.responseErrorReason || ranged) {
        this.save('hud-local-unreadable', { webContentsId: contentsId, resourceURL: url,
          reason: ranged ? 'partial-response' : pause.responseErrorReason || 'http-' + (pause.responseStatusCode ?? 'unknown') });
        await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
        return undefined;
      }
      const lengthHeader = responseHeaders.find(header => header.name.toLowerCase() === 'content-length');
      const declaredLength = lengthHeader ? Number(lengthHeader.value) : undefined;
      if (declaredLength !== undefined && Number.isFinite(declaredLength) && declaredLength > 4 * 1024 * 1024) {
        this.save('hud-local-unreadable', { webContentsId: contentsId, resourceURL: url, reason: 'body-too-large' });
        await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
        return undefined;
      }
      const response = await debug.sendCommand('Fetch.getResponseBody', { requestId: pause.requestId });
      const readyAt = performance.now();
      const raw = Buffer.from(response.body, response.base64Encoded ? 'base64' : 'latin1');
      const contentEncoded = responseHeaders.some(header => header.name.toLowerCase() === 'content-encoding' &&
        header.value.toLowerCase() !== 'identity');
      if (!raw.length || raw.length > 4 * 1024 * 1024 ||
          (lengthHeader && !contentEncoded && declaredLength !== raw.length)) {
        this.save('hud-local-unreadable', { webContentsId: contentsId, resourceURL: url,
          reason: raw.length > 4 * 1024 * 1024 ? 'body-too-large' : 'content-length-mismatch' });
        await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
        return undefined;
      }
      return { body: raw, readyAt };
    } catch {
      this.save('hud-local-unreadable', { webContentsId: contentsId, resourceURL: url });
      await debug.sendCommand('Fetch.continueRequest', { requestId: pause.requestId }).catch(() => {});
      return undefined;
    }
  }
  private matches(value: string) {
    return !!this.resource(value);
  }
  private save(kind: string, data: object) {
    const event = { time: new Date().toISOString(), kind, patchId: this.options.patchId || BATTLE_PATCH_ID, swfSha256: this.digest, ...data };
    try { fs.writeFileSync(path.join(this.output, `${Date.now()}-${++this.sequence}-${kind}.json`), JSON.stringify(event, null, 2), { mode: 0o600 }); }
    catch { /* Receipt storage must never keep a game response paused. */ }
  }
  async attach(contents: Electron.WebContents, trackedOverride?: ResourceOverride, diagnosticOptions?: ResourceBridgeDiagnosticOptions,
    hudRegion?: 'br' | 'cn') {
    if (this.states.has(contents.id)) return;
    // Electron 11 has no renderer for a fresh BrowserView yet. Runtime.enable
    // can otherwise wait forever while the game navigation waits for this hook.
    if (!contents.getURL()) await contents.loadURL('about:blank');
    const state: BridgeState = { contents, attached: false, overrides: 0, contexts: new Set(), busy: false, eligible: false, trackedStatus: 'pending' };
    const candidate = trackedOverride && this.resource(trackedOverride.url);
    const tracked = trackedOverride && candidate?.baseSha256 && candidate.baseSha256 === trackedOverride.baseSha256
      && candidate.bytes.equals(trackedOverride.bytes) ? candidate : undefined;
    const trackedURL = tracked && resourceKey(tracked.url);
    const trackedRequests = new Set<string>();
    const diagnostics = diagnosticOptions && this.diagnosticResources.size && !this.options.observeOnly
      ? new ResourceBridgeDiagnostics(contents.id, diagnosticOptions) : undefined;
    let generation = 0;
    let documentCommitted = false;
    const debug = contents.debugger;
    debug.attach('1.3');
    this.states.set(contents.id, state);
    const timing = new Map<string, { started: number; cached: boolean }>();
    const message = (_event: Electron.Event, method: string, params: any) => {
      if (diagnostics) {
        if (method === 'Page.frameNavigated') diagnostics.frameNavigated(params.frame);
        if (method === 'Page.frameDetached') diagnostics.frameDetached(params.frameId);
        if (method === 'Network.requestWillBeSent') diagnostics.requestStarted(params.requestId, params.frameId, params.loaderId, params.type === 'Document',
          params.request.method === 'GET' ? this.diagnosticTarget(params.request.url) : undefined);
        if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
          diagnostics.requestFinished(params.requestId, method === 'Network.loadingFailed');
        }
      }
      if (trackedURL) {
        if (method === 'Page.frameNavigated' && !params.frame.parentId) documentCommitted = true;
        if (method === 'Network.requestWillBeSent') {
          trackedRequests.delete(params.requestId);
          if (documentCommitted && params.request.method === 'GET' && params.request.url.startsWith(trackedURL)
            && this.resource(params.request.url) === tracked) {
            trackedRequests.add(params.requestId);
          }
        }
        if (method === 'Network.loadingFailed' || method === 'Network.loadingFinished') trackedRequests.delete(params.requestId);
      }
      if (this.options.observeTiming) {
        if (this.options.observeNinjaRequests && method === 'Network.requestWillBeSent') {
          try {
            const requestURL = new URL(params.request.url);
            if (/^\/PT_Naruto[^/]*\/config\/(?:[^/]+\/)*[^/]*(?:ninja|skill)[^/]*\.cfg$/i.test(requestURL.pathname)) {
              this.save('asset-request', { webContentsId: contents.id,
                resourceURL: requestURL.origin + requestURL.pathname, resourceType: params.type });
            }
          } catch { /* Ignore non-URL and non-config requests. */ }
        }
        if (method === 'Network.requestWillBeSent' && this.matches(params.request.url)) timing.set(params.requestId, { started: params.timestamp, cached: false });
        if (method === 'Network.responseReceived' && timing.has(params.requestId)) timing.get(params.requestId)!.cached = !!params.response.fromDiskCache;
        if (method === 'Network.loadingFinished' && timing.has(params.requestId)) {
          const sample = timing.get(params.requestId)!; timing.delete(params.requestId);
          this.save('resource-timing', { webContentsId: contents.id, milliseconds: (params.timestamp - sample.started) * 1000,
            fromDiskCache: sample.cached, encodedDataLength: params.encodedDataLength, mode: this.options.observeOnly ? 'original' : 'localized' });
        }
        if (method === 'Network.loadingFailed') timing.delete(params.requestId);
      }
      if (method === 'Runtime.executionContextCreated' && params.context.auxData?.isDefault) state.contexts.add(params.context.id);
      if (method === 'Runtime.executionContextDestroyed') state.contexts.delete(params.executionContextId);
      if (method === 'Runtime.executionContextsCleared') state.contexts.clear();
      if (method !== 'Fetch.requestPaused') return;
      void (async () => {
        const { requestId, request, networkId } = params;
        const started = process.hrtime.bigint();
        const weekly = this.options.weekly;
        const weeklyTarget = weekly?.match(request.url);
        if (weekly && weeklyTarget) {
          const summary = await weekly.respond(debug, params, weeklyTarget);
          if (summary.outcome === 'applied') { state.overrides++; this.changed(); }
          try { this.save('weekly-localization', { webContentsId: contents.id, ...summary }); }
          catch (error) { console.warn('周更汉化回执写入失败', error); }
          return;
        }
        const resource = this.resource(request.url);
        const discoveredHudCandidate = !resource ? this.options.hudLocalAdapter?.candidate(request.url) : undefined;
        const localHudCandidate = discoveredHudCandidate?.region === hudRegion ? discoveredHudCandidate : undefined;
        const requestGeneration = generation;
        // Use the request's start as well as its completion. An old response
        // can arrive after a reload has already started.
        const track = tracked && resource === tracked && trackedRequests.delete(networkId);
        let outcome: ResourceOverrideStatus = 'pending';
        const target = diagnostics && (resource || localHudCandidate) && request.method === 'GET' ? this.diagnosticTarget(request.url, resource) : undefined;
        const attribution = target && diagnostics?.pause(target, networkId);
        let diagnosedOutcome: ResourceDiagnosticOutcome = 'replacement-failed';
        try {
          if (request.method !== 'GET') {
            await debug.sendCommand('Fetch.continueRequest', { requestId }); return;
          }
          if (!resource) {
            if (discoveredHudCandidate && !localHudCandidate) {
              this.save('hud-local-rejected', { webContentsId: contents.id,
                resourceURL: new URL(request.url).origin + new URL(request.url).pathname, reason: 'tab-region-mismatch' });
            }
            if (!localHudCandidate || !this.options.hudLocalAdapter) {
              await debug.sendCommand('Fetch.continueRequest', { requestId }); return;
            }
            if (params.responseStatusCode === undefined) {
              if (params.responseErrorReason) diagnosedOutcome = 'network-error';
              await debug.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {}); return;
            }
            const resourceURL = new URL(request.url).origin + new URL(request.url).pathname;
            const original = await this.readHudOriginal(debug, params, resourceURL, contents.id);
            if (!original) {
              diagnosedOutcome = 'original-unreadable';
              return;
            }
            const deadline = original.readyAt + this.options.hudLocalAdapter.budgetMs;
            const adapted = await this.options.hudLocalAdapter.adapt(request.url, original.body, deadline);
            if (!adapted) {
              this.save('hud-local-rejected', { webContentsId: contents.id, resourceURL,
                reason: 'adapter-returned-no-patch' });
              await debug.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {}); return;
            }
            const preservedHeaders = (params.responseHeaders || []).filter((header: { name: string }) =>
              /^access-control-/i.test(header.name) || /^vary$/i.test(header.name));
            const replacement = { requestId, responseCode: 200,
              responseHeaders: [...preservedHeaders,
                { name: 'Content-Type', value: adapted.contentType },
                { name: 'Content-Length', value: String(adapted.bytes.length) },
                { name: 'Cache-Control', value: 'no-store' }
              ], body: adapted.bytes.toString('base64') };
            if (performance.now() >= deadline) throw new Error('hud-adapter-timeout');
            await debug.sendCommand('Fetch.fulfillRequest', replacement);
            outcome = 'verified';
            diagnosedOutcome = 'applied';
            state.overrides++;
            this.save('hud-local-adapted', { webContentsId: contents.id, overrides: state.overrides, resourceURL,
              baseSha256: adapted.baseSha256, resourceSha256: createHash('sha256').update(adapted.bytes).digest('hex'),
              cacheHit: adapted.hudLocal?.cacheHit, timings: adapted.hudLocal?.timings,
              fulfillMilliseconds: Number(process.hrtime.bigint() - started) / 1e6 });
            return;
          }
          if (resource.baseSha256) {
            // A verified resource is only fulfilled from a real response; a request-stage
            // pause means the pattern is misconfigured, so leave it to the network.
            if (params.responseStatusCode === undefined) {
              if (params.responseErrorReason) diagnosedOutcome = 'network-error';
              await debug.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {}); return;
            }
            const original = await this.verifyOriginal(debug, params, resource, contents.id);
            if (original !== 'verified') { outcome = 'mismatch'; diagnosedOutcome = original; return; }
          }
          const preservedHeaders = (params.responseHeaders || []).filter((header: { name: string }) =>
            /^access-control-/i.test(header.name) || /^vary$/i.test(header.name));
          await debug.sendCommand('Fetch.fulfillRequest', { requestId, responseCode: 200,
            responseHeaders: [...preservedHeaders,
              { name: 'Content-Type', value: resource.contentType },
              { name: 'Content-Length', value: String(resource.bytes.length) },
              { name: 'Cache-Control', value: 'no-store' }
            ], body: resource.bytes.toString('base64') });
          outcome = 'verified';
          diagnosedOutcome = 'applied';
          state.overrides++;
          this.save('override', { webContentsId: contents.id, overrides: state.overrides,
            resourceURL: new URL(resource.url).origin + new URL(resource.url).pathname,
            resourceSha256: createHash('sha256').update(resource.bytes).digest('hex'),
            fulfillMilliseconds: Number(process.hrtime.bigint() - started) / 1e6 });
        } catch (error) {
          // A failed override must not leave the original request paused.
          const resume = debug.sendCommand('Fetch.continueRequest', { requestId }).catch(() => {});
          const reason = error instanceof Error ? error.message : 'unknown-error';
          this.save(localHudCandidate ? 'hud-local-rejected' : 'override-error',
            localHudCandidate ? { webContentsId: contents.id, resourceURL: new URL(request.url).origin + new URL(request.url).pathname, reason }
              : { webContentsId: contents.id, reason });
          await resume;
        } finally {
          if (target && attribution) diagnostics?.result(target, attribution, diagnosedOutcome);
          if (track && state.attached && generation === requestGeneration && state.trackedStatus !== 'mismatch') {
            state.trackedStatus = outcome;
            this.changed();
          } else if (outcome === 'verified') {
            this.changed();
          }
        }
      })();
    };
    debug.on('message', message);
    debug.on('detach', () => {
      state.attached = false; state.eligible = false;
      diagnostics?.close('debugger-detached');
      this.save('detached', { webContentsId: contents.id }); this.changed();
    });
    contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (!mainFrame || inPlace) return;
      generation++;
      documentCommitted = false;
      trackedRequests.clear();
      state.trackedStatus = 'pending';
      state.eligible = false;
      state.overrides = 0;
      diagnostics?.navigate(generation, _url);
      this.changed();
    });
    contents.once('destroyed', () => {
      diagnostics?.close('page-destroyed');
      debug.removeListener('message', message); this.states.delete(contents.id); this.changed();
    });
    try {
      await debug.sendCommand('Runtime.enable');
      let observationFailure: 'page-enable-failed' | 'network-enable-failed' | undefined;
      if (tracked) await debug.sendCommand('Page.enable');
      else if (diagnostics) await debug.sendCommand('Page.enable').catch(() => { observationFailure = 'page-enable-failed'; });
      if (tracked || this.options.observeTiming) {
        await debug.sendCommand('Network.enable');
        if (this.options.observeNinjaRequests) await debug.sendCommand('Network.setCacheDisabled', { cacheDisabled: true });
      }
      else if (diagnostics && !observationFailure) {
        await debug.sendCommand('Network.enable').catch(() => { observationFailure = 'network-enable-failed'; });
      }
      if (!this.options.observeOnly) await debug.sendCommand('Fetch.enable', { patterns: [...this.resources.map(resource => ({
        // A recorded original digest means the real server reply must be verified
        // before substitution, so pause at the response stage instead of the request.
        urlPattern: resource.url + '*', requestStage: resource.baseSha256 ? 'Response' : 'Request'
      })), ...(this.options.hudOverride || this.options.hudLocalAdapter ? [
        { urlPattern: 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha*/flash/hud/HudPlugin.swf*', requestStage: 'Response' },
        { urlPattern: 'https://res.huoying.qq.com/NarutoBeta*/flash/hud/HudPlugin.swf*', requestStage: 'Response' }
      ] : []), ...(this.options.weekly?.patterns() ?? [])] });
      const cfgx = this.options.cfgxOverrides ?? [];
      if (!this.options.observeOnly && cfgx.length) {
        registerCfgxWebRequestOverrides(contents.session, cfgx, resourceURL => {
          state.overrides++;
          const resource = cfgx.find(item => resourceKey(item.url) === resourceURL);
          this.save('cfgx-override', { webContentsId: contents.id, overrides: state.overrides, resourceURL,
            resourceSha256: resource ? createHash('sha256').update(resource.bytes).digest('hex') : undefined });
          this.changed();
        }, (kind, data) => this.save(kind, { webContentsId: contents.id, ...data }));
        await prefetchCfgx(contents.session, cfgx, (kind, data) => this.save(kind, data)).catch(error => {
          this.save('cfgx-prefetch-error', { webContentsId: contents.id, error: String(error) });
        });
      }
      state.attached = true;
      this.save('attached', { webContentsId: contents.id });
      diagnostics?.observe(observationFailure);
    } catch (error) {
      debug.detach(); this.states.delete(contents.id); throw error;
    }
  }
  trackedOverrideStatus(contents: Electron.WebContents): ResourceOverrideStatus {
    const state = this.states.get(contents.id);
    return state?.attached ? state.trackedStatus : 'pending';
  }
  // Sends a small command to a page this bridge is already attached to. Used by
  // the host to tell an assist script that its game tab lost focus.
  async evaluate(contents: Electron.WebContents, expression: string) {
    const state = this.states.get(contents.id);
    if (!state?.attached) return false;
    try {
      await contents.debugger.sendCommand('Runtime.evaluate', { expression, returnByValue: true, timeout: 3000 });
      return true;
    } catch { return false; }
  }

  available(contents?: Electron.WebContents) {
    const state = contents && this.states.get(contents.id);
    return !!state?.attached && state.overrides > 0 && !state.busy;
  }
  canCollect(contents?: Electron.WebContents) {
    return this.available(contents) && !!contents && !!this.states.get(contents.id)?.eligible;
  }
  status(contents?: Electron.WebContents) {
    const state = contents && this.states.get(contents.id);
    return !state?.attached ? '未连接' : state.busy ? '调用中' : !state.overrides ? '等待入口' : '已替换入口';
  }
  private cleanStatus(raw: any) {
    if (!raw || raw.patchId !== BATTLE_PATCH_ID) throw new Error('实验补丁标识不匹配');
    if (!this.matches(raw.loaderURL)) throw new Error('Flash 入口 URL 未保持原始地址');
    const result: Record<string, unknown> = { patchId: raw.patchId, loaderURLMatches: true };
    for (const key of ['classIdentity', 'battleKnown', 'battleActive', 'loading', 'ready']) {
      if (typeof raw[key] !== 'boolean') throw new Error('Flash 状态字段不完整');
      result[key] = raw[key];
    }
    for (const key of ['resourceCount', 'zeroReferenceCount', 'totalMemory', 'freeMemory', 'privateMemory']) {
      if (!Number.isFinite(raw[key]) || raw[key] < 0) throw new Error('Flash 计数字段不完整');
      result[key] = raw[key];
    }
    return result;
  }
  private eligible(status: Record<string, unknown>) {
    return status.classIdentity === true && status.battleKnown === true && status.battleActive === false
      && status.loading === false && status.ready === true && Number(status.resourceCount) > 0;
  }
  async inspect(contents: Electron.WebContents, collect = false) {
    const state = this.states.get(contents.id);
    if (!state?.attached || !state.overrides) throw new Error('实验桥尚未替换入口，或已因开发者工具打开而断开');
    if (state.busy) throw new Error('实验调用正在进行');
    state.busy = true; this.changed();
    try {
      const candidates: { contextId: number; index: number; status: Record<string, unknown> }[] = [];
      const expression = `Array.from(document.querySelectorAll('object,embed')).map((el,index)=>{
        if(typeof el.narutoExperimentStatus!=='function')return null;
        try{return {index,status:el.narutoExperimentStatus()}}catch(e){return null}
      }).filter(Boolean)`;
      for (const contextId of state.contexts) {
        const response = await contents.debugger.sendCommand('Runtime.evaluate', { contextId, expression, returnByValue: true, timeout: 5000 });
        const values = response.result?.value;
        if (Array.isArray(values)) for (const value of values) {
          if (!Number.isSafeInteger(value.index) || value.index < 0) throw new Error('Flash 对象索引无效');
          candidates.push({ contextId, index: value.index, status: this.cleanStatus(value.status) });
        }
      }
      if (candidates.length !== 1) throw new Error(`找到 ${candidates.length} 个实验 Flash，需恰好一个`);
      const target = candidates[0];
      state.eligible = this.eligible(target.status);
      if (!collect) {
        this.save('inspect', { webContentsId: contents.id, rendererPid: contents.getOSProcessId(), status: target.status, eligible: this.eligible(target.status) });
        return target.status;
      }
      if (!this.eligible(target.status)) throw new Error('请退出战斗及结算，等待资源加载完成后再清理');
      const response = await contents.debugger.sendCommand('Runtime.evaluate', { contextId: target.contextId, returnByValue: true, timeout: 10000,
        expression: `document.querySelectorAll('object,embed')[${target.index}].narutoExperimentLoadManagerGc()` });
      if (response.exceptionDetails) throw new Error('Flash 清理回调执行异常');
      const raw = response.result?.value;
      if (raw?.called !== true) throw new Error('Flash 拒绝清理：状态已变化');
      const result = { called: true, before: this.cleanStatus(raw.before), after: this.cleanStatus(raw.after) };
      this.save('gc', { webContentsId: contents.id, rendererPid: contents.getOSProcessId(), result });
      return result;
    } catch (error) {
      state.eligible = false;
      this.save('call-error', { webContentsId: contents.id, operation: collect ? 'gc' : 'inspect' });
      throw error;
    } finally { state.busy = false; if (collect) state.eligible = false; this.changed(); }
  }
}
