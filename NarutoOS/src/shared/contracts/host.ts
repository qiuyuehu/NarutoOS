import { validRegion, type Preferences, type Region } from '../model';
import { isHostStatus, isObject, isPreferences, type HostStatus } from './common';

export type Profile = {
  id: string; region: Region; slot: number; generation: number; name: string;
  deleting?: boolean; deleteRequest?: string;
};
export type Deletion = Profile & { deleting: true; deleteRequest: string };
export type DeletionResult = { id: string; requestId: string; ok: boolean };
type TaskIdentity = { operationId: string; profileId: string; generation: number; batchId?: string };
export type PendingTask = TaskIdentity & { profile: Profile; status: 'pending' };
export type TaskReport = Readonly<TaskIdentity & { status: HostStatus }>;
export type TaskAck = TaskReport & { instance: string; status: 'closed' | 'cancelled' };
export type GameCacheJob = {
  requestId: string; profileId: string; region: Region; slot: number; action: 'query' | 'clear'; clearLoginSession?: boolean;
};
export type GameCacheResult = { loginSessionCleared?: true } & (
  | { requestId: string; ok: true; bytes: number; failureStage?: never }
  | { requestId: string; ok: false; failureStage: 'clear' | 'session' | 'size'; bytes?: never });

export type HostRuntime = {
  preferences: Preferences; localizationActive: boolean; assistsEnabled: boolean; assistsActive: boolean;
  speedActive: boolean; rate?: number; assists: object | null; flash: '31' | '34'; loginOperation: object | null;
  slotDiscovery: 'idle' | 'pending' | 'ready' | 'failed'; slots: string[];
};
type Heartbeat = {
  pid: number; instance: string; windowShown: boolean;
  cacheResults: GameCacheResult[]; cacheActiveClears: string[];
};
export type GamePoll = Heartbeat & {
  cacheOnly?: false; stopping: boolean; tasks: readonly TaskReport[]; runtime?: HostRuntime;
  deletionResults: DeletionResult[];
};
export type CachePoll = Heartbeat & {
  cacheOnly: true; windowShown: false; tasks: []; runtime: { cacheOnly: true; windowCount: number };
};
export type HostSnapshot = { profiles: Profile[]; preferences: Preferences };
export type GameReply = HostSnapshot & {
  tasks: PendingTask[]; taskAcks?: TaskAck[]; discoverSlots?: boolean; deletions?: Deletion[]; cacheJobs?: GameCacheJob[];
};
export type CacheReply = { cacheJobs: GameCacheJob[]; openGameHost: boolean };

export const nonempty = (input: unknown): input is string => typeof input === 'string' && input.length > 0;
const positive = (input: unknown): input is number => typeof input === 'number' && Number.isSafeInteger(input) && input > 0;
const uuid = (value: unknown) => nonempty(value) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const slotId = (input: unknown) => nonempty(input) && /^(br|cn)-[1-9]\d*$/.test(input);
const partition = (value: Record<string, unknown>, id: unknown) =>
  validRegion(value.region) && positive(value.slot) && id === value.region + '-' + value.slot;

export function isCacheRequestId(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(input);
}
export function isGameCacheJob(input: unknown): input is GameCacheJob {
  return isObject(input) && isCacheRequestId(input.requestId) && partition(input, input.profileId) &&
    (input.action === 'query' || input.action === 'clear') &&
    (input.clearLoginSession === undefined || (input.clearLoginSession === false || input.action === 'clear' && input.clearLoginSession === true));
}
export function isGameCacheResult(input: unknown): input is GameCacheResult {
  return isObject(input) && isCacheRequestId(input.requestId) &&
    (input.loginSessionCleared === undefined || input.loginSessionCleared === true && (input.ok === true || input.failureStage === 'size')) &&
    (input.ok === true ? (input.bytes === 0 || positive(input.bytes)) && input.failureStage === undefined :
      input.ok === false && input.bytes === undefined && (input.failureStage === 'clear' || input.failureStage === 'session' || input.failureStage === 'size'));
}

