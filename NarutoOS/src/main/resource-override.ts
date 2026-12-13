import type { ResourceOverrideSource } from './resource-bridge-diagnostics';

export type ResourceOverride = { url: string; bytes: Buffer; contentType: string; baseSha256?: string; source?: ResourceOverrideSource;
  hudLocal?: { cacheHit: boolean; timings: Record<string, number> } };
export type ResourceOverrideStatus = 'pending' | 'verified' | 'mismatch';
