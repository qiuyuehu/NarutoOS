import { isBrazilLoginPage } from '../shared/brazil-login';
import type { Region } from '../shared/model';

// Network supplies lifecycle events only. Replacement bodies are read via
// Fetch.getResponseBody, independently of the per-page Network body cache.
export async function enableNetworkEvents(debug: Pick<Electron.Debugger, 'sendCommand'>) {
  try {
    await debug.sendCommand('Network.enable', { maxTotalBufferSize: 65536, maxResourceBufferSize: 16384 });
  } catch {
    // Older CDP backends can reject optional parameters. Let the caller
    // preserve its existing required vs. best-effort observation policy.
    await debug.sendCommand('Network.enable');
  }
}

export type ResourceOverrideSource = { moduleId: string; region: Region; build?: string; variant?: string };
export type ResourceDiagnosticTarget = { target: string; source: ResourceOverrideSource };
export type ResourceDiagnosticOutcome = 'applied' | 'original-mismatch' | 'original-unreadable' | 'replacement-failed' | 'network-error';
type AttributionReason = 'missing-network-id' | 'unknown-document' | 'observation-unavailable' | 'late-response';
type ObservationReason = 'page-enable-failed' | 'network-enable-failed' | 'debugger-detached' | 'page-destroyed';
type EventDetails =
  | { kind: 'navigation'; navigationGeneration: number }
  | { kind: 'document'; navigationGeneration: number }
  | { kind: 'observation'; navigationGeneration?: number; outcome: 'active' | 'unavailable' | 'detached'; reason?: ObservationReason }
  | (ResourceDiagnosticTarget & { kind: 'request'; navigationGeneration: number })
  | (ResourceDiagnosticTarget & { kind: 'request-ended'; navigationGeneration: number })
  | (ResourceDiagnosticTarget & { kind: 'result'; navigationGeneration?: number; outcome: ResourceDiagnosticOutcome; reason?: AttributionReason });
export type ResourceBridgeDiagnosticEvent = { webContentsId: number } & EventDetails;
export type ResourceBridgeDiagnosticOptions = {
  onEvent: (event: ResourceBridgeDiagnosticEvent) => void;
  getNavigationGeneration?: () => number;
};
type PendingTarget = { count: number; hasResult: boolean };
type StartedRequest = { resource: ResourceDiagnosticTarget; navigationGeneration: number; pending: PendingTarget };
type Attribution = { request: StartedRequest; reason?: undefined } | { request?: undefined; reason: AttributionReason };

export class ResourceBridgeDiagnostics {
  private enabled = false;
  private closed = false;
  private navigationGeneration: number | undefined;
  private readonly documentStarts = new Map<string, string>();
  private readonly loaders = new Map<string, string>();
  private readonly requests = new Map<string, StartedRequest>();
  private readonly pendingTargets = new Map<string, PendingTarget>();

  constructor(private webContentsId: number, private options: ResourceBridgeDiagnosticOptions) {}

  private emit(event: EventDetails) {
    try { this.options.onEvent({ webContentsId: this.webContentsId, ...event }); }
    catch { /* Diagnostics cannot interrupt resource handling. */ }
  }

  observe(reason?: ObservationReason) {
    if (this.closed) return;
    this.enabled = !reason;
    this.emit({ kind: 'observation', outcome: this.enabled ? 'active' : 'unavailable', reason, navigationGeneration: this.navigationGeneration });
  }

  navigate(defaultGeneration: number, url: string) {
    if (this.closed) return;
    this.documentStarts.clear();
    this.loaders.clear();
    this.requests.clear();
    this.pendingTargets.clear();
    this.navigationGeneration = undefined;
    if (url === 'about:blank') return;
    try { this.navigationGeneration = this.options.getNavigationGeneration?.() ?? defaultGeneration; }
    catch { return; }
    this.emit({ kind: 'navigation', navigationGeneration: this.navigationGeneration });
  }

