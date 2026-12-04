/** tests/Feature/WorkspacePathsTest.php: the frontend is src/ui (resources/js in the Vue app). */
import path from 'node:path';
import { expect, test } from 'vitest';
import { BareWorkspacePaths } from '@tests/Support/BareWorkspacePaths';

test('the frontend builds workspace links with the workspace in them', () => {
    expect(BareWorkspacePaths.in(path.join(process.cwd(), 'src/ui')), "Build these with a Wayfinder route and onWorkspace(), or workspacePath('/...') from @/lib/workspaceRoute.").toEqual([]);
});

test('the check finds bare workspace paths and leaves wrapped and account paths alone', () => {
    const source = [
        "    router.post('/projects', data);",
        '    fetch(`/machines/${id}/files`);',
        '    <a href="/monitors">Monitors</a>',
        "    const a = workspacePath('/machines');",
        '    const b = workspacePath(',
        '        `/machines/${id}/settings/status`,',
        '    );',
        '    router.delete(`/settings/sessions/${key}`);',
        "    router.visit('/settings/profile');",
        "    const c = '/machinery';",
        "    const d = '/api/v1/machines';",
    ].join('\n'); // PHP's heredoc keeps 4 spaces of indentation

    expect(BareWorkspacePaths.segments()).toEqual(expect.arrayContaining(['machines', 'projects', 'monitors', 'settings']));
    expect(BareWorkspacePaths.inSource(source, 'Fixture.vue')).toEqual(["Fixture.vue:1  '/projects'", 'Fixture.vue:2  `/machines/${id}/files`', 'Fixture.vue:3  "/monitors"']);
});
