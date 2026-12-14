import { BriefNotice } from './brief-notice';
import { messageCode, msg, pluralMessage } from '../../shared/i18n';
import type { LaunchState } from '../../shared/model';

import type { Batch, CenterResult, Payload } from '../../shared/contracts/center';

type Intent = { id: string; ids: string[] };
type Dependencies = {
  request: <K extends 'batch.start' | 'batch.get'>(command: K, payload: Payload<K>) => Promise<CenterResult<K>>;
  requestUUID: () => string;
  emit: () => void;
  profileName: (id: string) => string;
  removeFromSelection: (ids: string[]) => void;
};

// Core rejects these before creating the requested batch. A read failure or
// lost response can still mask an existing receipt and must follow lookup.
const explicitRefusals = new Set([
  'error.hostStopping',
  'ui.host_identity_or_window_is_not_ready',
  'ui.invalid_launch_parameters_or_reconciliation_state',
  'ui.request_id_was_reused',
  'update.in_progress'
]);

function matches(batch: Batch | undefined, intent: Intent): batch is Batch {
  return batch?.id === intent.id && batch.items.length === intent.ids.length &&
    batch.items.every((item, i) => item.profileId === intent.ids[i]);
}

// A Core receipt and takeover by the game host are separate events. The former
// resolves the request ID, while pending items still prevent a duplicate launch.
export class LaunchRequests {
  private busy = false;
  private phase: LaunchState['phase'] = 'idle';
  private notice = '';
  private latest?: Intent;
  private unresolved?: Intent;
  private pending = new Map<string, string[]>();
  private querying = new Set<string>();

  private success = new BriefNotice(() => this.deps.emit());
  private acknowledged?: string;

  constructor(private readonly deps: Dependencies) {}

  dismissSuccess() { this.success.clear(); }

  view(selectedIds: string[], reconciling: boolean, profiles: { id: string; runtimeStatus?: string }[]): LaunchState {
    // On a fresh WebView the pending batch may already be outside the bounded
    // receipt window, while the profile still reports its current task.
    const pending = new Set([...this.pending.values()].flat());
    for (const profile of profiles) if (profile.runtimeStatus === 'pending') pending.add(profile.id);
    const pendingIds = [...pending];
    const waiting = selectedIds.some(id => pendingIds.includes(id));
    const success = !this.busy && !reconciling && !waiting ? this.success.phase : undefined;
    return {
      success,
      phase: this.busy ? 'submitting' : this.phase,
      requestId: this.latest?.id,
      blocked: this.busy || reconciling,
      selectedIds, pendingIds,
      notice: this.busy ? msg('ui.starting_selected_accounts') :
        reconciling ? msg('ui.host_identity_or_window_is_not_ready') :
        (success ? pluralMessage('launch.started', this.latest!.ids.length) : this.notice) || (waiting ? msg('ui.the_previous_batch_is_still_starting_try') : '')
    };
  }

  get needsObservation() {
    return this.busy || !!this.unresolved || this.pending.size > 0 || this.querying.size > 0;
  }

  observe(batches: Batch[]) {
    for (const batch of batches) {
      if (this.latest && matches(batch, this.latest)) this.receive(batch);
      else this.trackPending(batch);
    }
    // Snapshots are bounded. An older pending receipt that falls out of the
    // window must be checked independently before unlocking its accounts.
    for (const [id, ids] of this.pending) {
      if (!batches.some(batch => batch.id === id) && !this.querying.has(id)) void this.refreshPending(id, ids);
    }
  }

  private async refreshPending(id: string, ids: string[]) {
    this.querying.add(id);
    try {
      const result = await this.deps.request('batch.get', { id });
      if (!result.found) return;
      const batch = result.batch;
      if (this.pending.get(id) !== ids || batch.id !== id ||
          !ids.every(profileId => batch.items.some(item => item.profileId === profileId))) return;
      if (this.latest && matches(batch, this.latest)) this.receive(batch);
      else this.trackPending(batch);
      this.deps.emit();
    } catch {
      // An unavailable receipt is still pending. The next snapshot retries it.
    } finally {
      this.querying.delete(id);
    }
  }

  private trackPending(batch: Batch) {
    const ids = batch.items.filter(item => item.status === 'pending' && !item.accepted).map(item => item.profileId);
    if (ids.length) this.pending.set(batch.id, ids);
    else this.pending.delete(batch.id);
  }

