import { CredentialOffers } from './game-credentials';
import type { SavedTab } from '../../shared/model';
import type { GameSessions } from '../../main/game';
import type { LoginSessions } from '../../main/login-sessions';
import type { Navigation } from '../../main/navigation';
import { credentialOrigin } from '../../main/policy';
import { WebLogin } from '../../main/web-login';
import type { core } from './client';
import type { Task } from './task-queue';

type Dependencies = {
  window: Electron.BrowserWindow;
  games: GameSessions;
  sessions: LoginSessions;
  navigation: Navigation;
  binary: string;
  fixtureEntry?: string;
  changed: () => void;
  report: (message: string) => void;
  activeTask: () => Task | undefined;
  poll: () => Promise<void>;
  core: typeof core;
};

// Independent initial logins can coexist. A recovery keeps its original tab
// until WebLogin can hand off to a ready candidate with the same profile lease.
export class HostLogin {
  readonly recovery: WebLogin;
  private readonly initialPages = new Map<string, WebLogin>();

  constructor(private readonly deps: Dependencies) {
    this.recovery = this.createPage();
  }

  get pages(): ReadonlyMap<string, WebLogin> { return this.initialPages; }

  async open(task: Task, saved: SavedTab, onWaitingForLogin: () => void) {
    this.deps.navigation.selectLogin(saved.id);
    const page = this.createPage(task);
    this.initialPages.set(saved.id, page);
    const opened = page.open(saved, task.profile.slot);
    // The login page now owns this attempt. The queue can start another account
    // while this document is still waiting for the user or WebKit handoff.
    onWaitingForLogin();
    try {
      await opened;
    } finally {
      await page.close();
      this.initialPages.delete(saved.id);
    }
  }

  async close() {
    await Promise.all([this.recovery.close(), ...Array.from(this.initialPages.values(), page => page.close())]);
  }

  private createPage(owner?: Task) {
    const { window, games, sessions, navigation, binary, report, fixtureEntry, changed, activeTask, poll, core } = this.deps;
    const fixture = fixtureEntry ? { fixture: fixtureEntry + (owner?.profileId ?? '') } : undefined;
    // One offer per WebLogin. Request numbers restart on navigation, and recovery reuses this page.
    const offers = new CredentialOffers(core);
    const taskForPage = () => owner ?? activeTask();
    return new WebLogin(window, games, sessions, navigation, binary, report, fixture, changed, () => {}, () => window.focus(), {
      list: async (page, origin, query, current) => {
        const task = taskForPage();
        if (!task || credentialOrigin(origin) !== origin) return [];
        const valid = () => current() && taskForPage() === task;
        await poll();
        if (!valid()) return [];
        return offers.list('login', task.operationId, origin, query, valid, page);
      },
      select: async (page, origin, recordId) => {
        const task = taskForPage();
        const selected = await offers.select('login', task?.operationId, origin, recordId, page);
        if (taskForPage() !== task) throw new Error('login-task-changed');
        return selected;
      },
    }, !!owner);
  }
}
