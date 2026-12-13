import { validLanguage } from '../i18n';
import { validCnEntry, validRegion, type AppState, type CenterCommand, type CredentialAddResult,
  type CredentialInfo, type Preferences, type Region } from '../model';
import { isCredentialInfo, isHostStatus, isObject, isPreferences, type HostStatus } from './common';

type CoreOnlyStatus = 'pending' | 'rejected' | 'interrupted';
type Item = { profileId: string; reason?: string } &
  ({ status: CoreOnlyStatus; accepted: false } | { status: HostStatus; accepted: true });
export type Batch = { id: string; items: Item[] };
type Profile = Omit<AppState['profiles'][number], 'serverNote'> & { serverNote?: string; deleting?: boolean; runtimeStatus?: Item['status'] | 'idle' };
export type Snapshot = {
  profiles: Profile[]; revision: number; preferences: Preferences & { autoClose?: boolean };
  batches: Batch[]; selectedByRegion: Partial<Record<Region, string>>; canCreateProfile: boolean;
  runtime?: { flash?: string; localizationActive?: boolean; assistsActive?: boolean; speedActive?: boolean };
  gameCache?: AppState['gameCache']; hostPID?: number; runningAccountCount?: number;
  reconciling?: boolean; centerIntent?: { id?: string; page?: string };
};
const isCoreOnly = (value: unknown): value is CoreOnlyStatus =>
  value === 'pending' || value === 'rejected' || value === 'interrupted';
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
function isBatch(value: unknown): value is Batch {
  if (!isObject(value) || !text(value.id) || !Array.isArray(value.items) || !value.items.length) return false;
  const seen = new Set<string>();
  for (const item of value.items as unknown[]) {
    if (!isObject(item) || typeof item.profileId !== 'string' || seen.has(item.profileId) ||
        (item.reason !== undefined && typeof item.reason !== 'string') ||
        !(isHostStatus(item.status) ? item.accepted === true : isCoreOnly(item.status) && item.accepted === false)) return false;
    seen.add(item.profileId);
  }
  return true;
}

function isProfile(p: unknown): p is Profile {
  return isObject(p) && text(p.id) && validRegion(p.region) && text(p.name) &&
    (p.serverNote === undefined || typeof p.serverNote === 'string') &&
    typeof p.identityNeedsConfirmation === 'boolean' && typeof p.cleanupStage === 'string' &&
    typeof p.deleteBlockedReason === 'string' && (p.deleting === undefined || typeof p.deleting === 'boolean') &&
    (p.cleanupStatus === null || p.cleanupStatus === 'pending' || p.cleanupStatus === 'deleting') &&
    (p.cacheBusy === undefined || typeof p.cacheBusy === 'boolean') &&
    (p.runtimeStatus === undefined || p.runtimeStatus === 'idle' || isHostStatus(p.runtimeStatus) || isCoreOnly(p.runtimeStatus));
}

export function isSnapshot(value: unknown): value is Snapshot {
  if (!isObject(value) || !isPreferences(value.preferences) || !count(value.revision) ||
      !Array.isArray(value.profiles) || !value.profiles.every(isProfile) ||
      !Array.isArray(value.batches) || !value.batches.every(isBatch) ||
      !isObject(value.selectedByRegion) || !Object.entries(value.selectedByRegion).every(([k, v]) => validRegion(k) && text(v)) ||
      typeof value.canCreateProfile !== 'boolean') return false;
  const { runtime, centerIntent, gameCache, reconciling, hostPID, runningAccountCount } = value;
  return (reconciling === undefined || typeof reconciling === 'boolean') &&
    (hostPID === undefined || count(hostPID)) && (runningAccountCount === undefined || count(runningAccountCount)) &&
    (runtime === undefined || (isObject(runtime) && (runtime.flash === undefined || typeof runtime.flash === 'string') &&
      ['localizationActive', 'assistsActive', 'speedActive'].every(key => runtime[key] === undefined || typeof runtime[key] === 'boolean'))) &&
    (centerIntent === undefined || (isObject(centerIntent) &&
      [centerIntent.id, centerIntent.page].every(v => v === undefined || typeof v === 'string'))) &&
    (gameCache === undefined || (Array.isArray(gameCache) && gameCache.every((entry: unknown) =>
      isObject(entry) && text(entry.profileId) && (entry.status === 'loading' || entry.status === 'clearing' ||
      (entry.status === 'ready' && count(entry.bytes)) || (entry.status === 'error' && typeof entry.error === 'string' &&
      (entry.errorAction === undefined || entry.errorAction === 'query' || entry.errorAction === 'clear'))))));
}

