import { msg, resolveText } from '../shared/i18n';
import type { CredentialSiteOption } from '../shared/model';
import { setText } from './i18n-dom';

export type DialogAction = (name: string, password: string, serverNote: string) => Promise<boolean | void>;
export interface DialogOptions {
  title: string;
  label: string;
  value?: string;
  password?: string;
  hideInput?: boolean;
  serverNote?: string;
  serverNoteLabel?: string;
  submit?: string;
  description?: string;
  dangerSubmit?: boolean;
  siteOptions?: CredentialSiteOption[];
  siteId?: string;
  dialogKind?: 'profile' | 'credential' | 'danger';
  regionLabel?: string;
  focusInput?: 'name' | 'serverNote';
  action: DialogAction;
  afterSave?: () => boolean;
}

const $ = (id: string) => document.getElementById(id)!;
export function createDialog(
  overlay: (shown: boolean) => Promise<unknown>,
  restore: (opener: HTMLElement | null) => void,
) {
  const form = $('edit-form') as HTMLFormElement;
  const backdrop = $('dialog-backdrop');
  const name = $('edit-name') as HTMLInputElement;
  const password = $('edit-password') as HTMLInputElement;
  const note = $('edit-server-note') as HTMLInputElement;
  const site = $('credential-site') as HTMLSelectElement;
  const save = $('dialog-save') as HTMLButtonElement;
  const cancel = $('dialog-cancel') as HTMLButtonElement;
  let opener: HTMLElement | null = null;
  let action: DialogAction | null = null;
  let afterSave: DialogOptions['afterSave'];
  let generation = 0;
  form.tabIndex = -1;

  function busy(value: boolean) {
    for (const control of [name, password, note, site, save, cancel]) control.disabled = value;
    form.setAttribute('aria-busy', String(value));
    if (value) form.focus({preventScroll:true});
  }
  function count(input: HTMLInputElement) {
    const counter = $(input.id + '-count');
    counter.hidden = input.hidden;
    setText(counter, input.value.length + ' / ' + input.maxLength);
  }
  for (const input of [name, note]) input.addEventListener('input', () => count(input));
  form.addEventListener('input', () => {
    name.removeAttribute('aria-invalid');
    setText($('dialog-error'), '');
  });

  async function openDialog(options: DialogOptions) {
    if (!backdrop.hidden) return;
    const current = ++generation;
    opener = document.activeElement as HTMLElement;
    await overlay(true);
    if (current !== generation) return;
    const profile = options.dialogKind === 'profile';
    form.dataset.kind = options.dialogKind ?? 'default';
    setText($('dialog-title'), options.title);
    setText($('dialog-mark'), Array.from(options.value?.trim() || '+')[0]);
    $('dialog-mark').hidden = !profile;
    setText($('dialog-region'), options.regionLabel ?? '');
    $('dialog-region').hidden = !options.regionLabel;
    setText($('dialog-description'), options.description ?? '');
    $('dialog-description').hidden = !options.description;
    const sites = options.siteOptions ?? [];
    $('credential-site-label').hidden = site.hidden = !sites.length;
    site.replaceChildren(...sites.map(item => new Option(resolveText(item.label), item.id)));
    if (sites.length) site.value = options.siteId ?? sites[0].id;
    setText($('name-label'), options.label);
    name.value = options.value ?? '';
    name.maxLength = options.password !== undefined ? 320 : 40;
    $('name-label').hidden = name.hidden = !!options.hideInput;
    password.value = options.password ?? '';
    $('password-label').hidden = password.hidden = options.password === undefined;
    note.placeholder = resolveText(msg('cover.noteExample'));
    note.value = options.serverNote ?? '';
    setText($('server-note-label'), options.serverNoteLabel ?? msg('ui.usual_server_note'));
    $('server-note-label').hidden = note.hidden = options.serverNote === undefined;
    count(name); count(note);
    $('dialog-help').hidden = !profile;
    if (profile) setText($('dialog-help'), msg('cover.help'));
    save.hidden = false;
    save.classList.toggle('danger', !!options.dangerSubmit);
    setText(save, options.submit ?? msg('common.save'));
    setText(cancel, msg('common.cancel'));
    setText($('dialog-error'), '');
    action = options.action;
    afterSave = options.afterSave;
    busy(false);
    backdrop.hidden = false;
    if (name.hidden) cancel.focus();
    else {
      const first = options.focusInput === 'serverNote' ? note : name;
      first.focus(); first.select();
    }
  }

  async function closeDialog(saved = false) {
    if (cancel.disabled && !saved) return;
    ++generation;
    const previous = opener, completed = afterSave;
    opener = null; action = null; afterSave = undefined;
    backdrop.hidden = true;
    name.value = password.value = note.value = '';
    name.removeAttribute('aria-invalid');
    site.replaceChildren();
    setText($('dialog-description'), '');
    busy(false);
    if (!saved || !completed?.()) restore(previous);
    await overlay(false);
  }
  cancel.onclick = () => void closeDialog();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!action || save.disabled || save.hidden) return;
    const current = generation;
    busy(true);
    try {
      const result = await action(name.value, password.value, note.value);
      if (current === generation && result !== false) await closeDialog(true);
    } catch (error) {
      if (current !== generation) return;
      setText($('dialog-error'), (error as Error).message);
      if (form.dataset.kind === 'profile') name.setAttribute('aria-invalid', 'true');
    } finally {
      if (current === generation) {
        busy(false);
        (name.hidden ? cancel : name).focus();
      }
    }
  });
  function handleKey(event: KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); void closeDialog(); }
    if (event.key !== 'Tab') return;
    const controls = form.querySelectorAll<HTMLElement>(':is(button,input,select):enabled:not([hidden])');
    const first = controls[0], last = controls[controls.length - 1];
    if (!first) { event.preventDefault(); form.focus(); return; }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  return {openDialog, closeDialog, handleKey, replaceDialogAction: (next: DialogAction) => { action = next; }};
}
