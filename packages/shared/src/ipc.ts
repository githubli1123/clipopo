export const IPC_CHANNELS = {
  SYSTEM_HEALTH: 'clipopo:system:health',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export interface SystemHealth {
  readonly status: 'ok';
  readonly platform: 'desktop' | 'server';
  readonly timestamp: string;
  readonly coreVersion: string;
}
