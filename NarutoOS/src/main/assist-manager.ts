import fs from 'fs';
import path from 'path';
import { BattleMemoryBridge, type ResourceOverride, type ResourceOverrideSource } from './battle-memory-experiment';
import { readAssistPack } from './assist-pack';
import { localResourceError, resourceDiagnosticIdentifier, resourceDiagnosticTarget,
  type ResourceLocalDiagnostic } from './resource-local-diagnostic';
import type { HudLocalAdapter } from './hud-local-adapter';

// One owner for every bundled assist module: it collects the override resources
// a game session needs, rejects conflicting or broken packs, and hands out the
// single debugger bridge that session may use.
export type AssistModuleState = 'ready' | 'unavailable' | 'conflict';
export type AssistModuleStatus = { id: string; nameKey?: string; state: AssistModuleState; reason?: string; regions: string[]; builds: string[] };
export type AssistExtraResourceLoadResult = ResourceOverrideSource & { target: string }
  & ({ resource: ResourceOverride; failure?: never } | { resource?: never; failure: string; diagnosticReason?: string });
export type AssistExtraResourceState = 'accepted' | 'unavailable' | 'conflict';
export type AssistExtraResourceStatus = { moduleId: string; region: 'br' | 'cn'; variant?: string; target: string;
  state: AssistExtraResourceState; reason?: string; occupiedBy?: string };
export type AssistManagerStatus = { enabled: boolean; bridge: boolean; resources: number; modules: AssistModuleStatus[];
  rejected: { moduleId: string; reason: string }[]; extraResources: AssistExtraResourceStatus[] };

const PATCH_ID = 'naruto-assists-v1';

export class AssistManager {
  readonly enabled: boolean;
  readonly resources: ResourceOverride[];
  readonly overrides: ResourceOverride[];
  readonly bridge?: BattleMemoryBridge;
  readonly statuses: AssistModuleStatus[];
  readonly rejected: { moduleId: string; reason: string }[];
  readonly extraResources: AssistExtraResourceStatus[];
  readonly localResources: ResourceLocalDiagnostic[];

