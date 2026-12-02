import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { test, expect, _electron as electron } from '@playwright/test';

process.env.NODE_ENV = 'test';

const appPath = path.resolve(import.meta.dirname, '..');

test('Pear Desktop App - With default settings, app is launched and visible', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'glassy-music-test-'));
  let app;
  try {
    app = await electron.launch({
      cwd: appPath,
      args: [
        appPath,
        `--user-data-dir=${profile}`,
        '--no-sandbox',
        '--disable-gpu',
        '--whitelisted-ips=',
        '--disable-dev-shm-usage',
      ],
    });

    const window = await app.firstWindow();

    const consentForm = await window.$(
      "form[action='https://consent.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com/save']",
    );
    if (consentForm) await consentForm.click('button');

    await expect(window).toHaveURL(/^https:\/\/music\.youtube\.com\//);
  } finally {
    await app?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
