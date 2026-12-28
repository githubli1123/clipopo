import { describe, expect, it } from 'vitest';
import {
  createNetworkActivityTracker,
  isCriticalCaptureRequest,
} from './network-activity-tracker.js';

describe('NetworkActivityTracker', () => {
  it('classifies page-building resource types as critical and exempts media/ws/telemetry', () => {
    expect(isCriticalCaptureRequest('https://x.com/i/api/graphql/abc', 'GET', 'xhr')).toBe(true);
    expect(isCriticalCaptureRequest('https://abs.twimg.com/main.js', 'GET', 'script')).toBe(true);
    expect(isCriticalCaptureRequest('https://x.com/frame', 'GET', 'subFrame')).toBe(true);

    expect(isCriticalCaptureRequest('wss://live.example.com/ws', 'GET', 'websocket')).toBe(false);
    expect(isCriticalCaptureRequest('https://cdn.example.com/pic.jpg', 'GET', 'image')).toBe(false);
    expect(isCriticalCaptureRequest('https://cdn.example.com/v.mp4', 'GET', 'media')).toBe(false);
    expect(isCriticalCaptureRequest('https://cdn.example.com/f.woff2', 'GET', 'font')).toBe(false);
    expect(
      isCriticalCaptureRequest('https://x.com/i/api/1.1/jot/client_event.json', 'POST', 'xhr'),
    ).toBe(false);
    expect(isCriticalCaptureRequest('https://api.x.com/live_pipeline/events', 'GET', 'xhr')).toBe(
      false,
    );
    expect(
      isCriticalCaptureRequest('https://www.google-analytics.com/g/collect', 'POST', 'xhr'),
    ).toBe(false);
    expect(
      isCriticalCaptureRequest('https://o123.ingest.sentry.io/api/1/envelope/', 'POST', 'xhr'),
    ).toBe(false);
    expect(isCriticalCaptureRequest('https://example.com/cdn-cgi/rum', 'POST', 'xhr')).toBe(false);
  });

  it('evicts SSE text/event-stream and 204 beacon responses without resetting quiet time', () => {
    let now = 1_000;
    const tracker = createNetworkActivityTracker({ nowMs: () => now });

    // Real GraphQL request finishes at t=1200
    tracker.onRequestStart?.({
      id: 1,
      url: 'https://x.com/i/api/graphql/TweetResultByRestId',
      method: 'GET',
      resourceType: 'xhr',
      timestampMs: 1_000,
    });
    now = 1_200;
    tracker.onRequestEnd?.({
      id: 1,
      url: 'https://x.com/i/api/graphql/TweetResultByRestId',
      timestampMs: 1_200,
    });

    // 400ms later, an SSE stream opens and answers with text/event-stream
    now = 1_600;
    tracker.onRequestStart?.({
      id: 2,
      url: 'https://app.example.com/stream',
      method: 'GET',
      resourceType: 'xhr',
      timestampMs: 1_600,
    });
    expect(tracker.getSnapshot().activeCriticalCount).toBe(1);

    now = 1_650;
    tracker.onResponseHeaders?.({
      id: 2,
      url: 'https://app.example.com/stream',
      statusCode: 200,
      contentType: 'text/event-stream; charset=utf-8',
      timestampMs: 1_650,
    });
    const afterSse = tracker.getSnapshot();
    expect(afterSse.activeCriticalCount).toBe(0);
    // Quiet window preserved back to t=1200 -> 450ms quiet already reached
    expect(afterSse.networkQuietForMs).toBe(450);

    // 204 POST tracking beacon also evicted cleanly
    now = 1_700;
    tracker.onRequestStart?.({
      id: 3,
      url: 'https://app.example.com/api/v2/custom-pixel',
      method: 'POST',
      resourceType: 'xhr',
      timestampMs: 1_700,
    });
    now = 1_720;
    tracker.onResponseHeaders?.({
      id: 3,
      url: 'https://app.example.com/api/v2/custom-pixel',
      statusCode: 204,
      contentType: '',
      timestampMs: 1_720,
    });
    expect(tracker.getSnapshot().activeCriticalCount).toBe(0);
    expect(tracker.getSnapshot().networkQuietForMs).toBe(520);
  });

  it('auto-exempts stale long-polling requests after staleExemptMs', () => {
    let now = 5_000;
    const tracker = createNetworkActivityTracker({ nowMs: () => now, staleExemptMs: 4_000 });

    tracker.onRequestStart?.({
      id: 10,
      url: 'https://app.example.com/long-poll',
      method: 'GET',
      resourceType: 'xhr',
      timestampMs: 5_000,
    });
    now = 7_500;
    expect(tracker.getSnapshot().activeCriticalCount).toBe(1);

    now = 9_100;
    const snap = tracker.getSnapshot();
    expect(snap.activeCriticalCount).toBe(0);
    expect(snap.exemptedStaleCount).toBe(1);
    expect(snap.networkQuietForMs).toBeGreaterThanOrEqual(4_000);
  });
});
