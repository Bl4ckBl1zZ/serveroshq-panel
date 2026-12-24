/**
 * The projects pages' props against PHP's, from port/oracle/probes/ProjectsProbeTest.php
 * (fixtures in tests/fixtures/projects-code). Shared props and the workspace are left out;
 * the project's uid and the owner's (faker) name are put in place on both sides.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Project } from '@/server/models/Project';
import type { Workspace } from '@/server/models/Workspace';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, travelTo } from '@tests/harness';
import { ownerOf, projectDeploy, projectMachine, reloadOnly } from '../../Feature/Projects.helpers';

type Bag = Record<string, unknown>;

const SHARED = new Set(['errors', 'name', 'celebrate', 'appUrl', 'selfHostedEdition', 'changelogLinks', 'dashboardUrl', 'siteOrigin', 'openSource', 'statusUrl', 'brand', 'docsUrl', 'feedbackUrl', 'auth', 'workspaces', 'extensions', 'upgrade', 'workspaceBase', 'workspaceAccess', 'viewingAs', 'workspaceTheme', 'setupGuide', 'setupStepsLeft', 'locale', 'locales', 'githubApp', 'githubAppSetup', 'agentsPreview', 'mobileLayout', 'panelVersion', 'rail', 'sidebarOpen', 'staff', 'workspace', 'flash']);

const fixture = (name: string): Bag => JSON.parse(readFileSync(join(__dirname, '../../fixtures/projects-code', `${name}.json`), 'utf8')) as Bag;

function own(props: Bag): Bag {
    return Object.fromEntries(Object.entries(props).filter(([key]) => !SHARED.has(key)));
}

/** Replaces each project uid and the owner's name with placeholders. */
function normalise(value: unknown, uids: string[], owner: string): unknown {
    let json = JSON.stringify(value);
    uids.forEach((uid, i) => (json = json.replaceAll(uid, `<uid${i}>`)));
    return JSON.parse(json.replaceAll(JSON.stringify(owner).slice(1, -1), '<owner>'));
}

const uidsOf = (index: Bag): string[] => (index.projects as { uid: string }[]).map((p) => p.uid);
const ownerIn = (index: Bag): string => ((index.projects as Bag[])[0].environments as { by: { name: string } }[])[0].by.name;

test('the projects list and a project’s page get PHP’s props', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret', 'services.github_app.webhook_secret': 'hook-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    travelTo('2026-05-01 10:00:00');

    const workspace = (await WorkspaceFactory.new().create({ slug: 'northwind', name: 'Northwind' })) as Workspace;
    const owner = await ownerOf(workspace);
    const machine = async (name: string, ip: string, services: Bag[]) => {
        const m = await projectMachine(workspace, name, ip, services);
        await m.forceFill({ provider: 'Hetzner', daemon_version: '0.1.1-pre.40' }).save();
        return m;
    };
    const web = await machine('web-1', '203.0.113.10', [{ key: 'docker:shop', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', details: { image: 'serveros/shop:abc' } }]);
    const db = await machine('db-1', '203.0.113.20', [{ key: 'docker:pg', name: 'serveros-shop-db-postgres-1', kind: 'container', status: 'running', details: { compose_project: 'serveros-shop-db' } }]);
    const stage = await machine('stage-1', '203.0.113.30', []);
    await projectDeploy(web, 'shop', { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), env: { APP_ENV: 'production' }, port: 3000, domains: ['shop.example.com'] });
    const spec = (await TemplateDeployment.make(ServiceTemplateCatalog.make().find('postgres')!, db, { service: 'shop-db', port: 5432, env: { POSTGRES_PASSWORD: 's3cret' } })).job();
    await projectDeploy(db, 'shop-db', JSON.parse(JSON.stringify(spec)));

    const base = workspace.url();
    (await actingAs(owner).post(`${base}/projects`, { name: 'Shop' })).assertRedirect();
    const project = await Project.query().sole();
    await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' });
    await actingAs(owner).post(`${base}/projects/${project.uid}/nodes`, { machine: db.id, name: 'shop-db' });
    const nodes = Object.fromEntries((await project.nodes().get()).map((n) => [n.name, n]));
    await actingAs(owner).post(`${base}/projects/${project.uid}/links`, { app: nodes.shop.id, resource: nodes['shop-db'].id });
    for (const [m, key] of [
        [web, 'web-key'],
        [db, 'db-key'],
    ] as const) {
        const job = (await DaemonJob.query().where('machine_id', m.id).where('kind', 'network').latest().first())!;
        await job.forceFill({ state: 'succeeded', result: { public_key: key } }).save();
        await ProjectNetwork.make().jobFinished((await job.fresh())!);
    }
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    (
        await actingAs(owner).post(`${base}/projects/${project.uid}/environments`, {
            name: 'Staging',
            source: (await project.production()).id,
            machines: { [web.id]: stage.id, [db.id]: stage.id },
            copy_data: true,
        })
    ).assertSessionHasNoErrors();
    (await actingAs(owner).patch(`${base}/projects/${project.uid}/previews`, { enabled: true, repo: 'acme/shop', machine: stage.id, domain: 'preview.example.com' })).assertSessionHasNoErrors();
    const empty = (await workspace.projects().create({ name: 'Empty' })) as Project;

    const staging = await project.environments().where('name', 'Staging').sole();
    await projectDeploy(stage, 'shop-staging', { type: 'deploy', service: 'shop-staging', repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40), env: { APP_ENV: 'staging', NEW: '1' }, domains: [], port: 3000 });

    const partial = async (url: string, component: string, keys: string) => (await reloadOnly(owner, url, component, keys)).inertiaProps() as Bag;

    const expectedIndex = fixture('projects-index');
    const phpUids = uidsOf(expectedIndex);
    const phpOwner = ownerIn(expectedIndex);
    const index = (await actingAs(owner).get(`${base}/projects`)).assertOk().inertiaProps() as Bag;
    const ourUids = uidsOf(index);
    expect(normalise(own(index), ourUids, owner.name)).toEqual(normalise(own(expectedIndex), phpUids, phpOwner));
    expect(own(await partial(`${base}/projects`, 'workspace/Projects', 'importSetup'))).toEqual(own(fixture('projects-index-import')));

    const url = `${base}/projects/${project.uid}?from=${staging.id}&to=${(await project.production()).id}&app=${nodes.shop.id}`;
    const show = (await actingAs(owner).get(url)).assertOk().inertiaProps() as Bag;
    expect(normalise(own(show), ourUids, owner.name)).toEqual(normalise(own(fixture('projects-show').props as Bag), phpUids, phpOwner));
    expect(own(await partial(url, 'workspace/ProjectShow', 'candidates,promotion,settings,repos'))).toEqual(own(fixture('projects-show-partial')));
    const emptyProps = (await actingAs(owner).get(`${base}/projects/${empty.uid}`)).assertOk().inertiaProps() as Bag;
    expect(normalise(own(emptyProps), ourUids, owner.name)).toEqual(normalise(own(fixture('projects-show-empty')), phpUids, phpOwner));
});
