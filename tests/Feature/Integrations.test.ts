/** tests/Feature/IntegrationsTest.php */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { Plan } from '@/server/enums/Plan';
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, route, matchArray } from '@tests/harness';

type Row = Record<string, unknown>;

function integrationsUrl(workspace: Workspace, path = '/integrations'): string {
    return workspace.url() + path;
}

async function integrationsProps(workspace: Workspace, user: User | null = null): Promise<Row> {
    const response = await actingAs(user ?? (await workspace.related<User>('owner'))).get(integrationsUrl(workspace));
    response.assertOk();

    return response.inertiaProps() as Row;
}

const keyBy = (rows: unknown, key = 'key'): Record<string, Row> => Object.fromEntries((rows as Row[]).map((row) => [String(row[key]), row]));
const firstWhere = (rows: unknown, key: string, value: unknown): Row | undefined => (rows as Row[]).find((row) => row[key] === value);

async function integrationsByKey(workspace: Workspace, user: User | null = null): Promise<Record<string, Row>> {
    return keyBy((await integrationsProps(workspace, user)).integrations);
}

async function integrationsMember(workspace: Workspace, role: string, customRole: number | null = null): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role, custom_role_id: customRole });

    return user;
}

async function integrationsDestination(workspace: Workspace, name: string, endpoint: string | null, target: Machine | null = null): Promise<BackupDestination> {
    const destination = new BackupDestination({
        name,
        type: endpoint === null ? 'machine' : 's3',
        settings: endpoint === null ? null : { endpoint, region: 'auto', bucket: 'b', access_key: 'k', secret_key: 's', path_style: true, prefix: '' },
        machine_id: target?.id ?? null,
    });
    destination.workspace_id = workspace.id;
    await destination.save();

    return destination;
}

async function integrationsWorkflow(workspace: Workspace, name: string, rules: Row, enabled = true): Promise<void> {
    await workspace.workflows().create({
        name,
        enabled,
        trigger: 'machine.offline',
        graph: {
            nodes: [
                { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'machine.offline' } },
                { id: 'h', kind: 'http', x: 0, y: 200, title: '', description: '', rules: { method: 'POST', ...rules } },
            ],
            edges: [{ id: 'e', source: 't', port: 'out', target: 'h' }],
        },
    });
}

test('the page lists the whole catalogue by category, with nothing connected in a new workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await workspace.related<User>('owner')).get(integrationsUrl(workspace)))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Integrations')
                .has('integrations', 29)
                .has('categories', 4)
                .where('categories.0.key', 'developer')
                .where('categories.3.icon', 'sparkle-fill')
                .where('integrations.0.key', 'github')
                .where('integrations.0.tags', ['Deploys', 'Previews', 'Checks'])
                .where('canConnect', true)
                .has('connections', 0)
                .has('alerts'),
        );

    const items = await integrationsByKey(workspace);
    const counts: Record<string, number> = {};
    for (const item of Object.values(items)) counts[String(item.category)] = (counts[String(item.category)] ?? 0) + 1;
    expect(Object.values(items).filter((item) => item.connected === true)).toEqual([]);
    expect(Object.entries(counts)).toEqual(Object.entries({ developer: 6, communication: 6, cloud: 11, ai: 6 }));
    expect(items.teams.initials).toBe('MT');
    expect(items.netbird.logo).toBe('netbird');
    expect(items.netbird.initials).toBeNull();
    expect(items.openrouter.logo).toBe('openrouter');
    expect(items.slack.action).toStrictEqual({ label: 'Connect', alerts: true });
    expect(items['docker-hub'].action).toStrictEqual({ label: 'Connect', connect: 'docker-hub' });
    expect(items.backblaze.action).toStrictEqual({ label: 'Connect', connect: 'backblaze' });
    expect(items.r2.action).toStrictEqual({ label: 'Connect', connect: 'r2' });
    expect(items.anthropic.action).toStrictEqual({ label: 'Connect', connect: 'anthropic' });
    expect(items.pagerduty.action).toStrictEqual({ label: 'Connect', connect: 'pagerduty' });
});

test('integrations nobody has connected are never shown as connected and offer Connect', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await MachineFactory.new().for(workspace).create({ provider: 'Hetzner' });
    await workspace.forceFill({ alert_webhook_url: 'https://acme.webhook.office.com/hook' }).save();

    const items = await integrationsByKey(workspace);

    for (const key of ['hetzner', 'digitalocean', 'vultr', 'aws', 'ovhcloud', 'proxmox', 'railway', 'gitlab', 'sentry', 'pagerduty', 'linear', 'tailscale', 'backblaze', 'r2', 'n8n', 'grafana', 'teams', 'openbao']) {
        expect(items[key].connected, key).toBe(false);
        expect(items[key].action, key).toStrictEqual({ label: 'Connect', connect: key });
    }
});

