import { msg, resolveText, setLanguage } from '../../shared/i18n';
import { app, BrowserWindow, ipcMain, Menu, dialog, screen, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { GameSessions } from '../../main/game';
import { LoginSessions, LoginSlotDiscovery } from '../../main/login-sessions';
import { keychainTransport } from '../../main/credentials';
import { Navigation } from '../../main/navigation';
import { HostLogin } from './host-login';
import { findFlash } from '../../main/flash';
import { loadGameResources } from './game-resources';
import { writeHostEvent } from './host-events';
import { createResourceDiagnostics } from './resource-diagnostics';
import { ResourceProbe } from '../../main/resource-probe';
import { speedSignal } from '../../main/game-speed';
import { validCnEntry } from '../../shared/model';
import { savePromptDestination } from '../../main/policy';
import { isObject } from '../../shared/contracts/common';
import { core, root, project } from './client';
import { createShutdown } from './shutdown';
import { PasswordSave } from './password-save';
import { createSpeedCoordinator, SPEED_RETRY_MS } from './speed-coordinator';
import { TaskQueue, sameAttempt } from './task-queue';
import { createHostToolbar } from './host-toolbar';
import { registerGameIPC } from './game-credentials';
import { redactURL } from './safe-url';
import { attachTrafficLights } from '../../main/traffic-lights';
import { startHostFixture } from './host-fixture';
import { createHostPolling, startCacheOnly } from './host-poll';
import { clearLocalizationCacheOnce, createHostStorage } from './host-storage';
const hostEvent = (kind: string, detail: Record<string, unknown> = {}) => writeHostEvent(root, kind, detail);
const cacheOnlyProcess = process.env.NARUTO_C_CACHE_ONLY === '1';
app.on('child-process-gone', (_event, details) => hostEvent('child-process-gone', { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name, serviceName: 'serviceName' in details ? details.serviceName : undefined }));
app.on('render-process-gone', (_event, contents, details) => hostEvent('render-process-gone', { reason: details.reason, exitCode: 'exitCode' in details ? details.exitCode : undefined, url: redactURL(contents?.getURL?.()) }));

// SIGUSR2 can arrive before the host has registered with Core.
let updateHandoffPending = false;
let requestUpdateHandoff: (() => void) | undefined;
process.on('SIGUSR2', () => {
  if (cacheOnlyProcess) { app.quit(); return; }
  if (requestUpdateHandoff) requestUpdateHandoff();
  else updateHandoffPending = true;
});

let allowedRoot=root?.startsWith(project + '/.test-artifacts/native-core-');
if(process.env.NARUTO_C_DEV_REAL==='1'&&process.env.NARUTO_C_FIXTURE!=='1')try{allowedRoot=JSON.parse(fs.readFileSync(path.join(app.getPath('appData'),'Naruto OS C/data-location.json'),'utf8')).root===root&&fs.existsSync(path.join(root,'management.json'));}catch{allowedRoot=false;}
if(app.isPackaged&&process.env.NARUTO_C_PACKAGED==='1') {
  if(process.env.NARUTO_C_FIXTURE==='1')try{allowedRoot=path.basename(root).startsWith('native-core-package-check-')&&path.basename(path.dirname(root))==='.test-artifacts'&&JSON.parse(fs.readFileSync(path.join(root,'package-fixture.json'),'utf8')).fixture===true;}catch{allowedRoot=false;}
  else try{allowedRoot=JSON.parse(fs.readFileSync(path.join(app.getPath('appData'),'Naruto OS C/data-location.json'),'utf8')).root===root;}catch{allowedRoot=false;}
}
if(!allowedRoot||fs.realpathSync(root)!==root)throw new Error(msg('ui.invalid_startup_data_directory'));
app.setName(resolveText(msg('ui.naruto_os_game')));
app.setPath('userData', path.join(root, 'host'));
if(app.isPackaged)app.dock?.setIcon(path.join(project,'assets/game-icon.png'));
if (!app.requestSingleInstanceLock()) { app.quit(); } else if (cacheOnlyProcess) {
  void app.whenReady().then(() => startCacheOnly({ root, core, hostEvent })).catch(() => app.exit(1));
} else {
  const flash = findFlash(project, process.env.NARUTO_C_FLASH === '31' ? '31' : '34');
  if (!flash.available) throw new Error(msg('ui.flash_component_not_ready'));
  app.commandLine.appendSwitch('ppapi-flash-path', flash.path); app.commandLine.appendSwitch('ppapi-flash-version', flash.version);
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  void app.whenReady().then(start).catch(() => app.exit(1));
}

function readWindow(runtimePath: string) {
  try {
    const receipt: unknown = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    if (!isObject(receipt) || !isObject(receipt.window)) return;
    const { bounds, maximized, fullscreen } = receipt.window;
    const rectangle = (value: unknown): value is Electron.Rectangle =>
      isObject(value) && ['x','y','width','height'].every(key => Number.isFinite(value[key]));
    return { bounds: rectangle(bounds) ? bounds : undefined, maximized: maximized === true, fullscreen: fullscreen === true };
  } catch { return; }
}

async function start() {
  app.setAboutPanelOptions({ applicationName: resolveText(msg('ui.naruto_os_game')), applicationVersion: app.getVersion(),
    copyright: 'Qiuyue · Codex', credits: 'github.com/qiuyuehu/NarutoOS' });
  const instance = crypto.randomBytes(16).toString('hex');
  const runtimePath = path.join(root, 'host-receipts.json');
  const { preferences, profiles } = await core('snapshot');
  let prefs = preferences;
  setLanguage(prefs.language);
  app.setName(resolveText(msg('ui.naruto_os_game')));
  const startupPrefs = { ...prefs };
  const savedWindow = readWindow(runtimePath);
  const raw = savedWindow?.bounds;
  const area = (raw ? screen.getDisplayMatching(raw) : screen.getPrimaryDisplay()).workArea;
  const width = Math.min(area.width, Math.max(800, raw ? raw.width : 1100));
  const height = Math.min(area.height, Math.max(560, raw ? raw.height : 760));
  const bounds = { width, height, ...(raw ? { x: Math.max(area.x, Math.min(raw.x, area.x+area.width-width)), y: Math.max(area.y, Math.min(raw.y, area.y+area.height-height)) } : {}) };

  const sourceRevision = (() => { try { return execFileSync('git', ['-C', project, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
  const buildLabel = app.isPackaged ? msg('ui.installed_version') : msg('ui.development_version', { p0: sourceRevision ? ` · ${sourceRevision}` : '' });
  hostEvent('host-start', { buildLabel });
  let win = new BrowserWindow({ ...bounds, title: resolveText(`Naruto OS · ${buildLabel}`), minWidth: 800, minHeight: 560, titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 15 }, webPreferences: {
    preload: path.join(__dirname, 'host-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true
  } });
  win.webContents.on('render-process-gone', (_event, details) => {
    hostEvent('window-renderer-gone', { reason: details.reason });
    // A dead window renderer leaves the whole window blank; reload the shell.
    setTimeout(() => { if (!win.isDestroyed()) win.reload(); }, 250);
  });
  win.webContents.on('unresponsive', () => hostEvent('window-unresponsive'));
  win.webContents.on('responsive', () => hostEvent('window-responsive'));
  win.on('closed', () => hostEvent('window-closed'));
  attachTrafficLights(win);
  const fixture = process.env.NARUTO_C_FIXTURE === '1';
  const toolbar: ReturnType<typeof createHostToolbar> = createHostToolbar({
    win, Menu, dialog, shell, fixture, openCenter,
    get games() { return games; },
    get navigation() { return navigation; },
    get prefs() { return prefs; },
    get login() { return login; },
    get loginPages() { return loginPages; },
    get taskQueue() { return taskQueue; },
    get hostShutdown() { return hostShutdown; },
    get passwordSave() { return passwordSave; },
    get speed() { return speed; },
  });
  const { report, clearNotice, paint, foregroundLogin, visibleTabs, runtimeChanged } = toolbar;
  const passwordSave = new PasswordSave({
    core, report, paint,
    isCurrent({ tabId, origin }) {
      const tab = games.active;
      return !!tab && tab.id === tabId && foregroundLogin()?.operation?.stage !== 'login' && !tab.view.webContents.isDestroyed() &&
        savePromptDestination(origin, tab.view.webContents.getURL());
    }
  });
  function poll(): Promise<void> { return polling.poll(); }
  let games: GameSessions; let navigation: Navigation;
  const service = `cn.youye.naruto-os.test.sessions.native-core.${path.basename(root)}`;
  const sessionTransport=keychainTransport(path.join(project, 'dist/native/keychain'), service);
  const sessions = new LoginSessions((action,value) => fixture && action==='write' && fs.existsSync(path.join(root,'fixture-fail-session-write')) ? Promise.reject(new Error(msg('ui.synthetic_save_failure'))) : sessionTransport(action,value), () => report(msg('ui.session_save_failed_keep_the_window_open')));
  const slotDiscovery = new LoginSlotDiscovery(sessions, app.getPath('userData'));
  void slotDiscovery.refresh();
  const assistsEnabled = startupPrefs.assistsEnabled === true;
  const localizationEnabled = startupPrefs.localization === true;
  // 游戏变速：核心在宿主生成时注入了时间挂钩（NARUTO_C_SPEED=1 为注入凭据）。
  // 会话从 1 倍起步。所有打开的游戏页都须确认本次加载已替换对应补丁。
  const speedEnabled = startupPrefs.gameSpeed === true && process.env.NARUTO_C_SPEED === '1';
  // 多档定向信号：每个档位一个信号（内核投递、沙箱免疫），幂等不落盘。
  function wakeAllPpapi(pids: number[], rate: number): number {
    const signo = speedSignal(rate);
    if (!signo) return 0;
    let delivered = 0;
    for (const pid of pids) { try { process.kill(pid, signo); delivered++; } catch {} }
    return delivered;
  }
  function pushSpeed(rate: number): number {
    const pids = findPpapiPIDs();
    if (!pids.length) return 0;
    return wakeAllPpapi(pids, rate);
  }
  function findPpapiPIDs(): number[] {
    try {
      const out = execFileSync('ps', ['-axo', 'pid=,ppid=,etime=,command='], { encoding: 'utf8' });
      const pids: number[] = [];
      for (const line of out.split('\n')) {
        const columns = line.trim().split(/\s+/);
        // Leave newly spawned plugins time to install their signal handlers.
        if (columns[1] === String(process.pid) && columns[2] !== '00:00' && line.includes('--type=ppapi')) pids.push(Number(columns[0]));
      }
      return pids;
    } catch {}
    return [];
  }
  const speed = createSpeedCoordinator({
    enabled: speedEnabled,
    rememberedRate: startupPrefs.gameSpeedRate,
    getTabs: () => games?.tabs,
    trackedStatus: contents => gameBridge?.trackedOverrideStatus(contents),
    isShuttingDown: () => hostShutdown.stopping,
    now: Date.now,
    pushSpeed,
    saveRate: rate => core('host.speedRate', { rate }),
    report,
    hostEvent,
    paint,
  });
  const requestedResources = { localization: localizationEnabled, assists: assistsEnabled, speed: speedEnabled };
  const resources = loadGameResources(project, requestedResources, speed.applySpeed);
  if (speedEnabled && !resources.speedOverrides.size) hostEvent('speed-patches-unavailable');
  async function openCenter(settings = false) {
    try { await core('center.ensure', settings ? { page: 'settings' } : {}); }
    catch { report(msg('ui.could_not_open_the_launch_center_try')); }
  }
  let lastReceipt: string | undefined;
  function persist() {
    const receipt = JSON.stringify({ instance, pid: process.pid, window: { bounds: win.getNormalBounds(), maximized: win.isMaximized(), fullscreen: win.isFullScreen() }, tasks: Array.from(tasks.values()).map(t => ({ operationId: t.operationId, profileId: t.profileId, status: t.status })) });
    if (receipt === lastReceipt) return;
    const file = runtimePath + '.tmp';
    fs.writeFileSync(file, receipt, { mode: 0o600 });
    fs.renameSync(file, runtimePath);
    lastReceipt = receipt;
  }
  // 国服主线：游戏会话在应用内部直连；系统代理仍留给其他应用使用。
  const directGameSession = true;
  const resourceProbe = process.env.NARUTO_RESOURCE_PROBE === '1' ? new ResourceProbe(path.join(root, 'host', 'resource-probe')) : undefined;
  const gameBridge = resourceProbe ? undefined : resources.bridge;
  const prepareGame = createResourceDiagnostics(instance, requestedResources, resources, resourceProbe, hostEvent);
  games = new GameSessions(win, runtimeChanged, report, undefined, directGameSession, sessions, () => {}, prepareGame);
  if (speedEnabled) {
    games.lifecycle.on('opened', speed.applySpeed);
    setInterval(speed.applySpeed, SPEED_RETRY_MS).unref();
  }
  navigation = new Navigation(games);
  games.muted = prefs.muted; games.syncAudio();
  games.cnEntry = validCnEntry(prefs.cnEntry) ? prefs.cnEntry : 'qq';
  const fixtureEntry=fixture && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(process.env.NARUTO_C_LOGIN_FIXTURE || '') ? process.env.NARUTO_C_LOGIN_FIXTURE : undefined;
  const hostLogin: HostLogin = new HostLogin({
    window: win, games, sessions, navigation,
    binary: path.join(project, 'dist/native/embedded-login.node'),
    fixtureEntry, changed: runtimeChanged, report, activeTask: () => taskQueue.active, poll, core,
  });
  const { pages: loginPages, recovery: login } = hostLogin;
  const taskQueue: TaskQueue = new TaskQueue({
    games, login, loginPages, navigation,
    openInitialLogin: (task, saved, onWaiting) => hostLogin.open(task, saved, onWaiting),
    sessions, project, packaged: app.isPackaged, fixture, fixtureEntry, core,
    isShuttingDown: () => hostShutdown.stopping,
    focusExisting(tabId) {
      if (loginPages.has(tabId)) navigation.selectLogin(tabId);
      else navigation.selectGame(tabId);
      win.show();
      win.focus();
    },
    clearPendingSave(task) {
      if (passwordSave.operationId && Array.from(tasks.values()).some(t => sameAttempt(t, task) && t.operationId === passwordSave.operationId)) {
        passwordSave.dismiss();
      }
    },
    hostEvent, report, clearNotice, paint, persist, poll,
    shutdown: () => hostShutdown.shutdown(),
  });
  const tasks = taskQueue.tasks;
  const hostShutdown = createShutdown({
    confirmExit() {
      if (fixture || !games.tabs.length) return;
      return dialog.showMessageBox({message:resolveText(msg('ui.quit_all_games_173')),buttons:[resolveText(msg('common.cancel')),resolveText(msg('ui.quit'))],cancelId:0})
        .then(answer => answer.response === 1);
    },
    poll,
    stopPolling: () => polling.stop(),
    async prepareExit() {
      persist();
      taskQueue.cancelAll();
      passwordSave.dismiss();
      await hostLogin.close();
      games.destroy();
      await taskQueue.idle;
      await storage.idle;
    },
    saveSessions: () => sessions.flush(),
    acknowledgeExit: () => core('host.closed', { instance }),
    exit: () => app.exit(0),
    paint,
    showSaveFailure() {
      report(msg('ui.session_has_not_been_saved_retry_saving'));
      if (!fixture) void dialog.showMessageBox({type:'error',message:resolveText(msg('ui.session_has_not_been_saved')),detail:resolveText(msg('ui.check_keychain_access_then_click_retry_save')),buttons:[resolveText(msg('ui.keep_window_open'))]});
    },
    sendUpdateHandoff(state) {
      if (state === 'confirming') hostEvent('update-handoff-requested');
      hostEvent('update-handoff-state', { state });
      return core('host.updateHandoff', { instance, state });
    },
  });
  const slotTimer = setInterval(() => {
    if (!hostShutdown.stopping && slotDiscovery.runtime.slotDiscovery === 'ready') void slotDiscovery.refresh();
  }, 30000);
  slotTimer.unref?.();
  const storage = createHostStorage({
    root, fixture, games, taskQueue, sessions, poll, isClosing: () => hostShutdown.stopping,
  });
  const polling = createHostPolling({
    root, project, instance, profiles, win, core, taskQueue, storage, hostShutdown, slotDiscovery,
    hostEvent, report, runtimeChanged, persist, clearNotice, paint,
    runtime: () => ({
      preferences: startupPrefs, localizationActive: resources.localizationActive,
      assistsEnabled, assistsActive: assistsEnabled, speedActive: speedEnabled,
      assists: resources.status, flash: process.env.NARUTO_C_FLASH === '31' ? '31' : '34',
      loginOperation: login.operation ?? null, ...slotDiscovery.runtime,
    }),
    registered() {
      requestUpdateHandoff = hostShutdown.requestUpdateHandoff;
      if (updateHandoffPending) {
        updateHandoffPending = false;
        requestUpdateHandoff();
      }
    },
    applyPreferences(next) {
      if (next.quality !== prefs.quality) for (const tab of games.tabs) tab.view.webContents.send('game:quality', next.quality);
      if (next.muted !== prefs.muted) { games.muted = next.muted; games.syncAudio(); }
      if (next.cnEntry !== prefs.cnEntry) games.cnEntry = next.cnEntry;
      const languageChanged = next.language !== prefs.language;
      prefs = next;
      if (languageChanged) {
        setLanguage(prefs.language);
        app.setName(resolveText(msg('ui.naruto_os_game')));
        for (const tab of games.tabs) tab.view.webContents.send('game:language', prefs.language);
        updateMenu();
        win.setTitle(resolveText(`Naruto OS · ${buildLabel}`));
      }
    },
  });
  registerGameIPC({
    ipcMain, core, games, tasks, passwordSave,
    get prefs() { return prefs; }, get stopping() { return hostShutdown.stopping; },
  });
  ipcMain.handle('prototype:command', toolbar.handler);
  win.on('resize', () => { games.layout(); });
  win.webContents.on('did-finish-load', toolbar.reload);
  await win.loadFile(path.join(__dirname, 'toolbar.html'));
  if(savedWindow?.maximized)win.maximize();
  if(savedWindow?.fullscreen)win.setFullScreen(true);
  win.show();
  const fullscreen = () => win.webContents.send('prototype:fullscreen', win.isFullScreen());
  win.on('enter-full-screen', fullscreen); win.on('leave-full-screen', fullscreen);
  function updateMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: resolveText(msg('ui.naruto_os_game')), submenu: [
    { label: resolveText(msg('ui.about_naruto_os_game')),role:'about' },
    { label: resolveText(msg('ui.open_launch_center')), accelerator: 'CmdOrCtrl+Shift+H', click: () => { void openCenter(); } },
    { label: resolveText(msg('ui.settings')), accelerator: 'CmdOrCtrl+,', click: () => { void openCenter(true); } },
    { label: resolveText(msg('ui.toggle_full_screen')), accelerator: 'Ctrl+Cmd+F', click: () => { win.setFullScreen(!win.isFullScreen()); } },
    { type: 'separator' },
    { label: resolveText(msg('ui.quit_all_games')), accelerator:'CmdOrCtrl+Q', click: () => { void hostShutdown.shutdown(); } }
  ] }, { id:'naruto-edit', label:resolveText(msg('ui.edit')), submenu:[{label:resolveText(msg('ui.cut')),role:'cut'},{label:resolveText(msg('ui.copy')),role:'copy'},{label:resolveText(msg('ui.paste')),role:'paste'},{label:resolveText(msg('ui.select_all')),role:'selectAll'}] }]));
  }
  updateMenu();
  // Clear disk cache before the poll timer can register game tasks or open tabs.
  await clearLocalizationCacheOnce(root, project, localizationEnabled, hostEvent);
  win.on('close',event=>{if(hostShutdown.state!=='closed'){event.preventDefault();void hostShutdown.shutdown();}});
  app.on('before-quit',event=>{if(hostShutdown.state!=='closed'){event.preventDefault();void hostShutdown.shutdown();}});
  app.on('second-instance', () => { win.show(); win.focus(); });
  app.on('activate', () => { win.show(); win.focus(); });
  await polling.start();
  if (fixture) startHostFixture({
    root, instance, win, games, tasks, hostShutdown, loginFixture: !!fixtureEntry, loginPages, visibleTabs, openCenter,
  });
}
