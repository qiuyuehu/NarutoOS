import type { GameSessions } from '../../main/game';
import type { Navigation } from '../../main/navigation';
import type { WebLogin } from '../../main/web-login';
import { isObject } from '../../shared/contracts/common';
import { msg, resolveText } from '../../shared/i18n';
import type { Preferences } from '../../shared/model';
import type { createShutdown } from './shutdown';
import type { createSpeedCoordinator } from './speed-coordinator';
import type { TaskQueue } from './task-queue';
import { buildToolbarState, toolbarRefreshState, toolbarTabs } from './toolbar-state';

const simple = ['center', 'settings', 'refresh', 'open-udon-wiki', 'mute', 'speed',
  'retry-exit', 'notice-details', 'fullscreen-exit'] as const;
const targeted = ['focus', 'cancel', 'complete', 'cancel-recovery', 'retry'] as const;
type ToolbarCommand = { type: typeof simple[number]; id?: never } | { type: typeof targeted[number]; id: string };
export type ToolbarState = ReturnType<typeof buildToolbarState>;
export interface ToolbarAPI {
  command(...args: [typeof simple[number]] | [typeof targeted[number], string]): Promise<void>;
  onFullscreen(callback: (value: boolean) => void): void;
  onState(callback: (state: ToolbarState) => void): void;
}

function validCommand(input: unknown): input is ToolbarCommand {
  return isObject(input) && (simple.some(type => type === input.type) ? input.id === undefined :
    targeted.some(type => type === input.type) && typeof input.id === 'string' && !!input.id);
}

type Services = {
  win: Electron.BrowserWindow; Menu: typeof Electron.Menu; dialog: Electron.Dialog; shell: Electron.Shell;
  games: GameSessions; navigation: Navigation; login: WebLogin; loginPages: ReadonlyMap<string, WebLogin>;
  speed: ReturnType<typeof createSpeedCoordinator>; taskQueue: TaskQueue; hostShutdown: ReturnType<typeof createShutdown>;
  prefs: Preferences; fixture: boolean; openCenter: (settings?: boolean) => Promise<void>;
};