type ID = { id: string };
type Edit = { name: string; serverNote: string };
type Settings = Preferences & { autoClose: boolean };
type Patch = { [K in keyof Settings]: { key: K; value: Settings[K] } }[keyof Settings];
export type Mutations = {
  'preferences.patch': Patch; 'cache.clear': ID; 'catalog.select': ID; 'catalog.delete': ID;
  'catalog.create': Edit & { region: Region }; 'catalog.update': Edit & ID;
};
type MutationIdentity = { requestId: string; revision: number };
type CredentialInput = { username: string; password: string };
type Inputs = { [K in keyof Mutations]: Mutations[K] & MutationIdentity } & {
  snapshot: void; 'cache.query': void; 'about.open': void; 'update.check': void;
  'batch.start': { requestId: string; profileIds: string[] }; 'batch.get': ID;
  'credentials.metadata': void; 'credentials.reveal': ID; 'credentials.remove': ID;
  'credentials.addManual': CredentialInput & { siteId: string; expected?: ID & { version: string } };
  'credentials.edit': CredentialInput & ID & { origin: string; expectedVersion?: string };
};
export type CenterMethod = keyof Inputs;
export type NoPayload = { [K in CenterMethod]: Inputs[K] extends void ? K : never }[CenterMethod];
export type Payload<K extends CenterMethod> = Inputs[K];
const receipt = (v: unknown): v is ID => isObject(v) && text(v.id);
const addResult = (v: unknown): v is CredentialAddResult => isObject(v) &&
  (v.status === 'saved' || v.status === 'stale' || v.status === 'unchanged' ||
    (v.status === 'confirm-update' && text(v.id) && text(v.version)));
const validators = {
  snapshot: isSnapshot, 'cache.query': isSnapshot, 'cache.clear': isSnapshot, 'preferences.patch': isSnapshot,
  'about.open': isObject, 'update.check': isObject,
  'catalog.create': receipt, 'catalog.select': receipt, 'catalog.update': receipt, 'catalog.delete': receipt,
  'batch.start': isBatch,
  'batch.get': (v: unknown): v is { found: false } | { found: true; batch: Batch } =>
    isObject(v) && (v.found === false || (v.found === true && isBatch(v.batch))),
  'credentials.metadata': (v: unknown): v is { records: CredentialInfo[] } =>
    isObject(v) && Array.isArray(v.records) && v.records.every(isCredentialInfo),
  'credentials.reveal': (v: unknown): v is { password: string } => isObject(v) && typeof v.password === 'string',
  'credentials.addManual': addResult,
  'credentials.edit': (v: unknown): v is { status: 'saved' | 'unchanged' } =>
    isObject(v) && (v.status === 'saved' || v.status === 'unchanged'),
  'credentials.remove': isObject,
} satisfies Record<CenterMethod, (v: unknown) => boolean>;
type Guarded<F> = F extends (value: unknown) => value is infer T ? T : never;
export type CenterResult<K extends CenterMethod> = Guarded<typeof validators[K]>;
export function validReply<K extends CenterMethod>(key: K, value: unknown): value is CenterResult<K> {
  return validators[key](value);
}

export function isCenterCommand(input: unknown): input is CenterCommand {
  if (!isObject(input)) return false;
  switch (input.type) {
    case 'new': case 'profile-start': case 'home': case 'mute': case 'settings': case 'profiles-picker':
    case 'profiles-close-picker': case 'profiles-retry': case 'open-github': case 'check-update': case 'cache-query': return true;
    case 'profiles-all': case 'profiles-clear': return true;
    case 'profile-open': case 'profile-select': case 'profile-toggle': case 'profile-delete': case 'cache-clear': return text(input.id);
    case 'profile-create': case 'profile-update':
      return (input.type === 'profile-create' || text(input.id)) && typeof input.name === 'string' && typeof input.serverNote === 'string';
    case 'overlay': return typeof input.shown === 'boolean';
    case 'region': return validRegion(input.value);
    case 'language': return validLanguage(input.value);
    case 'cn-entry': return validCnEntry(input.value);
    case 'quality': return input.value === 'low' || input.value === 'medium' || input.value === 'high';
    case 'theme': return input.value === 'system' || input.value === 'light' || input.value === 'dark';
    case 'flash': return input.version === '31' || input.version === '34';
    case 'lobby-motion': case 'localization': case 'assists': case 'game-speed': return typeof input.value === 'boolean';
    default: return false;
  }
}
