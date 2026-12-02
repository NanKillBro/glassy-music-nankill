import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { buildNative } from './build-native.mjs';

export default function packageNative({
  appOutDir,
  arch,
  electronPlatformName,
  packager,
}) {
  // electron-builder uses the builder-util Arch enum.
  const addon = buildNative(
    electronPlatformName,
    { 1: 'x64', 3: 'arm64' }[arch] ?? 'unsupported',
  );
  const resources =
    electronPlatformName === 'darwin'
      ? join(
          appOutDir,
          `${packager.appInfo.productFilename}.app`,
          'Contents',
          'Resources',
        )
      : join(appOutDir, 'resources');
  mkdirSync(resources, { recursive: true });
  copyFileSync(addon, join(resources, 'glassy-native.node'));
}
