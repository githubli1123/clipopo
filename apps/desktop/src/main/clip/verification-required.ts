import type { ClipJobGateReason } from '@clipopo/shared';

export class VerificationRequired extends Error {
  constructor(
    readonly gateReason: ClipJobGateReason,
    readonly title: string,
  ) {
    super('页面需要人工验证');
  }
}
