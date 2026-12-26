import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { app, dialog, type BrowserWindow } from 'electron';
import is from 'electron-is';

import * as config from '@/config';
import { t } from '@/i18n';
import { restart } from '@/providers/app-controls';
import { LoggerPrefix } from '@/utils';

import type { LinuxWebgpuConfig } from '@/config/defaults';

export interface LinuxDrmGpu {
  node: string;
  vendor: string;
  device: string;
  pciId: string;
  vendorName: string;
  driver: string;
  pciSlot: string;
  bootVga: boolean;
}

export interface VulkanSupportInfo {
  hasMesaDeviceSelect: boolean;
  layers: string[];
  icds: string[];
}

export type GpuMatchConfidence =
  | 'single-gpu'
  | 'exact-device-id'
  | 'unique-vendor'
  | 'ambiguous-same-vendor'
  | 'boot-vga-fallback'
  | 'software'
  | 'none';

export interface GpuMatchResult {
  gpu: LinuxDrmGpu | null;
  confidence: GpuMatchConfidence;
  reason: string;
}

export interface LinuxWebgpuStartupState {
  active: boolean;
  reexecing: boolean;
  bypassed: boolean;
  gpuId?: string;
  needsConfirmation: boolean;
  revertedReason?: LinuxWebgpuConfig['autoReverted'];
}

export interface WebgpuSelfTestResult {
  ok: boolean;
  reason?: string;
  vendor?: string | null;
  architecture?: string | null;
  isFallbackAdapter?: boolean;
  pixel?: number[];
  webgl2Ok?: boolean;
}

const REEXEC_ENV = 'GLASSY_WEBGPU_REEXEC';
const MANAGED_ENV = 'GLASSY_WEBGPU_MANAGED_ENV';
const DISABLE_ENV = 'GLASSY_DISABLE_WEBGPU';
const CONFIRM_TIMEOUT_MS = 15_000;
const HEALTHY_UPTIME_MS = 10_000;
const GPU_CRASH_WINDOW_MS = 60_000;

const VENDOR_NAMES: Record<string, string> = {
  '8086': 'Intel',
  '10de': 'NVIDIA',
  '1002': 'AMD',
  '1022': 'AMD',
  '1af4': 'VirtIO',
  '15ad': 'VMware',
  '1234': 'QEMU',
};

const DRIVER_VENDORS: Record<string, string> = {
  i915: '8086',
  xe: '8086',
  amdgpu: '1002',
  radeon: '1002',
  nvidia: '10de',
  nouveau: '10de',
  nova: '10de',
};

function readTrim(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

function normalizeHex4(raw: string): string {
  const clean = raw.toLowerCase().replace(/^0x/, '');
  return /^[0-9a-f]{4}$/.test(clean) ? clean : '';
}

export function enumerateLinuxDrmGpus(
  drmRoot = '/sys/class/drm',
): LinuxDrmGpu[] {
  if (!fs.existsSync(drmRoot)) return [];
  let entries: string[];
  try {
    entries = fs
      .readdirSync(drmRoot)
      .filter((name) => /^renderD\d+$/.test(name))
      .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));
  } catch {
    return [];
  }

  const gpus: LinuxDrmGpu[] = [];
  for (const node of entries) {
    const devDir = path.join(drmRoot, node, 'device');
    const vendor = normalizeHex4(readTrim(path.join(devDir, 'vendor')));
    const device = normalizeHex4(readTrim(path.join(devDir, 'device')));
    if (!vendor || !device) continue;

    const uevent = readTrim(path.join(devDir, 'uevent'));
    const driverMatch = uevent.match(/^DRIVER=(.+)$/m);
    const slotMatch = uevent.match(/^PCI_SLOT_NAME=(.+)$/m);
    const bootVga = readTrim(path.join(devDir, 'boot_vga')) === '1';

    gpus.push({
      node,
      vendor,
      device,
      pciId: `${vendor}:${device}`,
      vendorName: VENDOR_NAMES[vendor] ?? `0x${vendor}`,
      driver: driverMatch?.[1]?.trim() ?? '',
      pciSlot: slotMatch?.[1]?.trim() ?? '',
      bootVga,
    });
  }
  return gpus;
}