  private receive(batch: Batch) {
    this.trackPending(batch);
    const firstReceipt = this.unresolved?.id === batch.id;
    this.unresolved = undefined;
    const rejected = batch.items.filter(item => item.status === 'rejected');
    const failed = batch.items.filter(item => item.status === 'failed' || item.status === 'interrupted');
    const accepted = batch.items.filter(item => item.accepted && !['failed', 'cancelled', 'closed'].includes(item.status)).length;
    const complete = accepted === batch.items.length;
    if (!complete) this.dismissSuccess();
    if (rejected.length) {
      this.phase = rejected.length === batch.items.length ? 'rejected' : 'partial';
      if (firstReceipt && this.phase === 'partial') {
        this.deps.removeFromSelection(batch.items.filter(item => item.status !== 'rejected').map(item => item.profileId));
      }
      const details = rejected.map(item => {
        const reason = item.reason === 'unknown-profile' ? msg('ui.profile_missing_or_being_cleaned_up') :
          item.reason || msg('ui.request_not_accepted');
        return `${this.deps.profileName(item.profileId)}（${reason}）`;
      });
      const progress = this.pending.has(batch.id) ? msg('ui.starting_selected_accounts') :
        accepted ? pluralMessage('launch.started', accepted) : '';
      this.notice = [progress, msg('launch.rejected', { details: details.join(' · ') })].filter(Boolean).join(' · ');
    } else if (this.pending.has(batch.id)) {
      this.phase = 'pending';
      this.notice = msg('ui.starting_selected_accounts');
    } else if (batch.items.every(item => item.accepted)) {
      this.phase = 'accepted';
      this.notice = '';
      if (complete && batch.items.length > 1 && this.acknowledged !== batch.id) {
        this.acknowledged = batch.id;
        this.success.show();
      }
    } else {
      this.phase = 'failed';
      this.notice = failed.length ? '' : msg('ui.launch_request_incomplete_please_retry');
    }
    if (failed.length) {
      const details = failed.map(item => [this.deps.profileName(item.profileId), item.reason].filter(Boolean).join(' · '));
      this.notice = [this.notice, msg('launch.failed_accounts', { details: details.join(' · ') })].filter(Boolean).join(' · ');
    }
  }

  private async lookup(intent: Intent) {
    const receipt = await this.deps.request('batch.get', { id: intent.id });
    // Center may have delivered a newer snapshot while the query was in flight.
    if (this.unresolved !== intent) return true;
    if (receipt.found === false) return false;
    if (!receipt.found || !matches(receipt.batch, intent)) throw new Error(msg('launch.unknown'));
    this.receive(receipt.batch);
    return true;
  }

  async submit(ids: string[], stillSelected: () => boolean): Promise<boolean> {
    if (this.busy || !ids.length || !stillSelected()) return false;
    this.dismissSuccess();
    this.busy = true;
    this.deps.emit();
    try {
      const previous = this.unresolved;
      const same = previous && ids.length === previous.ids.length && ids.every(id => previous.ids.includes(id));
      if (previous && await this.lookup(previous)) {
        // A retry of a lost reply is satisfied by the existing receipt. If the
        // selection overlaps, let the user review it before creating new work.
        if (ids.some(id => previous.ids.includes(id))) return this.phase === 'accepted' && !!same;
      }
      if (!stillSelected()) return false;
      const intent = same && previous ? previous : { id: this.deps.requestUUID(), ids };
      this.dismissSuccess();
      this.latest = this.unresolved = intent;
      try {
        const batch = await this.deps.request('batch.start', { requestId: intent.id, profileIds: intent.ids });
        if (this.unresolved === intent) {
          if (!matches(batch, intent)) throw new Error(msg('launch.unknown'));
          this.receive(batch);
        }
      } catch (error) {
        if (this.unresolved === intent) {
          if (explicitRefusals.has(messageCode(error))) {
            this.unresolved = undefined;
            this.phase = 'failed';
            this.notice = error instanceof Error ? error.message : msg('ui.request_not_accepted');
          } else if (!await this.lookup(intent)) {
            // Older peers may have committed a request before discovering
            // that the response would not fit. Check its ID before refusing.
            if (messageCode(error) === 'ui.message_too_large') {
              this.unresolved = undefined;
              this.phase = 'failed';
              this.notice = msg('ui.message_too_large');
            } else {
              this.phase = 'unknown';
              this.notice = msg('launch.unknown');
            }
          }
        }
      }
      return this.phase === 'accepted';
    } catch {
      if (this.unresolved) {
        this.phase = 'unknown';
        this.notice = msg('launch.unknown');
      }
      return false;
    } finally {
      this.busy = false;
      this.deps.emit();
    }
  }
}
