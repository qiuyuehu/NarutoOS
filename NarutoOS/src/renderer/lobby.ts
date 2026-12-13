import { setText, setAttr } from './i18n-dom';
import { preparePrint } from './lobby-scene';
import { msg, pluralMessage } from '../shared/i18n';
import type { AppState, Command, Region } from '../shared/model';

type Profile = AppState['profiles'][number];
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function avatar(profile: Profile) {
  const face = document.createElement('span');
  face.className = 'avatar';
  face.setAttribute('aria-hidden','true');
  face.textContent = Array.from(profile.name.trim())[0] || '·';
  face.style.setProperty('--face', ['#f4d9c8','#cbded6','#ffdd93','#e2d6f7'][profile.id.charCodeAt(profile.id.length - 1) % 4]);
  return face;
}

export class LobbyView {
  private readonly stage = $('launcher');
  private readonly regions = this.stage.querySelector<HTMLElement>('.regions')!;
  private readonly picker = $<HTMLButtonElement>('lobby-current');
  private readonly deck = $('profile-deck');
  private readonly go = $<HTMLButtonElement>('open-game');
  private readonly draw = preparePrint();
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private state?: AppState;
  private signature = '';
  private theme?: string;
  private animation?: number;

  constructor(private send: (input: Command) => Promise<void | boolean>) {
    const fit = () => {
      const scale = Math.min(innerWidth / 1000, innerHeight / 700);
      document.documentElement.classList.toggle('compact',scale < .84);
      this.stage.style.transform = 'scale(' + scale + ')';
    };
    fit();
    window.addEventListener('resize',fit);
    this.reduced.addEventListener('change', () => this.appearance());
    new MutationObserver(() => this.appearance()).observe(document.documentElement, {attributeFilter:['data-theme']});
    this.picker.onclick = () => this.expand(this.deck.hidden);
    $('done').onclick = () => this.expand(false,true);
    $('profiles-all').onclick = () => void send({type:'profiles-all'});
    $('profiles-clear').onclick = () => void send({type:'profiles-clear'});
    for (const button of this.regions.querySelectorAll('button')) {
      button.onclick = () => {
        const value = button.dataset.region as Region;
        if (this.state?.preferences.region !== value) void send({type:'region',value});
      };
    }
    this.go.onclick = () => this.start();
    this.stage.addEventListener('animationend', event => {
      if (event.animationName === 'tap-paw') this.finishPress();
    });
    for (const name of ['mouseenter','mouseleave','focus','blur']) this.go.addEventListener(name, () => this.updateReady());
    document.addEventListener('pointerdown', e => {
      if (!this.deck.hidden && !this.deck.contains(e.target as Node) && !this.picker.contains(e.target as Node)) this.expand(false);
    });
    document.addEventListener('keydown', e => this.key(e));
  }

  private updateReady() {
    this.stage.classList.toggle('ready', !this.go.disabled &&
      (this.go.matches(':hover') || this.go.matches(':focus-visible')));
  }

  private appearance() {
    const root = document.documentElement;
    const motion = !!this.state?.preferences.lobbyMotion && !this.reduced.matches;
    root.dataset.motion = $('lobby').dataset.motion = motion ? 'on' : 'off';
    if (this.theme !== root.dataset.theme) {
      this.theme = root.dataset.theme;
      this.draw(this.theme === 'dark');
    }
  }

  private finishPress() {
    clearTimeout(this.animation);
    this.stage.classList.remove('busy');
  }

  private start() {
    if (this.go.disabled || !this.state || this.state.settingsOpen) return;
    this.expand(false);
    this.stage.classList.add('busy');
    clearTimeout(this.animation);
    // Rendering can begin well after the click. Only use a timer if the animation
    // is disabled or interrupted, never to decide when to submit the launch.
    const motion = document.documentElement.dataset.motion === 'on';
    this.animation = window.setTimeout(() => this.finishPress(), motion ? 1600 : 600);
    void this.send({type:'profile-start'});
  }

