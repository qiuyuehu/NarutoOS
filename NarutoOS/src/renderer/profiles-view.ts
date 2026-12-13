import { msg } from '../shared/i18n';
import { REGIONS, type AppState, type ShellAPI } from '../shared/model';
import { setAttr, setText } from './i18n-dom';
import type { DialogOptions } from './dialog';

type Profile = AppState['profiles'][number];
type Dependencies = {
  api: Pick<ShellAPI, 'command'>;
  command: ShellAPI['command'];
  openDialog: (options: DialogOptions) => Promise<void>;
};

const $ = (id: string) => document.getElementById(id)!;

export function createProfilesView({ api, command, openDialog }: Dependencies) {
  let region: AppState['preferences']['region'];
  let profileListSignature = '';
  let profilePickerSignature = '';
  let profilePickerWasOpen = false;
  let latestProfileState: AppState | undefined;
  function focusSavedProfile(savedId?: string) {
    if (!savedId) return false;
    const row = $('profile-list').querySelector<HTMLElement>('[data-id="' + CSS.escape(savedId) + '"]');
    if (!row?.getClientRects().length) return false;
    row.querySelector<HTMLButtonElement>('.profile-body')?.focus();
    row.dataset.saved = 'true';
    setTimeout(() => delete row.dataset.saved, 850);
    document.dispatchEvent(new Event('profile-saved'));
    return true;
  }

  function editProfile(profile?: Profile) {
    const create = !profile;
    const target = region;
    let savedId: string | undefined;
    void openDialog({ afterSave: () => focusSavedProfile(savedId), title: create ? msg('ui.new_profile') : msg('cover.edit'), label: msg('ui.profile_name'), value: profile?.name ?? '',
      dialogKind: 'profile', regionLabel: REGIONS[target].label, focusInput: create ? 'name' : 'serverNote',
      serverNote: profile?.serverNote ?? '', serverNoteLabel: msg('ui.usual_server_note'), submit: create ? msg('ui.create') : msg('common.save'),
      action: async (name, _password, serverNote) => {
        if (create && target !== region) throw new Error(msg('ui.operation_incomplete'));
        const previousIds = new Set(latestProfileState?.profiles.map(item => item.id));
        if (create) await api.command({ type: 'profile-create', name, serverNote });
        else await api.command({ type: 'profile-update', id: profile!.id, name, serverNote });
        savedId = profile?.id ?? latestProfileState?.profiles.find(item =>
          item.region === target && !previousIds.has(item.id) && item.name === name.trim())?.id;
      } });
  }
  function confirmDeleteProfile(profile: Profile) {
    void openDialog({ title: msg('ui.delete_login_profile'), label: '', hideInput: true, dialogKind: 'danger', regionLabel: REGIONS[profile.region].label,
      description: msg('ui.delete_local_cookies_website_data_and_login', { p0: REGIONS[profile.region].label, p1: profile.name }),
      submit: msg('ui.delete_profile'), dangerSubmit: true,
      action: async () => api.command({ type: 'profile-delete', id: profile.id }) });
  }
  function profileNotes(profile: Profile) {
    const notes: string[] = [];
    if (profile.identityNeedsConfirmation) notes.push(msg('ui.login_identity_needs_confirmation'));
    if (profile.serverNote) notes.push(profile.serverNote);
    return notes;
  }
  function renderProfileList(state: AppState) {
    latestProfileState = state;
    region = state.preferences.region;
    const signature = JSON.stringify([state.preferences.language, state.profiles, state.preferences.region, state.profileDiscovery, state.profileError, state.canCreateProfile]);
    if (signature !== profileListSignature) {
      profileListSignature = signature;
      const list = $('profile-list'); list.replaceChildren();
      const regionProfiles = state.profiles.filter(profile => profile.region === state.preferences.region);
      for (const profile of regionProfiles) {
        const row = document.createElement('div'); row.className = 'profile-row'; row.dataset.id = profile.id;
        const body = document.createElement('button');
        body.className = 'profile-body'; body.type = 'button'; body.disabled = !!profile.cleanupStatus;
        setAttr(body, 'aria-label', msg('ui.edit_login_profile') + ' · ' + profile.name);
        body.onclick = () => { body.focus(); editProfile(profile); };
        const avatar = document.createElement('span'); avatar.className = 'profile-avatar'; avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = Array.from(profile.name.trim())[0] || '?';
        const info = document.createElement('div'); info.className = 'profile-info';
        const name = document.createElement('div'); name.className = 'profile-name'; setText(name, profile.name);
        const detail = document.createElement('div'); detail.className = 'profile-detail';
        if (profile.cleanupStatus === 'deleting') setText(detail, profile.cleanupStage || msg('ui.cleaning_up'));
        else if (profile.cleanupStatus === 'pending') setText(detail, msg('ui.cleanup_incomplete'));
        else setText(detail, profileNotes(profile).join(' · ') || msg('ui.no_server_note'));
        const flag = document.createElement('span');
        flag.className = 'profile-flag'; flag.hidden = true; setText(flag, msg('cover.picked'));
        info.append(name, flag, detail);
        const actions = document.createElement('div'); actions.className = 'profile-actions';
        if (profile.cleanupStatus) {
          row.dataset.cleanup = profile.cleanupStatus;
          const retry = document.createElement('button'); retry.className = 'quiet small'; retry.type = 'button'; setText(retry, profile.cleanupStatus === 'deleting' ? msg('ui.cleaning') : msg('ui.retry_cleanup'));
          retry.dataset.action = 'retry-delete';
          retry.disabled = profile.cleanupStatus === 'deleting' || !!profile.deleteBlockedReason;
          setAttr(retry, 'title', profile.deleteBlockedReason || '');
          if (profile.cleanupStatus === 'pending') retry.addEventListener('click', () => void command({ type: 'profile-delete', id: profile.id }));
          actions.append(retry);
        } else {
          const action = (id: string, label: string, path: string, click: () => void) => {
            const button = document.createElement('button');
            button.type = 'button'; button.className = 'quiet small'; button.dataset.action = id;
            const caption = document.createElement('span');
            setText(caption, label);
            button.append(caption);
            setAttr(button, 'aria-label', label + ' · ' + profile.name);
            button.insertAdjacentHTML('afterbegin', '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg>');
            button.onclick = click;
            return button;
          };
          const choose = action('select', msg('ui.select'), 'M4 4h12v3M20 11v9H4V4M8 11l4 4 9-10',
            () => void command({type:'profile-select',id:profile.id}));
          const open = action('open', msg('ui.open'), 'M6 4l14 8-14 8Z',
            () => void command({type:'profile-open',id:profile.id}));
          const edit = action('edit', msg('ui.edit'), 'M4 16 16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1ZM14 6l4 4',
            () => { edit.focus(); editProfile(profile); });
          const remove = action('delete', msg('ui.delete'), 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
            () => confirmDeleteProfile(profile));
          remove.classList.add('danger');
          remove.disabled = !!profile.deleteBlockedReason; setAttr(remove, 'title', profile.deleteBlockedReason || '');
          actions.append(choose, open, edit, remove);
        }
        body.append(avatar, info); row.append(body, actions); list.append(row);
      }
      if (!regionProfiles.length && state.profileDiscovery === 'ready') {
        const empty = document.createElement('div'); empty.className = 'profile-row'; setText(empty, msg('ui.no_login_profiles_yet')); list.append(empty);
      }
    }
    for (const row of $('profile-list').querySelectorAll<HTMLElement>('[data-id]')) {
      const id = row.dataset.id!;
      const clearing = state.gameCache?.some(item => item.profileId === id && item.status === 'clearing');
      const choose = row.querySelector<HTMLButtonElement>('[data-action=select]');
      const open = row.querySelector<HTMLButtonElement>('[data-action=open]');
      if (choose) {
        const picked = state.launch.selectedIds.includes(id);
        row.querySelector<HTMLElement>('.profile-flag')!.hidden = !picked;
        choose.disabled = !!clearing;
        choose.setAttribute('aria-pressed',String(picked));
      }
      if (open) open.disabled = !!clearing || state.launch.blocked || state.launch.pendingIds.includes(id);
    }

    setText($('profile-error'), state.profileError);
    $('profile-error').hidden = !state.profileError;
    $('profile-retry').hidden = !state.profileError || state.profileDiscovery !== 'failed';
    ($('profile-create') as HTMLButtonElement).disabled = !state.canCreateProfile;
  }

  function renderProfilePicker(state: AppState) {
    const picker = $('profile-picker-backdrop'); picker.hidden = !state.profilePickerOpen;
    if (state.profilePickerOpen) {
      setText($('profile-picker-title'), state.profilePickerIntent === 'open' ? msg('ui.open_account_profile') : msg('ui.select_login_profile'));
      setText($('profile-picker-help'), msg('ui.each_profile_keeps_its_own_login_session', { p0: REGIONS[state.preferences.region].label }));
      const pickerStatus = $('profile-picker-status');
      pickerStatus.className = state.profileDiscovery === 'failed' || !!state.profileError || ['unknown', 'partial', 'rejected', 'failed'].includes(state.launch.phase) ? 'error' : '';
      setText(pickerStatus, state.profileDiscovery === 'loading' ? msg('ui.reading_local_login_profiles_and_old_slots') : state.profileError || state.notice || '');
      const pickerSignature = JSON.stringify([state.profiles, state.profileDiscovery, state.profileError, state.selectedProfileId, state.preferences.region, state.profilePickerIntent]);
      if (pickerSignature !== profilePickerSignature) {
        profilePickerSignature = pickerSignature;
        const regionProfiles = state.profiles.filter(profile => profile.region === state.preferences.region);
        const list = $('profile-picker-list'); list.replaceChildren();
        for (const profile of regionProfiles) {
          const row = document.createElement('div'); row.className = 'profile-option'; row.dataset.id = profile.id;
          const info = document.createElement('div'); info.className = 'profile-option-info';
          const name = document.createElement('div'); name.className = 'profile-option-name';
          setText(name, profile.id === state.selectedProfileId ? msg('profiles.selectedName',{name:profile.name}) : profile.name);
          info.append(name);
          const notes = profile.cleanupStatus ? [msg('ui.cleanup_incomplete_retry_in_settings')] : profileNotes(profile);
          if (notes.length) { const note = document.createElement('div'); note.className = 'profile-option-note'; setText(note, notes.join(' · ')); info.append(note); }
          if (state.profilePickerIntent === 'select') {
            const choose = document.createElement('button'); choose.className = 'quiet small'; choose.type = 'button'; setText(choose, msg('ui.select'));
            choose.disabled = !!profile.cleanupStatus;
            choose.addEventListener('click', () => void command({ type: 'profile-select', id: profile.id }));
            row.append(info, choose);
          } else row.append(info);
          const open = document.createElement('button'); open.className = 'primary small'; open.type = 'button'; setText(open, msg('ui.open'));
          open.dataset.profileId = profile.id;
          open.addEventListener('click', () => void command({ type: 'profile-open', id: profile.id }));
          row.append(open); list.append(row);
        }
        if (state.profileDiscovery === 'ready' && !regionProfiles.length) {
          const empty = document.createElement('div'); empty.className = 'profile-row'; setText(empty, msg('ui.no_login_profiles_in_this_region_yet')); list.append(empty);
        }
      }
      for (const open of $('profile-picker-list').querySelectorAll<HTMLButtonElement>('button[data-profile-id]')) {
        const id = open.dataset.profileId!;
        open.disabled = state.launch.blocked || state.launch.pendingIds.includes(id) ||
          !!state.profiles.find(profile => profile.id === id)?.cleanupStatus;
      }
      ($('profile-picker-create') as HTMLButtonElement).disabled = !state.canCreateProfile;
      $('profile-picker-create').hidden = !state.canCreateProfile;
      $('profile-picker-retry').hidden = state.profileDiscovery !== 'failed';
      if (!profilePickerWasOpen) {
        const first = $('profile-picker-list').querySelector<HTMLElement>('button') ?? $('profile-picker-create'); first.focus();
      }
    } else { profilePickerSignature = ''; }
    profilePickerWasOpen = state.profilePickerOpen;
  }

  function renderProfileControls(state: AppState) {
    const regionSelect = $('settings-region') as HTMLSelectElement;
    regionSelect.value = state.preferences.region;
    for (const tab of document.querySelectorAll<HTMLButtonElement>('[data-profile-region]')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.profileRegion === state.preferences.region));
    }
    renderProfileList(state);
    renderProfilePicker(state);
  }

  function handlePickerKeydown(event: KeyboardEvent) {
    if ($('profile-picker-backdrop').hidden) return false;
    if (event.key === 'Escape') { event.preventDefault(); void command({ type: 'profiles-close-picker' }); }
    if (event.key === 'Tab') {
      const focusable = Array.from($('profile-picker-backdrop').querySelectorAll<HTMLElement>('button:not(:disabled):not([hidden])'));
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return true;
  }

  function bind() {
    for (const tab of document.querySelectorAll<HTMLButtonElement>('[data-profile-region]')) {
      tab.onclick = () => {
        const value = tab.dataset.profileRegion;
        if (value !== region && (value === 'cn' || value === 'br')) void command({ type: 'region', value });
      };
    }
    $('settings-region').addEventListener('change', event => {
      const value = (event.target as HTMLSelectElement).value;
      if (value === 'cn' || value === 'br') void command({ type: 'region', value });
    });
    $('profile-create').addEventListener('click', () => { $('profile-create').focus(); editProfile(); });
    $('lobby-create-profile').addEventListener('click', () => editProfile());
    $('lobby-profile-retry').addEventListener('click', () => void command({ type: 'profiles-retry' }));
    $('profile-picker-create').addEventListener('click', () => editProfile());
    $('profile-picker-cancel').addEventListener('click', () => void command({ type: 'profiles-close-picker' }));
    $('profile-picker-retry').addEventListener('click', () => void command({ type: 'profiles-retry' }));
    $('profile-retry').addEventListener('click', () => void command({ type: 'profiles-retry' }));
  }

  return { renderProfileControls, handlePickerKeydown, bind };
}
