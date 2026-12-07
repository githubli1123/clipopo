export type SyncPolicy = 'inherit' | 'local_only' | 'cloud_sync';

export type EffectiveSyncPolicy = 'local_only' | 'cloud_sync';

export type SyncStatus =
  'local' | 'pending_upload' | 'synced' | 'conflict' | 'pending_cloud_revoke' | 'deleted';

export function resolveEffectiveSyncPolicy(
  itemPolicy: SyncPolicy,
  defaultPolicy: EffectiveSyncPolicy,
): EffectiveSyncPolicy {
  switch (itemPolicy) {
    case 'inherit':
      return defaultPolicy;
    case 'local_only':
      return 'local_only';
    case 'cloud_sync':
      return 'cloud_sync';
  }
}