export function detectVulkanSupport(
  layerDirs = [
    '/usr/share/vulkan/implicit_layer.d',
    '/etc/vulkan/implicit_layer.d',
  ],
  icdDirs = ['/usr/share/vulkan/icd.d', '/etc/vulkan/icd.d'],
): VulkanSupportInfo {
  const layers: string[] = [];
  const icds: string[] = [];

  for (const dir of layerDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith('.json')) layers.push(path.join(dir, file));
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  for (const dir of icdDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith('.json')) icds.push(path.join(dir, file));
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  const hasMesaDeviceSelect = layers.some((p) =>
    /mesa[_-]?device[_-]?select/i.test(p),
  );
  return { hasMesaDeviceSelect, layers, icds };
}

export function matchGlRendererToDrmGpu(
  glVendor: string | null | undefined,
  glRenderer: string | null | undefined,
  gpus: LinuxDrmGpu[],
): GpuMatchResult {
  const combined = `${glVendor ?? ''} ${glRenderer ?? ''}`.toLowerCase();
  if (!combined.trim()) {
    return {
      gpu: null,
      confidence: 'none',
      reason: 'Empty GL renderer string',
    };
  }
  if (
    /(swiftshader|llvmpipe|softpipe|lavapipe|software rasterizer|subzero)/i.test(
      combined,
    )
  ) {
    return {
      gpu: null,
      confidence: 'software',
      reason: `Software GL renderer detected (${glRenderer ?? glVendor})`,
    };
  }
  if (gpus.length === 0) {
    return {
      gpu: null,
      confidence: 'none',
      reason: 'No /sys/class/drm/renderD* GPUs found',
    };
  }
  if (gpus.length === 1) {
    return {
      gpu: gpus[0],
      confidence: 'single-gpu',
      reason: 'Single DRM GPU detected',
    };
  }

  for (const gpu of gpus) {
    const devRe = new RegExp(`(?:0x|\\b)${gpu.device}\\b`, 'i');
    if (devRe.test(combined)) {
      return {
        gpu,
        confidence: 'exact-device-id',
        reason: `Matched PCI device ${gpu.pciId}`,
      };
    }
  }

  let detectedVendor: string | null = null;
  if (
    /\b(intel|iris|uhd graphics|hd graphics|arc\b|anv|xe\b|adl|rpl|mtl|tgl|icl|skl|kbl|cfl)\b/i.test(
      combined,
    )
  ) {
    detectedVendor = '8086';
  } else if (
    /\b(amd|radeon|ati|radv|vangogh|rembrandt|phoenix|navi|vega|polaris|renoir|cezanne|strix)\b/i.test(
      combined,
    )
  ) {
    detectedVendor = '1002';
  } else if (
    /\b(nvidia|geforce|rtx|gtx|quadro|tesla|tegra|nouveau|nvk)\b/i.test(
      combined,
    )
  ) {
    detectedVendor = '10de';
  }

  if (detectedVendor) {
    const vendorMatches = gpus.filter(
      (g) =>
        g.vendor === detectedVendor ||
        DRIVER_VENDORS[g.driver] === detectedVendor,
    );
    if (vendorMatches.length === 1) {
      return {
        gpu: vendorMatches[0],
        confidence: 'unique-vendor',
        reason: `Matched ${vendorMatches[0].vendorName} (${vendorMatches[0].pciId})`,
      };
    }
    if (vendorMatches.length > 1) {
      const bootMatch =
        vendorMatches.find((g) => g.bootVga) ?? vendorMatches[0];
      return {
        gpu: bootMatch,
        confidence: 'ambiguous-same-vendor',
        reason: `Multiple ${bootMatch.vendorName} GPUs found; selected ${bootMatch.pciId}`,
      };
    }
  }

  const boot = gpus.find((g) => g.bootVga);
  if (boot) {
    return {
      gpu: boot,
      confidence: 'boot-vga-fallback',
      reason: `Fell back to primary boot GPU ${boot.pciId}`,
    };
  }

  return {
    gpu: null,
    confidence: 'none',
    reason: `Could not match GL renderer "${glRenderer ?? ''}" to a DRM GPU`,
  };
}

