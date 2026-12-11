import { setText, setAttr, applyLanguage } from './i18n-dom';
import { msg, setLanguage } from '../shared/i18n';
import { svg } from './icons';
import { installFocusModality } from './focus';
import { createCredentialsView, type DialogAction } from './credentials-view';
import { createAppearanceView } from './appearance-view';
import { createProfilesView } from './profiles-view';
import { LobbyView } from './lobby';
import { AppState, Command, CredentialSiteOption, Preferences, REGIONS, CHROME_HEIGHT, SAVE_PROMPT_HEIGHT, CnEntry } from '../shared/model';
installFocusModality();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function fitSettingSelect(select: HTMLSelectElement) {
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
  if (!context) return;
  const style = getComputedStyle(select);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  select.style.width = `${Math.ceil(context.measureText(select.selectedOptions[0]?.textContent ?? '').width) + 38}px`;
}
declare const __APP_VERSION__: string;
const api = window.naruto;
$('new-tab').innerHTML = svg('plus'); $('refresh').innerHTML = svg('refresh'); $('settings').innerHTML = svg('settings');
let latest: AppState;
type SettingsPage = 'game' | 'appearance' | 'accounts' | 'about';
let activeSettingsPage: SettingsPage = 'game';
let displayedTabs = '';
let settingsWasOpen = false;
let cachePanelOpen = false;
let cacheQueryPending = false;
let cacheQueryError = '';
let cacheRenderSignature = '';
let toastTimer: ReturnType<typeof setTimeout>;
let dialogAction: DialogAction | null = null;
let dialogSequence = 0;
let lastFocus: HTMLElement | null = null;

function toast(message: string) {
  setText($('status-text'), message); $('status-text').parentElement!.hidden = false;
  setText($('toast'), message); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; if (latest) render(latest); }, 5000);
}
async function command(input: Command): Promise<void | boolean> { try { return await api.command(input); } catch (error) { toast((error as Error).message); return false; } }
const lobby = new LobbyView(command);
const appearance = createAppearanceView(command, lobby, fitSettingSelect);
const credentials = createCredentialsView({
  api,
  isSettingsOpen: () => !!latest?.settingsOpen,
  openDialog,
  replaceDialogAction: action => { dialogAction = action; },
  toast,
});
const profiles = createProfilesView({ api, command, openDialog });