test('GitHub is connected from the workspace’s real installations, and connects through the GitHub App when it is set up', async () => {
    const workspace = await WorkspaceFactory.new().create();

    expect((await integrationsByKey(workspace)).github.action).toStrictEqual({ label: 'Connect', unavailable: true });

    config({ 'services.github_app': { id: '1', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh', private_key: Buffer.from('key').toString('base64') } });
    expect((await integrationsByKey(workspace)).github.action).toStrictEqual({ label: 'Connect', href: '/settings/github/connect' });

    await workspace.githubInstallations().create({ installation_id: 77, account_login: 'acme', account_type: 'Organization', repository_ids: [1, 2, 3, 4, 5, 6] });
    const props = await integrationsProps(workspace);
    const github = firstWhere(props.integrations, 'key', 'github')!;

    expect(github.connected).toBe(true);
    expect(github.action).toStrictEqual({ label: 'Manage', href: '/settings/general#github' });
    expect((props.connections as Row[])[0]).toMatchObject({ key: 'github', name: 'GitHub', logo: 'github', detail: 'acme · 6 repositories' });

    await workspace.githubInstallations().create({ installation_id: 78, account_login: 'sam', account_type: 'User' });
    expect(firstWhere((await integrationsProps(workspace)).connections, 'key', 'github')!.detail).toBe('acme and 1 more account');
});

test('the alert webhook is Slack, Discord or a plain webhook from its address, and Telegram from its chat', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await workspace.forceFill({ alert_webhook_url: 'https://hooks.slack.com/services/T0/B0/x' }).save();

    let items = await integrationsByKey(workspace);
    expect(items.slack.connected).toBe(true);
    expect(items.slack.action).toStrictEqual({ label: 'Manage', alerts: true });
    expect(items.discord.connected).toBe(false);
    expect(firstWhere((await integrationsProps(workspace)).connections, 'key', 'slack')!.detail).toBe('Alerts to your channel');

    await workspace.forceFill({ alert_webhook_url: 'https://discord.com/api/webhooks/1/x' }).save();
    items = await integrationsByKey(workspace);
    expect(items.discord.connected).toBe(true);
    expect(items.slack.connected).toBe(false);

    await workspace
        .forceFill({
            alert_webhook_url: 'https://alerts.acme.dev/in',
            alert_telegram_chat: '-1001234567890',
            alert_telegram_token: '123456:' + 'a'.repeat(35),
        })
        .save();
    const props = await integrationsProps(workspace);
    items = keyBy(props.integrations);

    expect(items.slack.connected).toBe(false);
    expect(items.discord.connected).toBe(false);
    expect(items.telegram.connected).toBe(true);
    expect(firstWhere(props.connections, 'key', 'telegram')!.detail).toBe('Alerts to -1001234567890');
    matchArray(firstWhere(props.connections, 'key', 'webhook'), { name: 'Webhook', detail: 'Alerts to alerts.acme.dev', target: { alerts: true } });
});

test('workflow HTTP steps to Slack, Discord and PagerDuty count once they’re set up and switched on', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await integrationsWorkflow(workspace, 'Page on-call', { url: 'https://events.pagerduty.com/v2/enqueue', body: '{"routing_key": "YOUR_ROUTING_KEY"}' });
    await integrationsWorkflow(workspace, 'Tell Slack', { url: 'https://hooks.slack.com/services/T0/B0/x', body: '{}' }, false);

    let items = await integrationsByKey(workspace);
    expect(items.pagerduty.connected).toBe(false);
    expect(items.slack.connected).toBe(false);

    await integrationsWorkflow(workspace, 'Page the team', { url: 'https://events.pagerduty.com/v2/enqueue', body: '{"routing_key": "R0UT1NG"}' });
    await integrationsWorkflow(workspace, 'Post deploys', { url: 'https://hooks.slack.com/services/T0/B0/y', body: '{}' });
    const workflow = await workspace.workflows().where('name', 'Post deploys').sole();

    const props = await integrationsProps(workspace);
    items = keyBy(props.integrations);
    expect(items.pagerduty.connected).toBe(true);
    expect(items.slack.connected).toBe(true);
    expect(items.slack.action).toStrictEqual({ label: 'Manage', href: `/workflows/${workflow.id}` });
    expect(firstWhere(props.connections, 'key', 'pagerduty')!.detail).toBe('Used by Page the team');
});

test('container registries, backup destinations and machine tunnels come from what the workspace has', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', provider: 'Hetzner' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    const spare = await MachineFactory.new().for(workspace).create({ name: 'spare-1', provider: 'Vultr' });
    await workspace.containerRegistries().create({ host: 'docker.io', username: 'acme', password: 'secret' });
    await workspace.containerRegistries().create({ host: 'ghcr.io', username: 'acme-bot', password: 'secret' });
    const b2 = await integrationsDestination(workspace, 'offsite', 's3.eu-central-003.backblazeb2.com');
    const s3 = await integrationsDestination(workspace, 'archive', 's3.eu-west-2.amazonaws.com');
    const sftp = await integrationsDestination(workspace, 'spare', null, spare);
    await web
        .forceFill({ backup_destination_id: b2.id, backup_schedule: 'daily', tunnel: { provider: 'cloudflare', tunnel_id: 'x', state: 'running', plain_http: true, since: now().toIso8601String() } })
        .save();
    await db.forceFill({ backup_destination_id: sftp.id, backup_schedule: 'weekly' }).save();

    const props = await integrationsProps(workspace);
    const items = keyBy(props.integrations);
    const connections = keyBy(props.connections);
    const ghcr = await workspace.containerRegistries().where('host', 'ghcr.io').value<number>('id');

    expect(items['docker-hub'].connected).toBe(true);
    expect(connections['docker-hub'].detail).toBe('Signed in as acme');
    expect(connections[`registry-${ghcr}`]).toMatchObject({ name: 'GitHub Container Registry', logo: 'github' });
    expect(items.backblaze.connected).toBe(true);
    expect(items.backblaze.action).toStrictEqual({ label: 'Connect', connect: 'backblaze' });
    expect(connections.backblaze.target).toStrictEqual({ href: '/backups/destinations' });
    expect(connections.backblaze.detail).toBe('Daily backups of web-1');
    expect(items.r2.connected).toBe(false);
    expect(connections[`backups-${s3.id}`]).toMatchObject({ name: 'Amazon S3', logo: 'aws', detail: 'No machine backs up here yet' });
    expect(connections[`backups-${sftp.id}`]).toMatchObject({ name: 'spare-1 over SFTP', logo: 'Vultr', detail: 'Weekly backups of db-1' });
    expect(items.cloudflare.connected).toBe(true);
    expect(items.cloudflare.action).toStrictEqual({ label: 'Connect', connect: 'cloudflare' });
    expect(connections.cloudflare.detail).toBe('Tunnel on web-1');
    expect(items.aws.connected).toBe(false);
    expect(items.hetzner.connected).toBe(false);
});

