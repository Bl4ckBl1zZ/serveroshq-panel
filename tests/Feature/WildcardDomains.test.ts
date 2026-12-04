/** tests/Feature/WildcardDomainsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { DomainResolver } from '@/server/support/Domains/DomainResolver';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { fakeGateway, ownerOf, sentJobs } from './AppsDeploy.helpers';

async function wildcardApp(domains: string[] = ['acme.io'], version = '0.1.1-pre.34'): Promise<[Workspace, Machine, string]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version }).save();

    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'crm',
        state: 'succeeded',
        log: [],
        command: {
            job: { type: 'deploy', service: 'crm', repo: 'https://github.com/acme/crm.git', commit: 'a'.repeat(40), env: { APP_URL: 'https://acme.io' }, domains, port: 3000 },
        },
    });

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sentDeploy(): Record<string, any> {
    const jobs = sentJobs();
    expect(jobs).toHaveLength(1);

    return jobs[0];
}

test('a wildcard deploy serves the domain and every subdomain under it', () => {
    expect(DeployRequest.domains('Acme.io', true)).toEqual(['acme.io', '*.acme.io']);
    expect(DeployRequest.domains('acme.io')).toEqual(['acme.io']);
    expect(DeployRequest.domains(null, true)).toEqual([]);
    expect(DeployRequest.isWildcard(['acme.io', '*.acme.io'])).toBe(true);
    expect(DeployRequest.isWildcard(['acme.io', '*.other.io'])).toBe(false);
    expect(DeployRequest.isWildcard([])).toBe(false);
    expect(DeployRequest.plainDomains(['acme.io', '*.acme.io'])).toEqual(['acme.io']);

    const job = DeployRequest.gitJob({ service: 'crm', repo: 'https://github.com/acme/crm.git', commit: 'a'.repeat(40), port: 3000, health_path: '/', domain: 'acme.io', wildcard: true });
    expect(job.domains).toEqual(['acme.io', '*.acme.io']);
});

test('ticking wildcard on the same domain redeploys with every subdomain, leaving settings alone', async () => {
    const [workspace, , url] = await wildcardApp();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/crm/domain`, { domain: 'acme.io', wildcard: true, move_settings: false })).assertAccepted();

    const job = sentDeploy();
    expect(job.domains).toEqual(['acme.io', '*.acme.io']);
    expect(job.env.APP_URL).toBe('https://acme.io');
});

test('moving a wildcard app keeps its subdomains and moves only the plain domain in settings', async () => {
    const [workspace, , url] = await wildcardApp(['acme.io', '*.acme.io']);

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/crm/domain`, { domain: 'acmecrm.io', move_settings: true })).assertAccepted();

    const job = sentDeploy();
    expect(job.domains).toEqual(['acmecrm.io', '*.acmecrm.io']);
    expect(job.env.APP_URL).toBe('https://acmecrm.io');
});

test('unticking wildcard serves only the domain again, and the same setting twice is refused', async () => {
    const [workspace, , url] = await wildcardApp(['acme.io', '*.acme.io']);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}/apps/crm/domain`, { domain: 'acme.io', wildcard: true })).assertUnprocessable().assertJsonValidationErrors('domain');

    (await actingAs(owner).postJson(`${url}/apps/crm/domain`, { domain: 'acme.io', wildcard: false })).assertAccepted();

    expect(sentDeploy().domains).toEqual(['acme.io']);
});

test('a daemon too old for wildcards is told to update, and nothing is sent', async () => {
    const [workspace, , url] = await wildcardApp(['acme.io'], '0.1.1-pre.33');

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/crm/domain`, { domain: 'acme.io', wildcard: true }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ wildcard: 'too old for wildcard subdomains' });

    Http.assertNotSent((request: ClientRequest) => request.url().endsWith('/commands'));
});

test('the DNS check says whether every subdomain points at the machine too', async () => {
    const [workspace, , url] = await wildcardApp();
    const owner = await ownerOf(workspace);

    app.instance(
        DomainResolver.KEY,
        new (class extends DomainResolver {
            override async addresses(domain: string): Promise<string[]> {
                if (domain === 'acme.io') return ['203.0.113.7'];
                if (domain.startsWith('serveros-check-') && domain.endsWith('.acme.io')) return ['198.51.100.9'];

                return [];
            }
        })(),
    );

    (await actingAs(owner).postJson(`${url}/domain-check`, { domain: 'acme.io', wildcard: true })).assertOk().assertJson({
        status: 'ready',
        wildcard: { domain: '*.acme.io', status: 'elsewhere', record: { type: 'A', name: '*.acme.io', value: '203.0.113.7' } },
    });

    (await actingAs(owner).postJson(`${url}/domain-check`, { domain: 'acme.io' })).assertOk().assertJsonMissingPath('wildcard');
});
