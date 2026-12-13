import { isDarkTheme } from '../shared/appearance';
import type { Command, Preferences, Theme } from '../shared/model';
import { setAttr } from './i18n-dom';
import { msg } from '../shared/i18n';

type AppearancePreferences = Pick<Preferences, 'theme' | 'lobbyMotion'>;
type AppearanceCommand = Extract<Command, { type: 'theme' | 'lobby-motion' }>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function createAppearanceView(
  command: (input: AppearanceCommand) => Promise<void | boolean>,
  fitSettingSelect: (select: HTMLSelectElement) => void,
) {
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const theme = $<HTMLSelectElement>('theme-select');
  const lobbyMotion = $<HTMLButtonElement>('lobby-motion');

  let latestPreferences: AppearancePreferences | undefined;
  function applyAppearance(preferences: AppearancePreferences) {
    document.documentElement.dataset.dark = String(isDarkTheme(preferences.theme, systemTheme.matches));
    latestPreferences = preferences;
    const dark = document.documentElement.dataset.dark === 'true';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const toggle = $<HTMLButtonElement>('theme-toggle');
    toggle.querySelector('use')!.setAttribute('href', dark ? '#ink-sun' : '#ink-moon');
    setAttr(toggle, 'aria-label', dark ? msg('cover.light') : msg('cover.dark'));
    setAttr(toggle, 'title', toggle.getAttribute('aria-label')!);
    lobbyMotion.disabled = reduced.matches;
    $('motion-note').hidden = !reduced.matches;
    lobbyMotion.setAttribute('aria-checked', String(preferences.lobbyMotion && !reduced.matches));
    theme.value = preferences.theme;
    fitSettingSelect(theme);
  }

  $('theme-toggle').addEventListener('click', () => {
    void command({ type: 'theme', value: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' });
  });
  reduced.addEventListener('change', () => {
    if (latestPreferences) applyAppearance(latestPreferences);
  });
  systemTheme.addEventListener('change', () => {
    if (latestPreferences) applyAppearance(latestPreferences);
  });
  theme.addEventListener('change', () => {
    void command({ type: 'theme', value: theme.value as Theme });
    fitSettingSelect(theme);
  });
  lobbyMotion.addEventListener('click', () => {
    if (latestPreferences) void command({ type: 'lobby-motion', value: !latestPreferences.lobbyMotion });
  });

  return { applyAppearance };
}
