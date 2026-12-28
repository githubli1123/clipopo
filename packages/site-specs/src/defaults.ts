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

export const DEFAULT_LOGIN_PATH_PREFIXES: readonly string[] = [
  '/login',
  '/signin',
  '/passport',
  '/i/flow/login',
  '/auth/login',
  '/account/login',
];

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
  totalCaptureDeadlineMs: 20_000,
  hydrationDeadlineMs: 12_000,
  fastSsrConfirmMs: 180,
  specReadyConfirmMs: 180,
  quiescenceWindowMs: 450,
  quiescencePollMs: 120,
  nudgeWaitMs: 800,
  staleRequestExemptMs: 4_000,
  scrollBudgetMs: 6_000,
  scrollMaxWaves: 4,
  scrollMaxTotalPx: 16_000,
  scrollWaveQuiescenceMs: 350,
  scrollWaveMaxWaitMs: 1_500,
  scrollMinHeightDeltaPx: 80,
  postScrollQuiescenceMs: 300,
  postScrollMaxWaitMs: 2_000,
} as const;