export function createHostToolbar(services: Services) {
  const { win } = services;
  let notice = '';
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeKind: 'info' | 'error' = 'info', noticeScope = '';
  function clearNotice(scope?: string) {
    if(scope && noticeScope!==scope)return;
    if(noticeTimer)clearTimeout(noticeTimer);
    noticeTimer=undefined;notice='';noticeScope='';noticeKind='info';
  }
  function report(message: string, kind: 'info' | 'error' = 'error', scope = '') {
    clearNotice();notice=message;noticeKind=kind;noticeScope=scope;
    noticeTimer=setTimeout(()=>{clearNotice();paint();},5000);
    paint();
  }
  function openSpeedMenu() {
    const { Menu, speed } = services;
    // 原生菜单置于 BrowserView 上方，游戏画面不会遮挡它。
    const { rate: currentRate, allowRaise } = speed.menuState();
    Menu.buildFromTemplate(Array.from({ length: 10 }, (_, index) => {
      const rate = index + 1;
      return { label: `${rate}×`, type: 'radio' as const, checked: currentRate === rate,
        enabled: rate === 1 || allowRaise, click: () => { void speed.setSpeed(rate); } };
    })).popup({ window: win });
  }
  function runtimeChanged() {
    const { games, taskQueue, speed } = services;
    if (!games || win.isDestroyed()) return;
    taskQueue.updateFromPages();
    speed.applySpeed();
    paint();
  }
  function foregroundLogin() {
    const { login, loginPages, navigation } = services;
    return [...loginPages.values(),login].find(page => {
      const op=page?.operation; return op && navigation.isLoginForeground(op.tabId,op);
    });
  }
  function refreshState() {
    const { login, navigation, games, hostShutdown, fixture, taskQueue } = services;
    const operation=foregroundLogin()?.operation ?? login?.operation;
    return toolbarRefreshState({
      stopping: hostShutdown.stopping, active: games.active, operation, navigation, fixture,
      isRecoveryQueued: id => taskQueue.isRecoveryQueued(id),
    });
  }
  function visibleTabs() {
    const { login, loginPages, navigation, games, taskQueue: { tasks } } = services;
    return toolbarTabs({
      tasks: tasks.values(), tabs: games.tabs, activeId: games.activeId, navigation,
      operationForTab: tabId => loginPages.get(tabId ?? "")?.operation ?? login?.operation,
    });
  }
  let lastToolbarState: string | undefined;
  function paint() {
    const { games, navigation, login, loginPages, hostShutdown, speed, prefs, taskQueue: { tasks } } = services;
    if (!games || win.isDestroyed()) return;
    const foreground = foregroundLogin();
    const operation = foreground?.operation ?? login?.operation;
    const loginVisible = !!operation && operation.stage === 'login' && navigation.isLoginForeground(operation.tabId, operation);
    games.top=42;
    games.hidden = loginVisible; for(const page of loginPages.values())page.hide(page!==foreground); login?.hide(login!==foreground); games.layout(true);
    const state = buildToolbarState({
      notice, noticeKind, shutdown: hostShutdown, muted: games.muted, speed: speed.toolbarState(), preferences: prefs,
      loginActive: !!login?.operation, tabs: visibleTabs(),
      active: games.active, activeId: games.activeId, loginVisible, operation, refresh: refreshState(), tasks: tasks.values(),
    });
    const serialized = JSON.stringify(state);
    if (serialized === lastToolbarState) return;
    win.webContents.send('prototype:state', state);
    lastToolbarState = serialized;
  }

  async function handler(event: Electron.IpcMainInvokeEvent, input: unknown) {
    if (event.sender !== win.webContents || !validCommand(input)) throw new Error(msg('ui.command_or_role_is_not_available'));
    const { loginPages, taskQueue, hostShutdown, login, navigation, games, fixture, openCenter, dialog, shell } = services;
    const { tasks } = taskQueue;
    const ownPage = input.id && loginPages.get(input.id);
    if(ownPage && !hostShutdown.stopping && (input.type==='focus'||input.type==='cancel')){
      if(input.type==='focus'){navigation.selectLogin(input.id);ownPage.focus();paint();}
      else {const task=Array.from(tasks.values()).find(t=>t.tabId===input.id);if(task)await taskQueue.cancel(task);}
      return;
    }
    if(input.type==='fullscreen-exit'){if(win.isFullScreen())win.setFullScreen(false);return;}
    if(input.type==='notice-details'){if(notice)await dialog.showMessageBox({message:resolveText(notice),buttons:[resolveText(msg('ui.ok'))]});return;}
    if(input.type==='retry-exit'){await hostShutdown.shutdown();return;}
    if(hostShutdown.stopping)return;
    if(input.type==='cancel-recovery') {
      const operation=login.operation;const owner=taskQueue.active;
      if(!operation||!owner||operation.profileId!==owner.profileId||operation.stage!=='confirming'||input.id!==operation.candidateId||games.activeId!==operation.candidateId)return;
      await login.cancelRecovery(operation.tabId);
      taskQueue.resumeAfterRecovery(owner);
      paint();return;
    }
    if (input.type === 'center' || input.type === 'settings') { await openCenter(input.type === 'settings'); return; }
    if (input.type === 'open-udon-wiki') {
      try { await shell.openExternal('https://udonwiki.net'); }
      catch { report(msg('ui.operation_incomplete')); }
      return;
    }
    if (input.type === 'mute') { games.muted = !games.muted; games.syncAudio(); report(games.muted?msg('ui.muted'):msg('ui.unmuted'),'info'); return; }
    if (input.type === 'speed') {
      openSpeedMenu();
      return;
    }
    if (input.type === 'complete' && login.operation) { if(input.id!==login.operation.candidateId||games.activeId!==input.id)return; if(login.completeRecovery(input.id)){clearNotice();taskQueue.resumeAfterRecovery();paint();}return; }
    if (input.type === 'refresh') {
      const page=foregroundLogin();if(page?.operation?.stage==='login'){page.refresh();return;}
      if(!refreshState().enabled)return;
      const operation=login.operation;
      if(operation?.stage==='login'&&navigation.isLoginForeground(operation.tabId,operation)){login.refresh();return;}
      const tab = games.active; if (!tab) return;
      if (tab.region === 'br' && !fixture) {
        taskQueue.enqueueRecovery(tab);
      } else games.refresh(tab.id); return;
    }
    if (!input.id) return;
    const operation=login.operation;
    const page=games.tabs.find(tab=>tab.id===input.id);
    const pageTask=page&&Array.from(tasks.values()).find(task=>task.tabId===page.id&&!['closed','cancelled'].includes(task.status));
    const owner=taskQueue.active;
    const loginTask=operation?.tabId===input.id&&owner&&tasks.get(owner.operationId);
    if(input.type==='focus'&&(page||loginTask)) {
      if(noticeKind==='info')clearNotice();
      if(page)navigation.selectGame(page.id);else {navigation.selectLogin(operation!.tabId);login.focus();}
      paint();return;
    }
    if(input.type==='cancel'&&operation&&(page||loginTask)) {
      if(input.id===operation.originalId) {
        if(operation.stage==='confirming'){login.completeRecovery(operation.candidateId!);clearNotice();paint();}
        else report(msg('ui.cancel_recovery_before_closing_the_original_game'));
        return;
      }
      if(input.id===operation.tabId) {
        if(!operation.recovering&&loginTask){await taskQueue.cancel(loginTask);return;}
        await login.cancel('restore-original');runtimeChanged();return;
      }
    }
    const task = tasks.get(input.id)||pageTask||loginTask; if (!task) return;
    if (input.type === 'retry') { taskQueue.retry(task); return; }
    if (input.type === 'cancel') await taskQueue.cancel(task,page?.id??task.tabId);
    if (input.type === 'focus') {
      if(noticeKind==='info')clearNotice();
      const operation = login.operation;
      if(operation?.profileId===task.profileId){
        const candidate=operation.candidateId&&games.tabs.find(t=>t.id===operation.candidateId);
        if(candidate)navigation.selectGame(candidate.id);
        else {navigation.selectLogin(operation.tabId);login.focus();}
      } else {
        const tab=games.tabs.find(t=>t.profileId===task.profileId&&!t.recoveryStage)||games.tabs.find(t=>t.profileId===task.profileId);
        if(tab)navigation.selectGame(tab.id);
      }
      paint();
    }

  }

  return {
    handler, foregroundLogin, visibleTabs, runtimeChanged, paint, report, clearNotice,
    get notice() { return notice; },
    get noticeKind() { return noticeKind; },
    reload() { lastToolbarState = undefined; paint(); },
  };
}

export function registerGameIPC({ ipcMain, games, preferences }: {
  ipcMain: Electron.IpcMain; games: GameSessions; preferences: () => Preferences;
}) {
  ipcMain.handle('game:language', event => games.fromSender(event.sender.id) ? preferences().language : 'zh-CN');
  ipcMain.handle('game:quality', event => games.fromSender(event.sender.id)
    ? { ok: true, value: preferences().quality } : { ok: false, message: msg('ui.invalid_game_request') });
}
