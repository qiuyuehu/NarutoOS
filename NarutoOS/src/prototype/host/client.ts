import crypto from 'crypto';
import { msg } from '../../shared/i18n';
import { isCredentialInfo, isObject } from '../../shared/contracts/common';
import {
  isCacheReply, isGameReply, isHostSnapshot, validPoll, nonempty,
  type CachePoll, type CacheReply, type GamePoll, type GameReply, type HostSnapshot,
} from '../../shared/contracts/host';
import type { CredentialInfo } from '../../shared/model';
import { requestCore } from '../core-transport.cjs';

export const root = process.env.NARUTO_C_ROOT!;
export const project = process.env.NARUTO_C_PROJECT!;
const token = process.env.NARUTO_C_TOKEN!;

type Login = { operationId: string; origin: string };
type Password = { username: string; password: string };
export type SaveProof = { nonce: string; binding: string; expires: number } &
  ({ absent: true } | { id: string; version: string });
export type HandoffPhase = 'confirming' | 'cancelled' | 'saving' | 'save-failed';
type Commands = {
  snapshot: [Record<string, never>, HostSnapshot];
  'center.ensure': [{ page?: 'settings' }, HostSnapshot];
  'host.speedRate': [{ rate: number }, HostSnapshot];
  'host.closed': [{ instance: string }, Record<string, never>];
  'host.updateHandoff': [{ instance: string; state: HandoffPhase }, Record<string, never>];
  'credentials.list': [Login, { records: CredentialInfo[]; offerId: string }];
  'credentials.select': [Login & { id: string; offerId: string }, Password];
  'credentials.needsSave': [Login & Password & { tabId: string }, { needed: boolean; update: boolean; expected: SaveProof }];
  'credentials.stageSave': [Login & Password & { expected: SaveProof }, { status: 'saved' | 'unchanged' | 'stale' }];
};
type Call = { [K in keyof Commands]: [K, Commands[K][0]] }[keyof Commands] |
  ['snapshot'] | ['host.poll', GamePoll] | ['host.poll', CachePoll];

function isProof(value: unknown): value is SaveProof {
  return isObject(value) && nonempty(value.nonce) && nonempty(value.binding) && Number.isSafeInteger(value.expires) &&
    (value.absent === true ? value.id === undefined && value.version === undefined :
      value.absent === undefined && nonempty(value.id) && nonempty(value.version));
}

const empty = (value: unknown): value is Record<string, never> => isObject(value) && !Object.keys(value).length;
const responses: { [K in keyof Commands]: (value: unknown) => value is Commands[K][1] } = {
  snapshot: isHostSnapshot,
  'center.ensure': isHostSnapshot,
  'host.speedRate': isHostSnapshot,
  'host.closed': empty,
  'host.updateHandoff': empty,
  'credentials.list': (value): value is Commands['credentials.list'][1] => isObject(value) && nonempty(value.offerId) &&
    Array.isArray(value.records) && value.records.every(isCredentialInfo),
  'credentials.select': (value): value is Password => isObject(value) && nonempty(value.username) && nonempty(value.password),
  'credentials.needsSave': (value): value is Commands['credentials.needsSave'][1] =>
    isObject(value) && typeof value.needed === 'boolean' && typeof value.update === 'boolean' && isProof(value.expected) &&
    value.update === ('id' in value.expected),
  'credentials.stageSave': (value): value is Commands['credentials.stageSave'][1] =>
    isObject(value) && (value.status === 'saved' || value.status === 'unchanged' || value.status === 'stale'),
};

export function core(command: 'host.poll', payload: CachePoll): Promise<CacheReply>;
export function core(command: 'host.poll', payload: GamePoll): Promise<GameReply>;
export function core(command: 'snapshot'): Promise<HostSnapshot>;
export function core<K extends keyof Commands>(command: K, payload: Commands[K][0]): Promise<Commands[K][1]>;
export async function core(...args: Call): Promise<unknown> {
  const [command, payload = {}] = args;
  const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);
  const socket = `/tmp/naruto-c-${process.getuid!()}-${hash}.sock`;
  const send = (body: object) => requestCore(socket, { v: 1, role: 'host', token, command, payload: body }, { msg });
  const invalid = () => new Error(msg('ui.invalid_response'));
  if (args[0] !== 'host.poll') {
    if (!Object.prototype.hasOwnProperty.call(responses, command)) throw new Error(msg('ui.command_or_role_is_not_available'));
    const value = await send(payload);
    if (!responses[args[0]](value)) throw invalid();
    return value;
  }
  const poll = args[1];
  if (!validPoll(poll)) throw invalid();
  let reply: unknown;
  try { reply = await send(poll); }
  catch (error) {
    // Retry only a local size refusal before a single byte went on the wire.
    const runtime = !poll.cacheOnly && poll.runtime;
    if (!isObject(error) || !error.unsent || !runtime || !runtime.slots.length) throw error;
    reply = await send({ ...poll, runtime: { ...runtime, slotDiscovery: 'failed', slots: [] } });
  }
  if (poll.cacheOnly ? !isCacheReply(reply) : !isGameReply(reply)) throw invalid();
  return reply;
}
