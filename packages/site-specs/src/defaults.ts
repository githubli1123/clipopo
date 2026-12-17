export const DEFAULT_CHALLENGE_TITLE_PATTERNS: readonly string[] = [
  '请稍候',
  '安全验证',
  'Attention Required',
  'Just a moment',
  '请完成安全验证',
];

export const DEFAULT_CHALLENGE_HTML_PATTERNS: readonly string[] = [
  'challenge-platform',
  'cdn-cgi/chl',
  'cf-turnstile',
  'cf-chl',
];

export const DEFAULT_LOGIN_PATH_PREFIXES: readonly string[] = ['/login', '/signin', '/passport'];

export const DEFAULT_LOGIN_BODY_TEXTS: readonly string[] = [
  '小红书如何扫码',
  '手机号登录',
  '扫码登录',
];

export const DEFAULT_GATE_TIMINGS = {
  initialDocumentTimeoutMs: 12_000,
  humanGateTimeoutMs: 180_000,
  humanGatePollMs: 1_200,
  settleMaxAttempts: 30,
  settlePollMs: 400,
  defaultTransientGraceMs: 8_000,
} as const;
