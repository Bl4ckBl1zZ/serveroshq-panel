/** tests/Feature/DomainCheckTest.php */
import { test } from 'vitest';
import { app } from '@/server/laravel/container';
import type { Workspace } from '@/server/models/Workspace';
import { DomainResolver } from '@/server/support/Domains/DomainResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { ownerOf } from './AppsDeploy.helpers';

function fakeDns(records: Record<string, string[]>): void {
    app.instance(
        DomainResolver.KEY,
        new (class extends DomainResolver {
            override async addresses(domain: string): Promise<string[]> {
                return records[domain] ?? [];
            }
        })(),
    );
}

async function domainCheck(): Promise<[Workspace, string]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ ip_address: '203.0.113.7' });

    return [workspace, `${workspace.url()}/machines/${machine.id}/domain-check`];
}

test('a domain is ready once its A record points at the machine', async () => {
    const [workspace, url] = await domainCheck();
    fakeDns({ 'blog.example.com': ['203.0.113.7'] });

    (await actingAs(await ownerOf(workspace)).postJson(url, { domain: 'Blog.Example.com' })).assertOk().assertJson({
        domain: 'blog.example.com',
        status: 'ready',
        expected: '203.0.113.7',
        record: { type: 'A', name: 'blog.example.com', value: '203.0.113.7' },
    });
});

test('a missing, misdirected or Cloudflare-proxied domain says so', async () => {
    const [workspace, url] = await domainCheck();
    fakeDns({ 'elsewhere.example.com': ['198.51.100.9'], 'proxied.example.com': ['104.21.3.4'] });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, { domain: 'new.example.com' })).assertOk().assertJson({ status: 'missing', found: [] });

    (await actingAs(owner).postJson(url, { domain: 'elsewhere.example.com' })).assertOk().assertJson({ status: 'elsewhere', found: ['198.51.100.9'] });

    (await actingAs(owner).postJson(url, { domain: 'proxied.example.com' })).assertOk().assertJson({ status: 'proxied' });

    (await actingAs(owner).postJson(url, { domain: 'not a domain' })).assertUnprocessable().assertJsonValidationErrors(['domain']);
});

test('viewers cannot check domains', async () => {
    const [workspace, url] = await domainCheck();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).postJson(url, { domain: 'blog.example.com' })).assertForbidden();
});
