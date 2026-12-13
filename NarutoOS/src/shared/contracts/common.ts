import { validLanguage } from '../i18n';
import { validCnEntry, validRegion, type CredentialInfo, type Preferences } from '../model';

const hostStatuses = ['queued', 'login-required', 'loading', 'ready', 'failed', 'cancelled', 'closed'] as const;
export type HostStatus = typeof hostStatuses[number];
export const isHostStatus = (value: unknown): value is HostStatus => hostStatuses.some(status => status === value);
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isCredentialInfo(value: unknown): value is CredentialInfo {
  return isObject(value) && typeof value.id === 'string' && typeof value.origin === 'string' &&
    typeof value.username === 'string' && typeof value.updatedAt === 'string' && !('password' in value) &&
    (value.version === undefined || typeof value.version === 'string');
}

const color = (value: unknown) => value === null || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value));
export function isPreferences(value: unknown): value is Preferences & { autoClose?: boolean } {
  return isObject(value) && validLanguage(value.language) && validRegion(value.region) && validCnEntry(value.cnEntry) &&
    (value.flash === '31' || value.flash === '34') &&
    (value.quality === 'low' || value.quality === 'medium' || value.quality === 'high') &&
    (value.theme === 'system' || value.theme === 'light' || value.theme === 'dark') &&
    color(value.titleBarColor) && color(value.lobbyBackground) &&
    typeof value.gameSpeedRate === 'number' && Number.isInteger(value.gameSpeedRate) &&
    value.gameSpeedRate >= 1 && value.gameSpeedRate <= 10 &&
    (value.autoClose === undefined || typeof value.autoClose === 'boolean') &&
    ['muted', 'localization', 'assistsEnabled', 'lobbyMotion', 'gameSpeed'].every(key => typeof value[key] === 'boolean');
}
