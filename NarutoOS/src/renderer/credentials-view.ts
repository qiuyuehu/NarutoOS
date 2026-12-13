import { msg } from '../shared/i18n';
import type { CredentialInfo, ShellAPI } from '../shared/model';
import { setAttr, setText } from './i18n-dom';

import type { DialogAction, DialogOptions } from './dialog';

type Dependencies = {
  api: Pick<ShellAPI, 'credentials' | 'credentialSites' | 'addCredential' | 'reveal' | 'edit' | 'remove'>;
  isSettingsOpen: () => boolean;
  openDialog: (options: DialogOptions) => Promise<void>;
  replaceDialogAction: (action: DialogAction) => void;
  toast: (message: string) => void;
};

const $ = (id: string) => document.getElementById(id)!;

export function createCredentialsView({ api, isSettingsOpen, openDialog, replaceDialogAction, toast }: Dependencies) {
  const secretTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  let credentialLoad = 0;
  let pageEpoch = 0;
  let rowEpoch = 0;

  function setRevealLabel(button: HTMLElement, visible: boolean) {
    setText(button, '');
    button.replaceChildren();
    const label = visible ? msg('ui.hide') : msg('ui.show');
    setAttr(button, 'aria-label', label);
    setAttr(button, 'title', label);
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', visible ? 'M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 5.2A10.8 10.8 0 0112 5c5 0 8.5 4.2 9.5 7-.4 1.2-1.2 2.4-2.2 3.4M6.2 6.2C4.1 7.5 2.8 9.5 2.5 12c.5 1.5 2.4 4 5.7 5.3 1.2.5 2.5.7 3.8.7' : 'M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7zm6.5 0a3 3 0 106 0 3 3 0 00-6 0z');
    path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.7'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round'); icon.append(path); button.append(icon);
  }

  function onPage(epoch = pageEpoch) { return epoch === pageEpoch && isSettingsOpen(); }
  function setSecretInput(value: string) {
    const input = $('edit-password') as HTMLInputElement;
    input.setAttribute('value', value);
    input.value = value;
  }
  let requestEpoch = 0;
  let blurred = false;
  function conceal() {
    requestEpoch++;
    for (const timer of secretTimers.values()) clearTimeout(timer);
    secretTimers.clear();
    for (const element of Array.from(document.querySelectorAll('.credential-password'))) element.remove();
    for (const button of Array.from(document.querySelectorAll<HTMLElement>('.credential-password-toggle'))) setRevealLabel(button, false);
  }
  function scrubSecrets() {
    conceal();
    setSecretInput('');
  }
  function expireSecret(secret: HTMLElement, button: HTMLElement) {
    const timer = secretTimers.get(secret);
    if (timer !== undefined) clearTimeout(timer);
    secret.remove();
    secretTimers.delete(secret);
    setRevealLabel(button, false);
  }
  function refreshFailed() { toast(msg('ui.saved_refresh_pending')); }

  async function loadCredentials(): Promise<boolean> {
    const sequence = ++credentialLoad;
    const epoch = pageEpoch;
    scrubSecrets();
    const loading = document.createElement('div'); loading.className = 'vault-empty'; setText(loading, msg('ui.reading'));
    $('credentials').replaceChildren(loading); $('reload-credentials').hidden = true;
    try {
      const items = await api.credentials();
      if (sequence !== credentialLoad || !onPage(epoch)) return false;
      const thisRowEpoch = ++rowEpoch;
      setText($('vault-count'), String(items.length)); $('credentials').replaceChildren();
      if (!items.length) { const empty = document.createElement('div'); empty.className = 'vault-empty'; setText(empty, msg('ui.no_accounts_yet')); $('credentials').append(empty); }
      const groups = new Map<string, CredentialInfo[]>();
      for (const item of items) {
        let hostname = item.origin;
        try { hostname = new URL(item.origin).hostname; } catch { /* Preserve the service-provided origin for readable error data. */ }
        const group = groups.get(hostname) ?? [];
        group.push(item);
        groups.set(hostname, group);
      }
      for (const [hostname, group] of groups) {
        const heading = document.createElement('h3'); heading.className = 'credential-site-heading'; setText(heading, hostname); $('credentials').append(heading);
        for (const item of group) $('credentials').append(credentialRow(item, thisRowEpoch, epoch));
      }
      return true;
    } catch (error) {
      if (sequence === credentialLoad && onPage(epoch)) {
        $('reload-credentials').hidden = false;
        const failure = document.createElement('div'); failure.className = 'vault-empty error';
        setText(failure, (error as Error).message); $('credentials').replaceChildren(failure);
      }
      return false;
    }
  }

  function confirmCredentialUpdate(siteId: string, siteLabel: string, username: string, password: string,
    current: { id: string; version: string }, epoch: number) {
    if (!onPage(epoch)) return;
    setText($('dialog-title'), msg('ui.update_saved_password'));
    setText($('dialog-description'), msg('ui.already_has_a_record_on_confirm_to', { p0: username, p1: siteLabel }));
    $('dialog-description').hidden = false;
    $('credential-site-label').hidden = true; $('credential-site').hidden = true; $('credential-site').replaceChildren();
    $('name-label').hidden = true; $('edit-name').hidden = true; $('edit-name-count').hidden = true; ($('edit-name') as HTMLInputElement).value = '';
    $('password-label').hidden = true; $('edit-password').hidden = true; setSecretInput('');
    $('server-note-label').hidden = true; $('edit-server-note').hidden = true; $('edit-server-note-count').hidden = true;
    ($('edit-server-note') as HTMLInputElement).value = '';
    $('dialog-save').hidden = false; setText($('dialog-save'), msg('ui.confirm_update')); setText($('dialog-cancel'), msg('common.cancel'));
    setText($('dialog-error'), '');
    let expected = current;
    replaceDialogAction(async () => {
      if (!onPage(epoch)) throw new Error(msg('ui.record_no_longer_exists'));
      const result = await api.addCredential(siteId, username, password, expected);
      if (!onPage(epoch)) { password = ''; return true; }
      if (result.status === 'confirm-update') {
        expected = { id: result.id, version: result.version };
        setText($('dialog-description'), msg('ui.this_password_record_changed_while_you_were'));
        return false;
      }
      if (result.status === 'stale') {
        password = '';
        setText($('dialog-description'), msg('ui.the_original_record_was_deleted_cancel_and'));
        $('dialog-save').hidden = true;
        return false;
      }
      password = '';
      if (!(await loadCredentials())) refreshFailed();
      else toast(result.status === 'unchanged' ? msg('ui.this_site_already_has_the_same_password') : msg('ui.password_updated'));
      return true;
    });
  }

  async function createCredential() {
    const epoch = pageEpoch;
    const sites = await api.credentialSites();
    if (!onPage(epoch)) return;
    if (!sites.length) throw new Error(msg('ui.no_login_sites_are_available_for_adding'));
    const siteSelect = $('credential-site') as HTMLSelectElement;
    await openDialog({ title: msg('ui.add_saved_password'), label: msg('ui.username'), password: '', submit: msg('common.save'), dialogKind: 'credential',
      siteOptions: sites, siteId: sites[0].id,
      action: async (username, password) => {
        if (!onPage(epoch)) throw new Error(msg('ui.record_no_longer_exists'));
        const siteId = siteSelect.value;
        const result = await api.addCredential(siteId, username, password);
        if (!onPage(epoch)) { password = ''; return true; }
        if (result.status === 'confirm-update') {
          confirmCredentialUpdate(siteId, sites.find(site => site.id === siteId)?.label ?? msg('ui.this_site'), username.trim(), password, result, epoch);
          password = '';
          return false;
        }
        password = '';
        if (result.status === 'stale') throw new Error(msg('ui.password_records_changed_reopen_the_form'));
        if (!(await loadCredentials())) refreshFailed();
        else toast(result.status === 'unchanged' ? msg('ui.this_site_already_has_the_same_password') : msg('ui.saved_to_macos_keychain'));
        return true;
      } });
  }

  function credentialRow(item: CredentialInfo, listVersion: number, epoch: number) {
    const row = document.createElement('div'); row.className = 'credential';
    const avatar = document.createElement('span'); avatar.className = 'credential-lock'; avatar.setAttribute('aria-hidden', 'true');
    const lock = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); lock.setAttribute('viewBox', '0 0 24 24');
    const lockPath = document.createElementNS('http://www.w3.org/2000/svg', 'path'); lockPath.setAttribute('d', 'M7 10V7a5 5 0 0110 0v3m-12 0h14v11H5zm7 4v3'); lock.append(lockPath); avatar.append(lock);
    const info = document.createElement('div'); info.className = 'credential-info';
    const name = document.createElement('div'); name.className = 'credential-name'; setText(name, item.username);
    info.append(name);
    const actions = document.createElement('div'); actions.className = 'credential-actions';
    const currentRow = () => onPage(epoch) && listVersion === rowEpoch && row.isConnected;
    const button = (label: string, action: (button: HTMLButtonElement) => Promise<void>) => {
      const btn = document.createElement('button'); btn.className = 'quiet'; setText(btn, label);
      btn.addEventListener('click', () => {
        if (!currentRow()) return;
        btn.disabled = true;
        void action(btn).catch(error => { if (currentRow()) toast(error.message); })
          .finally(() => { if (btn.isConnected) btn.disabled = false; });
      });
      actions.append(btn); return btn;
    };
    const reveal = button(msg('ui.show'), async btn => {
      const existing = info.querySelector<HTMLElement>('.credential-password');
      if (existing) { expireSecret(existing, btn); return; }
      conceal();
      const request = requestEpoch;
      const authorizationEpoch = pageEpoch;
      let value = await api.reveal(item.id);
      if (request !== requestEpoch || document.hidden || blurred || !currentRow() || authorizationEpoch !== pageEpoch) { value = ''; return; }
      const secret = document.createElement('code'); secret.className = 'credential-password'; setText(secret, value); value = ''; info.append(secret); setRevealLabel(btn, true);
      const timer = setTimeout(() => expireSecret(secret, btn), 20000);
      secretTimers.set(secret, timer);
    });
    reveal.classList.add('credential-password-toggle');
    setRevealLabel(reveal, false);
    button(msg('ui.modify'), async () => {
      conceal();
      const request = requestEpoch;
      const authorizationEpoch = pageEpoch;
      let password = await api.reveal(item.id);
      if (request !== requestEpoch || document.hidden || blurred || !currentRow() || authorizationEpoch !== pageEpoch) { password = ''; return; }
      const dialogAction: DialogAction = async (username, secret) => {
        if (!currentRow() || authorizationEpoch !== pageEpoch) throw new Error(msg('ui.record_no_longer_exists'));
        await api.edit(item.id, username, secret, item.version);
        secret = '';
        setSecretInput('');
        if (!onPage(authorizationEpoch)) return true;
        if (!(await loadCredentials())) refreshFailed();
        else toast(msg('ui.password_updated'));
        return true;
      };
      await openDialog({ title: msg('ui.edit_saved_account'), label: msg('ui.account'), value: item.username, password, action: dialogAction, dialogKind: 'credential' });
      password = '';
      if (!currentRow() || authorizationEpoch !== pageEpoch) {
        setSecretInput('');
        ($('dialog-save') as HTMLButtonElement).disabled = true;
        replaceDialogAction(async () => { throw new Error(msg('ui.record_no_longer_exists')); });
      }
    });
    button(msg('ui.delete'), async () => {
      await openDialog({ title: msg('ui.delete_this_saved_account'), label: '', hideInput: true, dangerSubmit: true, description: msg('cover.remove',{name:item.username,site:new URL(item.origin).hostname}), submit: msg('ui.delete'), dialogKind: 'danger',
        action: async () => {
          if (!currentRow()) throw new Error(msg('ui.record_no_longer_exists'));
          await api.remove(item.id);
          if (!onPage(epoch)) return true;
          if (!(await loadCredentials())) refreshFailed();
          return true;
        } });
    }).classList.add('danger');
    row.append(avatar, info, actions); return row;
  }

  function close() {
    pageEpoch++;
    credentialLoad++;
    rowEpoch++;
    scrubSecrets();
    $('credentials').replaceChildren();
  }

  function bind() {
    // A native authorization panel can temporarily resign key status.
    // Hide visible secrets on blur, but invalidate a pending prompt on hide or navigation.
    window.addEventListener('blur', () => {
      blurred = true;
      if (secretTimers.size) conceal();
    });
    window.addEventListener('focus', () => { blurred = false; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) scrubSecrets(); });
    $('credential-create').addEventListener('click', () => void createCredential().catch(error => { if (isSettingsOpen()) toast(error.message); }));
    $('reload-credentials').addEventListener('click', () => void loadCredentials());
  }

  return { load: loadCredentials, close, bind, conceal };
}
