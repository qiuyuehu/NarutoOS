import type { GameSessions } from '../../main/game';
import { credentialOrigin } from '../../main/policy';
import { isObject } from '../../shared/contracts/common';
import { msg } from '../../shared/i18n';
import type { Preferences } from '../../shared/model';
import type { core } from './client';
import type { PasswordSave } from './password-save';
import type { Task } from './task-queue';

type Offer = { origin: string; ids: string[]; expires: number; operationId: string; generation?: number; offerId: string };

// Each login page owns its own offers. A selection consumes the offer even on failure.
export class CredentialOffers {
  private readonly offers = new Map<string, Offer>();
  constructor(private readonly request: typeof core) {}

  async list(id: string, operationId: string, origin: string, query: string, current: () => boolean, generation?: number) {
    const result = await this.request('credentials.list', { operationId, origin });
    if (!current()) return [];
    const search = query.toLowerCase();
    const records = result.records.filter(item => item.username.toLowerCase().includes(search));
    this.offers.set(id, {
      origin, ids: records.map(record => record.id), expires: Date.now() + 30000, operationId, generation, offerId: result.offerId,
    });
    return records;
  }

  select(id: string, operationId: string | undefined, origin: string, recordId: unknown, generation?: number) {
    const offer = this.offers.get(id);
    this.offers.delete(id);
    if (!offer || offer.expires < Date.now() || offer.origin !== origin || typeof recordId !== 'string' ||
        !offer.ids.includes(recordId) || operationId !== offer.operationId || generation !== offer.generation) throw new Error(msg('ui.selection_expired'));
    return this.request('credentials.select', { operationId, origin, id: recordId, offerId: offer.offerId });
  }
}

type Services = {
  ipcMain: Electron.IpcMain; core: typeof core; games: GameSessions; tasks: ReadonlyMap<string, Task>;
  passwordSave: PasswordSave; prefs: Preferences; stopping: boolean;
};

export function registerGameIPC(services: Services) {
  const { games, tasks, core, ipcMain, passwordSave } = services;
  const offers = new CredentialOffers(core);
  function handle(channel: string, fn: (event: Electron.IpcMainInvokeEvent, input: Record<string, unknown>) => unknown) {
    ipcMain.handle(channel, async (event, input: unknown) => {
      try { return { ok: true, value: await fn(event, isObject(input) ? input : {}) }; }
      catch (error) { return { ok: false, message: error instanceof Error ? error.message : msg('ui.operation_incomplete') }; }
    });
  }

  function pageTask({ sender }: Electron.IpcMainInvokeEvent, origin: unknown) {
    const tab = games.fromSender(sender.id);
    if (!tab || tab.id !== games.activeId || typeof origin !== 'string' || credentialOrigin(sender.getURL()) !== origin) {
      throw new Error(msg('ui.page_changed'));
    }
    const task = Array.from(tasks.values()).find(t => t.tabId === tab.id && !['closed', 'cancelled'].includes(t.status));
    if (!task) throw new Error(msg('ui.task_ended'));
    const { generation } = tab;
    const current = () => tab.generation === generation && games.activeId === tab.id &&
      tasks.get(task.operationId) === task && task.tabId === tab.id && !['closed', 'cancelled'].includes(task.status) &&
      !sender.isDestroyed() && credentialOrigin(sender.getURL()) === origin;
    return { tab, operationId: task.operationId, origin, current };
  }

  ipcMain.handle('game:language', event => games.fromSender(event.sender.id) ? services.prefs.language : 'zh-CN');
  handle('game:quality', event => {
    if (!games.fromSender(event.sender.id)) throw new Error(msg('ui.invalid_game_request'));
    return services.prefs.quality;
  });
  handle('game:candidates', (event, input) => {
    const { tab, operationId, origin, current } = pageTask(event, input.origin);
    if (typeof input.query !== 'string' || input.query.length > 320) throw new Error(msg('ui.invalid_query'));
    return offers.list(tab.id, operationId, origin, input.query, current, tab.generation);
  });
  handle('game:choose', async (event, input) => {
    const { tab, operationId, origin, current } = pageTask(event, input.origin);
    const result = await offers.select(tab.id, operationId, origin, input.id, tab.generation);
    if (!current()) throw new Error(msg('ui.page_changed'));
    return result;
  });
  handle('game:submit', (event, input) => {
    const { tab, operationId, origin } = pageTask(event, input.origin);
    const { username, password } = input;
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 320 || password.length > 4096) return;
    if (!services.stopping) return passwordSave.submit({ operationId, tabId: tab.id, origin, username, password });
  });
}