function isProfile(value: unknown): value is Profile {
  return isObject(value) && partition(value, value.id) && positive(value.generation) &&
    nonempty(value.name) && !!value.name.trim() && (value.deleting === undefined || typeof value.deleting === 'boolean') &&
    (value.deleteRequest === undefined && !value.deleting || uuid(value.deleteRequest));
}
function isTask(value: Record<string, unknown>) {
  return nonempty(value.operationId) && slotId(value.profileId) && positive(value.generation) &&
    (value.batchId === undefined || nonempty(value.batchId));
}
export function isTaskReport(value: unknown): value is TaskReport {
  return isObject(value) && isTask(value) && isHostStatus(value.status) &&
    uuid(value.operationId) && (value.batchId === undefined || uuid(value.batchId));
}
export function isTaskAck(value: unknown): value is TaskAck {
  return isObject(value) && nonempty(value.instance) && isTask(value) &&
    (value.status === 'closed' || value.status === 'cancelled');
}
export function isHostSnapshot(value: unknown): value is HostSnapshot & Record<string, unknown> {
  return isObject(value) && isPreferences(value.preferences) && Array.isArray(value.profiles) &&
    value.profiles.every(isProfile) && new Set(value.profiles.map(profile => profile.id)).size === value.profiles.length;
}
export function isGameReply(value: unknown): value is GameReply {
  if (!isHostSnapshot(value) || !isObject(value) || !Array.isArray(value.tasks)) return false;
  const profiles = new Map(value.profiles.map(profile => [profile.id, profile]));
  return value.tasks.every((task: unknown) => {
    if (!isObject(task) || !isTask(task) || !uuid(task.operationId) || (task.batchId !== undefined && !uuid(task.batchId)) ||
        task.status !== 'pending' || !isProfile(task.profile)) return false;
    const current = profiles.get(task.profile.id);
    return current && !current.deleting && !task.profile.deleting && task.profile.id === task.profileId &&
      task.generation === task.profile.generation && current.generation === task.generation;
  }) && (value.taskAcks === undefined || Array.isArray(value.taskAcks) && value.taskAcks.every((ack: unknown) => isTaskAck(ack) && uuid(ack.operationId))) &&
    (value.discoverSlots === undefined || typeof value.discoverSlots === 'boolean') &&
    (value.cacheJobs === undefined || Array.isArray(value.cacheJobs) && value.cacheJobs.every(isGameCacheJob)) &&
    (value.deletions === undefined || Array.isArray(value.deletions) && value.deletions.every((item: unknown) => {
      if (!isProfile(item) || !item.deleting) return false;
      const current = profiles.get(item.id);
      return current?.deleting && current.generation === item.generation && current.deleteRequest === item.deleteRequest;
    }));
}
export function isCacheReply(value: unknown): value is CacheReply {
  return isObject(value) && Array.isArray(value.cacheJobs) && value.cacheJobs.every(isGameCacheJob) &&
    typeof value.openGameHost === 'boolean' && value.tasks === undefined;
}

// The Host emits full reports. Core alone decodes v1 reports without a generation.
export function validPoll(value: unknown) {
  if (!isObject(value) || !positive(value.pid) || value.pid < 2 || value.pid > 0x7fffffff || !nonempty(value.instance) ||
      typeof value.windowShown !== 'boolean' || !Array.isArray(value.tasks) || !value.tasks.every(isTaskReport) ||
      new Set(value.tasks.map(task => task.operationId)).size !== value.tasks.length ||
      !Array.isArray(value.cacheResults) || !value.cacheResults.every(isGameCacheResult) ||
      !Array.isArray(value.cacheActiveClears) || !value.cacheActiveClears.every(slotId)) return false;
  if (value.cacheOnly === true) {
    return value.tasks.length === 0 && !value.windowShown && value.deletionResults === undefined &&
      isObject(value.runtime) && value.runtime.cacheOnly === true && Number.isSafeInteger(value.runtime.windowCount);
  }
  return (value.cacheOnly === undefined || value.cacheOnly === false) && typeof value.stopping === 'boolean' &&
    (value.runtime === undefined || isObject(value.runtime) && Array.isArray(value.runtime.slots) &&
      value.runtime.slots.every(slot => typeof slot === 'string')) &&
    Array.isArray(value.deletionResults) && value.deletionResults.every((result: unknown) =>
      isObject(result) && slotId(result.id) && uuid(result.requestId) && typeof result.ok === 'boolean');
}
