/**
 * Page props checked against PHP (fixtures from port/oracle/probes/LeadProbeTest.php):
 * the sign-in page after a full visit, and Workspace::toPageProps().
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { WorkspaceFactory } from '@tests/factories';
import { get, travelTo } from '@tests/harness';

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/http', name), 'utf8')) as Record<string, unknown>;

test('the sign-in page has the props PHP gives it', async () => {
    const response = (await get('/login')).assertOk();
    expect(response.inertiaPage().props).toEqual(fixture('login_page_props.json'));
});

test('Workspace::toPageProps matches PHP', async () => {
    travelTo(new Date('2026-12-03T10:00:00Z'));
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme', slug: 'acme' });
    expect(await workspace.toPageProps()).toEqual(fixture('workspace_to_page_props.json'));
});
