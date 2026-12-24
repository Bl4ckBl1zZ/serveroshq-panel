/**
 * App\Http\Controllers\IntegrationAccountController: one connected account's page, and
 * connecting, checking, renaming and disconnecting accounts.
 *
 *   show     GET    {workspace}/integrations/{integration}            workspace.integrations.show
 *   store    POST   {workspace}/integrations/connect/{provider}       workspace.integrations.connect   #[Audited]
 *   check    POST   {workspace}/integrations/{integration}/check      workspace.integrations.check     #[Audited]
 *   update   PATCH  {workspace}/integrations/{integration}            workspace.integrations.update    #[Audited]
 *   destroy  DELETE {workspace}/integrations/{integration}            workspace.integrations.destroy   #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { __, transChoice } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import type { IntegrationServer } from '@/server/models/IntegrationServer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Capability } from '@/server/support/Integrations/Capability';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { CloudflareProvider } from '@/server/support/Integrations/Cloudflare/CloudflareProvider';
import { DockerHubApps } from '@/server/support/Integrations/DockerHub/DockerHubApps';
import { DockerHubProvider } from '@/server/support/Integrations/DockerHub/DockerHubProvider';
import { ACCOUNT_REFRESH_HEADER, hasAccountPage } from '@/server/support/Integrations/HasAccountPage';
import { hostsRepositories } from '@/server/support/Integrations/HostsRepositories';
import { AccountPage } from '@/server/support/Integrations/Incidents/AccountPage';
import { IntegrationCatalogue } from '@/server/support/Integrations/IntegrationCatalogue';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { IntegrationProviders } from '@/server/support/Integrations/IntegrationProviders';
import { keepsCredentials } from '@/server/support/Integrations/KeepsCredentials';
import { mbSubstr } from '@/server/support/Integrations/php';
import type { Provider } from '@/server/support/Integrations/Provider';
import { choosesRegions } from '@/server/support/Integrations/Servers/ChoosesRegions';
import { CloudRegions } from '@/server/support/Integrations/Servers/CloudRegions';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { Server } from '@/server/support/Integrations/Servers/Server';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { NetbirdDevices } from '@/server/support/Integrations/Netbird/NetbirdDevices';
import { NetbirdProvider } from '@/server/support/Integrations/Netbird/NetbirdProvider';
import { OpenBaoProvider } from '@/server/support/Integrations/OpenBao/OpenBaoProvider';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { TailscaleDevices } from '@/server/support/Integrations/Tailscale/TailscaleDevices';
import { TailscaleProvider } from '@/server/support/Integrations/Tailscale/TailscaleProvider';
import { Inertia, inertia, type Props } from '../inertia';
import { back, redirect } from '../redirect';
import { abort, abortIf, abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, check: Audited, update: Audited, destroy: Audited };

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    const provider = integration.integrationProvider();
    await Gate.authorize(provider.ability(), workspace);
    if (keepsCredentials(provider) && Object.keys(await provider.credentials(integration)).length === 0) {
        await integration.delete();
        abort(404);
    }
    await ServerOperations.expireLost();
    const entry = IntegrationCatalogue.all().find((e) => e.key === provider.key()) ?? null;
    const creator = await integration.related<User | null>('creator');
    const clouds = CloudServers.make();
    const operations = await integration.operations().latest('id').limit(8).get();
    const ops: Record<string, unknown>[] = [];
    for (const op of operations) ops.push(await ServerOperations.props(op));

    return inertia('workspace/IntegrationShow', {
        workspace: await workspace.toPageProps(),
        integration: {
            id: integration.id,
            provider: provider.key(),
            providerName: provider.name(),
            logo: (entry as { logo?: string } | null)?.logo ?? provider.key(),
            label: integration.label,
            status: integration.status,
            attention: provider.attention(integration) !== null,
            summary: await provider.summary(integration),
            facts: await provider.facts(integration),
            lastCheckedAt: integration.last_checked_at?.toIso8601String() ?? null,
            lastError: integration.last_error,
            createdAt: integration.created_at?.toIso8601String() ?? null,
            createdBy: creator?.name ?? null,
        },
        provider: provider.toArray() as unknown as Record<string, unknown>,
        usage: await usage(integration, provider),
        dependents: await dependents(integration),
        disconnectChoices: await provider.disconnectChoices(integration),
        managesServers: provider.managesServers(),
        canMakeServers: provider.can(Capability.CreateServers) && Boolean(config('daemon.install_ready')),
        canImport: Boolean(config('daemon.install_ready')),
        servers: provider.managesServers() ? Inertia.defer(() => servers(integration, clouds)) : null,
        cloudflare: provider instanceof CloudflareProvider ? Inertia.defer(() => CloudflareDns.make().accountProps(integration)) : null,
        projects: hostsRepositories(provider) ? Inertia.defer(() => provider.projects(integration)) : null,
        regions: choosesRegions(provider) ? Inertia.defer(() => CloudRegions.props(integration, provider)) : null,
        tailscale: provider instanceof TailscaleProvider ? Inertia.defer(() => TailscaleDevices.make().accountProps(integration)) : null,
        netbird: provider instanceof NetbirdProvider ? Inertia.defer(() => NetbirdDevices.make().accountProps(integration)) : null,
        dockerHub: provider instanceof DockerHubProvider ? Inertia.defer(() => DockerHubApps.make().accountProps(integration)) : null,
        openBaoPaths:
            provider instanceof OpenBaoProvider
                ? {
                      paths: SecretReferences.allowedPaths(integration),
                      stale: SecretReferences.stalePaths(integration),
                      mount: String(integration.meta?.mount ?? ''),
                      kv: Math.trunc(Number(integration.meta?.kv ?? 2)) === 1 ? 1 : 2,
                  }
                : null,
        account: hasAccountPage(provider) ? Inertia.defer(() => provider.accountPage(integration, { refresh: req.header(ACCOUNT_REFRESH_HEADER) === 'account' })) : null,
        operations: ops,
        ...(await AccountPage.props(integration, provider)),
    } as unknown as Props);
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const provider = String(req.routeParameter<string>('provider'));
    const built = IntegrationProviders.make().find(provider) ?? abort(404);
    abortIf(built.connectPath() !== null, 404);
    await Gate.authorize(built.ability(), workspace);
    const user = req.user<User>()!;

    const of = built.reusesTokenOf();
    if (req.filled('from') && of !== null) {
        const other =
            (await workspace.integrations().where('provider', of).whereKey(Math.trunc(Number(req.input('from'))) || 0).first()) ??
            (() => {
                throw ValidationException.withMessages({ from: __('That account isn’t connected any more.') });
            })();
        const given: unknown = req.input('credentials');
        req.merge({ credentials: { ...(given !== null && typeof given === 'object' ? (given as Record<string, unknown>) : {}), ...(await built.reusedCredentials(other)) } });
    }

    const rules: Record<string, unknown> = { label: ['nullable', 'string', 'max:80'] };
    const names: Record<string, string> = { label: __('name') };
    const fields = built.fields();
    for (const field of fields) {
        rules['credentials.' + field.key] = field.rules;
        names['credentials.' + field.key] = field.label.toLowerCase();
    }
    const data = await req.validate(rules as never, {}, names);
    let credentials: Record<string, string> = Object.fromEntries(
        Object.entries((data.credentials ?? {}) as Record<string, unknown>).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v).trim()]),
    );
    const first = 'credentials.' + (fields.find((field) => field.secret)?.key ?? fields[0]?.key ?? 'token');

    if (!built.multipleAccounts() && (await workspace.integrations().where('provider', provider).exists())) {
        throw ValidationException.withMessages({ [first]: __(':provider is connected already. Disconnect it first to connect another account.', { provider: built.name() }) });
    }
    const unique = async (creds: Record<string, string>): Promise<string> => {
        const fingerprint = Integration.fingerprintOf(provider, creds);
        const same = await workspace.integrations().where('provider', provider).where('fingerprint', fingerprint).first();
        if (same !== null) {
            throw ValidationException.withMessages({ [first]: __('This account is connected already, as :label.', { label: same.label }) });
        }

        return fingerprint;
    };
    let fingerprint = await unique(credentials);

    let account;
    try {
        account = await built.verify(credentials);
    } catch (e) {
        if (e instanceof IntegrationFailed) {
            // The details were just sent: the form gets one of the panel's fixed messages, and the log
            // only the kind of failure. Neither gets the provider's words, which can repeat what was typed.
            Log.info('Connecting an integration failed', { provider, reason: e.reason, status: e.status });
            throw ValidationException.withMessages({ [e.field === null ? first : 'credentials.' + e.field]: e.formMessage(built.name()) });
        }
        throw e;
    }
    if (Object.keys(account.credentials).length > 0) {
        credentials = { ...credentials, ...account.credentials };
        fingerprint = await unique(credentials);
    }

    const keeps = keepsCredentials(built);
    const integration = await workspace.integrations().create({
        provider,
        label: await freeLabel(workspace, provider, String(data.label ?? '').trim() || account.label),
        credentials: keeps ? {} : credentials,
        fingerprint,
        meta: account.meta,
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: user.id,
    });
    if (keepsCredentials(built)) await built.keep(integration, credentials, user);
    await Activity.record(workspace, 'integration.connect', integration.label, null, user, { provider: built.name() });
    await built.connected(integration);

    let linked = 0;
    if (built.managesServers()) {
        try {
            linked = (await CloudServers.make().sync(integration)).filter((row) => row.machine_id !== null).length;
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
        }
    }

    Inertia.flash('toast', {
        type: 'success',
        message:
            linked > 0
                ? transChoice('Connected :name and linked :count machine.|Connected :name and linked :count machines.', linked, { name: integration.label, count: linked })
                : __('Connected :name.', { name: integration.label }),
    });

    return redirect(workspace.url('/integrations/' + integration.id + (built.can(Capability.BackupStorage) ? '?setup' : '')));
};

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    const provider = integration.integrationProvider();
    await Gate.authorize(provider.ability(), workspace);
    const was = integration.status;

    let ok: boolean;
    try {
        const account = await provider.verify(keepsCredentials(provider) ? await provider.credentials(integration) : (integration.credentials ?? {}));
        await integration
            .forceFill({
                meta: { ...(integration.meta ?? {}), ...account.meta },
                status: Integration.CONNECTED,
                last_checked_at: now(),
                last_error: null,
            })
            .save();
        if (provider.managesServers()) await CloudServers.make().sync(integration);
        await provider.connected(integration);
        ok = true;
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        await CloudServers.failed(integration, e);
        ok = false;
    }

    if (integration.status !== was) {
        await Activity.record(workspace, 'integration.check', integration.label, null, req.user<User>(), { provider: provider.name(), ok });
    } else {
        AuditContext.nothingChanged();
    }
    Inertia.flash('toast', ok ? { type: 'success', message: __(':name works.', { name: integration.label }) } : { type: 'error', message: String(integration.last_error ?? '') });

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize(integration.integrationProvider().ability(), workspace);
    const data = await req.validate({ label: ['required', 'string', 'max:80'] }, {}, { label: __('name') });
    const label = String(data.label).trim();
    const from = integration.label;

    if (label === from) {
        AuditContext.nothingChanged();

        return back();
    }
    if (await workspace.integrations().where('provider', integration.provider).where('label', label).whereKeyNot(integration.id).exists()) {
        throw ValidationException.withMessages({ label: __('Another account already has that name.') });
    }

    await integration.forceFill({ label }).save();
    await Activity.record(workspace, 'integration.rename', label, null, req.user<User>(), { from, provider: integration.integrationProvider().name() });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize(integration.integrationProvider().ability(), workspace);
    const provider = integration.integrationProvider();
    const offered = (await provider.disconnectChoices(integration)).map((c) => c.key);
    const given = req.input('choices', []);
    const asked = (Array.isArray(given) ? given : given !== null && typeof given === 'object' ? Object.values(given) : [given]).map((v) => String(v));
    const chosen = offered.filter((key) => asked.includes(key));
    if (((await dependents(integration)).length > 0 || chosen.length > 0) && req.string('confirm').trim() !== integration.label) {
        throw ValidationException.withMessages({ confirm: __('Type :name to disconnect it.', { name: integration.label }) });
    }

    // Its credentials are the only way to delete what it made for apps: disconnecting would
    // leave those servers billing, untracked.
    const billed =
        (await AppElasticNode.query().where('integration_id', integration.id).whereIn('state', [...AppElasticNode.ACTIVE]).count()) +
        (await AppLoadBalancer.query().where('integration_id', integration.id).count());
    if (billed > 0) {
        throw ValidationException.withMessages({
            confirm: transChoice(
                'This account still runs :count cloud worker or load balancer for an app. Turn it off in the app’s Scaling tab first, so it’s deleted.|This account still runs :count cloud workers or load balancers for apps. Turn them off in the apps’ Scaling tabs first, so they’re deleted.',
                billed,
                { count: billed },
            ),
        });
    }

    const machines = await integration.servers().whereNotNull('machine_id').count();
    const done = await provider.disconnectWith(integration, chosen);
    await integration.delete();
    await Activity.record(workspace, 'integration.disconnect', integration.label, null, req.user<User>(), {
        provider: provider.name(),
        machines,
        ...(chosen.length === 0 ? {} : { also: chosen.join(',') }),
    });

    Inertia.flash('toast', { type: 'success', message: done ?? __('Disconnected :name. Nothing changed at :provider.', { name: integration.label, provider: provider.name() }) });

    return redirect(workspace.url('/integrations'));
};

async function servers(integration: Integration, clouds: CloudServers): Promise<{ list: Record<string, unknown>[]; error: string | null }> {
    let error: string | null = null;
    let rows: IntegrationServer[];
    try {
        rows = await clouds.sync(integration);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        error = e.message;
        rows = await integration.servers().with('machine').orderBy('name').get();
    }
    const making = (await integration.operations().where('kind', ServerOperations.CREATE).whereIn('state', IntegrationOperation.ACTIVE).pluck('server_id')) as unknown[];

    const list: Record<string, unknown>[] = [];
    for (const row of rows) {
        const server = Server.fromArray((row.details ?? {}) as Record<string, unknown>);
        const machine = await row.related<Machine | null>('machine');
        list.push({
            id: row.id,
            ...server.toArray(),
            can: CloudServers.capabilities(integration, server).map((c) => c.value),
            machine: machine === null ? null : { id: machine.id, name: machine.name, href: '/machines/' + machine.id },
            joining: machine === null && making.includes(row.server_id),
        });
    }

    return { list, error };
}

async function usage(integration: Integration, provider: Provider): Promise<string[]> {
    if (!provider.managesServers()) return provider.usage(integration);

    const rows = await integration.servers().whereNotNull('machine_id').with('machine').get();
    const linked: string[] = [];
    for (const row of rows) {
        const name = (await row.related<Machine | null>('machine'))?.name;
        if (name) linked.push(name);
    }
    linked.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const made = await integration.operations().where('kind', ServerOperations.CREATE).where('state', 'done').count();
    const out: string[] = [];
    if (linked.length === 0) out.push(__('No machine is linked to a server here yet.'));
    else if (linked.length === 1) out.push(__(':machine is linked to its server here.', { machine: linked[0] }));
    else if (linked.length <= 3) out.push(__(':machines are linked to their servers here.', { machines: linked.join(', ') }));
    else out.push(__(':count machines are linked to their servers here.', { count: linked.length }));
    if (linked.length > 0) out.push(__('On those machines you can resize, restart, power cycle, take snapshots and delete the server from ServerOS.'));
    if (made > 0) out.push(transChoice('ServerOS made :count server here.|ServerOS made :count servers here.', made, { count: made }));

    return [...out, ...(await provider.usage(integration))].map(String);
}

async function dependents(integration: Integration): Promise<string[]> {
    const linked = await integration.servers().whereNotNull('machine_id').count();
    const active = await integration.operations().whereIn('state', IntegrationOperation.ACTIVE).count();
    const out: string[] = [];
    if (linked > 0) {
        out.push(transChoice(':count machine loses resizing, restarts and snapshots from ServerOS.|:count machines lose resizing, restarts and snapshots from ServerOS.', linked, { count: linked }));
    }
    if (active > 0) {
        out.push(transChoice(':count change in progress stops being followed.|:count changes in progress stop being followed.', active, { count: active }));
    }
    out.push(...(await integration.integrationProvider().dependents(integration)));
    const records = await IntegrationDnsRecord.query().where('integration_id', integration.id).count();
    if (records > 0) {
        out.push(
            transChoice(
                ':count DNS record stops being kept pointed at its machine. It stays at Cloudflare.|:count DNS records stop being kept pointed at their machines. They stay at Cloudflare.',
                records,
                { count: records },
            ),
        );
    }

    return out;
}

async function freeLabel(workspace: Workspace, provider: string, label: string): Promise<string> {
    label = mbSubstr(label, 0, 76);
    const taken = (await workspace.integrations().where('provider', provider).pluck('label')) as string[];
    let candidate = label;
    for (let n = 2; taken.includes(candidate); n++) candidate = `${label} ${n}`;

    return candidate;
}
