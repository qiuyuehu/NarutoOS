import { renderFeedback } from './feedback';
import { bindChoices, renderChoices } from './choices';
import { createCacheView } from './cache-view';
import { setText, setAttr, applyLanguage } from './i18n-dom';
import { msg, setLanguage } from '../shared/i18n';
import { svg } from './icons';
import { installFocusModality } from './focus';
import { createDialog } from './dialog';
import { createCredentialsView } from './credentials-view';
import { createAppearanceView } from './appearance-view';
import { createProfilesView } from './profiles-view';
import { bindBook } from './book';
import { LobbyView } from './lobby';
import { AppState, Command, Preferences, REGIONS, CHROME_HEIGHT, SAVE_PROMPT_HEIGHT, CnEntry } from '../shared/model';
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
$('new-tab').innerHTML = svg('plus'); $('refresh').innerHTML = svg('refresh');
let latest: AppState;
type SettingsPage = 'game' | 'appearance' | 'accounts' | 'about' | 'cache';
let activeSettingsPage: SettingsPage = 'game';
let displayedTabs = '';
let settingsWasOpen = false;
let previousPage: SettingsPage = 'game';
const cachePanelOpen = () => !!latest?.settingsOpen && activeSettingsPage === 'cache';

let savedToast = false;
let toastTimer: ReturnType<typeof setTimeout>;
function toast(message: string) {
  savedToast = message === msg('cover.saved');
  $('toast').classList.toggle('profile-saved', savedToast);
  setText($('status-text'), message); $('status-text').parentElement!.hidden = false;
  setText($('toast'), message); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; if (latest) render(latest); }, savedToast ? 1900 : 5000);
}
async function command(input: Command): Promise<void | boolean> { try { return await api.command(input); } catch (error) { if (latest) render(latest); toast((error as Error).message); return false; } }
const { renderGameCache, refreshGameCache, clearFromDialog } = createCacheView(api, command, () => latest, confirmClearGameCache);
const lobby = new LobbyView(command);
const appearance = createAppearanceView(command, fitSettingSelect);
const { openDialog, closeDialog, handleKey, replaceDialogAction } = createDialog(
  async shown => {
    if (shown) {
      credentials.conceal();
      $('toast').hidden = true;
      await api.command({ type: 'overlay', shown: true });
    } else await command({ type: 'overlay', shown: false });
  },
  restoreDialogFocus,
);
const credentials = createCredentialsView({
  api,
  isSettingsOpen: () => !!latest?.settingsOpen && activeSettingsPage === 'accounts',
  openDialog,
  replaceDialogAction,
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
  $('settings-game-speed').setAttribute('aria-checked', String(state.preferences.gameSpeed));
  $('settings').setAttribute('aria-expanded', String(state.settingsOpen));
  $('game-cache').setAttribute('aria-expanded', String(cachePanelOpen()));
  $('game-cache-panel').hidden = !cachePanelOpen();
  renderGameCache(state);
  const showSavePrompt = !!state.prompt && !state.settingsOpen;
  $('save-prompt').hidden = !showSavePrompt;
  if (state.prompt) { setText($('save-text'), msg(state.prompt.update ? 'password.updateKeychainPrompt' : 'password.saveKeychainPrompt', { username: state.prompt.username })); setText($('save-password'), state.prompt.update ? msg('ui.update') : msg('common.save')); }
  const showRecoveryPrompt = !!state.recovery && !state.settingsOpen;
  $('recovery-prompt').hidden = !showRecoveryPrompt;
  $('recovery-prompt').style.top = `${CHROME_HEIGHT + (showSavePrompt ? SAVE_PROMPT_HEIGHT : 0)}px`;
  // Keep the cover beneath the sliding settings sheet without exposing its controls.
  $('lobby').hidden = !!active;
  $('lobby').inert = state.settingsOpen;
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
  renderFeedback(state);
  lobby.render(state);
  ($('quality-select') as HTMLSelectElement).value = state.preferences.quality;
  ($('cn-entry-select') as HTMLSelectElement).value = state.preferences.cnEntry ?? 'qq';
  ($('flash-select') as HTMLSelectElement).value = state.preferences.flash;
  if (state.settingsOpen && !settingsWasOpen) { if (activeSettingsPage === 'accounts') void credentials.load();
    if (cachePanelOpen()) void refreshGameCache();
    document.querySelector<HTMLButtonElement>('[data-settings-page][aria-current]')?.focus({preventScroll:true}); }
  if (!state.settingsOpen && settingsWasOpen) {
    if (savedToast) $('toast').hidden = true;
    $('settings').focus();
    credentials.close();
    if (!$('dialog-backdrop').hidden) void closeDialog();
  }
  settingsWasOpen = state.settingsOpen;
  renderChoices();
  document.documentElement.classList.remove('interface-pending');
}
function selectSettingsPage(page: string | undefined) {
  if (page !== 'game' && page !== 'appearance' && page !== 'accounts' && page !== 'about' && page !== 'cache') return;
  if (!$('dialog-backdrop').hidden) return;
  const changed = activeSettingsPage !== page;
  if (changed && activeSettingsPage === 'accounts') {
    credentials.close();
    if (savedToast) $('toast').hidden = true;
  }
  if (changed && page === 'cache') previousPage = activeSettingsPage;
  activeSettingsPage = page;
  const heading = document.querySelector<HTMLElement>('.book-heading')!;
  const label = document.querySelector<HTMLElement>('[data-settings-page="' + page + '"] [data-i18n]')!;
  heading.dataset.i18n = label.dataset.i18n;
  heading.textContent = label.textContent;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-settings-page]')) {
    if (button.dataset.settingsPage === activeSettingsPage) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-content]')) {
    panel.hidden = panel.dataset.settingsContent !== activeSettingsPage;
  }
  $('settings-main').scrollTop = 0;
  $('game-cache').setAttribute('aria-expanded',String(cachePanelOpen()));
  if (changed && page === 'accounts') void credentials.load();
  if (cachePanelOpen()) {
    $('game-cache-panel').focus();
    void refreshGameCache();
  }
}
function closeCachePanel() {
  selectSettingsPage(previousPage);
  $('game-cache').focus();
}
async function confirmClearGameCache(profile: AppState['profiles'][number]) {
  await openDialog({
    title: msg('ui.clear_game_cache'), label: '', hideInput: true, dangerSubmit: true,
    submit: msg('ui.clear_game_cache'), dialogKind: 'danger', regionLabel: REGIONS[profile.region].label,
    description: msg('ui.confirm_clear_game_cache', { p0: `${REGIONS[profile.region].label} · ${profile.name}` }),
    action: async () => {
      setText($('dialog-error'), '');
      $('dialog-save').setAttribute('aria-live', 'polite');
      setText($('dialog-save'), msg('ui.clearing_game_cache'));
      try { return await clearFromDialog(profile.id); }
      finally { $('dialog-save').removeAttribute('aria-live'); setText($('dialog-save'), msg('ui.clear_game_cache')); }
    },
  });
}
function restoreDialogFocus(restoreFocus: HTMLElement | null) {
  if (restoreFocus?.isConnected && !restoreFocus.closest('[hidden]')) restoreFocus.focus();
  else if (cachePanelOpen() && restoreFocus?.closest?.('.cache-row')) {
    const profileId = (restoreFocus.closest('.cache-row') as HTMLElement).dataset.profileId;
    const action = (restoreFocus as HTMLElement).dataset.cacheAction;
    const row = Array.from($('game-cache-list').querySelectorAll<HTMLElement>('.cache-row')).find(item => item.dataset.profileId === profileId);
    const target = row?.querySelector<HTMLElement>(`[data-cache-action="${action}"]:not(:disabled)`) ?? row?.querySelector<HTMLElement>('[data-cache-action]:not(:disabled)');
    (target ?? $('game-cache-refresh')).focus();
  }
}
async function rename(id: string, name: string) { await openDialog({ title: msg('ui.tab_note_75'), label: msg('ui.note_leave_blank_for_default'), value: name, action: value => api.command({ type: 'rename', id, name: value }) }); }
document.addEventListener('profile-saved', () => toast(msg('cover.saved')));
document.addEventListener('keydown', event => {
  if (event.isComposing || (event.repeat && event.key === 'Escape')) return;
  if (event.repeat && event.key === 'Enter' && (latest?.settingsOpen || !$('dialog-backdrop').hidden)) {
    event.preventDefault();
    return;
  }
  if (!$('dialog-backdrop').hidden) {
    handleKey(event);
  } else if (cachePanelOpen() && event.key === 'Escape') { event.preventDefault(); closeCachePanel(); }
  else if (cachePanelOpen() && event.key === 'Tab') {
    const focusable = Array.from($('game-cache-panel').querySelectorAll<HTMLElement>('button:enabled')).filter(node => node.getClientRects().length);
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (document.activeElement === $('game-cache-panel')) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  } else if (!profiles.handlePickerKeydown(event) && latest?.settingsOpen) {
    if (event.key === 'Escape') void command({ type: 'settings' });
    if (event.key !== 'Tab') return;
    const controls = Array.from($('settings-panel').querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, a[href]'))
      .filter(node => node.tabIndex >= 0 && node.getClientRects().length);
    const first = controls[0], last = controls[controls.length - 1];
    if (document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
});
const bind = (id: string, type: Command['type']) => $(id).addEventListener('click', () => void command({ type } as Command));
bind('new-tab', 'new'); bind('home', 'home'); bind('refresh', 'refresh'); bind('placeholder-recover', 'refresh'); bind('mute', 'mute'); bind('settings-mute', 'mute');
profiles.bind();
bindBook();
bindChoices();
bind('settings-refresh','profiles-retry');
bind('settings', 'settings'); bind('close-settings', 'settings'); bind('save-password', 'save-password'); bind('dismiss-password', 'dismiss-prompt');
$('game-cache-refresh').addEventListener('click', () => void refreshGameCache());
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
if (aboutVersion) setText(aboutVersion, __APP_VERSION__);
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
  finally { select.value = latest.preferences.language || 'zh-CN'; select.disabled = false; fitSettingSelect(select); renderChoices(); }
});
