import { msg } from '../../shared/i18n';

import type { core, SaveProof } from './client';

type Submission = {
  tabId: string;
  operationId: string;
  origin: string;
  username: string;
  password: string;
};
type Prompt = Submission & {
  expires: number;
  update: boolean;
  expected?: SaveProof;
  saveFailed?: boolean;
};
type Dependencies = {
  core: typeof core;
  isCurrent: (prompt: Submission) => boolean;
  paint: () => void;
  report: (message: string, kind?: 'info' | 'error') => void;
};

export class PasswordSave {
  private pending?: Prompt;
  private saving?: Prompt;

  constructor(private readonly deps: Dependencies) {}

  get operationId() { return this.pending?.operationId; }

  private current() {
    const item = this.pending;
    if (item && (item.expires <= Date.now() || !this.deps.isCurrent(item))) this.dismiss();
    return this.pending;
  }

  get prompt() {
    const item = this.current();
    return item?.expected ? item : undefined;
  }

  dismiss() { this.pending = undefined; }

  async submit(input: Submission) {
    const item: Prompt = { ...input, expires: Date.now() + 60_000, update: false };
    this.pending = item;
    this.deps.paint();
    try {
      const result = await this.deps.core('credentials.needsSave', input);
      if (this.current() !== item) return;
      if (!result.needed || !result.expected) this.dismiss();
      else {
        item.expected = result.expected;
        item.update = result.update === true;
      }
    } catch (error) {
      if (this.pending === item) this.dismiss();
      throw error;
    } finally {
      this.deps.paint();
    }
  }

  async save() {
    const item = this.prompt;
    if (!item?.expected) { this.deps.paint(); return; }
    if (this.saving === item) return;
    this.saving = item;
    try {
      const { operationId, origin, username, password, expected } = item;
      const result = await this.deps.core('credentials.stageSave', { operationId, origin, username, password, expected });
      if (this.current() !== item) return;
      if (result.status === 'saved' || result.status === 'unchanged') {
        this.dismiss();
        this.deps.report(msg('ui.password_saved'), 'info');
      } else {
        // Never rebase the old prompt on a new record or silently recreate it.
        this.dismiss();
        this.deps.report(msg('ui.password_save_conflict'));
      }
    } catch (error) {
      if (this.current() === item && error instanceof Error && error.message === msg('ui.invalid_response')) {
        this.dismiss();
        this.deps.report(msg('ui.password_save_conflict'));
      } else if (this.current() === item) {
        item.saveFailed = true;
        this.deps.report(msg('ui.password_not_saved_retry_or_skip_for'));
      }
    } finally {
      if (this.saving === item) this.saving = undefined;
      this.deps.paint();
    }
  }
}