  constructor(root: string, packaged: boolean, enabled: boolean,
    receipts: string, changed: () => void, extra: AssistExtraResourceLoadResult[] = [],
    hudOverride?: (url: string) => ResourceOverride | undefined, hudLocalAdapter?: HudLocalAdapter) {
    this.enabled = enabled;
    const modules: AssistModuleStatus[] = [];
    const rejected: { moduleId: string; reason: string }[] = [];
    const extraResources: AssistExtraResourceStatus[] = [];
    const localResources: ResourceLocalDiagnostic[] = [];
    // Retain loader identities for consumers such as the speed patch selection.
    const resources: ResourceOverride[] = [];
    const overrides: ResourceOverride[] = [];
    function register(resource: ResourceOverride, source: ResourceOverrideSource, target: string | undefined) {
      resources.push(resource);
      overrides.push(target ? { ...resource, source } : resource);
      localResources.push({ ...source, target, state: 'accepted' });
    }
    const claimed = new Map<string, string>();
    let pack = undefined;
    if (enabled) {
      try {
        pack = readAssistPack(assistDirectory(root, packaged));
      } catch (error) {
        rejected.push({ moduleId: '(manifest)', reason: error instanceof Error ? error.message : String(error) });
        localResources.push({ moduleId: '(manifest)', state: 'unavailable', reason: localResourceError(error) });
      }
    }
    if (pack) {
      for (const module of pack.modules) {
        for (const target of module.targets) {
          claimed.set(target.identity, module.id);
          const source = diagnosticSource(module.id, target.region, target.build);
          register({ url: target.url, bytes: target.bytes, contentType: target.contentType, baseSha256: target.baseSha256 },
            source, resourceDiagnosticTarget(target.url));
        }
        modules.push({ id: module.id, nameKey: module.nameKey, state: 'ready',
          regions: [...new Set(module.targets.map(target => target.region))],
          builds: [...new Set(module.targets.map(target => target.build))] });
      }
      for (const { moduleId, reason, diagnosticReason, conflict } of pack.rejected) {
        rejected.push({ moduleId, reason });
        const safeModuleId = resourceDiagnosticIdentifier(moduleId) ?? '(unknown)';
        if (conflict) {
          localResources.push({ moduleId: safeModuleId, region: conflict.region, build: conflict.build,
            target: resourceDiagnosticTarget(conflict.target), occupiedBy: resourceDiagnosticIdentifier(conflict.occupiedBy) ?? '(unknown)',
            state: 'conflict', reason: '多个模块声明同一资源' });
        } else {
          localResources.push({ moduleId: safeModuleId, state: 'unavailable', reason: diagnosticReason ?? localResourceError(reason) });
        }
      }
    }
    for (const item of extra) {
      const detail = { moduleId: item.moduleId, region: item.region, ...(item.variant ? { variant: item.variant } : {}), target: item.target };
      const source = diagnosticSource(item.moduleId, item.region, item.build, item.variant);
      if (item.failure !== undefined) {
        const reason = item.failure;
        extraResources.push({ ...detail, state: 'unavailable', reason });
        rejected.push({ moduleId: item.moduleId, reason: `${item.target}：${reason}` });
        localResources.push({ ...source, target: resourceDiagnosticTarget(item.target), state: 'unavailable',
          reason: localResourceError(item.diagnosticReason ?? reason) });
        continue;
      }
      try {
        const identity = new URL(item.resource.url);
        const key = identity.origin + identity.pathname;
        const target = resourceDiagnosticTarget(item.resource.url);
        if (claimed.has(key)) {
          const occupiedBy = claimed.get(key)!;
          const reason = `资源冲突：${key}；${item.moduleId} 与 ${occupiedBy}`;
          extraResources.push({ ...detail, state: 'conflict', reason, occupiedBy });
          rejected.push({ moduleId: item.moduleId, reason });
          localResources.push({ ...source, target, state: 'conflict', reason: '目标已有登记',
            occupiedBy: resourceDiagnosticIdentifier(occupiedBy) ?? '(unknown)' });
          continue;
        }
        claimed.set(key, item.moduleId);
        register(item.resource, source, target);
        extraResources.push({ ...detail, state: 'accepted' });
      } catch (error) {
        const reason = `资源 URL 无效：${error instanceof Error ? error.message : String(error)}`;
        extraResources.push({ ...detail, state: 'unavailable', reason });
        rejected.push({ moduleId: item.moduleId, reason: `${item.target}：${reason}` });
        localResources.push({ ...source, target: resourceDiagnosticTarget(item.target), state: 'unavailable', reason: '资源 URL 无效' });
      }
    }
    this.resources = resources;
    this.overrides = overrides;
    this.statuses = modules;
    this.rejected = rejected;
    this.extraResources = extraResources;
    this.localResources = localResources;
    const [entry, ...additional] = overrides;
    if (entry) {
      try {
        this.bridge = new BattleMemoryBridge(entry.url, entry.bytes, receipts, changed,
          { patchId: PATCH_ID, entryBaseSha256: entry.baseSha256, entrySource: entry.source,
            resourceOverrides: additional, hudOverride, hudLocalAdapter });
      } catch (error) {
        // The localization bridge can still serve the accepted resources.
        rejected.push({ moduleId: PATCH_ID, reason: error instanceof Error ? error.message : String(error) });
        localResources.push({ moduleId: PATCH_ID, state: 'unavailable', reason: localResourceError(error) });
      }
    }
    for (const item of rejected) console.warn(`辅助模块不可用：${item.moduleId}：${item.reason}`);
  }

  status(): AssistManagerStatus {
    return { enabled: this.enabled, bridge: !!this.bridge, resources: this.resources.length,
      modules: this.statuses, rejected: this.rejected, extraResources: this.extraResources };
  }

  attach(contents: Electron.WebContents) {
    return this.bridge ? this.bridge.attach(contents) : Promise.resolve();
  }

}

function diagnosticSource(moduleId: string, region: ResourceOverrideSource['region'], build?: string,
  variant?: string): ResourceOverrideSource {
  const safeBuild = resourceDiagnosticIdentifier(build);
  const safeVariant = resourceDiagnosticIdentifier(variant);
  return { moduleId: resourceDiagnosticIdentifier(moduleId) ?? '(unknown)', region,
    ...(safeBuild ? { build: safeBuild } : {}), ...(safeVariant ? { variant: safeVariant } : {}) };
}

export function createAssistManager(root: string, packaged: boolean, enabled: boolean, receipts: string,
  changed: () => void, extra: AssistExtraResourceLoadResult[] = [],
  hudOverride?: (url: string) => ResourceOverride | undefined, hudLocalAdapter?: HudLocalAdapter): AssistManager | undefined {
  if (!enabled && !extra.length) return undefined;
  try {
    return new AssistManager(root, packaged, enabled, receipts, changed, extra, hudOverride, hudLocalAdapter);
  } catch (error) {
    // An optional assist module must never stop the launcher from starting.
    console.warn(`辅助模块初始化失败：${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

export function assistDirectory(root: string, packaged: boolean) {
  const development = path.join(root, '.test-artifacts/assists');
  if (!packaged && fs.existsSync(path.join(development, 'manifest.json'))) return development;
  return path.join(root, 'assets/assists');
}
