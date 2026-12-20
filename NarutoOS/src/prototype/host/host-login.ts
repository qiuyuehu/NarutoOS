import type { SavedTab } from '../../shared/model';
import type { GameSessions } from '../../main/game';
import type { LoginSessions } from '../../main/login-sessions';
import type { Navigation } from '../../main/navigation';
import { loginSignals } from '../../main/embedded-login';
import { WebLogin } from '../../main/web-login';
import type { Task } from './task-queue';

export function loginDiagnostic(emit: (kind: string) => void) {
  const allowed = new Set(['br-handoff', 'br-game-200', 'br-game-403', ...Array.from(loginSignals, code => 'br-' + code)]);
  return (code: string) => { if (allowed.has(code)) emit(code); };
}

type Dependencies = {
  window: Electron.BrowserWindow;
  games: GameSessions;
  sessions: LoginSessions;
  navigation: Navigation;
  binary: string;
  fixtureEntry?: string;
  changed: () => void;
  diagnostic?: (code: string) => void;
  report: (message: string) => void;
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
    try {
      const opened = page.open(saved, task.profile.slot);
      // The login page now owns this attempt. The queue can start another account
      // while this document is still waiting for the user or WebKit handoff.
      onWaitingForLogin();
      await opened;
    } finally {
      try { await page.close(); }
      finally { if (this.initialPages.get(saved.id) === page) this.initialPages.delete(saved.id); }
    }
  }

  async close() {
    await Promise.all([this.recovery.close(), ...Array.from(this.initialPages.values(), page => page.close())]);
  }

  private createPage(owner?: Task) {
    const { window, games, sessions, navigation, binary, report, fixtureEntry, changed } = this.deps;
    const fixture = fixtureEntry ? { fixture: fixtureEntry + (owner?.profileId ?? '') } : undefined;
    return new WebLogin(window, games, sessions, navigation, binary, report, fixture, changed, this.deps.diagnostic, () => window.focus(), !!owner);
  }
}
