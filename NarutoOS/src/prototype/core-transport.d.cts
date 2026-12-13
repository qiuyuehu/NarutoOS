export const REQUEST_LIMIT: number;
export const RESPONSE_LIMIT: number;
export function decodeJSON(bytes: Buffer): unknown;
export function requestCore(
  socketPath: string,
  request: { v: 1; role: 'host' | 'center'; token: string; command: string; payload: object },
  options?: { timeout?: number; msg?: (key: string) => string }
): Promise<unknown>;
export function mayStartCore(error: unknown, tokenFile?: string, socketPath?: string): boolean;
