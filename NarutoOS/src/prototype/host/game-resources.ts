import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { loadActivityResources } from '../../main/activity-assist';
import { assistDirectory, createAssistManager } from '../../main/assist-manager';
import { readAssistPack } from '../../main/assist-pack';
import { HudLocalAdapter } from '../../main/hud-local-adapter';
import { loadSpeedPatches } from '../../main/game-speed';
import { createGameLocalization } from '../../main/localization-experiment';
import { HudPatchDistribution } from '../../main/hud-patch-distribution';
import type { ResourceOverride } from '../../main/battle-memory-experiment';
import type { ResourceLocalDiagnostic } from '../../main/resource-local-diagnostic';
import type { Region } from '../../shared/model';

export type { ResourceLocalDiagnostic } from '../../main/resource-local-diagnostic';

export function loadGameResources(project: string,
  options: { localization: boolean; assists: boolean; speed: boolean }, changed: () => void) {
  const activity = loadActivityResources(project, options.localization, options.assists);
  const speed = options.speed ? loadSpeedPatches(project) : [];
  let hudDistribution: HudPatchDistribution | undefined;
  if (options.assists && process.env.NARUTO_C_FIXTURE !== '1') {
    try {
      const publicKey = fs.readFileSync(path.join(project, 'assets/assists/hud-patch-signing-public.pem'), 'utf8');
      hudDistribution = new HudPatchDistribution(path.join(app.getPath('userData'), 'hud-patches'), publicKey);
      hudDistribution.loadCached();
      if (hudDistribution.canRefresh() &&
          (app.isPackaged || process.env.NARUTOOS_HUD_PATCH_UPDATE === '1') && process.env.NARUTO_C_FIXTURE !== '1') {
        void hudDistribution.refresh().catch(error => console.warn('HUD 补丁目录后台刷新失败',
          error instanceof Error ? error.message : String(error)));
      }
    } catch (error) {
      console.warn('HUD 补丁目录不可用', error instanceof Error ? error.message : String(error));
    }
  }
  const hudOverride = hudDistribution ? (url: string) => hudDistribution!.resolve(url) : undefined;
  let hudLocalAdapter: HudLocalAdapter | undefined;
  if (options.assists && process.env.NARUTO_C_FIXTURE !== '1') {
    try {
      const pack = readAssistPack(assistDirectory(project, app.isPackaged));
      const helper = ['cn-daily-wanted', 'br-daily-wanted'].map(id => pack.modules.find(module => module.id === id))
        .find(module => module?.targets.some(target => /^https:\/\/[^/]+\/(?:PT_NarutoAlpha|NarutoBeta)[^/]+\/flash\/hud\/HudPlugin\.swf$/i.test(target.url)))
        ?.targets.find(target => /^https:\/\/[^/]+\/(?:PT_NarutoAlpha|NarutoBeta)[^/]+\/flash\/hud\/HudPlugin\.swf$/i.test(target.url));
      if (!helper) throw new Error('已验签的日常助手 HUD 资源不可用');
      hudLocalAdapter = new HudLocalAdapter(path.join(app.getPath('userData'), 'hud-adapted'),
        path.join(project, 'dist/prototype/hud-local-adapter-worker.js'), helper.bytes);
    } catch (error) {
      console.warn('本地 HUD 适配器不可用', error instanceof Error ? error.message : String(error));
    }
  }
  const manager = createAssistManager(project, app.isPackaged, options.assists,
    path.join(app.getPath('userData'), 'assists'), changed, [...activity, ...speed],
    hudOverride, hudLocalAdapter);
  const accepted = manager?.resources ?? [];
  const localResources: ResourceLocalDiagnostic[] = [...(manager?.localResources ?? [])];
  const localization = createGameLocalization(project, options.localization, changed, manager?.overrides,
    record => localResources.push(record), hudOverride, hudLocalAdapter);
  const bridge = localization ?? manager?.bridge;
  const speedOverrides = new Map<Region, ResourceOverride>();
  for (const patch of speed) {
    if (patch.resource && accepted.includes(patch.resource)) speedOverrides.set(patch.region, patch.resource);
  }
  return { bridge, localizationActive: !!localization, status: manager?.status() ?? null, speedOverrides,
    localResources, diagnosticTargets: bridge?.diagnosticTargets() ?? [] };
}
