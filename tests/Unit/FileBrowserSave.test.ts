/** tests/Unit/FileBrowserSaveTest.php: ran tests/js/file-browser-save.test.mjs and expected it to pass. */
import { expect, it } from 'vitest';
import { fileBrowserSaveScenarios } from '../js/fileBrowserSaveScenarios';

it('keeps file editor saves consistent when editing or navigating during a write', async () => {
    const failures: string[] = [];
    for (const [name, run] of fileBrowserSaveScenarios) {
        try {
            await run();
        } catch (error) {
            failures.push(`${name}: ${(error as Error).message}`);
        }
    }

    expect(failures).toEqual([]);
});
