import type { ResourceBridgeDiagnosticEvent } from '../../main/battle-memory-experiment';
import type { GameTab } from '../../main/game';
import type { ResourceProbe } from '../../main/resource-probe';
import type { loadGameResources } from './game-resources';

type Resources = ReturnType<typeof loadGameResources>;
type HostEvent = (kind: string, detail: Record<string, unknown>) => void;

export function createResourceDiagnostics(instance: string, requested: { assists: boolean; localization: boolean; speed: boolean },
  resources: Resources, probe: Pick<ResourceProbe, 'attach'> | undefined, write: HostEvent) {
  const { bridge, diagnosticTargets } = resources;
  const mode = probe ? 'probe' : resources.localizationActive ? 'localization' : bridge ? 'assist' : 'none';
  const selected = new Map(diagnosticTargets.map(item => [item.target, item.source]));
  function record(kind: string, detail: Record<string, unknown>) {
    try { write(kind, { instance, ...detail }); } catch { /* Logging is optional during game startup and loading. */ }
  }

  record('resource-startup', requested);
  const extras = new Set(resources.status?.extraResources.map(item => item.moduleId));
  for (const item of resources.localResources) {
    if (item.state !== 'accepted' && extras.has(item.moduleId)) record('local-resource-rejected', item);
    const source = item.target && selected.get(item.target);
    const shadowed = !probe && bridge && item.state === 'accepted' && item.target &&
      (!source || source.moduleId !== item.moduleId || source.region !== item.region ||
        source.build !== item.build || source.variant !== item.variant);
    record('resource-local', shadowed ? { ...item, selection: 'not-selected' } : item);
  }

  return async function prepareGame(contents: Electron.WebContents, tab: GameTab) {
    const webContentsId = contents.id;
    const context = { webContentsId, region: tab.region, bridge: mode };
    const outcomes = new Map<string, string>();
    const unattributed = new Map<string, string>();
    let generation: number | undefined;
    let attachment = mode === 'none' ? 'unavailable' : 'attaching';
    let observation = probe ? 'probe' : !bridge ? 'no-bridge' : !selected.size ? 'no-registered-targets' : 'initializing';
    let documentConfirmed = false;
    let closed = false;
    function page() {
      const coverage = observation === 'active' && !documentConfirmed ? 'waiting-document' : observation;
      record('resource-page', { ...context, navigationGeneration: generation, attachment, observation: coverage,
        defaultResult: coverage === 'active' ? 'no-result' : 'no-page-evidence' });
    }
    function onEvent(event: ResourceBridgeDiagnosticEvent) {
      if (closed || event.webContentsId !== webContentsId) return;
      if (event.kind === 'observation') {
        observation = event.reason ?? event.outcome;
        if (event.outcome === 'detached') attachment = 'detached';
        if (attachment !== 'attaching') page();
        return;
      }
      if (event.kind === 'document') {
        if (generation === event.navigationGeneration && !documentConfirmed) {
          documentConfirmed = true;
          page();
        }
        return;
      }
      if (event.kind === 'navigation') return;
      let dynamicHud: typeof event.source | undefined;
      if (event.source?.moduleId === 'hud-daily-wanted') {
        try {
          const url = new URL(event.target);
          const br = url.hostname === 'cdnnaruto-pt.oasgames.com' && /^\/(PT_NarutoAlpha\d+\.\d+Build\d+)\/flash\/hud\/HudPlugin\.swf$/.exec(url.pathname);
          const cn = url.hostname === 'res.huoying.qq.com' && /^\/(NarutoBeta\d+\.\d+Build\d+)\/flash\/hud\/HudPlugin\.swf$/.exec(url.pathname);
          const match = br || cn;
          const region = cn ? 'cn' : br ? 'br' : undefined;
          if (match && region === event.source.region && match[1] === event.source.build) dynamicHud = event.source;
        } catch { /* Ignore malformed dynamic target diagnostics. */ }
      }
      const source = dynamicHud || selected.get(event.target);
      if (!source) return;
      const target = { ...context, target: event.target, moduleId: source.moduleId, resourceRegion: source.region,
        variant: source.variant, build: source.build };
      if (event.navigationGeneration === undefined) {
        // This receipt has no document owner. Never give it the current page's generation.
        if (event.kind !== 'result') return;
        const reason = event.reason ?? 'unknown-document';
        const signal = event.outcome + '/' + reason;
        if (unattributed.get(event.target) === signal) return;
        unattributed.set(event.target, signal);
        record('resource-unattributed', { ...target, reason, observedOutcome: event.outcome });
        return;
      }
      if (generation !== event.navigationGeneration || attachment === 'detached' || attachment === 'failed') return;
      const previous = outcomes.get(event.target);
      if (event.kind === 'request-ended' && previous !== 'waiting') return;
      const outcome = event.kind === 'request' ? 'waiting' : event.kind === 'request-ended' ? 'no-result' : event.outcome;
      // A later request alone does not supersede the last confirmed result.
      if (previous === outcome || (previous && previous !== 'no-result' && event.kind === 'request')) return;
      outcomes.set(event.target, outcome);
      record('resource-result', { ...target, navigationGeneration: generation, outcome });
    }

    contents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
      if (!mainFrame || inPlace) return;
      outcomes.clear();
      unattributed.clear();
      documentConfirmed = false;
      generation = url === 'about:blank' ? undefined : tab.generation;
      if (generation !== undefined) page();
    });
    contents.once('destroyed', () => {
      closed = true;
      attachment = 'closed';
      observation = 'page-destroyed';
      page();
      outcomes.clear();
      unattributed.clear();
    });
    // Probes and bridges without diagnostic targets still have an attachment lifecycle.
    if (probe || (bridge && !selected.size)) {
      contents.debugger.once('detach', () => {
        if (closed) return;
        attachment = 'detached';
        observation = 'debugger-detached';
        page();
      });
    }
    try {
      if (probe) await probe.attach(contents);
      else if (bridge) await bridge.attach(contents, tab.region && resources.speedOverrides.get(tab.region),
        { onEvent, getNavigationGeneration: () => tab.generation }, tab.region);
      if (closed) return;
      if (attachment === 'attaching') attachment = 'attached';
    } catch (error) {
      attachment = 'failed';
      observation = 'attach-failed';
      if (!closed) page();
      throw error;
    }
    page();
  };
}
