import { throwAppError, type ClipJobEgress } from '@clipopo/shared';

export interface ResolvedPlaywrightProxy {
  readonly server: string;
  readonly username?: string;
  readonly password?: string;
}

export interface EgressResolution {
  readonly mode: ClipJobEgress['mode'];
  readonly proxyGroup: string | null;
  readonly proxy: ResolvedPlaywrightProxy | undefined;
  readonly redactedServer: string | null;
}

export interface EgressProxyConfig {
  readonly defaultProxyUrl: string | undefined;
  readonly proxyGroups: Readonly<Record<string, string>>;
}

function parseProxyUrl(rawUrl: string): {
  readonly proxy: ResolvedPlaywrightProxy;
  readonly redactedServer: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throwAppError('INTERNAL_ERROR', 'Configured residential proxy URL is invalid', {
      retryable: false,
    });
  }
  const protocol = parsed.protocol.toLowerCase();
  if (
    protocol !== 'http:' &&
    protocol !== 'https:' &&
    protocol !== 'socks5:' &&
    protocol !== 'socks5h:'
  ) {
    throwAppError('INTERNAL_ERROR', 'Unsupported residential proxy protocol', {
      retryable: false,
    });
  }
  const server = `${protocol}//${parsed.host}`;
  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  return {
    proxy: {
      server,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    },
    redactedServer: server,
  };
}

export function resolveEgressProxy(
  egress: ClipJobEgress,
  config: EgressProxyConfig,
): EgressResolution {
  if (egress.mode === 'direct') {
    return {
      mode: 'direct',
      proxyGroup: null,
      proxy: undefined,
      redactedServer: null,
    };
  }

  const groupUrl = egress.proxyGroup ? config.proxyGroups[egress.proxyGroup] : undefined;
  const selectedUrl = groupUrl ?? config.defaultProxyUrl;
  if (!selectedUrl) {
    throwAppError(
      'INTERNAL_ERROR',
      `Residential proxy required by site egress policy (${egress.proxyGroup ?? 'default'}) is not configured`,
      { retryable: true },
    );
  }

  const { proxy, redactedServer } = parseProxyUrl(selectedUrl);
  return {
    mode: 'residential_proxy',
    proxyGroup: egress.proxyGroup,
    proxy,
    redactedServer,
  };
}
