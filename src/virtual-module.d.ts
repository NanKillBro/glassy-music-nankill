declare module 'virtual:plugins' {
  import type { PluginConfig, PluginDef } from '@/types/plugins';

  type Plugin = PluginDef<unknown, unknown, unknown, PluginConfig>;
  type PluginStub = Omit<Plugin, 'backend' | 'preload' | 'renderer' | 'menu'>;

  export const mainPlugins: () => Promise<Record<string, Plugin>>;
  export const mainPluginIds: () => string[];
  export const hasMenuPlugin: (id: string) => boolean;
  export const loadMainPlugin: (id: string) => Promise<Plugin | undefined>;
  export const getPluginStubSync: (id: string) => PluginStub | undefined;
  export const preloadPlugins: () => Promise<Record<string, Plugin>>;
  export const rendererPlugins: () => Promise<Record<string, Plugin>>;

  export const allPlugins: () => Promise<Record<string, PluginStub>>;
}

declare module 'virtual:i18n' {
  import type { LanguageResources } from '@/i18n/resources/@types';

  export const languageLabels: Record<
    string,
    { name: string; localName: string }
  >;
  export const availableLanguages: string[];
  export const loadLanguageResource: (
    name: string,
  ) => Promise<LanguageResources[string]['translation'] | undefined>;
  export const languageResources: () => Promise<LanguageResources>;
}
