import path from 'node:path';
import process from 'node:process';

import { test, expect, _electron as electron } from '@playwright/test';

const appPath = path.resolve(import.meta.dirname, '..');
const musicUrl = 'https://music.youtube.com';

for (const nodeEnv of ['test', 'production']) {
  test(`App launches with scriptable Picture-in-Picture (${nodeEnv})`, async () => {
    const app = await electron.launch({
      cwd: appPath,
      env: { ...process.env, NODE_ENV: nodeEnv },
      args: [
        appPath,
        '--no-sandbox',
        '--disable-gpu',
        '--whitelisted-ips=',
        '--disable-dev-shm-usage',
      ],
    });

    try {
      await expect
        .poll(() =>
          app.windows().some((page) => page.url().startsWith(musicUrl)),
        )
        .toBe(true);
      const window = app
        .windows()
        .find((page) => page.url().startsWith(musicUrl));

      const consentForm = await window.$(
        "form[action='https://consent.youtube.com/save']",
      );
      if (consentForm) {
        await consentForm.click('button');
      }

      expect(window.url().startsWith(musicUrl)).toBe(true);

      const browserWindow = await app.browserWindow(window);
      const pipState = await browserWindow.evaluate((win) =>
        win.webContents.executeJavaScript(
          `(() => {
            const pip = window.open(
              'about:blank',
              'blyrics-pip',
              'popup=yes,width=720,height=300',
            );
            if (!pip) return null;

            try {
              pip.document.body.textContent = 'Floating lyrics';
              return {
                hasOpener: pip.opener === globalThis,
                text: pip.document.body.textContent,
                reusesWindow: window.open('', 'blyrics-pip') === pip,
                nodeIntegration: typeof pip.require,
              };
            } finally {
              pip.close();
            }
          })()`,
          true,
        ),
      );

      expect(pipState).toEqual({
        hasOpener: true,
        text: 'Floating lyrics',
        reusesWindow: true,
        nodeIntegration: 'undefined',
      });
    } finally {
      await app.close();
    }
  });
}
