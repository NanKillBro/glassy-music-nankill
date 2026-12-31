import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, ipcMain, type WebContents } from 'electron';

import * as config from '@/config';
import { t } from '@/i18n';
import { betterLyricsExtensionFolder } from '@/plugins/better-lyrics/engine';
import { isGlassyMergeTheme } from '@/plugins/better-lyrics/theme';
import { resolveBundledExtensionDir } from '@/providers/extension-loader';

import type { CustomCssConfig } from '@/config/defaults';

interface CssState {
  key: string | null;
  css: string;
  pending: Promise<ApplyResult>;
}

export interface ApplyResult {
  applied: boolean;
  reason?: 'theme' | 'disabled' | 'empty' | 'destroyed';
  error?: string;
}

const IPC_GET = 'glassy-custom-css:get';
const IPC_SAVE = 'glassy-custom-css:save';
const IPC_CLOSE = 'glassy-custom-css:close';

const DEFAULT_CUSTOM_CSS: CustomCssConfig = {
  enabled: true,
  css: '',
};

const cssStates = new WeakMap<WebContents, CssState>();
const attachedContents = new WeakSet<WebContents>();

let customCssWindow: BrowserWindow | null = null;

function isGlassyActive(): boolean {
  const blCfg = config.plugins.getOptions<{ activeTheme?: string }>(
    'better-lyrics',
  );
  return isGlassyMergeTheme(blCfg?.activeTheme);
}

export function getCustomCssConfig(): CustomCssConfig {
  const saved = config.get('options.customCss');
  return {
    enabled:
      typeof saved?.enabled === 'boolean'
        ? saved.enabled
        : DEFAULT_CUSTOM_CSS.enabled,
    css: typeof saved?.css === 'string' ? saved.css : DEFAULT_CUSTOM_CSS.css,
  };
}

function getState(webContents: WebContents): CssState {
  let state = cssStates.get(webContents);
  if (!state) {
    state = {
      key: null,
      css: '',
      pending: Promise.resolve({ applied: false }),
    };
    cssStates.set(webContents, state);
  }
  return state;
}