export function formatGpuLabel(gpu: LinuxDrmGpu): string {
  return gpu.driver
    ? `${gpu.vendorName} (${gpu.pciId}, ${gpu.driver})`
    : `${gpu.vendorName} (${gpu.pciId})`;
}

export function getLinuxWebgpuConfig(): LinuxWebgpuConfig {
  const saved = config.get('options.linuxWebgpu');
  return {
    enabled: saved?.enabled === true,
    gpuId: saved?.gpuId,
    confirmed: saved?.confirmed === true,
    bootPending: saved?.bootPending === true,
    autoReverted: saved?.autoReverted,
  };
}

export function setLinuxWebgpuConfig(next: LinuxWebgpuConfig): void {
  config.set('options.linuxWebgpu', next);
}

export function clearManagedLinuxWebgpuEnv(): void {
  if (process.env[MANAGED_ENV] === '1') {
    delete process.env.MESA_VK_DEVICE_SELECT;
    delete process.env[MANAGED_ENV];
    delete process.env[REEXEC_ENV];
  }
}

export function isLinuxWebgpuBypassed(
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return argv.includes('--disable-webgpu') || env[DISABLE_ENV] === '1';
}

/**
 * Must run on Linux after `app.requestSingleInstanceLock()` succeeds and before
 * `app.whenReady()`. On multi-GPU hosts, Chromium's Linux zygote forks before
 * main JS runs, so `MESA_VK_DEVICE_SELECT` must be present in the parent env
 * via a fast pre-ready re-exec before Chromium initializes the GPU process.
 */
export function applyLinuxWebgpuStartup(
  disableHardwareAcceleration: boolean,
): LinuxWebgpuStartupState {
  if (!is.linux()) {
    return {
      active: false,
      reexecing: false,
      bypassed: false,
      needsConfirmation: false,
    };
  }

  const state = getLinuxWebgpuConfig();

  if (isLinuxWebgpuBypassed()) {
    if (state.enabled) {
      console.log(
        LoggerPrefix,
        '[Linux WebGPU] Bypassed via --disable-webgpu / GLASSY_DISABLE_WEBGPU=1',
      );
    }
    return {
      active: false,
      reexecing: false,
      bypassed: true,
      needsConfirmation: false,
    };
  }

  if (disableHardwareAcceleration || !state.enabled) {
    return {
      active: false,
      reexecing: false,
      bypassed: false,
      needsConfirmation: false,
      revertedReason: state.autoReverted,
    };
  }

  if (state.bootPending) {
    console.warn(
      LoggerPrefix,
      '[Linux WebGPU] Previous launch did not finish cleanly; auto-disabling Linux WebGPU.',
    );
    setLinuxWebgpuConfig({
      ...state,
      enabled: false,
      confirmed: false,
      bootPending: false,
      autoReverted: 'crash',
    });
    clearManagedLinuxWebgpuEnv();
    return {
      active: false,
      reexecing: false,
      bypassed: false,
      needsConfirmation: false,
      revertedReason: 'crash',
    };
  }

  const gpus = enumerateLinuxDrmGpus();
  let targetGpuId: string | undefined;
  if (gpus.length > 1) {
    const savedValid = state.gpuId
      ? gpus.find((g) => g.pciId === state.gpuId)
      : undefined;
    const fallbackBoot = gpus.find((g) => g.bootVga);
    targetGpuId = savedValid?.pciId ?? fallbackBoot?.pciId;

    const alreadySelected = Boolean(process.env.MESA_VK_DEVICE_SELECT);
    const alreadyReexeced = process.env[REEXEC_ENV] === '1';
    if (
      targetGpuId &&
      !alreadySelected &&
      !alreadyReexeced &&
      detectVulkanSupport().hasMesaDeviceSelect
    ) {
      // Release the single-instance lock before spawning so the child acquires it cleanly.
      app.releaseSingleInstanceLock();
      const execPath = process.env.APPIMAGE || process.execPath;
      const args = process.argv.slice(1);
      const child = spawn(execPath, args, {
        env: {
          ...process.env,
          MESA_VK_DEVICE_SELECT: `${targetGpuId}!`,
          [REEXEC_ENV]: '1',
          [MANAGED_ENV]: '1',
        },
        stdio: 'inherit',
        detached: true,
      });
      child.unref();
      app.exit(0);
      return {
        active: false,
        reexecing: true,
        bypassed: false,
        gpuId: targetGpuId,
        needsConfirmation: false,
      };
    }
  } else if (gpus.length === 1) {
    targetGpuId = gpus[0].pciId;
  }

  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  setLinuxWebgpuConfig({
    ...state,
    gpuId: targetGpuId ?? state.gpuId,
    bootPending: true,
    autoReverted: undefined,
  });

  console.log(
    LoggerPrefix,
    `[Linux WebGPU] Enabled (--ignore-gpu-blocklist${
      process.env.MESA_VK_DEVICE_SELECT
        ? `, MESA_VK_DEVICE_SELECT=${process.env.MESA_VK_DEVICE_SELECT}`
        : ''
    })`,
  );

  return {
    active: true,
    reexecing: false,
    bypassed: false,
    gpuId: targetGpuId,
    needsConfirmation: !state.confirmed,
  };
}

