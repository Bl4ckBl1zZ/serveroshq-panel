/** tests/js/file-browser-save.test.mjs */
import { test } from 'vitest';
import { fileBrowserSaveScenarios } from './fileBrowserSaveScenarios';

for (const [name, run] of fileBrowserSaveScenarios) {
    test(name, run);
}