export function applyCustomCss(
  webContents: WebContents,
): Promise<ApplyResult> {
  const state = getState(webContents);

  const run = async (): Promise<ApplyResult> => {
    if (webContents.isDestroyed()) {
      state.key = null;
      state.css = '';
      return { applied: false, reason: 'destroyed' };
    }

    const glassy = isGlassyActive();
    const { enabled, css } = getCustomCssConfig();
    const trimmed = css.trim();

    if (!glassy || !enabled || !trimmed) {
      if (state.key) {
        const oldKey = state.key;
        state.key = null;
        state.css = '';
        try {
          await webContents.removeInsertedCSS(oldKey);
        } catch {
          // Ignore stale key after navigation.
        }
      }
      return {
        applied: false,
        reason: !glassy ? 'theme' : !enabled ? 'disabled' : 'empty',
      };
    }

    if (state.key && state.css === css) {
      return { applied: true };
    }

    try {
      const nextKey = await webContents.insertCSS(css);
      const oldKey = state.key;
      state.key = nextKey;
      state.css = css;
      if (oldKey) {
        try {
          await webContents.removeInsertedCSS(oldKey);
        } catch {
          // Ignore stale key after navigation.
        }
      }
      return { applied: true };
    } catch (err) {
      return {
        applied: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  // Serialize updates so rapid live edits never leave stale CSS keys behind.
  const next = state.pending.then(run, run);
  state.pending = next;
  return next;
}

export function attachCustomCss(win: BrowserWindow): void {
  const { webContents } = win;
  if (attachedContents.has(webContents)) return;
  attachedContents.add(webContents);

  webContents.on('did-finish-load', () => {
    // Chromium discards inserted stylesheets on navigation/reload.
    const state = getState(webContents);
    state.key = null;
    state.css = '';
    applyCustomCss(webContents);
  });

  if (!webContents.isLoading()) {
    applyCustomCss(webContents);
  }
}

const PRELOAD_CODE = `
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('customCssAPI', {
  get: () => ipcRenderer.invoke('${IPC_GET}'),
  save: (payload) => ipcRenderer.invoke('${IPC_SAVE}', payload),
  close: () => ipcRenderer.invoke('${IPC_CLOSE}'),
});
`;

const EDITOR_FONT_LINK_PLACEHOLDER = '<!-- BL_FONTS_LINK -->';

const EDITOR_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Custom CSS</title>
${EDITOR_FONT_LINK_PLACEHOLDER}
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    background: transparent !important;
    overflow: hidden;
    font-family: 'Satoshi', 'Inter', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;
    color: rgba(255, 255, 255, 0.92);
    user-select: none;
  }

  .window-wrapper {
    position: absolute;
    inset: 0;
    background: radial-gradient(circle at top left, rgba(30, 30, 40, 0.88), rgba(14, 14, 18, 0.95));
    backdrop-filter: blur(40px) saturate(180%);
    -webkit-backdrop-filter: blur(40px) saturate(180%);
    border-radius: 16px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    box-shadow: 0 25px 60px rgba(0, 0, 0, 0.55);
    clip-path: inset(0 round 16px);
    -webkit-app-region: no-drag !important;
    z-index: 1;
    animation: windowAppear 0.35s cubic-bezier(0.22, 1, 0.36, 1) forwards;
  }

  .window-wrapper::before,
  .window-wrapper::after {
    content: "";
    position: absolute;
    width: 65%;
    height: 65%;
    pointer-events: none;
    -webkit-app-region: no-drag !important;
    filter: blur(44px);
    z-index: -1;
  }

  .window-wrapper::before {
    top: -18%;
    left: -18%;
    background: radial-gradient(circle, rgba(123, 97, 255, 0.18) 0%, rgba(123, 97, 255, 0) 70%);
  }

  .window-wrapper::after {
    bottom: -18%;
    right: -18%;
    background: radial-gradient(circle, rgba(0, 242, 254, 0.12) 0%, rgba(0, 242, 254, 0) 70%);
  }

  .window-wrapper.closing {
    animation: windowDisappear 0.2s cubic-bezier(0.32, 0, 0.67, 0) forwards !important;
    pointer-events: none;
  }

  @keyframes windowAppear {
    0% { opacity: 0; transform: scale(0.94) translateY(16px); }
    100% { opacity: 1; transform: scale(1) translateY(0); }
  }

  @keyframes windowDisappear {
    0% { opacity: 1; transform: scale(1) translateY(0); }
    100% { opacity: 0; transform: scale(0.95) translateY(10px); }
  }

  .drag-bar {
    height: 46px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 14px 0 20px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(20, 20, 26, 0.45);
    -webkit-app-region: drag;
  }

  .title-group {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }

  .title {
    font-size: 14px;
    font-weight: 700;
    background: linear-gradient(90deg, #a78bfa, #38bdf8);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    letter-spacing: 0.2px;
  }

  .badge {
    font-size: 11px;
    font-weight: 500;
    color: rgba(255, 255, 255, 0.52);
    white-space: nowrap;
  }

  .close-btn {
    -webkit-app-region: no-drag !important;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.2s, transform 0.2s;
    color: #fff;
  }

  .close-btn:hover {
    background: rgba(255, 80, 80, 0.85);
    transform: scale(1.06);
  }

  .close-btn svg {
    width: 12px;
    height: 12px;
    fill: currentColor;
  }

  .content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 18px 16px;
    -webkit-app-region: no-drag !important;
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    -webkit-app-region: no-drag !important;
  }

  .toggles {
    display: flex;
    align-items: center;
    gap: 16px;
  }

  .switch-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
    color: rgba(255, 255, 255, 0.86);
    -webkit-app-region: no-drag !important;
  }

  .switch {
    position: relative;
    width: 38px;
    height: 21px;
    flex-shrink: 0;
  }

  .switch input {
    opacity: 0;
    width: 0;
    height: 0;
  }

  .slider {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.16);
    transition: background 0.2s;
  }

  .slider::before {
    content: "";
    position: absolute;
    width: 15px;
    height: 15px;
    left: 3px;
    top: 3px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.2s;
  }

  .switch input:checked + .slider {
    background: linear-gradient(90deg, #23d5ab, #23a6d5);
  }

  .switch input:checked + .slider::before {
    transform: translateX(17px);
  }

  .hint {
    font-size: 11.5px;
    color: rgba(255, 255, 255, 0.45);
  }

  .editor-shell {
    flex: 1;
    min-height: 160px;
    display: flex;
    flex-direction: column;
    border-radius: 12px;
    border: 1px solid rgba(255, 255, 255, 0.11);
    background: rgba(0, 0, 0, 0.34);
    overflow: hidden;
    -webkit-app-region: no-drag !important;
    transition: border-color 0.2s;
  }

  .editor-shell:focus-within {
    border-color: rgba(56, 189, 248, 0.55);
  }

  .editor-shell.disabled textarea {
    opacity: 0.55;
  }

  textarea {
    flex: 1;
    width: 100%;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    color: #e2e8f0;
    padding: 14px;
    font-family: 'JetBrains Mono', 'Cascadia Code', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
    line-height: 1.55;
    tab-size: 2;
    user-select: text;
    -webkit-app-region: no-drag !important;
  }

  textarea::placeholder {
    color: rgba(255, 255, 255, 0.28);
  }

  textarea::-webkit-scrollbar { width: 8px; height: 8px; }
  textarea::-webkit-scrollbar-track { background: transparent; }
  textarea::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.18);
    border-radius: 999px;
  }
  textarea::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.32);
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-shrink: 0;
    -webkit-app-region: no-drag !important;
  }

  .meta {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    min-width: 0;
  }

  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.3);
    flex-shrink: 0;
  }

  .status-dot.ok { background: #23d5ab; }
  .status-dot.warn { background: #fbbf24; }
  .status-dot.err { background: #f87171; }

  .status-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  button.btn {
    -webkit-app-region: no-drag !important;
    font-family: inherit;
    padding: 7px 14px;
    border-radius: 9px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.08);
    color: rgba(255, 255, 255, 0.9);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s, transform 0.12s;
  }

  button.btn:hover {
    background: rgba(255, 255, 255, 0.15);
  }

  button.btn:active {
    transform: scale(0.97);
  }

  button.btn-primary {
    border-color: rgba(35, 213, 171, 0.45);
    background: linear-gradient(135deg, rgba(35, 213, 171, 0.28), rgba(35, 166, 213, 0.28));
  }

  button.btn-primary:hover {
    background: linear-gradient(135deg, rgba(35, 213, 171, 0.42), rgba(35, 166, 213, 0.42));
  }

  button.btn-danger {
    border-color: rgba(248, 113, 113, 0.45);
    background: rgba(248, 113, 113, 0.22);
    color: #fecaca;
  }

  button.btn-danger:hover {
    background: rgba(248, 113, 113, 0.36);
  }
</style>
</head>
<body>
  <div class="window-wrapper" id="wrapper">
    <div class="drag-bar">
      <div class="title-group">
        <span class="title">__CSS_TITLE__</span>
        <span class="badge">__CSS_BADGE__</span>
      </div>
      <button class="close-btn" id="closeBtn" type="button" aria-label="__CSS_CLOSE__">
        <svg viewBox="0 0 14 14"><path d="M14 1.41L12.59 0 7 5.59 1.41 0 0 1.41 5.59 7 0 12.59 1.41 14 7 8.41 12.59 14 14 12.59 8.41 7z"/></svg>
      </button>
    </div>

    <div class="content">
      <div class="toolbar">
        <div class="toggles">
          <label class="switch-label">
            <span class="switch">
              <input type="checkbox" id="enabledToggle" checked />
              <span class="slider"></span>
            </span>
            <span>__CSS_ENABLED__</span>
          </label>
          <label class="switch-label">
            <span class="switch">
              <input type="checkbox" id="liveSyncToggle" checked />
              <span class="slider"></span>
            </span>
            <span>__CSS_LIVE_SYNC__</span>
          </label>
        </div>
        <span class="hint">__CSS_HINT__</span>
      </div>

      <div class="editor-shell" id="editorShell">
        <textarea id="cssInput" spellcheck="false" placeholder="__CSS_PLACEHOLDER__"></textarea>
      </div>

      <div class="footer">
        <div class="meta">
          <span class="status-dot" id="statusDot"></span>
          <span class="status-text" id="statusText">__CSS_LOADING__</span>
          <span id="counts"></span>
        </div>
        <div class="actions">
          <button class="btn" id="clearBtn" type="button">__CSS_CLEAR__</button>
          <button class="btn btn-primary" id="applyBtn" type="button">__CSS_APPLY__</button>
        </div>
      </div>
    </div>
  </div>

<script>
  const I18N = /*__CSS_I18N__*/{};
  const api = window.customCssAPI;
  const wrapper = document.getElementById('wrapper');
  const enabledToggle = document.getElementById('enabledToggle');
  const liveSyncToggle = document.getElementById('liveSyncToggle');
  const editorShell = document.getElementById('editorShell');
  const cssInput = document.getElementById('cssInput');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const counts = document.getElementById('counts');
  const clearBtn = document.getElementById('clearBtn');
  const applyBtn = document.getElementById('applyBtn');
  const closeBtn = document.getElementById('closeBtn');

  let debounceTimer = null;
  let clearConfirmTimer = null;

  function setStatus(kind, message) {
    statusDot.className = 'status-dot' + (kind ? ' ' + kind : '');
    statusText.textContent = message;
  }

  function updateCounts() {
    const val = cssInput.value;
    const lines = val.length === 0 ? 0 : val.split('\\n').length;
    counts.textContent = I18N.countsTemplate
      .replace('__LINES__', String(lines))
      .replace('__CHARS__', String(val.length));
  }

  function updateDisabledStyle() {
    editorShell.classList.toggle('disabled', !enabledToggle.checked);
  }

  async function pushSave() {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    try {
      const result = await api.save({
        enabled: enabledToggle.checked,
        css: cssInput.value,
      });
      if (result && result.error) {
        setStatus('err', I18N.statusError.replace('__ERROR__', result.error));
      } else if (result && result.applied) {
        setStatus('ok', I18N.statusAppliedLive);
      } else if (result && result.reason === 'disabled') {
        setStatus('warn', I18N.statusSavedDisabled);
      } else if (result && result.reason === 'empty') {
        setStatus('', I18N.statusEmpty);
      } else if (result && result.reason === 'theme') {
        setStatus('warn', I18N.statusSavedTheme);
      } else {
        setStatus('ok', I18N.statusSaved);
      }
    } catch (err) {
      setStatus('err', I18N.statusSaveFailed);
    }
  }

  function scheduleLiveSave() {
    if (!liveSyncToggle.checked) {
      setStatus('warn', I18N.statusUnsaved);
      return;
    }
    setStatus('', I18N.statusSyncing);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(pushSave, 250);
  }

  function resetClearButton() {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
    clearBtn.textContent = I18N.clear;
    clearBtn.classList.remove('btn-danger');
  }

  enabledToggle.addEventListener('change', () => {
    updateDisabledStyle();
    void pushSave();
  });

  liveSyncToggle.addEventListener('change', () => {
    try {
      localStorage.setItem('glassy-custom-css-live-sync', liveSyncToggle.checked ? '1' : '0');
    } catch {}
    if (liveSyncToggle.checked && debounceTimer === null) {
      void pushSave();
    }
  });

  cssInput.addEventListener('input', () => {
    updateCounts();
    resetClearButton();
    scheduleLiveSave();
  });

  cssInput.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'Enter')) {
      e.preventDefault();
      void pushSave();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = cssInput.selectionStart;
      const end = cssInput.selectionEnd;
      const val = cssInput.value;
      cssInput.value = val.slice(0, start) + '  ' + val.slice(end);
      cssInput.selectionStart = cssInput.selectionEnd = start + 2;
      updateCounts();
      scheduleLiveSave();
    }
  });

  applyBtn.addEventListener('click', () => {
    void pushSave();
  });

  clearBtn.addEventListener('click', () => {
    if (!cssInput.value) return;
    if (!clearConfirmTimer) {
      clearBtn.textContent = I18N.confirmClear;
      clearBtn.classList.add('btn-danger');
      clearConfirmTimer = setTimeout(resetClearButton, 3000);
      return;
    }
    resetClearButton();
    cssInput.value = '';
    updateCounts();
    void pushSave();
  });

  closeBtn.addEventListener('click', async () => {
    if (wrapper.classList.contains('closing')) return;
    if (debounceTimer !== null) {
      await pushSave();
    }
    wrapper.classList.add('closing');
    setTimeout(() => {
      void api.close();
    }, 180);
  });

  (async () => {
    try {
      const savedSync = localStorage.getItem('glassy-custom-css-live-sync');
      if (savedSync === '0') liveSyncToggle.checked = false;
    } catch {}

    try {
      const initial = await api.get();
      enabledToggle.checked = initial.enabled !== false;
      cssInput.value = typeof initial.css === 'string' ? initial.css : '';
      updateDisabledStyle();
      updateCounts();
      if (!enabledToggle.checked) {
        setStatus('warn', I18N.statusDisabled);
      } else if (!cssInput.value.trim()) {
        setStatus('', I18N.statusEmpty);
      } else {
        setStatus('ok', I18N.statusSynced);
      }
      cssInput.focus();
    } catch {
      setStatus('err', I18N.statusLoadFailed);
    }
  })();