export async function probeRendererGlInfo(
  win: BrowserWindow,
): Promise<{ vendor: string | null; renderer: string | null }> {
  try {
    return (await win.webContents.executeJavaScript(
      `(() => {
        try {
          const c = document.createElement('canvas');
          const gl = c.getContext('webgl2') || c.getContext('webgl');
          if (!gl) return { vendor: null, renderer: null };
          const dbg = gl.getExtension('WEBGL_debug_renderer_info');
          const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
          const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
          gl.getExtension('WEBGL_lose_context')?.loseContext();
          return { vendor: vendor ?? null, renderer: renderer ?? null };
        } catch {
          return { vendor: null, renderer: null };
        }
      })()`,
    )) as { vendor: string | null; renderer: string | null };
  } catch {
    return { vendor: null, renderer: null };
  }
}

export async function runRendererWebgpuSelfTest(
  win: BrowserWindow,
): Promise<WebgpuSelfTestResult> {
  try {
    return (await win.webContents.executeJavaScript(
      `(async () => {
        try {
          let webgl2Ok = false;
          try {
            const glCanvas = document.createElement('canvas');
            glCanvas.width = 8;
            glCanvas.height = 8;
            const gl = glCanvas.getContext('webgl2', { powerPreference: 'high-performance' });
            if (gl) {
              gl.clearColor(1, 0, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
              webgl2Ok = gl.getError() === 0;
              gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
          } catch {}

          if (!navigator.gpu) {
            return { ok: false, reason: 'navigator.gpu is unavailable in this context', webgl2Ok };
          }
          const adapter = await navigator.gpu.requestAdapter();
          if (!adapter) {
            return { ok: false, reason: 'No WebGPU adapter found', webgl2Ok };
          }
          const info = adapter.info || {};
          const isFallbackAdapter = Boolean(info.isFallbackAdapter ?? adapter.isFallbackAdapter);
          if (isFallbackAdapter) {
            return {
              ok: false,
              reason: 'Only software fallback WebGPU adapter (SwiftShader) is available',
              vendor: info.vendor ?? null,
              architecture: info.architecture ?? null,
              isFallbackAdapter: true,
              webgl2Ok,
            };
          }

          const device = await adapter.requestDevice();
          const canvas = document.createElement('canvas');
          canvas.width = 16;
          canvas.height = 16;
          const ctx = canvas.getContext('webgpu');
          if (!ctx) {
            device.destroy();
            return { ok: false, reason: 'Failed to create webgpu canvas context', webgl2Ok };
          }
          const format = navigator.gpu.getPreferredCanvasFormat();
          ctx.configure({ device, format, alphaMode: 'opaque' });
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({
            colorAttachments: [{
              view: ctx.getCurrentTexture().createView(),
              clearValue: { r: 0, g: 1, b: 0, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            }],
          });
          pass.end();
          device.queue.submit([encoder.finish()]);

          // Readback in the same frame before the swapchain clears catches
          // silent GL-Vulkan interop failures (all-zero/black readback).
          const copy = document.createElement('canvas');
          copy.width = 16;
          copy.height = 16;
          const c2d = copy.getContext('2d');
          c2d.drawImage(canvas, 0, 0);
          const pixel = Array.from(c2d.getImageData(8, 8, 1, 1).data);
          await device.queue.onSubmittedWorkDone();
          ctx.unconfigure();
          device.destroy();

          const greenOk = pixel[0] <= 15 && pixel[1] >= 240 && pixel[2] <= 15 && pixel[3] >= 240;
          if (!greenOk) {
            return {
              ok: false,
              reason: 'WebGPU GL-Vulkan interop produced empty/black pixels (' + JSON.stringify(pixel) + ')',
              vendor: info.vendor ?? null,
              architecture: info.architecture ?? null,
              isFallbackAdapter: false,
              pixel,
              webgl2Ok,
            };
          }

          return {
            ok: true,
            vendor: info.vendor ?? null,
            architecture: info.architecture ?? null,
            isFallbackAdapter: false,
            pixel,
            webgl2Ok,
          };
        } catch (err) {
          return { ok: false, reason: String(err) };
        }
      })()`,
    )) as WebgpuSelfTestResult;
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
}

function disableLinuxWebgpu(
  persistAutoReverted?: LinuxWebgpuConfig['autoReverted'],
): void {
  const current = getLinuxWebgpuConfig();
  setLinuxWebgpuConfig({
    ...current,
    enabled: false,
    confirmed: false,
    bootPending: false,
    autoReverted: persistAutoReverted,
  });
  clearManagedLinuxWebgpuEnv();
}

export function setupLinuxWebgpuRuntime(
  win: BrowserWindow,
  startup: LinuxWebgpuStartupState,
  onMenuRefresh: () => Promise<void> | void,
): void {
  if (!is.linux()) return;

  if (startup.revertedReason) {
    const reason = startup.revertedReason;
    const clearRevertNote = () => {
      const current = getLinuxWebgpuConfig();
      if (current.autoReverted) {
        setLinuxWebgpuConfig({ ...current, autoReverted: undefined });
      }
    };
    const showRevertNotice = () => {
      clearRevertNote();
      if (win.isDestroyed()) return;
      const detailKey =
        reason === 'unconfirmed'
          ? 'main.dialog.linux-webgpu-reverted.detail-unconfirmed'
          : reason === 'gpu-crashed'
            ? 'main.dialog.linux-webgpu-reverted.detail-gpu-crash'
            : 'main.dialog.linux-webgpu-reverted.detail-crash';
      dialog
        .showMessageBox(win, {
          type: 'warning',
          title: t('main.dialog.linux-webgpu-reverted.title'),
          message: t('main.dialog.linux-webgpu-reverted.message'),
          detail: t(detailKey),
        })
        .catch(console.error);
      Promise.resolve(onMenuRefresh()).catch(console.error);
    };
    if (win.isVisible()) {
      setTimeout(showRevertNotice, 500);
    } else {
      win.once('ready-to-show', () => setTimeout(showRevertNotice, 500));
    }
    return;
  }

  if (!startup.active) return;

  let bootCleared = false;
  let revertInProgress = false;
  const gpuCrashTimestamps: number[] = [];

  const clearBootPending = () => {
    if (bootCleared || revertInProgress) return;
    bootCleared = true;
    const current = getLinuxWebgpuConfig();
    if (current.bootPending) {
      setLinuxWebgpuConfig({ ...current, bootPending: false });
    }
  };

  app.once('will-quit', () => {
    // Only clear the crash canary on clean quit once confirmed (or already healthy).
    if (!startup.needsConfirmation || bootCleared) {
      clearBootPending();
    }
  });

  const onChildProcessGone = (
    _event: Electron.Event,
    details: Electron.Details,
  ) => {
    if (details.type !== 'GPU' || details.reason === 'clean-exit') return;
    const now = Date.now();
    gpuCrashTimestamps.push(now);
    while (
      gpuCrashTimestamps.length > 0 &&
      now - gpuCrashTimestamps[0] > GPU_CRASH_WINDOW_MS
    ) {
      gpuCrashTimestamps.shift();
    }

    const threshold = startup.needsConfirmation ? 1 : 2;
    if (gpuCrashTimestamps.length >= threshold && !revertInProgress) {
      revertInProgress = true;
      console.error(
        LoggerPrefix,
        `[Linux WebGPU] GPU process crashed (${details.reason}); auto-disabling Linux WebGPU.`,
      );
      const canPromptNow = !win.isDestroyed();
      disableLinuxWebgpu(canPromptNow ? undefined : 'gpu-crashed');
      Promise.resolve(onMenuRefresh()).catch(console.error);
      if (canPromptNow) {
        dialog
          .showMessageBox(win, {
            type: 'error',
            title: t('main.dialog.linux-webgpu-reverted.title'),
            message: t('main.dialog.linux-webgpu-reverted.message'),
            detail: t('main.dialog.linux-webgpu-reverted.detail-gpu-crash'),
            buttons: [
              t('main.dialog.linux-webgpu.buttons.restart-later'),
              t('main.dialog.linux-webgpu.buttons.restart-now'),
            ],
            defaultId: 1,
            cancelId: 0,
          })
          .then(({ response }) => {
            if (response === 1) restart();
          })
          .catch(console.error);
      }
    }
  };
  app.on('child-process-gone', onChildProcessGone);

  if (!startup.needsConfirmation) {
    setTimeout(clearBootPending, HEALTHY_UPTIME_MS).unref();
    return;
  }

  // First boot after enabling: verify real pixel output + user confirmation with 15s auto-revert.
  let verificationStarted = false;
  const runFirstBootVerification = async () => {
    if (verificationStarted || revertInProgress || win.isDestroyed()) return;
    const currentUrl = win.webContents.getURL();
    if (
      !currentUrl.startsWith('https://') &&
      !currentUrl.startsWith('http://localhost')
    ) {
      return;
    }
    verificationStarted = true;

    const result = await runRendererWebgpuSelfTest(win);
    if (revertInProgress || win.isDestroyed()) return;

    if (!result.ok) {
      revertInProgress = true;
      console.warn(
        LoggerPrefix,
        `[Linux WebGPU] Self-test failed: ${result.reason}`,
      );
      disableLinuxWebgpu(undefined);
      Promise.resolve(onMenuRefresh()).catch(console.error);
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: t('main.dialog.linux-webgpu-failed.title'),
        message: t('main.dialog.linux-webgpu-failed.message'),
        detail: t('main.dialog.linux-webgpu-failed.detail', {
          reason: result.reason ?? 'Unknown error',
        }),
        buttons: [
          t('main.dialog.linux-webgpu.buttons.restart-later'),
          t('main.dialog.linux-webgpu.buttons.restart-now'),
        ],
        defaultId: 1,
        cancelId: 0,
      });
      if (response === 1) restart();
      return;
    }

    // Wait until the main window is actually visible so the 15s countdown does
    // not expire while the splash screen is still covering the app.
    if (!win.isVisible()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(fallback);
          resolve();
        };
        const fallback = setTimeout(done, 5_000);
        win.once('show', done);
        win.once('ready-to-show', done);
      });
    }
    if (revertInProgress || win.isDestroyed()) return;

    const adapterLabel =
      [result.vendor, result.architecture].filter(Boolean).join(' / ') ||
      'Hardware GPU';

    let settled = false;
    const autoRevertTimer = setTimeout(() => {
      if (settled || revertInProgress) return;
      settled = true;
      revertInProgress = true;
      console.warn(
        LoggerPrefix,
        '[Linux WebGPU] Confirmation timed out after 15s; reverting and restarting.',
      );
      disableLinuxWebgpu('unconfirmed');
      app.relaunch({
        execPath: process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE,
      });
      app.exit(0);
    }, CONFIRM_TIMEOUT_MS);

    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: t('main.dialog.linux-webgpu-confirm.title'),
      message: t('main.dialog.linux-webgpu-confirm.message'),
      detail: t('main.dialog.linux-webgpu-confirm.detail', {
        adapter: adapterLabel,
        seconds: String(Math.round(CONFIRM_TIMEOUT_MS / 1000)),
      }),
      buttons: [
        t('main.dialog.linux-webgpu-confirm.buttons.revert'),
        t('main.dialog.linux-webgpu-confirm.buttons.keep'),
      ],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });

    if (settled) return;
    settled = true;
    clearTimeout(autoRevertTimer);

    if (response === 1) {
      const current = getLinuxWebgpuConfig();
      setLinuxWebgpuConfig({
        ...current,
        enabled: true,
        confirmed: true,
        bootPending: false,
        autoReverted: undefined,
      });
      bootCleared = true;
    } else {
      revertInProgress = true;
      setLinuxWebgpuConfig({
        ...getLinuxWebgpuConfig(),
        enabled: false,
        confirmed: false,
        bootPending: false,
        autoReverted: undefined,
      });
      clearManagedLinuxWebgpuEnv();
      Promise.resolve(onMenuRefresh()).catch(console.error);
      restart();
    }
  };

  win.webContents.on('did-finish-load', () => {
    runFirstBootVerification().catch(console.error);
  });
  if (!win.webContents.isLoading()) {
    runFirstBootVerification().catch(console.error);
  }
}

