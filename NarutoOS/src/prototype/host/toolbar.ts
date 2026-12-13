import { setText, setAttr, applyLanguage } from '../../renderer/i18n-dom';
import { msg, setLanguage } from '../../shared/i18n';
import { installFocusModality } from '../../renderer/focus';
import { isDarkTheme } from '../../shared/appearance';
import type { ToolbarAPI, ToolbarState } from './host-toolbar';
declare global { interface Window { prototypeHost: ToolbarAPI } }
// Filled contours are specific to the game window. Only static paths enter the SVG markup.
const ink = {
  home:'M.6 10.8 4 9.7 12.7 1.4 20 9.2 23.7 10.3 20.6 12.7 18 11 12.5 5.8 5.8 11.7 3 13Z M4 13.2 7 11.4 6.7 19 9.5 18.9 9.7 13.7 14.8 13.3 14.6 18.9 17.1 18.7 17.4 11.5 20.1 13.4 19.9 21.3 3.6 21.7Z',
  refresh:'M22.8 1.7 21.4 11.6 11.1 10.5 16 7.6A6.5 6.5 0 1 0 18.3 15L22 13.2A10 10 0 1 1 18.7 5.5Z',
  book:'M1 4 6.3 3.5 12.3 5.5 18.7 3 23 3.3 22.1 19.6 17 19.5 11.4 22 6 20.2 1.4 20.5Z M3.6 6.4 4 17.4 7 17.4 10.3 18.6 10.8 8 6 6.3Z M13.5 8 13 18.3 16.8 16.9 19.8 17 20.5 5.7 18.4 5.8Z M14.8 8.8 19.2 7 18.7 9.5 14.7 10.7Z',
  volume:'M1 8.3 6.1 7.6 13.7 2 12.6 22 5.7 16.5 1.4 16.5Z M6.2 10.1 6 14 10.1 17 10.6 6.9Z M15.3 9.1 20.1 3.5 21.5 6.8Z M15.8 12.2 23.3 10.1 22.3 13.8Z M15 15 21.6 17.2 19.5 20.5Z',
  muted:'M1 8.3 6.1 7.6 13.7 2 12.6 22 5.7 16.5 1.4 16.5Z M6.2 10.1 6 14 10.1 17 10.6 6.9Z M14.7 8.7 17.3 7.3 19.1 10.2 22.2 6.6 23.8 9 20.7 12.2 23 15.7 20.4 17.2 18.7 14.2 15.5 17.6 14 15.2 17.3 12Z',
  settings:'M9.8 1 15 1 15.6 4.1 18 5.5 21 4.6 23.3 9.1 20.7 11 20.5 13.7 22.6 15.9 19.8 20.2 17 19 14.5 20.2 13.6 23 8.6 23 8.1 20 5.8 18.6 2.7 19.4.6 14.8 3.2 13 3.5 10.3 1.4 8.1 4.1 3.8 7 5 9.1 3.9Z M12.4 6.6 16.9 9.5 16.3 15 11.6 17.5 7.1 14.5 7.7 9Z'
};
function glyph(name: keyof typeof ink) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="${ink[name]}"/></svg>`;
}
function mark(path: string) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
}

installFocusModality();
const api = window.prototypeHost;
const $ = (id: string) => document.getElementById(id)!;
const bar = document.querySelector<HTMLElement>('.chrome')!;
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let latest: ToolbarState | undefined;
function appearance() {
  document.documentElement.dataset.dark = String(isDarkTheme(latest?.preferences.theme ?? 'system', systemTheme.matches));
}
systemTheme.addEventListener('change', appearance);
$('center').innerHTML = glyph('home');
$('refresh').innerHTML = glyph('refresh');
$('open-udon-wiki').innerHTML = glyph('book');
$('settings').innerHTML = glyph('settings');
$('new-tab').innerHTML = mark('M12 5v14M5 12h14');
$('new-tab').onclick = () => api.command('center');
$('notice').onclick=()=>api.command('notice-details');
$('speed').onclick = () => api.command('speed');
$('placeholder-recover').onclick=()=>api.command('refresh');
api.onFullscreen?.((value: boolean) => {document.documentElement.classList.toggle('fullscreen', value);const exit=document.getElementById('exit-fullscreen') as HTMLButtonElement|null;if(exit)exit.hidden=!value;});
(document.getElementById('exit-fullscreen') as HTMLButtonElement).onclick=()=>api.command('fullscreen-exit');
for (const type of ['center','settings','refresh','open-udon-wiki','mute','save','dismiss','retry-exit'] as const) $(type).onclick = () => api.command(type);
for(const type of ['complete','cancel-recovery'] as const) $(type).onclick=()=>{if(latest?.recovery)void api.command(type,latest.recovery.candidateId);};
const tabs = $('tabs');
function revealSelection() {
  const row = tabs.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!row) return;
  const offset = row.getBoundingClientRect().left - tabs.getBoundingClientRect().left;
  if (offset < 0) tabs.scrollLeft += offset;
  else if (offset + row.offsetWidth > tabs.clientWidth) tabs.scrollLeft += offset + row.offsetWidth - tabs.clientWidth;
}
new ResizeObserver(revealSelection).observe(tabs);
tabs.addEventListener('wheel', event => {
  if (!event.deltaY || event.deltaX || tabs.scrollWidth <= tabs.clientWidth) return;
  tabs.scrollLeft += event.deltaY;
  event.preventDefault();
}, { passive: false });

api.onState(state => {
  latest = state; setLanguage(state.preferences?.language); applyLanguage(); appearance();
  const noticeText = state.recovery ? msg('ui.once_the_new_game_works_correctly_complete') : state.notice || '';
  setText($('notice'), noticeText);
  setAttr($('notice'), 'title', noticeText);
  setAttr($('notice'), 'aria-label', noticeText || msg('ui.view_notice_details'));
  $('notice').classList.toggle('is-error',state.noticeKind==='error');
  ($('notice') as HTMLButtonElement).disabled=!state.notice||!!state.recovery;
  const failed=state.failedPage;
  $('placeholder').hidden=!failed;
  setText($('placeholder-title'), failed?.state==='crashed'?msg('ui.game_display_stopped'):msg('ui.game_page_failed_to_load'));
  setText($('placeholder-detail'), failed?.region==='br'?msg('ui.re_enter_the_game_to_get_a'):msg('ui.refresh_the_page_and_try_again'));
  ($('placeholder-recover') as HTMLButtonElement).disabled=!state.refresh.enabled;
  setText($('placeholder-recover'), state.refresh.label);
  $('cancel-recovery').hidden = !state.recovery;
  setText($('cancel-recovery'), msg('ui.cancel_recovery'));
  $('complete').hidden = !state.recovery;
  $('retry-exit').hidden = state.exitState!=='save-failed';
  setText($('save'), state.savePrompt?.failed?msg('ui.retry_save'):msg('common.save'));
  $('save-prompt').hidden = !state.savePrompt;
  bar.classList.toggle('has-save', !!state.savePrompt);
  setAttr($('save-text'), 'title', state.savePrompt ? msg(state.savePrompt.update ? 'password.updatePrompt' : 'password.savePrompt', { username: state.savePrompt.username }) : '');
  setText($('save-text'), state.savePrompt ? msg(state.savePrompt.update ? 'password.updatePrompt' : 'password.savePrompt', { username: state.savePrompt.username }) : '');
  $('mute').innerHTML = glyph(state.muted ? 'muted' : 'volume');
  $('mute').setAttribute('aria-pressed', String(!!state.muted));
  const speed = $('speed') as HTMLButtonElement;
  speed.hidden = !state.speed?.available;
  if (state.speed?.available) {
    speed.classList.toggle('accelerated', state.speed.rate !== 1);
    setText(speed.firstElementChild!, `${state.speed.rate}×`);
    setAttr(speed, 'aria-label', msg('ui.speed_rate_toggle', { p0: String(state.speed.rate) }));
  }
  ($('refresh') as HTMLButtonElement).disabled = !state.refresh.enabled;
  setAttr($('refresh'), 'aria-label', state.refresh.label);
  const previousCount = tabs.childElementCount;
  const previous = tabs.querySelector('[aria-selected="true"]');
  // Keep nodes stable during the host's periodic state updates so keyboard focus survives.
  const visibleTasks = state.tabs;
  const ids = new Set(visibleTasks.map(task => task.id));
  for (const row of Array.from(tabs.children)) if (!ids.has((row as HTMLElement).dataset.tabId ?? '')) row.remove();
  const labels: Record<string,string> = {queued:msg('ui.queued'),'login-required':msg('ui.waiting_for_login_server_selection'),loading:msg('ui.loading_131'),ready:msg('ui.in_game'),failed:msg('ui.incomplete')};
  for (const task of visibleTasks) {
    let row = Array.from(tabs.children).find(el => (el as HTMLElement).dataset.tabId === task.id) as HTMLElement | undefined;
    if (!row) {
      row = document.createElement('div'); row.className = 'tab'; row.dataset.profileId = task.profileId; row.dataset.tabId=task.id;
      const select = document.createElement('button'); select.className = 'tab-select';
      const spinner = document.createElement('span'); spinner.className = 'tab-icon'; spinner.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span'); name.className = 'tab-name'; select.append(spinner, name);

      const retry = document.createElement('button'); retry.className = 'icon-button tab-retry'; setText(retry, '↻');
      const close = document.createElement('button'); close.className = 'tab-close'; close.innerHTML = mark('m6 6 12 12M6 18 18 6');
      row.append(select, retry, close); tabs.append(row);
    }
    row.querySelector<HTMLButtonElement>('.tab-select')!.onclick = () => api.command('focus', task.id);
    row.querySelector<HTMLButtonElement>('.tab-retry')!.onclick = () => api.command('retry', task.id);
    row.querySelector<HTMLButtonElement>('.tab-close')!.onclick = () => api.command('cancel', task.id);
    const label = `${task.profile.name} · ${labels[task.status] || task.status}`;
    setAttr(row, 'title', label);
    row.setAttribute('aria-selected', String(!!task.active));
    setText(row.querySelector('.tab-name')!, `${task.profile.region === 'cn' ? msg('region.cn') : msg('region.br')} · ${task.profile.name}${task.suffix?' · '+task.suffix:''}`);
    setAttr(row.querySelector('.tab-select')!, 'aria-label', label);
    row.querySelector('.tab-select')!.setAttribute('aria-current', task.active ? 'page' : 'false');
    (row.querySelector('.tab-icon') as HTMLElement).hidden = !['queued','login-required','loading'].includes(task.status);
    row.classList.toggle('failed', task.status === 'failed');
    const retry = row.querySelector<HTMLButtonElement>('.tab-retry')!;
    retry.hidden = task.status !== 'failed';
    setAttr(retry, 'aria-label', msg('ui.retry'));
    setAttr(row.querySelector('.tab-close')!, 'aria-label', msg('ui.close_cancel', { p0: task.profile.name }));
  }
  if (previous !== tabs.querySelector('[aria-selected="true"]') || previousCount !== tabs.childElementCount) revealSelection();
  for(const button of document.querySelectorAll<HTMLButtonElement>('button'))if(state.stopping)button.disabled=button.id!=='retry-exit';else if(!['refresh','placeholder-recover','notice'].includes(button.id))button.disabled=false;
  document.documentElement.classList.remove('interface-pending');
});
