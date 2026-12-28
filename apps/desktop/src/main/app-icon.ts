import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface AppIconPathParams {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly appPath: string;
}

export function resolveAppIconPath(params: AppIconPathParams): string | undefined {
  const baseDir = params.isPackaged ? params.resourcesPath : join(params.appPath, 'resources');
  const iconPath = join(baseDir, 'icons', 'clipopo.png');
  return existsSync(iconPath) ? iconPath : undefined;
}
