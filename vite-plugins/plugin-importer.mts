import { readFileSync } from 'node:fs';
import { basename, resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { globSync } from 'glob';
import {
  Project,
  ts,
  type Node,
  type ObjectLiteralExpression,
} from 'ts-morph';

// HACK: DO NOT USE @ ALIAS IN THIS FILE, IT WILL CAUSE PROBLEMS
import { Platform } from '../src/types/plugins';

const kebabToCamel = (text: string) =>
  text.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

const __dirname = dirname(fileURLToPath(import.meta.url));
const globalProject = new Project({
  tsConfigFilePath: resolve(__dirname, '..', 'tsconfig.json'),
  skipAddingFilesFromTsConfig: true,
  skipLoadingLibFiles: true,
  skipFileDependencyResolution: true,
});

const getPropertyName = (prop: Node): string | null => {
  const kind = prop.getKind();
  if (
    kind === ts.SyntaxKind.PropertyAssignment ||
    kind === ts.SyntaxKind.ShorthandPropertyAssignment ||
    kind === ts.SyntaxKind.MethodDeclaration
  ) {
    return prop.getFirstChildByKindOrThrow(ts.SyntaxKind.Identifier).getText();
  }
  return null;
};

interface PluginCapabilities {
  hasBackend: boolean;
  hasMenu: boolean;
  hasPreload: boolean;
  hasRenderer: boolean;
  hasStylesheets: boolean;
}

const inspectPluginCapabilities = (absolutePath: string): PluginCapabilities => {
  const fileContent = readFileSync(absolutePath, 'utf8');
  const src = globalProject.createSourceFile(
    '_inspect_' + basename(absolutePath),
    fileContent,
    { overwrite: true },
  );

  const unwrap = (expr: Node): ObjectLiteralExpression | undefined => {
    if (expr.getKind() === ts.SyntaxKind.ObjectLiteralExpression) {
      return expr.asKindOrThrow(ts.SyntaxKind.ObjectLiteralExpression);
    }
    if (expr.getKind() === ts.SyntaxKind.CallExpression) {
      const callExpr = expr.asKindOrThrow(ts.SyntaxKind.CallExpression);
      if (
        callExpr.getArguments().length === 1 &&
        callExpr.getExpression().getText() === 'createPlugin'
      ) {
        const arg = callExpr.getArguments()[0];
        if (arg.getKind() === ts.SyntaxKind.ObjectLiteralExpression) {
          return arg.asKindOrThrow(ts.SyntaxKind.ObjectLiteralExpression);
        }
      }
    }
    return undefined;
  };

  let objExpr: ObjectLiteralExpression | undefined;
  const defaultExportAssignment = src.getExportAssignment(
    (ea) => !ea.isExportEquals(),
  );
  if (defaultExportAssignment) {
    objExpr = unwrap(defaultExportAssignment.getExpression());
  }
  if (!objExpr) {
    const defaultExportDecl = src.getExportedDeclarations().get('default');
    if (defaultExportDecl && defaultExportDecl.length > 0) {
      objExpr = unwrap(defaultExportDecl[0]);
    }
  }

  const names = new Set<string>();
  if (objExpr) {
    for (const prop of objExpr.getProperties()) {
      const name = getPropertyName(prop);
      if (name) names.add(name);
    }
  }

  return {
    hasBackend: names.has('backend'),
    hasMenu: names.has('menu'),
    hasPreload: names.has('preload'),
    hasRenderer: names.has('renderer'),
    hasStylesheets: names.has('stylesheets'),
  };
};

export const pluginVirtualModuleGenerator = (
  mode: 'main' | 'preload' | 'renderer',
) => {
  const srcPath = resolve(__dirname, '..', 'src');
  const plugins = globSync([
    'src/plugins/*/index.{js,ts,jsx,tsx}',
    'src/plugins/*.{js,ts,jsx,tsx}',
    '!src/plugins/utils/**/*',
    '!src/plugins/utils/*',
  ])
    .sort()
    .map((filePath) => {
      let name = basename(filePath);
      if (
        name === 'index.ts' ||
        name === 'index.js' ||
        name === 'index.jsx' ||
        name === 'index.tsx'
      ) {
        name = basename(resolve(filePath, '..'));
      }

      name = name.replace(extname(name), '');
      const absolutePath = resolve(srcPath, '..', filePath).replace(/\\/g, '/');
      const caps = inspectPluginCapabilities(absolutePath);

      return { name, path: filePath, absolutePath, caps };
    });

  const src = globalProject.createSourceFile(
    'vm:pluginIndexes',
    (writer) => {
      // Lightweight metadata-only stubs (stripped of backend/preload/renderer/menu/stylesheets)
      if (mode === 'main' || mode === 'preload') {
        for (const { name, absolutePath } of plugins) {
          writer.writeLine(
            `import ${kebabToCamel(name)}Stub from '${absolutePath}?plugin-stub';`,
          );
        }
        writer.blankLine();
      }

      if (mode === 'main') {
        // Dynamic imports only for plugins that actually have a backend or menu hook.
        const mainLoadable = plugins.filter(
          ({ caps }) => caps.hasBackend || caps.hasMenu,
        );
        writer.writeLine('const mainPluginLoaders = {');
        for (const { name, absolutePath } of mainLoadable) {
          writer.writeLine(
            `  "${name}": () => import('${absolutePath}').then((mod) => mod.default),`,
          );
        }
        writer.writeLine('};');
        writer.writeLine(
          `const backendPluginIdSet = new Set(${JSON.stringify(
            plugins.filter(({ caps }) => caps.hasBackend).map((p) => p.name),
          )});`,
        );
        writer.writeLine(
          `const menuPluginIdSet = new Set(${JSON.stringify(
            plugins.filter(({ caps }) => caps.hasMenu).map((p) => p.name),
          )});`,
        );
      } else if (mode === 'preload') {
        // Only bundle full modules for plugins that actually define a preload hook.
        const preloadable = plugins.filter(({ caps }) => caps.hasPreload);
        for (const { name, absolutePath } of preloadable) {
          writer.writeLine(
            `import ${kebabToCamel(name)}PluginImport from "${absolutePath}";`,
          );
        }
      } else {
        // Renderer: only bundle plugins that define renderer logic or stylesheets.
        const renderable = plugins.filter(
          ({ caps }) => caps.hasRenderer || caps.hasStylesheets,
        );
        for (const { name, absolutePath } of renderable) {
          writer.writeLine(
            `import ${kebabToCamel(name)}PluginImport from "${absolutePath}";`,
          );
        }
      }

      writer.blankLine();
      if (mode === 'main' || mode === 'preload') {
        writer.writeLine("import is from 'electron-is';");
        writer.writeLine('globalThis.electronIs = is;');
      }
      writer.write(supportsPlatform.toString());
      writer.blankLine();

      if (mode === 'main') {
        writer.writeLine('const rawStubs = {');
        for (const { name } of plugins) {
          writer.writeLine(`  "${name}": ${kebabToCamel(name)}Stub,`);
        }
        writer.writeLine('};');
        writer.writeLine('let filteredStubsCache = null;');
        writer.writeLine('const getFilteredStubs = () => {');
        writer.writeLine('  if (filteredStubsCache) return filteredStubsCache;');
        writer.writeLine('  const acc = {};');
        writer.writeLine('  for (const [name, stub] of Object.entries(rawStubs)) {');
        writer.writeLine('    if (stub && supportsPlatform(stub)) acc[name] = stub;');
        writer.writeLine('  }');
        writer.writeLine('  filteredStubsCache = acc;');
        writer.writeLine('  return acc;');
        writer.writeLine('};');
        writer.blankLine();

        writer.writeLine(
          'export const allPlugins = () => Promise.resolve(getFilteredStubs());',
        );
        writer.writeLine(
          'export const getPluginStubSync = (id) => getFilteredStubs()[id];',
        );
        writer.writeLine(
          'export const mainPluginIds = () => Object.keys(getFilteredStubs()).filter((id) => backendPluginIdSet.has(id));',
        );
        writer.writeLine(
          'export const hasMenuPlugin = (id) => menuPluginIdSet.has(id) && Boolean(getFilteredStubs()[id]);',
        );
        writer.blankLine();

        writer.writeLine('const loadedMainPluginPromises = new Map();');
        writer.writeLine('export const loadMainPlugin = async (id) => {');
        writer.writeLine('  if (!getFilteredStubs()[id]) return undefined;');
        writer.writeLine('  const loader = mainPluginLoaders[id];');
        writer.writeLine('  if (!loader) return undefined;');
        writer.writeLine('  let pending = loadedMainPluginPromises.get(id);');
        writer.writeLine('  if (!pending) {');
        writer.writeLine('    pending = loader();');
        writer.writeLine('    loadedMainPluginPromises.set(id, pending);');
        writer.writeLine('  }');
        writer.writeLine('  return await pending;');
        writer.writeLine('};');
        writer.blankLine();

        writer.writeLine('export const mainPlugins = async () => {');
        writer.writeLine('  const ids = mainPluginIds();');
        writer.writeLine(
          '  const entries = await Promise.all(ids.map(async (id) => [id, await loadMainPlugin(id)]));',
        );
        writer.writeLine('  const acc = {};');
        writer.writeLine('  for (const [id, plg] of entries) {');
        writer.writeLine("    if (plg && plg['backend']) acc[id] = plg;");
        writer.writeLine('  }');
        writer.writeLine('  return acc;');
        writer.writeLine('};');
      } else if (mode === 'preload') {
        writer.writeLine('const rawStubs = {');
        for (const { name } of plugins) {
          writer.writeLine(`  "${name}": ${kebabToCamel(name)}Stub,`);
        }
        writer.writeLine('};');
        writer.writeLine('let filteredStubsCache = null;');
        writer.writeLine('const getFilteredStubs = () => {');
        writer.writeLine('  if (filteredStubsCache) return filteredStubsCache;');
        writer.writeLine('  const acc = {};');
        writer.writeLine('  for (const [name, stub] of Object.entries(rawStubs)) {');
        writer.writeLine('    if (stub && supportsPlatform(stub)) acc[name] = stub;');
        writer.writeLine('  }');
        writer.writeLine('  filteredStubsCache = acc;');
        writer.writeLine('  return acc;');
        writer.writeLine('};');
        writer.writeLine(
          'export const allPlugins = () => Promise.resolve(getFilteredStubs());',
        );
        writer.writeLine(
          'export const getPluginStubSync = (id) => getFilteredStubs()[id];',
        );
        writer.blankLine();

        const preloadable = plugins.filter(({ caps }) => caps.hasPreload);
        writer.writeLine('let preloadPluginsCache = null;');
        writer.writeLine('export const preloadPlugins = () => {');
        writer.writeLine('  if (!preloadPluginsCache) {');
        writer.writeLine('    const raw = {');
        for (const { name } of preloadable) {
          writer.writeLine(`      "${name}": ${kebabToCamel(name)}PluginImport,`);
        }
        writer.writeLine('    };');
        writer.writeLine('    const acc = {};');
        writer.writeLine('    for (const [name, plg] of Object.entries(raw)) {');
        writer.writeLine(
          "      if (plg && plg['preload'] && supportsPlatform(plg)) acc[name] = plg;",
        );
        writer.writeLine('    }');
        writer.writeLine('    preloadPluginsCache = acc;');
        writer.writeLine('  }');
        writer.writeLine('  return Promise.resolve(preloadPluginsCache);');
        writer.writeLine('};');
      } else {
        const renderable = plugins.filter(
          ({ caps }) => caps.hasRenderer || caps.hasStylesheets,
        );
        writer.writeLine('let rendererPluginsCache = null;');
        writer.writeLine('export const rendererPlugins = () => {');
        writer.writeLine('  if (!rendererPluginsCache) {');
        writer.writeLine('    const raw = {');
        for (const { name } of renderable) {
          writer.writeLine(`      "${name}": ${kebabToCamel(name)}PluginImport,`);
        }
        writer.writeLine('    };');
        writer.writeLine('    const acc = {};');
        writer.writeLine('    for (const [name, plg] of Object.entries(raw)) {');
        writer.writeLine(
          "      if (plg && (plg['renderer'] || plg['stylesheets']) && supportsPlatform(plg)) acc[name] = plg;",
        );
        writer.writeLine('    }');
        writer.writeLine('    rendererPluginsCache = acc;');
        writer.writeLine('  }');
        writer.writeLine('  return Promise.resolve(rendererPluginsCache);');
        writer.writeLine('};');
        writer.writeLine('export const allPlugins = () => rendererPlugins();');
      }
      writer.blankLine();
    },
    { overwrite: true },
  );

  return src.getText();
};

function supportsPlatform({ platform }: { platform: string }) {
  if (typeof platform !== 'number') return true;

  const is = (
    globalThis as typeof globalThis & {
      electronIs: typeof import('electron-is');
    }
  ).electronIs;

  if (is.windows()) return (platform & Platform.Windows) !== 0;
  if (is.macOS()) return (platform & Platform.macOS) !== 0;
  if (is.linux()) return (platform & Platform.Linux) !== 0;
  if (is.freebsd()) return (platform & Platform.Freebsd) !== 0;

  // unknown platform
  return false;
}
