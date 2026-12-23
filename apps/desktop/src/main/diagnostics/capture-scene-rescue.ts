import type { BrowserWindow } from 'electron';
import type { FailureSceneSnapshot } from './trace-types.js';

export async function captureScaledJpeg(
  win: BrowserWindow,
  maxWidth = 1280,
  quality = 70,
): Promise<Uint8Array | undefined> {
  if (win.isDestroyed() || win.isVisible()) {
    return undefined;
  }
  try {
    const shot = await win.webContents.capturePage();
    if (shot.isEmpty()) return undefined;
    const size = shot.getSize();
    const img = size.width > maxWidth ? shot.resize({ width: maxWidth }) : shot;
    return new Uint8Array(img.toJPEG(quality));
  } catch {
    return undefined;
  }
}

export async function rescueFailureScene(
  win: BrowserWindow,
  fallbackUrl: string,
): Promise<FailureSceneSnapshot> {
  const finalUrl = win.isDestroyed() ? fallbackUrl : win.webContents.getURL() || fallbackUrl;
  let html = '';
  if (!win.isDestroyed()) {
    try {
      const htmlPromise = win.webContents.executeJavaScript(
        'document.documentElement ? document.documentElement.outerHTML : ""',
      ) as Promise<unknown>;
      const raw = await Promise.race([
        htmlPromise,
        new Promise<string>((resolve) => setTimeout(() => resolve(''), 3000)),
      ]);
      html = typeof raw === 'string' ? raw : '';
    } catch {
      html = '';
    }
  }
  const screenshotJpeg = await captureScaledJpeg(win);
  return {
    finalUrl,
    html,
    ...(screenshotJpeg ? { screenshotJpeg } : {}),
  };
}
