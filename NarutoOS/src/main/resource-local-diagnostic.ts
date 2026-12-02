import type { ResourceOverrideSource } from './resource-bridge-diagnostics';

export type ResourceLocalDiagnostic = Partial<ResourceOverrideSource> & {
  moduleId: string;
  target?: string;
  state: 'accepted' | 'unavailable' | 'conflict';
  reason?: string;
  occupiedBy?: string;
};

export function resourceDiagnosticIdentifier(value: string | undefined) {
  return value && /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : undefined;
}

export function resourceDiagnosticTarget(value: string) {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && /\.swf$/i.test(url.pathname)) {
      return url.origin + url.pathname;
    }
  } catch { /* Invalid targets cannot enter the summary. */ }
  return undefined;
}

export function localResourceError(error: unknown) {
  if (error instanceof SyntaxError) return '清单 JSON 无效';
  const message = error instanceof Error ? error.message : String(error);
  const code = /^(E[A-Z]+):/.exec(message)?.[1];
  if (code) return code;
  if (message === 'Invalid URL') return '资源 URL 无效';
  // Validation errors use fixed messages. Filesystem and parser errors can
  // include installation paths and untrusted manifest contents.
  if (/^[\u3400-\u9fff A-Z0-9-]+$/.test(message) ||
    /^汉化资源(?:清单不匹配|与清单不一致)：naruto-[a-z0-9-]+$/.test(message)) return message;
  return '读取或校验失败';
}
