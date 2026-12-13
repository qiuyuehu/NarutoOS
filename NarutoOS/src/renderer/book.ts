/** Decorative sidebar reactions; all settings actions and save feedback remain owned by the app. */
export function bindBook() {
  const panel = document.getElementById('settings-panel');
  if (!panel) return;
  const signature = document.getElementById('book-signature');
  const masthead = document.querySelector<SVGSVGElement>('.masthead');
  if (signature && masthead && !signature.childElementCount) signature.append(masthead.cloneNode(true));
  if (masthead) panel.querySelector('.imprint')?.prepend(masthead.cloneNode(true));
  panel.style.setProperty('--grain', document.querySelector<HTMLElement>('.paper')!.style.backgroundImage);
  const dialog = document.getElementById('dialog-backdrop')!;
  let target: Element | null = null;
  let dwellTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const reset = () => {
    clearTimeout(dwellTimer);
    clearTimeout(hideTimer);
    target = null;
    delete panel.dataset.reaction;
  };
  const react = (kind: 'peek' | 'beat' = 'beat') => {
    clearTimeout(dwellTimer);
    clearTimeout(hideTimer);
    panel.dataset.reaction = kind;
    hideTimer = setTimeout(() => delete panel.dataset.reaction, kind === 'beat' ? 1050 : 1250);
  };
  const cue = (control: Element | null) => {
    if (!dialog.hidden || control?.matches(':disabled,[data-reveal],.credential-password-toggle')) control = null;
    if (control === target) return;
    target = control;
    clearTimeout(dwellTimer);
    if (panel.dataset.reaction === 'beat') return;
    if (!control) { delete panel.dataset.reaction; return; }
    dwellTimer = setTimeout(() => {
      if (control?.isConnected && !panel.hidden && !control.matches(':disabled')) react('peek');
    }, 180);
  };
  panel.addEventListener('pointermove', event => {
    const target = event.target;
    cue(target instanceof Element ? target.closest('button:enabled,input[type="radio"]:enabled,select:enabled') : null);
  });
  panel.addEventListener('pointerleave', () => cue(null));
  panel.addEventListener('keydown', event => {
    if (event.key === 'Tab') requestAnimationFrame(() => cue(panel.querySelector(':focus-visible')));
  });
  panel.addEventListener('click', event => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.credential-password-toggle,[data-reveal],.profile-body,[data-action=edit],#profile-create')) reset();
    else if (target.closest('[data-settings-page],button[role=switch]:enabled')) react();
  }, true);
  panel.addEventListener('change', event => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) react();
  }, true);
  document.addEventListener('profile-saved', () => { if (!panel.hidden) react(); });
  const observer = new MutationObserver(() => { if (panel.hidden || !dialog.hidden) reset(); });
  observer.observe(dialog, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
}
