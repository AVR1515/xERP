import type { ComponentType } from 'react';
import type { Key } from '../i18n/en';

export type GroupId = 'overview' | 'masterdata' | 'finance' | 'operations' | 'people' | 'governance' | 'administration';

/**
 * Everything the shell needs to know about a module. Adding a module to the product means adding ONE file,
 * `src/modules/<name>.module.tsx`, that default-exports one of these (or an array of them).
 */
export interface ModuleDef {
  id: string;
  group: GroupId;
  label: Key;
  /** Hidden unless the user holds every listed permission. Omit for any signed-in user. */
  permission?: string | string[];
  /** Licence module code; shown locked when not licensed. Omit for core platform pages. */
  licenseModule?: string;
  /** Roadmap placeholder: listed but not yet available. */
  planned?: boolean;
  /** Letter pressed after `g` to jump here (e.g. `g o`). */
  shortcut?: string;
  component?: ComponentType;
}

export const defineModule = (m: ModuleDef): ModuleDef => m;