test('AI keys are accounts of their own providers, and an OpenAI-compatible address can still be OpenRouter or Ollama', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const key = (provider: string, url: string | null = null) =>
        WorkspaceAiKey.query().updateOrCreate({ workspace_id: workspace.id, provider }, { key: 'sk-test-key-0000000000000000', hint: '…0000', model: url ? 'some-model' : null, base_url: url });
    await key('openai');
    await key('custom', 'https://openrouter.ai/api/v1');

    let props = await integrationsProps(workspace);
    let items = keyBy(props.integrations);
    const connections = keyBy(props.connections);
    const openai = await workspace.integrations().where('provider', 'openai').sole();
    expect(openai.credentials).toEqual([]);
    expect(items.openai.connected).toBe(true);
    expect(items.openai.action).toStrictEqual({ label: 'Manage', href: '/integrations/' + openai.id });
    expect(connections['integration-' + openai.id].detail).toBe('Used by Ask AI and 2 more');
    expect(items.openrouter.connected).toBe(true);
    expect(items.openrouter.action).toStrictEqual({ label: 'Connect', connect: 'openrouter' });
    expect(connections.openrouter.detail).toBe('Used when you pick its models');
    expect(items.anthropic.connected).toBe(false);
    expect(items.ollama.connected).toBe(false);
    for (const provider of ['anthropic', 'openai', 'openrouter', 'ollama']) expect(props.providers).toHaveProperty(provider);

    await key('anthropic');
    await key('custom', 'https://ollama.acme.dev:11434/v1');
    props = await integrationsProps(workspace);
    items = keyBy(props.integrations);
    const anthropic = await workspace.integrations().where('provider', 'anthropic').sole();
    expect(firstWhere(props.connections, 'key', 'integration-' + anthropic.id)!.detail).toBe('Used by Ask AI and 2 more');
    expect(firstWhere(props.connections, 'key', 'integration-' + openai.id)!.detail).toBe('Used when you pick its models');
    expect(items.ollama.connected).toBe(true);
    expect(items.openrouter.connected).toBe(false);

    await key('custom', 'https://api.deepseek.com/v1');
    props = await integrationsProps(workspace);
    expect(firstWhere(props.integrations, 'key', 'ollama')!.connected).toBe(false);
    expect(firstWhere(props.connections, 'key', 'ai-custom')).toMatchObject({ name: 'OpenAI-compatible' });

    await WorkspaceAiKey.query().where('provider', 'openai').delete();
    await integrationsProps(workspace);
    expect(await workspace.integrations().where('provider', 'openai').exists()).toBe(false);
});