  frameNavigated(frame: { id: string; loaderId: string; parentId?: string; url: string; unreachableUrl?: string }) {
    // A document started before the latest navigation cannot claim its generation,
    // even if its frame event arrives during a reload of the same URL.
    const navigationGeneration = this.navigationGeneration;
    if (navigationGeneration === undefined || !frame.loaderId || this.documentStarts.get(frame.id) !== frame.loaderId) return;
    this.documentStarts.delete(frame.id);
    if (!frame.parentId) this.loaders.clear();
    this.loaders.delete(frame.id);
    if (frame.unreachableUrl) return;
    if (frame.parentId ? !this.loaders.has(frame.parentId) : !/^https?:\/\//.test(frame.url) || isBrazilLoginPage(frame.url)) return;
    this.loaders.set(frame.id, frame.loaderId);
    if (!frame.parentId) this.emit({ kind: 'document', navigationGeneration });
  }

  frameDetached(frameId: string) {
    this.documentStarts.delete(frameId);
    this.loaders.delete(frameId);
  }

  requestStarted(requestId: string, frameId: string, loaderId: string, isDocument: boolean, target?: ResourceDiagnosticTarget) {
    // CDP reuses a request ID across redirects. Each start must match again.
    const previous = this.requests.get(requestId);
    this.requests.delete(requestId);
    const navigationGeneration = this.navigationGeneration;
    if (this.enabled && navigationGeneration !== undefined && frameId && loaderId) {
      if (isDocument) this.documentStarts.set(frameId, loaderId);
      if (target && loaderId === this.loaders.get(frameId)) {
        const pending = this.pendingTargets.get(target.target) ?? { count: 0, hasResult: false };
        pending.count++;
        this.pendingTargets.set(target.target, pending);
        this.requests.set(requestId, { resource: target, navigationGeneration, pending });
        this.emit({ kind: 'request', ...target, navigationGeneration });
      }
    }
    // Count a same-target redirect's new hop before retiring the old one.
    if (previous) this.finish(previous, false);
  }

  requestFinished(requestId: string, failed: boolean) {
    const started = this.requests.get(requestId);
    if (!started) return;
    this.requests.delete(requestId);
    this.finish(started, failed);
    if (failed) this.emit({ kind: 'result', ...started.resource, navigationGeneration: started.navigationGeneration, outcome: 'network-error' });
  }

  private finish({ resource, navigationGeneration, pending }: StartedRequest, hasResult: boolean) {
    pending.count--;
    if (hasResult) pending.hasResult = true;
    if (pending.count || this.pendingTargets.get(resource.target) !== pending) return;
    this.pendingTargets.delete(resource.target);
    if (!pending.hasResult) this.emit({ kind: 'request-ended', ...resource, navigationGeneration });
  }

  pause(target: ResourceDiagnosticTarget, networkId?: string): Attribution {
    if (!this.enabled) return { reason: 'observation-unavailable' };
    if (!networkId) return { reason: 'missing-network-id' };
    const started = this.requests.get(networkId);
    if (!started || started.resource.target !== target.target) return { reason: 'unknown-document' };
    this.requests.delete(networkId);
    return { request: started };
  }

  result(target: ResourceDiagnosticTarget, attribution: Attribution, outcome: ResourceDiagnosticOutcome) {
    if (this.closed) return;
    const { request, reason } = attribution;
    if (request) this.finish(request, true);
    const navigationGeneration = request?.navigationGeneration;
    const late = navigationGeneration !== undefined && navigationGeneration !== this.navigationGeneration;
    this.emit({ kind: 'result', ...target, navigationGeneration, outcome, reason: late ? 'late-response' : reason });
  }

  close(reason: 'debugger-detached' | 'page-destroyed') {
    if (this.closed) return;
    this.closed = true;
    this.enabled = false;
    this.documentStarts.clear();
    this.loaders.clear();
    this.requests.clear();
    this.pendingTargets.clear();
    this.emit({ kind: 'observation', outcome: 'detached', reason, navigationGeneration: this.navigationGeneration });
  }
}