  private key(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || !this.state ||
        this.state.settingsOpen || $('lobby').hidden || !$('dialog-backdrop').hidden || !$('profile-picker-backdrop').hidden ||
        !$('game-cache-panel').hidden) return;
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
    if (this.deck.hidden && e.target === this.picker && ['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault(); this.expand(true); return;
    }
    if (!this.deck.hidden) {
      if (e.key === 'Tab') {
        const buttons = this.deck.querySelectorAll<HTMLButtonElement>('button:enabled:not([hidden])');
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (e.shiftKey && e.target === first) { e.preventDefault(); last.focus(); }
        if (!e.shiftKey && e.target === last) { e.preventDefault(); first.focus(); }
      }
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement && e.target.matches('.lobby-option')) {
        e.preventDefault();
        e.target.click();
      }
      if (e.key === 'Escape') { e.preventDefault(); this.expand(false); this.picker.focus({preventScroll:true}); }
      if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
        e.preventDefault();
        const rows = Array.from(this.deck.querySelectorAll<HTMLButtonElement>('.lobby-option:enabled'));
        const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : index + (e.key === 'ArrowDown' ? 1 : -1);
        rows[(next + rows.length) % rows.length]?.focus();
      }
      return;
    }
    if (e.key === 'Enter' && (e.target === document.body || e.target === this.go || e.target === document)) {
      e.preventDefault();
      this.start();
    }
  }

  private expand(open: boolean, restore = false) {
    if (open === !this.deck.hidden) return;
    this.stage.classList.toggle('choosing',open);
    this.picker.setAttribute('aria-expanded',String(open));
    this.deck.hidden = !open;
    if (open) {
      this.deck.querySelector('.popup-head')!.prepend(this.regions);
      const focus = this.deck.querySelector<HTMLButtonElement>('.profile[aria-pressed=true]') ||
        this.deck.querySelector<HTMLButtonElement>('.profile:enabled') || $('done');
      focus.focus({preventScroll:true});
      if (focus !== $('done')) focus.scrollIntoView({block:'nearest'});
    } else {
      this.picker.before(this.regions);
      if (restore) this.go.disabled ? this.picker.focus() : this.go.focus();
    }
  }

  private row(profile: Profile, clearing: boolean) {
    const row = document.createElement('button');
    row.className = 'profile lobby-option';
    row.dataset.id = profile.id;
    row.disabled = !!profile.cleanupStatus || clearing;
    row.innerHTML = '<span class="summary"><strong></strong><small></small></span><span class="tick"><svg class="icon" aria-hidden="true"><use href="#check"/></svg></span>';
    row.prepend(avatar(profile));
    row.querySelector('strong')!.textContent = profile.name;
    const note = clearing ? msg('ui.game_cache_cleaning_in_progress') : profile.cleanupStatus ? msg('ui.cleanup_is_not_finished') :
      profile.identityNeedsConfirmation ? msg('ui.login_identity_needs_confirmation') : profile.serverNote;
    setText(row.querySelector('small')!,note);
    setAttr(row,'title',profile.name + (note ? ' · ' + note : ''));
    row.onclick = () => void this.send({type:'profile-toggle',id:profile.id});
    return row;
  }

  render(state: AppState) {
    this.state = state;
    this.appearance();
    if (state.settingsOpen || $('lobby').hidden) { this.expand(false); return; }
    const {preferences,launch,profileDiscovery} = state;
    const profiles = state.profiles.filter(p => p.region === preferences.region);
    const clearing = new Set(state.gameCache?.filter(item => item.status === 'clearing').map(item => item.profileId));
    const selected = launch.selectedIds.flatMap(id => profiles.filter(p => p.id === id));
    const count = selected.length;
    const selectable = profiles.filter(p => !p.cleanupStatus && !clearing.has(p.id));
    const all = selectable.length > 0 && selectable.every(p => launch.selectedIds.includes(p.id));
    // A list over the batch limit cannot reach the all-selected state.
    const clear = all || (selectable.length > 20 && count > 0);
    const toggle = $(clear ? 'profiles-clear' : 'profiles-all');
    const other = $(clear ? 'profiles-all' : 'profiles-clear');
    const restoreToggle = document.activeElement === other;
    other.hidden = true;
    toggle.hidden = false;
    if (restoreToggle) toggle.focus({preventScroll:true});
    for (const button of this.regions.querySelectorAll('button')) {
      const active = button.dataset.region === preferences.region;
      button.setAttribute('aria-pressed',String(active));
      button.id = active ? 'current-region' : 'lobby-region';
    }
    const signature = JSON.stringify([profiles,preferences.language,[...clearing]]);
    if (signature !== this.signature) {
      this.signature = signature;
      const focused = (document.activeElement as HTMLElement)?.dataset.id;
      $('list').replaceChildren(...profiles.map(p => this.row(p,clearing.has(p.id))));
      if (focused && !this.deck.hidden) (Array.from($('list').children).find(row => (row as HTMLElement).dataset.id === focused) as HTMLElement || $('done')).focus();
    }
    for (const row of this.deck.querySelectorAll<HTMLElement>('.profile')) {
      const checked = String(launch.selectedIds.includes(row.dataset.id!));
      row.setAttribute('aria-pressed',checked);
      row.setAttribute('aria-selected',checked);
    }
    this.picker.disabled = profileDiscovery !== 'ready' || !profiles.length;
    if (this.picker.disabled) this.expand(false);
    this.picker.querySelector('.faces')!.replaceChildren(...selected.slice(0,2).map(avatar));
    const names = selected.map(p => p.name).join(' · ');
    const title = count > 1 ? msg('cover.accounts',{count}) : names || msg('ui.select_launch_account');
    const note = count > 1 ? names : selected[0]?.serverNote || '';
    setText($('lobby-account-name'),title);
    setText($('profile-choice-note'),note);
    setAttr(this.picker,'aria-label',[title,note].filter(Boolean).join(' · '));
    const busy = launch.phase === 'submitting';
    this.go.disabled = launch.blocked || !count || launch.selectedIds.some(id => launch.pendingIds.includes(id));
    this.go.classList.toggle('multi',count > 1);
    this.go.setAttribute('aria-busy',String(busy));
    setText(this.go.querySelector('.go-label')!,busy ? msg('ui.starting') : msg('ui.launch') + (count > 1 ? ' × ' + count : ''));
    setAttr(this.go,'aria-label',busy ? msg('ui.starting_game') : pluralMessage('launch.action',count));
    this.updateReady();
    const available = profiles.some(p => !p.cleanupStatus && !clearing.has(p.id));
    const status = $('profile-launch-status');
    setText(status, profileDiscovery === 'failed' ? state.profileError || msg('ui.read_failed_please_retry') :
      profileDiscovery !== 'ready' ? msg('ui.reading_local_login_profiles') : !profiles.length ? msg('ui.no_login_profiles_in_the_current_region') :
      !available ? msg('ui.finish_pending_cleanup_or_create_a_new') : state.notice || launch.notice || '');
    status.classList.toggle('brief-fade', launch.success === 'fading' && !state.notice &&
      profileDiscovery === 'ready' && available);
    status.hidden = !status.textContent;
    $('lobby-create-profile').hidden = !state.canCreateProfile || available;
    $('lobby-profile-retry').hidden = profileDiscovery !== 'failed';
  }
}