export async function handleLinuxWebgpuMenuToggle(
  win: BrowserWindow,
  wantEnable: boolean,
  onMenuRefresh: () => Promise<void> | void,
): Promise<void> {
  if (!is.linux()) return;

  if (!wantEnable) {
    const current = getLinuxWebgpuConfig();
    setLinuxWebgpuConfig({
      ...current,
      enabled: false,
      confirmed: false,
      bootPending: false,
      autoReverted: undefined,
    });
    clearManagedLinuxWebgpuEnv();
    await onMenuRefresh();
    if (config.get('options.restartOnConfigChanges')) {
      restart();
      return;
    }
    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      title: t('main.dialog.linux-webgpu.restart-title'),
      message: t('main.dialog.linux-webgpu.disabled-message'),
      buttons: [
        t('main.dialog.linux-webgpu.buttons.restart-later'),
        t('main.dialog.linux-webgpu.buttons.restart-now'),
      ],
      defaultId: 1,
      cancelId: 0,
    });
    if (response === 1) restart();
    return;
  }

  if (config.get('options.disableHardwareAcceleration')) {
    await onMenuRefresh();
    await dialog.showMessageBox(win, {
      type: 'warning',
      title: t('main.dialog.linux-webgpu-enable.title'),
      message: t('main.dialog.linux-webgpu-enable.ha-disabled'),
    });
    return;
  }

  const gpus = enumerateLinuxDrmGpus();
  const vulkan = detectVulkanSupport();
  const glInfo = await probeRendererGlInfo(win);
  const match = matchGlRendererToDrmGpu(glInfo.vendor, glInfo.renderer, gpus);

  if (match.confidence === 'software') {
    await onMenuRefresh();
    await dialog.showMessageBox(win, {
      type: 'warning',
      title: t('main.dialog.linux-webgpu-enable.title'),
      message: t('main.dialog.linux-webgpu-enable.software-renderer'),
      detail: match.reason,
    });
    return;
  }

  const warnings: string[] = [];
  if (vulkan.icds.length === 0) {
    warnings.push(t('main.dialog.linux-webgpu-enable.warn-no-icd'));
  }
  if (gpus.length > 1 && !vulkan.hasMesaDeviceSelect) {
    warnings.push(t('main.dialog.linux-webgpu-enable.warn-no-mesa-layer'));
  }

  const gpuSummary = match.gpu
    ? formatGpuLabel(match.gpu)
    : glInfo.renderer || t('main.dialog.linux-webgpu-enable.unknown-gpu');

  const detailLines = [
    t('main.dialog.linux-webgpu-enable.detail-gpu', { gpu: gpuSummary }),
    t('main.dialog.linux-webgpu-enable.detail-safety'),
    ...warnings,
  ];

  const { response } = await dialog.showMessageBox(win, {
    type: warnings.length > 0 ? 'warning' : 'info',
    title: t('main.dialog.linux-webgpu-enable.title'),
    message: t('main.dialog.linux-webgpu-enable.message'),
    detail: detailLines.join('\n\n'),
    buttons: [
      t('main.dialog.linux-webgpu.buttons.cancel'),
      t('main.dialog.linux-webgpu.buttons.enable-and-restart'),
      t('main.dialog.linux-webgpu.buttons.enable-later'),
    ],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  });

  if (response === 0) {
    await onMenuRefresh();
    return;
  }

  setLinuxWebgpuConfig({
    enabled: true,
    gpuId: match.gpu?.pciId,
    confirmed: false,
    bootPending: false,
    autoReverted: undefined,
  });
  await onMenuRefresh();

  if (response === 1 || config.get('options.restartOnConfigChanges')) {
    restart();
  }
}
