import type { LoggerPort } from '@clipopo/core';
import type { Session } from 'electron';
import { isAllowedClipSubresourceUrl } from './capturer-security.js';

export type BeforeRequestObserver = (url: string, resourceType: string) => void;
export type ResponseHeaderObserver = (url: string, contentType: string, statusCode: number) => void;

export interface ClipNetworkRequestStartEvent {
  readonly id: number;
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  readonly timestampMs: number;
}

export interface ClipNetworkResponseHeadersEvent {
  readonly id: number;
  readonly url: string;
  readonly statusCode: number;
  readonly contentType: string;
  readonly contentLength?: number;
  readonly timestampMs: number;
}

export interface ClipNetworkRequestEndEvent {
  readonly id: number;
  readonly url: string;
  readonly timestampMs: number;
}

export interface ClipNetworkLifecycleObserver {
  onRequestStart?(event: ClipNetworkRequestStartEvent): void;
  onResponseHeaders?(event: ClipNetworkResponseHeadersEvent): void;
  onRequestEnd?(event: ClipNetworkRequestEndEvent): void;
}

interface SessionObserverStore {
  readonly beforeRequest: Map<number, Set<BeforeRequestObserver>>;
  readonly responseHeader: Map<number, Set<ResponseHeaderObserver>>;
  readonly lifecycle: Map<number, Set<ClipNetworkLifecycleObserver>>;
  beforeRequestWired: boolean;
  responseStartedWired: boolean;
  completionWired: boolean;
}

const sessionStores = new WeakMap<Session, SessionObserverStore>();

function getSessionStore(ses: Session): SessionObserverStore {
  let store = sessionStores.get(ses);
  if (!store) {
    store = {
      beforeRequest: new Map(),
      responseHeader: new Map(),
      lifecycle: new Map(),
      beforeRequestWired: false,
      responseStartedWired: false,
      completionWired: false,
    };
    sessionStores.set(ses, store);
  }
  return store;
}

function readHeaderValue(headers: Record<string, string[]> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [key, values] of Object.entries(headers)) {
    if (key.toLowerCase() === target && values.length > 0) {
      return values[0] ?? '';
    }
  }
  return '';
}

function parseContentLength(headers: Record<string, string[]> | undefined): number | undefined {
  const raw = readHeaderValue(headers, 'content-length').trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function addToMapSet<T>(map: Map<number, Set<T>>, key: number, item: T): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set<T>();
    map.set(key, set);
  }
  set.add(item);
  return () => {
    const current = map.get(key);
    if (!current) return;
    current.delete(item);
    if (current.size === 0) {
      map.delete(key);
    }
  };
}

export function ensureClipBeforeRequestHook(ses: Session, logger?: LoggerPort): void {
  const store = getSessionStore(ses);
  if (store.beforeRequestWired) return;
  store.beforeRequestWired = true;
  ses.webRequest.onBeforeRequest({ urls: ['*://*/*', 'file://*/*'] }, (details, callback) => {
    if (!isAllowedClipSubresourceUrl(details.url)) {
      logger?.debug('blocked unsafe clip subresource request', {
        url: details.url,
        resourceType: details.resourceType,
      });
      callback({ cancel: true });
      return;
    }
    const wcId = details.webContentsId ?? -1;
    const observers = store.beforeRequest.get(wcId);
    if (observers && observers.size > 0) {
      for (const fn of observers) {
        try {
          fn(details.url, details.resourceType);
        } catch {
          // Observer failures must never stall network requests
        }
      }
    }
    const life = store.lifecycle.get(wcId);
    if (life && life.size > 0) {
      const event: ClipNetworkRequestStartEvent = {
        id: details.id,
        url: details.url,
        method: details.method || 'GET',
        resourceType: details.resourceType,
        timestampMs: Date.now(),
      };
      for (const obs of life) {
        try {
          obs.onRequestStart?.(event);
        } catch {
          // Observer failures must never stall network requests
        }
      }
    }
    callback({});
  });
}

function ensureResponseStartedHook(ses: Session): void {
  const store = getSessionStore(ses);
  if (store.responseStartedWired) return;
  store.responseStartedWired = true;
  ses.webRequest.onResponseStarted({ urls: ['*://*/*'] }, (details) => {
    const wcId = details.webContentsId ?? -1;
    const headerObservers = store.responseHeader.get(wcId);
    const lifeObservers = store.lifecycle.get(wcId);
    if (
      (!headerObservers || headerObservers.size === 0) &&
      (!lifeObservers || lifeObservers.size === 0)
    ) {
      return;
    }
    const contentType = readHeaderValue(details.responseHeaders, 'content-type');
    if (headerObservers && headerObservers.size > 0) {
      for (const fn of headerObservers) {
        try {
          fn(details.url, contentType, details.statusCode);
        } catch {
          // Observer failures must never stall responses
        }
      }
    }
    if (lifeObservers && lifeObservers.size > 0) {
      const contentLength = parseContentLength(details.responseHeaders);
      const event: ClipNetworkResponseHeadersEvent = {
        id: details.id,
        url: details.url,
        statusCode: details.statusCode,
        contentType,
        ...(contentLength !== undefined ? { contentLength } : {}),
        timestampMs: Date.now(),
      };
      for (const obs of lifeObservers) {
        try {
          obs.onResponseHeaders?.(event);
        } catch {
          // Observer failures must never stall responses
        }
      }
    }
  });
}

function ensureCompletionHooks(ses: Session): void {
  const store = getSessionStore(ses);
  if (store.completionWired) return;
  store.completionWired = true;
  const emitEnd = (details: {
    readonly id: number;
    readonly url: string;
    readonly webContentsId?: number;
  }): void => {
    const lifeObservers = store.lifecycle.get(details.webContentsId ?? -1);
    if (!lifeObservers || lifeObservers.size === 0) return;
    const event: ClipNetworkRequestEndEvent = {
      id: details.id,
      url: details.url,
      timestampMs: Date.now(),
    };
    for (const obs of lifeObservers) {
      try {
        obs.onRequestEnd?.(event);
      } catch {
        // Ignore observer errors
      }
    }
  };
  ses.webRequest.onCompleted({ urls: ['*://*/*'] }, emitEnd);
  ses.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, emitEnd);
}

export function registerClipBeforeRequestObserver(
  ses: Session,
  webContentsId: number,
  observer: BeforeRequestObserver,
): () => void {
  ensureClipBeforeRequestHook(ses);
  return addToMapSet(getSessionStore(ses).beforeRequest, webContentsId, observer);
}

export function registerClipResponseHeaderObserver(
  ses: Session,
  webContentsId: number,
  observer: ResponseHeaderObserver,
): () => void {
  ensureResponseStartedHook(ses);
  return addToMapSet(getSessionStore(ses).responseHeader, webContentsId, observer);
}

export function registerClipNetworkLifecycleObserver(
  ses: Session,
  webContentsId: number,
  observer: ClipNetworkLifecycleObserver,
): () => void {
  ensureClipBeforeRequestHook(ses);
  ensureResponseStartedHook(ses);
  ensureCompletionHooks(ses);
  return addToMapSet(getSessionStore(ses).lifecycle, webContentsId, observer);
}
