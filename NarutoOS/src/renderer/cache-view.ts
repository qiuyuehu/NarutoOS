import { msg } from '../shared/i18n';
import { setText, setAttr } from './i18n-dom';
import { REGIONS, type AppState, type ShellAPI } from '../shared/model';

const $ = (id: string) => document.getElementById(id)!;
function cacheSize(bytes: number | undefined) {
  if (typeof bytes !== 'number' || bytes <= 0) return '—';
  const rounded = (bytes / 1048576).toFixed(1);
  return rounded === '0.0' ? '< 0.1 MiB' : rounded + ' MiB';
}

export function createCacheView(
  api: Pick<ShellAPI, 'command'>,
  command: ShellAPI['command'],
  current: () => AppState | undefined,
  confirmClearGameCache: (profile: AppState['profiles'][number]) => Promise<void>,
) {
  function renderCurrent() {
    const state = current();
    if (state) renderGameCache(state);
  }
  let confirming: string | undefined;
  async function clearFromDialog(id: string, clearLoginSession: boolean) {
    confirming = id;
    // A refusal belongs to the open dialog. Accepted jobs report later via the row.
    try {
      if (await api.command({ type: 'cache-clear', id, clearLoginSession }) === false) throw new Error(msg('ui.game_cache_operation_failed'));
    }
    finally { confirming = undefined; renderCurrent(); }
  }
  let cacheQueryPending = false;
  let cacheQueryError = '';
  let cacheRenderSignature = '';
  const tabs = document.querySelectorAll<HTMLButtonElement>('[data-cache-region]');
  for (const tab of tabs) tab.onclick = () => {
    const value = tab.dataset.cacheRegion === 'cn' ? 'cn' : 'br';
    if (value !== current()?.preferences.region) void command({ type: 'region', value });
    $('game-cache-list').scrollTop = 0;
  };
  function renderGameCache(state: AppState) {
    const regionFilter = state.preferences.region;
    const signature = JSON.stringify([regionFilter, state.preferences.language, state.profiles, state.gameCache, confirming, cacheQueryPending, cacheQueryError]);
    if (signature === cacheRenderSignature) return;
    cacheRenderSignature = signature;
    const list = $('game-cache-list');
    ($('game-cache-refresh') as HTMLButtonElement).disabled = cacheQueryPending;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.cacheRegion === regionFilter));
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
    const empty = !profiles.some(p => p.region === regionFilter);
    setText(status, cacheQueryError || (!empty ? '' : cacheQueryPending
      ? msg('ui.game_cache_loading') : msg('ui.no_login_profiles_yet')));
    if (empty) return;
    for (const profile of profiles) {
      const item = byId.get(profile.id);
      const row = document.createElement('div'); row.className = 'cache-row'; row.dataset.profileId = profile.id;
      row.hidden = profile.region !== regionFilter;
      const avatar = document.createElement('span'); avatar.className = 'profile-avatar';
      avatar.setAttribute('aria-hidden', 'true'); setText(avatar, Array.from(profile.name.trim())[0] || '·');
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
        setText(detail, unavailable || (cacheQueryError ? '' : msg('ui.game_cache_loading'))); setText(size, '—');
      } else if (item.status === 'error') {
        detail.classList.add('error'); setText(detail, item.error || msg('ui.game_cache_read_failed')); setText(size, cacheSize(item.bytes));
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'quiet small'; setText(retry, msg('ui.retry'));
        retry.dataset.cacheAction = 'retry';
        const retryClear = item.errorAction === 'clear';
        retry.disabled = cacheQueryPending || (retryClear && (!!profile.cacheBusy || !!profile.cleanupStatus));
        if (retryClear) retry.addEventListener('click', () => { retry.focus(); void confirmClearGameCache(profile); });
        else retry.addEventListener('click', () => void refreshGameCache());
        actions.append(retry);
      } else {
        if (item.status === 'clearing') {
          if (confirming !== profile.id) {
            detail.setAttribute('role', 'status');
            setText(detail, msg('ui.clearing_game_cache'));
          }
          setText(size, cacheSize(item.bytes));
        } else {
          setText(detail, profile.cleanupStatus ? msg('ui.cleanup_is_not_finished') : profile.cacheBusy ? msg('ui.this_profile_has_game_login_or_queued') : item.loginSessionCleared ? msg('cache.sessionDone') : '');
          setText(size, item.bytes === 0 ? msg('ui.game_cache_empty') : cacheSize(item.bytes));
        }
        const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'quiet small';
        setText(clear, msg('ui.clear_game_cache'));
        clear.disabled = item.status === 'clearing' || !!profile.cacheBusy || !!profile.cleanupStatus || typeof item.bytes !== 'number' || cacheQueryPending;
        clear.dataset.cacheAction = 'clear';
        if (item.status !== 'clearing' && (profile.cacheBusy || profile.cleanupStatus)) {
          setAttr(clear, 'title', profile.cleanupStatus ? msg('ui.cleanup_is_not_finished') : msg('ui.game_cache_profile_busy'));
        }
        clear.addEventListener('click', () => { clear.focus(); void confirmClearGameCache(profile); }); actions.append(clear);
      }
      info.append(title, detail); row.append(avatar, info, size, actions); list.append(row);
    }
  }
  async function refreshGameCache() {
    if (cacheQueryPending) return;
    cacheQueryPending = true; cacheQueryError = ''; renderCurrent();
    try {
      if (await api.command({ type: 'cache-query' }) === false) cacheQueryError = msg('ui.game_cache_operation_failed');
    } catch (error) {
      cacheQueryError = error instanceof Error && error.message ? error.message : msg('ui.game_cache_operation_failed');
    } finally {
      cacheQueryPending = false; renderCurrent();
    }
  }
  return {renderGameCache, refreshGameCache, clearFromDialog};
}
