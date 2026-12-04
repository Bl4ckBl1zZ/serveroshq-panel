/**
 * resources/js/components/workspace/settings/sections.ts: Vue's
 * provide(SETTINGS_SECTIONS, true) / inject(SETTINGS_SECTIONS), as a context.
 * WorkspaceSettingsLayout provides true; `useContext(SETTINGS_SECTIONS)` reads it.
 */
import { createContext } from 'react';

export const SETTINGS_SECTIONS = createContext<boolean>(false);
