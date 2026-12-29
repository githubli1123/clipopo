import { describe, expect, it } from 'vitest';
import { resolveEgressProxy } from './proxy-resolver.js';

describe('resolveEgressProxy', () => {
  it('returns direct connection without proxy when mode is direct', () => {
    const res = resolveEgressProxy(
      { mode: 'direct', proxyGroup: null },
      { defaultProxyUrl: 'http://user:pass@proxy.example.com:8080', proxyGroups: {} },
    );
    expect(res.mode).toBe('direct');
    expect(res.proxy).toBeUndefined();
    expect(res.redactedServer).toBeNull();
  });

  it('selects named proxyGroup over default and redacts credentials in redactedServer', () => {
    const res = resolveEgressProxy(
      { mode: 'residential_proxy', proxyGroup: 'cn_res' },
      {
        defaultProxyUrl: 'http://fallback:pw@default.example.com:8080',
        proxyGroups: {
          cn_res: 'socks5://alice:s3cr%40t@cn.proxy.example.com:1080',
        },
      },
    );
    expect(res.mode).toBe('residential_proxy');
    expect(res.proxy).toEqual({
      server: 'socks5://cn.proxy.example.com:1080',
      username: 'alice',
      password: 's3cr@t',
    });
    expect(res.redactedServer).toBe('socks5://cn.proxy.example.com:1080');
  });

  it('fails closed when residential_proxy is requested without a configured endpoint', () => {
    expect(() =>
      resolveEgressProxy(
        { mode: 'residential_proxy', proxyGroup: 'cn_res' },
        { defaultProxyUrl: undefined, proxyGroups: {} },
      ),
    ).toThrow(/Residential proxy required/);
  });
});
