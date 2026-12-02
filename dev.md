# Developer Guide

## Rust port

This branch uses a Rust Node-API addon for playback command dispatch, track
metadata, Discord activity, and scrobble scheduling. Electron hosts the YouTube
Music page, browser extensions, desktop windows, and plugin transports.

Install Rust 1.88 or newer and put Cargo on `PATH` in addition to the Node.js,
pnpm, and npm prerequisites. `pnpm build` and `pnpm dev` compile the addon for the
host. For packaging another architecture, install the corresponding Rust target
and system linker before running the existing distribution command. For example,
Apple Silicon can package Intel macOS with `rustup target add x86_64-apple-darwin`
and `pnpm dist:mac`. Linux ARM64 cross-builds also need an ARM64 GNU linker
configured for `aarch64-unknown-linux-gnu`. Windows uses MSVC for its target.

Run `pnpm test:parity` to replay the live TypeScript adapters against the original
source at `aa1bff1adb1fc6b04ee96744a74199ccec3a10cb`. Keep that commit available in
the checkout. `pnpm test` runs the Electron startup test after `pnpm build`.

The migration follows [rust-anything's TypeScript workflow](https://github.com/erkamyaman/rust-anything/blob/e30b26dfdd46e9b455af3b676103573cd2271126/skills/rust-anything/languages/typescript.md),
using the original as a behavioral reference and porting one boundary at a time.
Glassy Music's GPLv3 license and Pear Desktop notice apply to this modified
version. The migration reference is offered under MIT or Apache-2.0.

## Dev

```bash
git clone https://github.com/NanKillBro/glassy-music-nankill
cd glassy-music-nankill
pnpm install --frozen-lockfile
pnpm dev
```

Instead of installing pnpm on your system, you can also use [devcontainers](https://containers.dev/). You can use devcontainers either as a development environment in VS Code, or as a way to easily build the project without installing dependencies on your host system.

Note that this has it's own limitations (for example, GUI doesn't work on, at least some, Linux hosts).

## Build your own plugins

Using plugins, you can:

- manipulate the app - the `BrowserWindow` from electron is passed to the plugin handler
- change the front by manipulating the HTML/CSS

### Creating a plugin

Create a folder in `src/plugins/YOUR-PLUGIN-NAME`:

- `index.ts`: the main file of the plugin
```typescript
import style from './style.css?inline'; // import style as inline

import { createPlugin } from '@/utils';

export default createPlugin({
  name: 'Plugin Label',
  restartNeeded: true, // if value is true, ytmusic show restart dialog
  config: {
    enabled: false,
  }, // your custom config
  stylesheets: [style], // your custom style,
  menu: async ({ getConfig, setConfig }) => {
    // All *Config methods are wrapped Promise<T>
    const config = await getConfig();
    return [
      {
        label: 'menu',
        submenu: [1, 2, 3].map((value) => ({
          label: `value ${value}`,
          type: 'radio',
          checked: config.value === value,
          click() {
            setConfig({ value });
          },
        })),
      },
    ];
  },
  backend: {
    start({ window, ipc }) {
      window.maximize();

      // you can communicate with renderer plugin
      ipc.handle('some-event', () => {
        return 'hello';
      });
    },
    // it fired when config changed
    onConfigChange(newConfig) { /* ... */ },
    // it fired when plugin disabled
    stop(context) { /* ... */ },
  },
  renderer: {
    async start(context) {
      console.log(await context.ipc.invoke('some-event'));
    },
    // Only renderer available hook
    onPlayerApiReady(api, context) {
      // set plugin config easily
      context.setConfig({ myConfig: api.getVolume() });
    },
    onConfigChange(newConfig) { /* ... */ },
    stop(_context) { /* ... */ },
  },
  preload: {
    async start({ getConfig }) {
      const config = await getConfig();
    },
    onConfigChange(newConfig) {},
    stop(_context) {},
  },
});
```

### Common use cases

- injecting custom CSS: create a `style.css` file in the same folder then:

```typescript
// index.ts
import style from './style.css?inline'; // import style as inline

import { createPlugin } from '@/utils';

export default createPlugin({
  name: 'Plugin Label',
  restartNeeded: true, // if value is true, pear-desktop will show a restart dialog
  config: {
    enabled: false,
  }, // your custom config
  stylesheets: [style], // your custom style
  renderer() {} // define renderer hook
});
```

- If you want to change the HTML:

```typescript
import { createPlugin } from '@/utils';

export default createPlugin({
  name: 'Plugin Label',
  restartNeeded: true, // if value is true, ytmusic will show the restart dialog
  config: {
    enabled: false,
  }, // your custom config
  renderer() {
    console.log('hello from renderer');
  } // define renderer hook
});
```

- communicating between the front and back: can be done using the ipcMain module from electron. See `index.ts` file and
  example in `sponsorblock` plugin.

## Production Preview

```bash
pnpm start
```

## Tests

```bash
pnpm test
```

Uses [Playwright](https://playwright.dev/) to test the app.