</script>
</body>
</html>`;

export const openCustomCssWindow = (parentWin: BrowserWindow): void => {
  if (customCssWindow && !customCssWindow.isDestroyed()) {
    customCssWindow.focus();
    return;
  }

  const tempDir = app.getPath('temp');
  const preloadPath = path.join(tempDir, 'glassy-custom-css-preload.js');
  const htmlPath = path.join(tempDir, 'glassy-custom-css.html');
  const blCfg = config.plugins.getOptions<{ engine?: string }>('better-lyrics');
  const fontsCssPath = path.join(
    resolveBundledExtensionDir(betterLyricsExtensionFolder(blCfg?.engine)),
    'fonts',
    'fonts.css',
  );
  const fontsLink = fs.existsSync(fontsCssPath)
    ? `<link rel="stylesheet" href="${pathToFileURL(fontsCssPath).href}" />`
    : '';
  const escapeHtml = (value: string): string =>
    value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const cssI18n = {
    clear: t('main.custom-css.clear'),
    confirmClear: t('main.custom-css.confirm-clear'),
    countsTemplate: t('main.custom-css.counts', {
      lines: '__LINES__',
      chars: '__CHARS__',
    }),
    statusError: t('main.custom-css.status.error', { error: '__ERROR__' }),
    statusAppliedLive: t('main.custom-css.status.applied-live'),
    statusSavedDisabled: t('main.custom-css.status.saved-disabled'),
    statusEmpty: t('main.custom-css.status.empty'),
    statusSavedTheme: t('main.custom-css.status.saved-theme'),
    statusSaved: t('main.custom-css.status.saved'),
    statusSaveFailed: t('main.custom-css.status.save-failed'),
    statusUnsaved: t('main.custom-css.status.unsaved'),
    statusSyncing: t('main.custom-css.status.syncing'),
    statusDisabled: t('main.custom-css.status.disabled'),
    statusSynced: t('main.custom-css.status.synced'),
    statusLoadFailed: t('main.custom-css.status.load-failed'),
  };
  fs.writeFileSync(preloadPath, PRELOAD_CODE, 'utf8');
  fs.writeFileSync(
    htmlPath,
    EDITOR_HTML.replace(EDITOR_FONT_LINK_PLACEHOLDER, fontsLink)
      .replace('__CSS_TITLE__', () => escapeHtml(t('main.custom-css.title')))
      .replace('__CSS_BADGE__', () => escapeHtml(t('main.custom-css.badge')))
      .replace('__CSS_CLOSE__', () => escapeHtml(t('main.custom-css.close')))
      .replace('__CSS_ENABLED__', () => escapeHtml(t('main.custom-css.enabled')))
      .replace('__CSS_LIVE_SYNC__', () =>
        escapeHtml(t('main.custom-css.live-sync')),
      )
      .replace('__CSS_HINT__', () => escapeHtml(t('main.custom-css.hint')))
      .replace('__CSS_PLACEHOLDER__', () =>
        escapeHtml(t('main.custom-css.placeholder')),
      )
      .replace('__CSS_LOADING__', () => escapeHtml(t('main.custom-css.loading')))
      .replace('__CSS_CLEAR__', () => escapeHtml(t('main.custom-css.clear')))
      .replace('__CSS_APPLY__', () => escapeHtml(t('main.custom-css.apply')))
      .replace('/*__CSS_I18N__*/{}', () =>
        JSON.stringify(cssI18n).replace(/</g, '\\u003c'),
      ),
    'utf8',
  );

  const win = new BrowserWindow({
    parent: parentWin,
    width: 680,
    height: 580,
    minWidth: 460,
    minHeight: 400,
    resizable: true,
    title: t('main.custom-css.title'),
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    frame: false,
    transparent: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
    },
  });
  customCssWindow = win;

  ipcMain.removeHandler(IPC_GET);
  ipcMain.handle(IPC_GET, (event) => {
    if (event.sender !== win.webContents) {
      throw new Error('Unauthorized sender');
    }
    return getCustomCssConfig();
  });

  ipcMain.removeHandler(IPC_SAVE);
  ipcMain.handle(IPC_SAVE, async (event, payload: Partial<CustomCssConfig>) => {
    if (event.sender !== win.webContents) {
      throw new Error('Unauthorized sender');
    }
    const next: CustomCssConfig = {
      enabled:
        typeof payload?.enabled === 'boolean'
          ? payload.enabled
          : DEFAULT_CUSTOM_CSS.enabled,
      css: typeof payload?.css === 'string' ? payload.css : '',
    };
    config.set('options.customCss', next);
    if (parentWin.isDestroyed()) {
      return { applied: false, reason: 'destroyed' } satisfies ApplyResult;
    }
    return applyCustomCss(parentWin.webContents);
  });

  ipcMain.removeHandler(IPC_CLOSE);
  ipcMain.handle(IPC_CLOSE, (event) => {
    if (event.sender !== win.webContents) return;
    if (!win.isDestroyed()) {
      win.close();
    }
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });

  win.on('closed', () => {
    if (customCssWindow === win) {
      customCssWindow = null;
    }
    ipcMain.removeHandler(IPC_GET);
    ipcMain.removeHandler(IPC_SAVE);
    ipcMain.removeHandler(IPC_CLOSE);
  });

  win.loadFile(htmlPath).catch((err: unknown) => {
    console.error('[CustomCSS] Failed to load editor window:', err);
  });
};
