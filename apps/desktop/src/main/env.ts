export interface DesktopEnv {
  readonly rendererDevUrl: string | undefined;
}

export function loadDesktopEnv(): DesktopEnv {
  return {
    rendererDevUrl: process.env['ELECTRON_RENDERER_URL'],
  };
}
