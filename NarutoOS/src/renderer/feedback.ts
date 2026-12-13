import { msg } from '../shared/i18n';
import type { AppState, RestartSetting } from '../shared/model';
import { setText } from './i18n-dom';

const $ = (id: string) => document.getElementById(id)!;
const labels: Record<RestartSetting, string> = {
  localization: 'localization-label', assistsEnabled: 'assists-label',
  gameSpeed: 'game-speed-label', flash: 'flash-label'
};

export function renderFeedback(state: AppState) {
  const feedback = $('settings-feedback');
  feedback.hidden = !state.notice;
  setText(feedback.querySelector('span')!, state.notice);
  $('settings-refresh').hidden = !state.refreshPending;

  const entry = $('cn-entry-note');
  entry.classList.toggle('brief-fade', state.entryNotice === 'fading');
  setText(entry, state.entryNotice ? msg('settings.new_tab') : '');

  const restart = $('game-restart-note');
  const keys = state.flash.available ? state.gameFeedback?.restart ?? [] : [];
  for (const key of Object.keys(labels) as RestartSetting[]) {
    $(labels[key]).classList.toggle('needs-restart', keys.includes(key));
  }
  setText(restart.firstElementChild!, keys.length ? msg('settings.game_restart') : '');
  // The printed markers link the affected rows to a single live announcement.
  setText(restart.lastElementChild!, keys.length ? ' · ' + keys.map(key => $(labels[key]).textContent).join(' · ') : '');

  const issue = state.flash.available ? state.gameFeedback?.unavailable : msg('ui.flash_component_not_ready');
  const component = $('game-component-note');
  component.hidden = !issue;
  setText(component, issue);
}
