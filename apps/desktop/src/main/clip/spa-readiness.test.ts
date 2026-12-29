import vm from 'node:vm';
import {
  buildDomActivityScript,
  buildLightNudgeScript,
  buildProbeScript,
  buildTrafficScrollResetScript,
  buildTrafficScrollStepScript,
  type DomActivitySnapshot,
  type PageProbeResult,
  type TrafficScrollStepResult,
} from '@clipopo/capture-engine';
import { matchSiteSpecForCapture } from '@clipopo/site-specs';
import { DOMParser } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';

describe('Serialized capture-engine scripts in isolated VM', () => {
  it('executes every serialized capture-engine browser script inside an isolated Node VM without ReferenceError', () => {
    const parser = new DOMParser();
    const document = parser.parseFromString(
      '<!doctype html><html><head><title>Article</title></head><body><article><h1>Hello World</h1><p>' +
        'Meaningful rendered paragraph text for isolated script check. '.repeat(4) +
        '</p><img loading="lazy" src="https://cdn.example.com/p.png" /></article></body></html>',
      'text/html',
    );
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
    Object.defineProperty(document.body, 'scrollHeight', { value: 2400, configurable: true });
    const sandboxWin = {
      location: { href: 'https://blog.example.com/p/1', pathname: '/p/1' },
      innerHeight: 900,
      innerWidth: 1280,
      scrollTo: vi.fn(),
      scrollBy: vi.fn(),
      dispatchEvent: vi.fn(),
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'auto' }),
    };
    const ctx = {
      document,
      window: sandboxWin,
      URL,
      Set,
      Array,
      Number,
      RegExp,
      Boolean,
      Date,
      Math,
      Event: class FakeEvent {
        constructor(public readonly type: string) {}
      },
    };

    const spec = matchSiteSpecForCapture('https://blog.example.com/p/1');
    const probeRes = vm.runInNewContext(buildProbeScript(spec), ctx) as PageProbeResult;
    expect(probeRes.contentReady).toBe(true);

    const loginDoc = parser.parseFromString(
      '<!doctype html><html><body></body></html>',
      'text/html',
    );
    const loginSpec = matchSiteSpecForCapture('https://x.com/i/flow/login');
    const loginRes = vm.runInNewContext(buildProbeScript(loginSpec), {
      ...ctx,
      document: loginDoc,
      window: { location: { href: 'https://x.com/i/flow/login', pathname: '/i/flow/login' } },
    }) as PageProbeResult;
    expect(loginRes.gate).toEqual({ kind: 'login_wall', reason: 'path:/i/flow/login' });

    const sensorRes = vm.runInNewContext(buildDomActivityScript(), ctx) as DomActivitySnapshot;
    expect(sensorRes.hasMeaningfulContent).toBe(true);
    expect(sensorRes.substantialSsrContent).toBe(true);

    expect(vm.runInNewContext(buildLightNudgeScript(), ctx)).toBe(true);

    const scrollRes = vm.runInNewContext(
      buildTrafficScrollStepScript({ init: true, stepPx: 800, maxTotalPx: 16_000 }),
      ctx,
    ) as TrafficScrollStepResult;
    expect(scrollRes.containerKind).toBe('window');
    expect(scrollRes.status).toBe('scrolling');

    expect(vm.runInNewContext(buildTrafficScrollResetScript(true), ctx)).toBe(true);
  });
});
