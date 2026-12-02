import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../native/', import.meta.url));
const targets = {
  darwin: { x64: 'x86_64-apple-darwin', arm64: 'aarch64-apple-darwin' },
  linux: {
    x64: 'x86_64-unknown-linux-gnu',
    arm64: 'aarch64-unknown-linux-gnu',
  },
  win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
};
const libraries = {
  darwin: 'libglassy_music_native.dylib',
  linux: 'libglassy_music_native.so',
  win32: 'glassy_music_native.dll',
};

export function buildNative(platform = process.platform, arch = process.arch) {
  const target = targets[platform]?.[arch];
  if (!target)
    throw new Error(`Unsupported Rust addon target ${platform}/${arch}`);

  const result = spawnSync(
    'cargo',
    [
      'build',
      '--locked',
      '--release',
      '--target',
      target,
      '--target-dir',
      join(root, 'target'),
    ],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.error) {
    throw new Error('Cannot run Cargo. Install Rust and add cargo to PATH.', {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new Error(
      `Cargo failed for ${target}. Check the Rust target and platform linker.`,
    );
  }
  return join(root, 'target', target, 'release', libraries[platform]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const addon = buildNative();
  const destination = join(root, 'bindings', 'glassy-native.node');
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(addon, destination);
}
