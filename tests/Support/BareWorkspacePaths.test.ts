import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { BareWorkspacePaths } from './BareWorkspacePaths';

// The fixture from tests/Feature/WorkspacePathsTest.php, verbatim.
const source = [
    "router.post('/projects', data);",
    'fetch(`/machines/${id}/files`);',
    '<a href="/monitors">Monitors</a>',
    "const a = workspacePath('/machines');",
    'const b = workspacePath(',
    '    `/machines/${id}/settings/status`,',
    ');',
    'router.delete(`/settings/sessions/${key}`);',
    "router.visit('/settings/profile');",
    "const c = '/machinery';",
    "const d = '/api/v1/machines';",
].join('\n');

describe('BareWorkspacePaths', () => {
    test('segments come from the workspace routes', () => {
        expect(BareWorkspacePaths.segments()).toEqual(expect.arrayContaining(['machines', 'projects', 'monitors', 'settings']));
    });

    test('finds bare workspace paths and leaves wrapped and account paths alone', () => {
        expect(BareWorkspacePaths.inSource(source, 'Fixture.vue')).toEqual(["Fixture.vue:1  '/projects'", 'Fixture.vue:2  `/machines/${id}/files`', 'Fixture.vue:3  "/monitors"']);
    });

    test('a path with a query or a fragment is still bare, and the name defaults to source', () => {
        expect(BareWorkspacePaths.inSource("\n\nvisit('/machines?status=down')")).toEqual(["source:3  '/machines?status=down'"]);
        expect(BareWorkspacePaths.inSource('const x = 1;')).toEqual([]);
        expect(BareWorkspacePaths.inSource("// café\nlink('/machines/é');", 'Ü.tsx')).toEqual(["Ü.tsx:2  '/machines/é'"]);
    });

    test('in() scans the tree in order and skips generated and admin folders', () => {
        const root = mkdtempSync(join(tmpdir(), 'bare-paths-'));
        try {
            mkdirSync(join(root, 'pages/admin'), { recursive: true });
            mkdirSync(join(root, 'components'), { recursive: true });
            writeFileSync(join(root, 'pages/Machines.tsx'), "router.post('/projects');\n");
            writeFileSync(join(root, 'pages/admin/Users.tsx'), "router.post('/projects');\n");
            writeFileSync(join(root, 'components/Nav.ts'), "\nconst m = '/monitors';\n");
            writeFileSync(join(root, 'components/notes.md'), "'/monitors'\n");
            expect(BareWorkspacePaths.in(root + '/')).toEqual(["components/Nav.ts:2  '/monitors'", "pages/Machines.tsx:1  '/projects'"]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
