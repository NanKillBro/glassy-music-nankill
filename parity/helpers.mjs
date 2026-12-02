import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const base = 'aa1bff1adb1fc6b04ee96744a74199ccec3a10cb';
const root = new URL('../', import.meta.url);

export const native = createRequire(import.meta.url)(
  '../native/bindings/glassy-native.node',
);

export function readOriginal(path) {
  return execFileSync('git', ['show', `${base}:${path}`], {
    cwd: root,
    encoding: 'utf8',
  });
}
