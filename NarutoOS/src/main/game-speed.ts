import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import type { ResourceOverrideStatus } from './battle-memory-experiment';
import type { AssistExtraResourceLoadResult } from './assist-manager';
import { localResourceError } from './resource-local-diagnostic';

// 游戏变速（国服/巴西服 Flash 34 双调用点墙钟挂钩 + naruto.core 移动补丁）的内置资源装载。
// 挂钩注入由原生核心在生成游戏宿主时完成；这里只负责校验并装载两区的移动补丁资源，
// 以及提供「当前能否升档」的纯决策。详细证据链见 .test-artifacts/global-2x-first-round/report.md。

export const SPEED_PATCH_ID = 'game-speed-v1';
export type SpeedRegion = 'cn' | 'br';

export const SPEED_PATCH_DEFINITIONS: Array<{ region: SpeedRegion; url: string; patchSha256: string; baseSha256: string }> = [
  { region: 'cn', url: 'https://res.huoying.qq.com/NarutoBeta11.38Build301/flash/core/naruto.core.swf',
    patchSha256: '8df0432de1d4abce5c13f4f9b12f29a9a9fe41d730427ad056c2e529eb880e3d',
    baseSha256: 'f3c155b87390db20a6463b7a9c07cdfa760a5a5703b2bb72f0f596f2be622799' },
  { region: 'br', url: 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.17Build302/flash/core/naruto.core.swf',
    patchSha256: '2e352c31cd421f0222943d7ad39a6a0b9dbc258a07e6042e815ffa948a2ce6cd',
    baseSha256: '2fda57b8b1f00da944f1bce83c0fb0ee062c33203cd3768658291079980de2e9' },
];

export function speedPatchPath(project: string, region: SpeedRegion) {
  return path.join(project, 'assets', 'assists', 'global2x', region === 'cn' ? 'naruto-core-patched.swf' : 'naruto-core-br-patched.swf');
}

// 按区返回移动补丁的成功或失败记录。某区失败只影响该区升档，另一服资源仍可用。
export function loadSpeedPatches(project: string): AssistExtraResourceLoadResult[] {
  const results: AssistExtraResourceLoadResult[] = [];
  for (const definition of SPEED_PATCH_DEFINITIONS) {
    const base = { moduleId: SPEED_PATCH_ID, region: definition.region, build: new URL(definition.url).pathname.split('/')[1],
      target: definition.url };
    try {
      const bytes = fs.readFileSync(speedPatchPath(project, definition.region));
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (!/^[FCZ]WS$/.test(bytes.subarray(0, 3).toString('latin1'))) throw new Error('补丁不是有效的 SWF 文件');
      if (digest !== definition.patchSha256) throw new Error('补丁 SHA-256 与内置值不匹配');
      results.push({ ...base, resource: { url: definition.url, bytes, contentType: 'application/x-shockwave-flash', baseSha256: definition.baseSha256 } });
    } catch (error) {
      results.push({ ...base, failure: error instanceof Error ? error.message : String(error), diagnosticReason: localResourceError(error) });
    }
  }
  return results;
}

// 档位信号表（与 native/game-speed/hook.c 的 signal_rate 一一对应）。
// 信号由内核投递，对插件进程沙箱免疫；文件通道经实测被 seatbelt 阻断，已弃用。
// 3×=SIGEMT 不在 Node 的信号名表内（macOS 值 7），必须以数字发出。
export function speedSignal(rate: number): string | number | undefined {
  const table: Record<number, string | number> = { 1: 'SIGUSR2', 2: 'SIGUSR1', 3: 7, 4: 'SIGWINCH',
    5: 'SIGINFO', 6: 'SIGTSTP', 7: 'SIGTTIN', 8: 'SIGTTOU', 9: 'SIGURG', 10: 'SIGXCPU' };
  return table[rate];
}

export type SpeedPolicyState = {
  activePages: ResourceOverrideStatus[];
  suspended: boolean;
  rate: number;
};

export type SpeedDecision = { allowRaise: boolean; revertToOne: boolean };

// 插件进程共享倍率，每个游戏页本次加载都要确认对应补丁已替换。
export function speedPolicy(state: SpeedPolicyState): SpeedDecision {
  const raiseable = !state.suspended && state.activePages.length > 0
    && state.activePages.every(status => status === 'verified');
  return { allowRaise: raiseable, revertToOne: state.rate > 1 && !raiseable };
}
