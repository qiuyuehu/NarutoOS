import { ENTRY_URL } from '../shared/model';

const internalHosts = ['naruto.narutowebgame.com', 'naruto.oasgames.com', 'passport.oasgames.com', 'passport.narutowebgame.com'];
const gameServerHost = /^(?:s\d+-naruto(?:pt|br)?|naruto-(?:pt|br)(?:-s?\d+)?)\.oasgames\.com$/;
export function webURL(value: string): URL | null {
  try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null; }
  catch { return null; }
}
export function brazilGameEntry(value: string): boolean {
  const url = webURL(value);
  return url?.protocol === 'https:' && !url.port && gameServerHost.test(url.hostname);
}
export function internalURL(value: string): boolean {
  const url = webURL(value);
  if (!url) return false;
  // Game servers use sNN-naruto and naruto-pt server hostnames. Do not allow unrelated OAS games.
  return internalHosts.includes(url.hostname) ||
    gameServerHost.test(url.hostname);
}
export { ENTRY_URL };
