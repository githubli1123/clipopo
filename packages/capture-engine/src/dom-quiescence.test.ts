import { matchSiteSpecForCapture } from '@clipopo/site-specs';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import {
  buildDomActivityScript,
  buildLightNudgeScript,
  buildProbeScript,
  buildTrafficScrollResetScript,
  buildTrafficScrollStepScript,
  runDomActivitySensor,
  runLightNudge,
  runPageProbe,
  runTrafficScrollReset,
  runTrafficScrollStep,
  type ProbeScriptConfig,
} from './index.js';

function createGenericProbeConfig(): ProbeScriptConfig {
  return {
    specId: 'generic',
    readySelectors: ['article', 'main', '[role="main"]'],
    minReadyTextLength: 40,
    transientPathPrefixes: [],
    softModalCloseSelectors: [],
    softModalContainerSelectors: [],
    hardLoginPathPrefixes: ['/login', '/signin', '/passport', '/i/flow/login'],
    hardLoginSelectors: [],
    hardLoginTexts: [],
    challengeTitlePatterns: ['Just a moment'],
    challengeHtmlPatterns: ['cf-turnstile'],
    allowTransientWait: false,
  };
}

describe('@clipopo/capture-engine SPA visibility, quiescence, and scroll driver', () => {
  it('never false-passes an X.com splash shell stuffed with noscript, style, script, and svg', () => {
    const html = `<!doctype html>
      <html lang="zh-cn">
        <head><title>X</title></head>
        <body>
          <style>#placeholder { display: flex; } ${'.x-loading{opacity:0;}'.repeat(10)}</style>
          <noscript>JavaScript is not available. We have detected that JavaScript is disabled in this browser. Please enable JavaScript or switch to a supported browser to continue using x.com.</noscript>
          <div id="loading-x-anim-svgs"><svg viewBox="0 0 24 24"><path d="M1 1"/></svg></div>
          <script>window.__INITIAL_STATE__ = ${JSON.stringify({ payload: 'x'.repeat(500) })};</script>
        </body>
      </html>`;
    const { document } = parseHTML(html);
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
    Object.defineProperty(document, 'URL', {
      value: 'https://x.com/Vincent_AINotes/status/2127281337157767573',
      configurable: true,
    });

    const probe = runPageProbe(
      document,
      { location: { href: document.URL, pathname: '/Vincent_AINotes/status/2127281337157767573' } },
      createGenericProbeConfig(),
    );
    expect(probe.visibleTextLength).toBe(0);
    expect(probe.hasVisibleMedia).toBe(false);
    expect(probe.isSkeletonOnly).toBe(true);
    expect(probe.hasBodyContent).toBe(false);
    expect(probe.contentReady).toBe(false);

    const sensor = runDomActivitySensor(document, {});
    expect(sensor.visibleTextLength).toBe(0);
    expect(sensor.isSkeletonOnly).toBe(true);
    expect(sensor.hasMeaningfulContent).toBe(false);
    expect(sensor.substantialSsrContent).toBe(false);
  });

  it('marks short hydrated tweets and image-only posts ready without a 80-char threshold', () => {
    const { document: shortDoc } = parseHTML(
      '<html><body><article data-testid="tweet"><div data-testid="tweetText">AI release!</div></article></body></html>',
    );
    Object.defineProperty(shortDoc, 'readyState', { value: 'complete', configurable: true });
    const shortProbe = runPageProbe(
      shortDoc,
      { location: { href: 'https://x.com/a/status/1', pathname: '/a/status/1' } },
      createGenericProbeConfig(),
    );
    expect(shortProbe.visibleTextLength).toBeGreaterThan(0);
    expect(shortProbe.visibleTextLength).toBeLessThan(80);
    expect(shortProbe.hasBodyContent).toBe(true);
    expect(shortProbe.contentReady).toBe(true);

    const { document: imgDoc } = parseHTML(
      '<html><body><main><img src="https://pbs.twimg.com/media/abc.jpg" alt="photo" /></main></body></html>',
    );
    Object.defineProperty(imgDoc, 'readyState', { value: 'complete', configurable: true });
    const imgProbe = runPageProbe(
      imgDoc,
      { location: { href: 'https://x.com/a/status/2', pathname: '/a/status/2' } },
      createGenericProbeConfig(),
    );
    expect(imgProbe.visibleTextLength).toBe(0);
    expect(imgProbe.hasVisibleMedia).toBe(true);
    expect(imgProbe.contentReady).toBe(true);
  });

  it('flags skeleton-only screens, includes universal login paths, and builds self-contained scripts', () => {
    const { document: skelDoc } = parseHTML(
      '<html><body><div class="skeleton-card" aria-busy="true"></div></body></html>',
    );
    Object.defineProperty(skelDoc, 'readyState', { value: 'complete', configurable: true });
    const skelProbe = runPageProbe(
      skelDoc,
      { location: { href: 'https://spa.example.com/p/1', pathname: '/p/1' } },
      createGenericProbeConfig(),
    );
    expect(skelProbe.isSkeletonOnly).toBe(true);
    expect(skelProbe.contentReady).toBe(false);

    const { document: loginDoc } = parseHTML('<html><body></body></html>');
    const loginProbe = runPageProbe(
      loginDoc,
      { location: { href: 'https://x.com/i/flow/login', pathname: '/i/flow/login' } },
      createGenericProbeConfig(),
    );
    expect(loginProbe.gate).toEqual({ kind: 'login_wall', reason: 'path:/i/flow/login' });

    const genericSpec = matchSiteSpecForCapture('https://x.com/i/flow/login');
    expect(buildProbeScript(genericSpec)).toContain('/i/flow/login');
    expect(buildDomActivityScript()).toContain('__clipopoDomSensor');
    expect(buildLightNudgeScript()).toContain('runLightNudge');
    expect(buildTrafficScrollStepScript({ init: true, stepPx: 800, maxTotalPx: 16_000 })).toContain(
      '__clipopoScrollDriver',
    );
    expect(buildTrafficScrollResetScript(true)).toContain('__clipopoScrollDriver');

    const scrollBy = vi.fn();
    const scrollTo = vi.fn();
    expect(runLightNudge(skelDoc, { scrollBy, scrollTo })).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith(0, 120);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('detects internal overflow-y:auto scroll containers and stops on virtual-list top anchor eviction', () => {
    const { document } = parseHTML(
      '<html><body><main id="app-scroll"><article id="top-post"><p>Main post content</p></article><article id="reply-1"><p>Reply 1</p></article></main></body></html>',
    );
    Object.defineProperty(document.body, 'scrollHeight', { value: 900, configurable: true });
    const main = document.getElementById('app-scroll') as unknown as {
      scrollTop: number;
      scrollHeight: number;
      clientHeight: number;
      clientWidth: number;
    };
    main.scrollTop = 0;
    main.scrollHeight = 4000;
    main.clientHeight = 850;
    main.clientWidth = 1000;

    const win = {
      innerHeight: 900,
      innerWidth: 1280,
      scrollTo: vi.fn(),
      getComputedStyle: (el: Element) => {
        if (el === document.body || el === document.documentElement) {
          return { display: 'block', overflowY: 'hidden' };
        }
        if (el.id === 'app-scroll') {
          return { display: 'block', overflowY: 'auto' };
        }
        return { display: 'block', overflowY: 'visible' };
      },
    };

    const step1 = runTrafficScrollStep(document, win, {
      init: true,
      stepPx: 1000,
      maxTotalPx: 16_000,
    });
    expect(step1.containerKind).toBe('element');
    expect(main.scrollTop).toBe(1000);
    expect(step1.status).toBe('scrolling');

    document.getElementById('top-post')?.remove();
    document.getElementById('reply-1')?.remove();

    const step2 = runTrafficScrollStep(document, win, {
      init: false,
      stepPx: 1000,
      maxTotalPx: 16_000,
    });
    expect(step2.status).toBe('virtual_evict');

    runTrafficScrollReset(document, win, true);
    expect(main.scrollTop).toBe(0);
  });
});