test('people without the permission a setting needs see the page read-only', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    await workspace.forceFill({ alert_telegram_chat: '-100999', alert_telegram_token: '123456:' + 'a'.repeat(35) }).save();
    await workspace.containerRegistries().create({ host: 'docker.io', username: 'acme', password: 'secret' });
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-xxxxxxxxxxxxxxxxxxxx', hint: '…xxxx' });
    const viewer = await integrationsMember(workspace, 'viewer');

    (await actingAs(viewer).get(integrationsUrl(workspace)))
        .assertOk()
        .assertInertia((page) => page.where('canConnect', false).where('alerts', null));

    const props = await integrationsProps(workspace, viewer);
    const connections = keyBy(props.connections);
    const anthropicId = await workspace.integrations().where('provider', 'anthropic').value('id');
    expect((props.integrations as Row[]).map((item) => item.action).filter((action) => action !== null && action !== undefined)).toEqual([]);
    expect(connections.telegram.detail).toBe('Alerts');
    expect(connections.telegram.target).toBeNull();
    expect(connections['docker-hub'].detail).toBe('Private images');
    expect(connections['integration-' + anthropicId].target).toBeNull();
    expect(props.providers).not.toHaveProperty('anthropic');

    const member = await integrationsMember(workspace, 'member');
    let items = await integrationsByKey(workspace, member);
    expect(items.telegram.action).toStrictEqual({ label: 'Manage', alerts: true });
    expect(items.anthropic.action).toBeNull();
    expect(items.gitlab.action).toStrictEqual({ label: 'Connect', connect: 'gitlab' });

    const settingsOnly = await workspace.customRoles().create({ name: 'Settings', permissions: ['manage-settings'] });
    const keeper = await integrationsMember(workspace, 'viewer', settingsOnly.id);
    items = await integrationsByKey(workspace, keeper);
    expect(items.anthropic.action).toStrictEqual({ label: 'Manage', href: '/integrations/' + anthropicId });
    const keeperProviders = (await integrationsProps(workspace, keeper)).providers;
    expect(keeperProviders).toHaveProperty('anthropic');
    expect(keeperProviders).not.toHaveProperty('gitlab');
    expect(items.telegram.action).toBeNull();
    expect(items['docker-hub'].action).toBeNull();
});

test('Integrations sits in the main sidebar under Activity, and stays lit on an account page', async () => {
    const nav = readFileSync(resolve(__dirname, '../../src/ui/components/workspace/workspaceNav.ts'), 'utf8');

    expect(nav).toMatch(
        /key: 'activity',[\s\S]*?key: 'integrations',\s+label: trans\('Integrations'\),\s+icon: 'package-fill',\s+href: url\(onWorkspace\(integrations\(slug\)\)\),\s+section: 'menu',\s+current: is\(\s*component,\s*'workspace\/Integrations',\s*'workspace\/IntegrationShow',\s*\)/,
    );
    expect(route('workspace.integrations', { workspace: 'acme' }, false).endsWith('/acme/integrations')).toBe(true);
});

test('a self-hosted panel says what works today in the not available dialog', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    const workspace = await WorkspaceFactory.new().create();
    const member = await integrationsMember(workspace, 'member');

    const items = await integrationsByKey(workspace, member);

    expect(items.cloudflare.action).toStrictEqual({ label: 'Connect', connect: 'cloudflare' });
    expect((items.github.action as Row).hint).toMatchObject({ href: null, label: null });
});
