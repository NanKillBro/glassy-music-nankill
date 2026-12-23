import { deepmerge } from 'deepmerge-ts';
import { deepEqual } from 'fast-equals';
import { allPlugins, getPluginStubSync } from 'virtual:plugins';

import { restart } from '@/providers/app-controls';

import { store } from './store';

import type { PluginConfig } from '@/types/plugins';

export function getPlugins() {
  return store.get('plugins') as Record<string, PluginConfig>;
}

export function isEnabledSync(plugin: string): boolean {
  const stubConfig = getPluginStubSync(plugin)?.config ?? { enabled: false };
  const stored =
    (store.get('plugins') as Record<string, PluginConfig>)[plugin] ?? {};
  const pluginConfig = deepmerge(stubConfig, stored);
  return pluginConfig !== undefined && Boolean(pluginConfig.enabled);
}

export async function isEnabled(plugin: string) {
  const pluginConfig = deepmerge(
    (await allPlugins())[plugin]?.config ?? { enabled: false },
    (store.get('plugins') as Record<string, PluginConfig>)[plugin] ?? {},
  );
  return pluginConfig !== undefined && pluginConfig.enabled;
}

/**
 * Set options for a plugin
 * @param plugin Plugin name
 * @param options Options to set
 * @param exclude Options to exclude from the options object
 */
export function setOptions<T>(
  plugin: string,
  options: T,
  exclude: string[] = ['enabled'],
) {
  const plugins = store.get('plugins') as Record<string, T>;
  // HACK: This is a workaround for preventing changed options from being overwritten
  exclude.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      delete options[key as keyof T];
    }
  });
  const nextPluginConfig = {
    ...plugins[plugin],
    ...options,
  };
  if (deepEqual(plugins[plugin], nextPluginConfig)) {
    return;
  }
  store.set('plugins', {
    ...plugins,
    [plugin]: nextPluginConfig,
  });
}

export function setMenuOptions<T>(
  plugin: string,
  options: T,
  exclude: string[] = ['enabled'],
) {
  setOptions(plugin, options, exclude);
  if (store.get('options.restartOnConfigChanges')) {
    restart();
  }
}

export function getOptions<T>(plugin: string): T {
  return (store.get('plugins') as Record<string, T>)[plugin];
}

export function enable(plugin: string) {
  setMenuOptions(plugin, { enabled: true }, []);
}

export function disable(plugin: string) {
  setMenuOptions(plugin, { enabled: false }, []);
}