function render(state: AppState) {
  latest = state;
  setLanguage(state.preferences.language);
  applyLanguage();
  ($("language-select") as HTMLSelectElement).value = state.preferences.language || "zh-CN";
  fitSettingSelect($("language-select") as HTMLSelectElement);
  document.documentElement.classList.toggle('on-lobby', !state.activeId && !state.settingsOpen);
  document.documentElement.classList.toggle('settings-open', state.settingsOpen);
  document.documentElement.classList.toggle('cache-open', cachePanelOpen);
  document.documentElement.dataset.region = state.preferences.region;
  appearance.applyAppearance(state.preferences);
  const signature = JSON.stringify([state.tabs, state.activeId]);
  if (signature !== displayedTabs) {
    displayedTabs = signature; const nav = $('tabs'); nav.setAttribute('role', 'tablist'); nav.replaceChildren();
    state.tabs.forEach((tab, index) => {
      const item = document.createElement('div'); item.className = `tab ${tab.state}`;
      item.setAttribute('role', 'tab'); item.setAttribute('aria-selected', String(tab.id === state.activeId));
      item.tabIndex = tab.id === state.activeId || (!state.activeId && index === 0) ? 0 : -1; item.dataset.id = tab.id;
      const regionLabel = REGIONS[tab.region ?? 'br'].label;
      setAttr(item, 'title', msg('ui.double_click_to_edit_note', { p0: regionLabel, p1: tab.profileName ?? msg('ui.game', { p0: index + 1 }), p2: tab.name ? msg('ui.tab_note', { p0: tab.name }) : '' }));
      const dot = document.createElement('span'); dot.className = 'tab-icon';
      const name = document.createElement('span'); name.className = 'tab-name'; setText(name, tab.name ? `${regionLabel} · ${tab.name}` : `${regionLabel} · ${tab.profileName ?? msg('ui.game', { p0: index + 1 })}`);
      const close = document.createElement('button'); close.className = 'tab-close'; close.innerHTML = svg('close'); setAttr(close, 'title', msg('ui.close_tab')); setAttr(close, 'aria-label', msg('ui.close', { p0: tab.name || tab.profileName || msg('ui.game', { p0: index + 1 }) }));
      close.disabled = tab.closeDisabled === true;
      if (close.disabled) setAttr(close, 'title', msg('ui.cancel_recovery_before_closing_the_original_game'));
      close.addEventListener('click', event => { event.stopPropagation(); void command({ type: 'close', id: tab.id }); });
      if (tab.state === 'loading') item.append(dot);
      item.append(name, close);
      item.addEventListener('click', () => void command({ type: 'select', id: tab.id }));
      item.addEventListener('dblclick', () => void rename(tab.id, tab.name));
      item.addEventListener('contextmenu', event => { event.preventDefault(); void rename(tab.id, tab.name); });
      item.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void command({ type: 'select', id: tab.id }); }
        if (event.key === 'F2') void rename(tab.id, tab.name);
        if (['ArrowRight', 'ArrowLeft'].includes(event.key)) {
          event.preventDefault(); const next = state.tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + state.tabs.length) % state.tabs.length];
          void command({ type: 'select', id: next.id });
        }
      }); nav.append(item);
    });
    const activeElement = nav.querySelector<HTMLElement>('[aria-selected=true]'); activeElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const active = state.tabs.find(tab => tab.id === state.activeId);
  const status: Record<string, string> = { idle: '', loading: msg('ui.loading'), ready: '', failed: msg('ui.load_failed'), crashed: msg('ui.display_stopped') };
  if (active?.recoveryStage === 'login') status.loading = msg('ui.getting_game_entry');
  if (active?.recoveryStage === 'loading') status.loading = msg('ui.re_entering');
  if (active?.recoveryStage === 'confirming') status.ready = msg('ui.please_confirm_the_new_game');
  $('status-dot').className = `status-dot ${active?.state ?? ''}`;
  $('status-dot').hidden = !state.notice && (!active || active.state === 'ready' || state.settingsOpen);
  setText($('status-text'), state.notice || (state.settingsOpen ? '' : active ? status[active.state] : ''));
  $('status-text').parentElement!.hidden = !$('status-text').textContent;
  const refresh = $('refresh') as HTMLButtonElement;
  refresh.disabled = !state.refresh.enabled; setAttr(refresh, 'title', `${state.refresh.label} ⌘R`); setAttr(refresh, 'aria-label', state.refresh.label);
  $('mute').innerHTML = svg(state.preferences.muted ? 'muted' : 'volume');
  $('mute').setAttribute('aria-pressed', String(state.preferences.muted)); setAttr($('mute'), 'title', state.preferences.muted ? msg('ui.unmute_all_m') : msg('ui.mute_all_m'));
  $('settings-mute').setAttribute('aria-checked', String(state.preferences.muted));
  $('settings-localization').setAttribute('aria-checked', String(state.preferences.localization));
  $('settings-assists').setAttribute('aria-checked', String(state.preferences.assistsEnabled));
  setText($('assists-detail'), state.preferences.assistsEnabled !== state.assistsActive
    ? msg('ui.assist_scripts_saved_reenter_hint') : msg('ui.assist_scripts_reenter_hint'));
  $('settings-game-speed').setAttribute('aria-checked', String(state.preferences.gameSpeed));
  setText($('game-speed-detail'), state.preferences.gameSpeed !== state.speedActive
    ? msg('ui.game_speed_saved_reenter_hint') : msg('ui.game_speed_reenter_hint'));
  $('settings').setAttribute('aria-expanded', String(state.settingsOpen));
  $('game-cache').setAttribute('aria-expanded', String(cachePanelOpen));
  $('game-cache-panel').hidden = !cachePanelOpen;
  renderGameCache(state);
  const showSavePrompt = !!state.prompt && !state.settingsOpen;
  $('save-prompt').hidden = !showSavePrompt;
  if (state.prompt) { setText($('save-text'), msg(state.prompt.update ? 'password.updateKeychainPrompt' : 'password.saveKeychainPrompt', { username: state.prompt.username })); setText($('save-password'), state.prompt.update ? msg('ui.update') : msg('common.save')); }
  const showRecoveryPrompt = !!state.recovery && !state.settingsOpen;
  $('recovery-prompt').hidden = !showRecoveryPrompt;
  $('recovery-prompt').style.top = `${CHROME_HEIGHT + (showSavePrompt ? SAVE_PROMPT_HEIGHT : 0)}px`;
  $('lobby').hidden = !!active || state.settingsOpen;
  $('home').hidden = !state.tabs.length;
  $('home').setAttribute('aria-pressed', String(!active && !state.settingsOpen));
  $('new-tab').hidden = !state.tabs.length;
  $('refresh').hidden = !state.tabs.length;
  $('mute').hidden = !state.tabs.length;
  profiles.renderProfileControls(state);
  $('placeholder').hidden = !active || !['failed', 'crashed'].includes(active.state) || state.settingsOpen;
  if (!active) { setText($('placeholder-title'), ''); setText($('placeholder-detail'), ''); }
  else {
    setText($('placeholder-title'), active.state === 'crashed' ? msg('ui.game_display_stopped') : msg('ui.game_page_failed_to_load'));
    setText($('placeholder-detail'), active.region === 'br' ? msg('ui.re_enter_the_game_to_get_a') : msg('ui.refresh_the_page_and_try_again'));
  }
  const retry = $('placeholder-recover') as HTMLButtonElement;
  retry.hidden = !active || !['failed', 'crashed'].includes(active.state) || state.settingsOpen;
  retry.disabled = !state.refresh.enabled; setText(retry, state.refresh.label);
  $('open-game').hidden = !!active;
  $('settings-panel').hidden = !state.settingsOpen;
  lobby.render(state);
  appearance.renderLobbyPreferences(state.preferences);
  ($('quality-select') as HTMLSelectElement).value = state.preferences.quality;
  ($('cn-entry-select') as HTMLSelectElement).value = state.preferences.cnEntry ?? 'qq';
  ($('flash-select') as HTMLSelectElement).value = state.preferences.flash;
  const flashChanged = state.preferences.flash !== state.flash.version.split('.')[0];
  setText($('flash-detail'), !state.flash.available ? msg('ui.component_not_ready') : flashChanged ? msg('ui.applies_on_next_launch') : '');
  $('flash-detail').hidden = state.flash.available && !flashChanged;
  if (state.settingsOpen && !settingsWasOpen) { void credentials.load(); $('close-settings').focus(); }
  if (!state.settingsOpen && settingsWasOpen) { void appearance.flushLobbyBackground(); credentials.close(); if (!$('dialog-backdrop').hidden) void closeDialog(); }
  settingsWasOpen = state.settingsOpen;
  document.documentElement.classList.remove('interface-pending');
}
function selectSettingsPage(page: string | undefined) {
  if (page !== 'game' && page !== 'appearance' && page !== 'accounts' && page !== 'about') return;
  activeSettingsPage = page;
  $('game-settings-note').hidden = page !== 'game';
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-settings-page]')) {
    if (button.dataset.settingsPage === activeSettingsPage) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-content]')) {
    panel.hidden = panel.dataset.settingsContent !== activeSettingsPage;
  }
  $('settings-main').scrollTop = 0;
}
function renderGameCache(state: AppState) {
  const signature = JSON.stringify([state.preferences.language, state.profiles, state.gameCache, cacheQueryPending, cacheQueryError]);
  if (signature === cacheRenderSignature) return;
  cacheRenderSignature = signature;
  const list = $('game-cache-list');
  ($('game-cache-refresh') as HTMLButtonElement).disabled = cacheQueryPending;
  list.replaceChildren();
  const cache = state.gameCache ?? [];
  const byId = new Map(cache.map(item => [item.profileId, item]));
  const profiles = [...state.profiles].sort((a, b) => {
    const aCache = byId.get(a.id), bCache = byId.get(b.id);
    const aReady = aCache?.status === 'ready' && typeof aCache.bytes === 'number';
    const bReady = bCache?.status === 'ready' && typeof bCache.bytes === 'number';
    if (aReady && bReady) return (bCache!.bytes ?? 0) - (aCache!.bytes ?? 0);
    if (aReady !== bReady) return aReady ? -1 : 1;
    return 0;
  });
  const status = $('game-cache-status');
  status.classList.toggle('error', !!cacheQueryError);
  setText(status, cacheQueryError || (cacheQueryPending && cache.length === 0 ? msg('ui.game_cache_loading') : ''));
  if (!profiles.length) {
    setText(status, cacheQueryPending ? msg('ui.game_cache_loading') : msg('ui.no_login_profiles_yet'));
    return;
  }
  for (const profile of profiles) {
    const item = byId.get(profile.id);
    const row = document.createElement('div'); row.className = 'cache-row'; row.dataset.profileId = profile.id;
    const info = document.createElement('div'); info.className = 'cache-row-info';
    const title = document.createElement('div'); title.className = 'cache-row-title';
    const region = document.createElement('span'); region.className = 'cache-region'; setText(region, REGIONS[profile.region].label);
    const name = document.createElement('span'); name.className = 'cache-profile-name'; setText(name, profile.name);
    title.append(region, name);
    const detail = document.createElement('div'); detail.className = 'cache-row-status';
    const size = document.createElement('div'); size.className = 'cache-row-size';
    const actions = document.createElement('div'); actions.className = 'cache-row-actions';
    if (!item || item.status === 'loading') {
      const unavailable = profile.cleanupStatus ? msg('ui.cleanup_is_not_finished') : profile.cacheBusy ? msg('ui.this_profile_has_game_login_or_queued') : '';
      setText(detail, unavailable || msg('ui.game_cache_loading')); setText(size, '—');
    } else if (item.status === 'error') {
      detail.classList.add('error'); setText(detail, item.error || msg('ui.game_cache_read_failed')); setText(size, typeof item.bytes === 'number' ? `${(item.bytes / 1048576).toFixed(1)} MiB` : '—');
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'quiet small'; setText(retry, msg('ui.retry'));
      retry.dataset.cacheAction = 'retry';
      const retryClear = item.errorAction === 'clear';
      retry.disabled = cacheQueryPending || (retryClear && (!!profile.cacheBusy || !!profile.cleanupStatus));
      if (retryClear) retry.addEventListener('click', () => confirmClearGameCache(profile));
      else retry.addEventListener('click', () => void refreshGameCache());
      actions.append(retry);
    } else {
      if (item.status === 'clearing') {
        setText(detail, msg('ui.clearing_game_cache')); setText(size, typeof item.bytes === 'number' ? `${(item.bytes / 1048576).toFixed(1)} MiB` : '—');
      } else {
        setText(detail, profile.cleanupStatus ? msg('ui.cleanup_is_not_finished') : profile.cacheBusy ? msg('ui.this_profile_has_game_login_or_queued') : typeof item.bytes === 'number' && item.bytes === 0 ? msg('ui.game_cache_empty') : '');
        setText(size, typeof item.bytes === 'number' ? `${(item.bytes / 1048576).toFixed(1)} MiB` : '—');
      }
      const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'quiet small';
      setText(clear, item.status === 'clearing' ? msg('ui.clearing_game_cache') : msg('ui.clear_game_cache'));
      clear.disabled = item.status === 'clearing' || !!profile.cacheBusy || !!profile.cleanupStatus || typeof item.bytes !== 'number' || item.bytes <= 0 || cacheQueryPending;
      clear.dataset.cacheAction = 'clear';
      if (profile.cacheBusy || profile.cleanupStatus) setAttr(clear, 'title', msg('ui.game_cache_profile_busy'));
      clear.addEventListener('click', () => confirmClearGameCache(profile)); actions.append(clear);
    }
    info.append(title, detail); row.append(info, size, actions); list.append(row);
  }
}
async function refreshGameCache() {
  if (cacheQueryPending) return;
  cacheQueryPending = true; cacheQueryError = ''; if (latest) renderGameCache(latest);
  const result = await command({ type: 'cache-query' });
  if (result === false) cacheQueryError = msg('ui.game_cache_operation_failed');
  cacheQueryPending = false; if (latest) renderGameCache(latest);
}
function openCachePanel() {
  if (cachePanelOpen) return;
  cachePanelOpen = true; cacheQueryError = '';
  $('game-cache-panel').hidden = false; $('game-cache').setAttribute('aria-expanded', 'true');
  document.documentElement.classList.add('cache-open'); if (latest) renderGameCache(latest);
  $('game-cache-close').focus(); void refreshGameCache();
}
function closeCachePanel() {
  if (!cachePanelOpen) return;
  cachePanelOpen = false; $('game-cache-panel').hidden = true; $('game-cache').setAttribute('aria-expanded', 'false');
  document.documentElement.classList.remove('cache-open'); $('game-cache').focus();
}
async function confirmClearGameCache(profile: AppState['profiles'][number]) {
  await openDialog({
    title: msg('ui.clear_game_cache'), label: '', hideInput: true, dangerSubmit: true,
    submit: msg('ui.clear_game_cache'),
    description: msg('ui.confirm_clear_game_cache', { p0: `${REGIONS[profile.region].label} · ${profile.name}` }),
    action: () => command({ type: 'cache-clear', id: profile.id }),
  });
}
async function openDialog(options: { title: string; label: string; value?: string; password?: string; hideInput?: boolean; serverNote?: string; serverNoteLabel?: string; submit?: string; description?: string; dangerSubmit?: boolean; siteOptions?: CredentialSiteOption[]; siteId?: string; action: DialogAction }) {
  const sequence = ++dialogSequence;
  lastFocus = document.activeElement as HTMLElement;
  await api.command({ type: 'overlay', shown: true });
  if (sequence !== dialogSequence) return;
  setText($('dialog-title'), options.title); setText($('name-label'), options.label);
  $('name-label').hidden = !!options.hideInput;
  setText($('dialog-description'), options.description ?? ''); $('dialog-description').hidden = !options.description;
  const siteSelect = $('credential-site') as HTMLSelectElement;
  const siteOptions = options.siteOptions ?? [];
  $('credential-site-label').hidden = !siteOptions.length; siteSelect.hidden = !siteOptions.length; siteSelect.replaceChildren();
  for (const site of siteOptions) { const option = document.createElement('option'); option.value = site.id; setText(option, site.label); siteSelect.append(option); }
  if (siteOptions.length) siteSelect.value = options.siteId ?? siteOptions[0].id;
  const input = $('edit-name') as HTMLInputElement; input.value = options.value ?? ''; input.hidden = !!options.hideInput; input.maxLength = options.password !== undefined ? 320 : 40;
  const secret = $('edit-password') as HTMLInputElement; secret.value = options.password ?? ''; secret.hidden = options.password === undefined;
  const serverNote = $('edit-server-note') as HTMLInputElement; serverNote.value = options.serverNote ?? ''; serverNote.hidden = options.serverNote === undefined; serverNote.maxLength = 40;
  setText($('server-note-label'), options.serverNoteLabel ?? msg('ui.usual_server_note')); $('server-note-label').hidden = serverNote.hidden;
  $('password-label').hidden = secret.hidden; $('dialog-save').hidden = false; setText($('dialog-cancel'), msg('common.cancel')); setText($('dialog-save'), options.submit ?? msg('common.save')); $('dialog-save').classList.toggle('danger', !!options.dangerSubmit); setText($('dialog-error'), '');
  $('dialog-backdrop').hidden = false; dialogAction = options.action;
  for (const id of ['edit-name', 'edit-password', 'edit-server-note', 'credential-site', 'dialog-save']) ($(id) as HTMLInputElement | HTMLSelectElement | HTMLButtonElement).disabled = false;
  if (input.hidden) $('dialog-cancel').focus(); else { input.focus(); input.select(); }
}
async function closeDialog() {
  const sequence = ++dialogSequence;
  const restoreFocus = lastFocus;
  lastFocus = null;
  $('dialog-backdrop').hidden = true; ($('edit-name') as HTMLInputElement).value = ''; ($('edit-password') as HTMLInputElement).value = ''; ($('edit-server-note') as HTMLInputElement).value = ''; ($('credential-site') as HTMLSelectElement).replaceChildren(); $('credential-site-label').hidden = true; $('credential-site').hidden = true; setText($('dialog-description'), ''); $('dialog-description').hidden = true; $('name-label').hidden = false; $('dialog-save').hidden = false; setText($('dialog-cancel'), msg('common.cancel')); $('dialog-save').classList.remove('danger'); dialogAction = null;
  for (const id of ['edit-name', 'edit-password', 'edit-server-note', 'credential-site', 'dialog-save']) ($(id) as HTMLInputElement | HTMLSelectElement | HTMLButtonElement).disabled = false;
  await command({ type: 'overlay', shown: false });
  if (sequence === dialogSequence) {
    if (restoreFocus?.isConnected && !restoreFocus.closest('[hidden]')) restoreFocus.focus();
    else if (cachePanelOpen && restoreFocus?.closest?.('.cache-row')) {
      const profileId = (restoreFocus.closest('.cache-row') as HTMLElement).dataset.profileId;
      const action = (restoreFocus as HTMLElement).dataset.cacheAction;
      const row = Array.from($('game-cache-list').querySelectorAll<HTMLElement>('.cache-row')).find(item => item.dataset.profileId === profileId);
      const target = row?.querySelector<HTMLElement>(`[data-cache-action="${action}"]:not(:disabled)`) ?? row?.querySelector<HTMLElement>('[data-cache-action]:not(:disabled)');
      (target ?? $('game-cache-close')).focus();
    }
  }
}
async function rename(id: string, name: string) { await openDialog({ title: msg('ui.tab_note_75'), label: msg('ui.note_leave_blank_for_default'), value: name, action: value => api.command({ type: 'rename', id, name: value }) }); }
$('edit-form').addEventListener('submit', event => {
  event.preventDefault(); if (!dialogAction) return;
  const sequence = dialogSequence;
  const action = dialogAction;
  for (const id of ['edit-name', 'edit-password', 'edit-server-note', 'credential-site', 'dialog-save']) ($(id) as HTMLInputElement | HTMLSelectElement | HTMLButtonElement).disabled = true;
  void action(($('edit-name') as HTMLInputElement).value, ($('edit-password') as HTMLInputElement).value, ($('edit-server-note') as HTMLInputElement).value)
    .then(close => { if (sequence === dialogSequence && close !== false) return closeDialog(); })
    .catch(error => { if (sequence === dialogSequence) setText($('dialog-error'), error.message); })
    .finally(() => { if (sequence === dialogSequence) for (const id of ['edit-name', 'edit-password', 'edit-server-note', 'credential-site', 'dialog-save']) ($(id) as HTMLInputElement | HTMLSelectElement | HTMLButtonElement).disabled = false; });
});
document.addEventListener('keydown', event => {
  if (!$('dialog-backdrop').hidden) {
    if (event.key === 'Escape') { event.preventDefault(); void closeDialog(); }
    if (event.key === 'Tab') {
      const focusable = Array.from($('edit-form').querySelectorAll<HTMLElement>('button:not(:disabled):not([hidden]),input:not([hidden]),select:not([hidden])'));
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  } else if (cachePanelOpen && event.key === 'Escape') { event.preventDefault(); closeCachePanel(); }
  else if (cachePanelOpen && event.key === 'Tab') {
    const focusable = Array.from($('game-cache-panel').querySelectorAll<HTMLElement>('button:not(:disabled):not([hidden])'));
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  } else if (!profiles.handlePickerKeydown(event) && event.key === 'Escape' && latest?.settingsOpen) void command({ type: 'settings' });
});
const bind = (id: string, type: Command['type']) => $(id).addEventListener('click', () => void command({ type } as Command));
bind('new-tab', 'new'); bind('home', 'home'); bind('refresh', 'refresh'); bind('placeholder-recover', 'refresh'); bind('mute', 'mute'); bind('settings-mute', 'mute');
profiles.bind();
bind('settings', 'settings'); bind('close-settings', 'settings'); bind('save-password', 'save-password'); bind('dismiss-password', 'dismiss-prompt');
$('game-cache').addEventListener('click', () => cachePanelOpen ? closeCachePanel() : openCachePanel());
$('game-cache-close').addEventListener('click', closeCachePanel);
$('game-cache-refresh').addEventListener('click', () => void refreshGameCache());
$('dialog-cancel').addEventListener('click', () => void closeDialog());
credentials.bind();
$('complete-recovery').addEventListener('click', () => { if (latest?.recovery) void command({ type: 'complete-recovery', id: latest.recovery.candidateId }); });
$('cancel-recovery').addEventListener('click', () => { if (latest?.recovery) void command({ type: 'cancel-recovery', id: latest.recovery.candidateId }); });
$('flash-select').addEventListener('change', event => void command({ type: 'flash', version: (event.target as HTMLSelectElement).value as '34' | '31' }));
api.onState(render); void api.state().then(render).catch(error => toast(error.message));

$('settings-localization').addEventListener('click', () => {
  if (latest) void command({ type: 'localization', value: !latest.preferences.localization });
});
$('settings-assists').addEventListener('click', () => {
  if (latest) void command({ type: 'assists', value: !latest.preferences.assistsEnabled });
});
$('settings-game-speed').addEventListener('click', () => {
  if (latest) void command({ type: 'game-speed', value: !latest.preferences.gameSpeed });
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-settings-page]')) {
  button.addEventListener('click', () => selectSettingsPage(button.dataset.settingsPage));
}
const aboutVersion = $('about-version');
if (aboutVersion) setText(aboutVersion, msg('ui.version_mit_license', { p0: __APP_VERSION__ }));
$('about-github').addEventListener('click', () => {
  void command({ type: 'open-github' }).catch(() => { window.open('https://github.com/qiuyuehu/NarutoOS', '_blank'); });
});
$('about-check-update').addEventListener('click', () => { void command({ type: 'check-update' }).catch(() => {}); });
selectSettingsPage(activeSettingsPage);

$('quality-select').addEventListener('change', event => void command({ type: 'quality', value: (event.target as HTMLSelectElement).value as 'low' | 'medium' | 'high' }));
$('cn-entry-select').addEventListener('change', event => void command({ type: 'cn-entry', value: (event.target as HTMLSelectElement).value as CnEntry }));

$('language-select').addEventListener('change', async event => {
  const select = event.target as HTMLSelectElement;
  select.disabled = true;
  try { await command({ type: 'language', value: select.value as Preferences['language'] }); }
  finally { select.value = latest.preferences.language || 'zh-CN'; select.disabled = false; fitSettingSelect(select); }
});
