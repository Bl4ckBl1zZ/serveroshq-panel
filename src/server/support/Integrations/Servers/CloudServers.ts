/**
 * App\Support\Integrations\Servers\CloudServers: the servers in connected cloud accounts,
 * and the machines they are.
 *
 *   await CloudServers.make().sync(integration);
 *   await CloudServers.machineProps(machine);   // null for a machine no account manages
 */
import { transaction } from '@/server/db';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { report } from '@/server/log';
import type { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import type { Capability } from '../Capability';
import { IntegrationFailed } from '../IntegrationFailed';
import '../IntegrationProviders';
import { asList, asRecord } from '../php';
import { limitsServers } from './LimitsServers';
import { type ManagesServers, managesServers } from './ManagesServers';
import { Server } from './Server';

export class CloudServers {
    static readonly KEY = 'App\\Support\\Integrations\\Servers\\CloudServers';

    static make(): CloudServers {
        return app.make<CloudServers>(CloudServers.KEY, () => new CloudServers());
    }

    static manager(integration: Integration): ManagesServers | null {
        const provider = integration.integrationProvider();
        return managesServers(provider) ? provider : null;
    }

    /**
     * Lists the account's servers at the provider, keeps them, and links each one to the
     * machine with its address.
     *
     * @throws IntegrationFailed
     */
    async sync(integration: Integration): Promise<IntegrationServer[]> {
        const manager = CloudServers.manager(integration);
        if (manager === null) return [];

        let servers: Server[];
        try {
            servers = await manager.servers(integration);
        } catch (e) {
            // The provider that threw can come from another bundle's copy of the code (it lives in
            // the shared container); IntegrationFailed recognises its copies (Symbol.hasInstance).
            if (e instanceof IntegrationFailed) await CloudServers.failed(integration, e);
            throw e;
        }

        await transaction(async () => {
            const seen: string[] = [];
            for (const server of servers) {
                seen.push(server.id);
                const row = await IntegrationServer.query().firstOrNew({ integration_id: integration.id, server_id: server.id });
                await row.forceFill({ name: server.name, details: server.toArray(), synced_at: now() }).save();
            }
            await integration.servers().whereNotIn('server_id', seen.length === 0 ? [''] : seen).delete();
        });

        await integration
            .forceFill({
                meta: { ...(integration.meta ?? {}), servers: servers.length },
                status: Integration.CONNECTED,
                last_checked_at: now(),
                last_error: null,
            })
            .save();

        await this.linkByAddress(integration);

        return integration.servers().with('machine').orderBy('name').get();
    }

    static async failed(integration: Integration, e: IntegrationFailed): Promise<void> {
        await integration
            .forceFill({
                status: e.refusedCredentials() || e.reason === 'permission' ? Integration.FAILING : integration.status,
                last_checked_at: now(),
                last_error: e.message,
            })
            .save();
    }

    async linkByAddress(integration: Integration): Promise<number> {
        const unlinked = await integration.servers().whereNull('machine_id').get();
        if (unlinked.length === 0) return 0;
        const linkedIds = await IntegrationServer.query()
            .whereNotNull('machine_id')
            .whereHas('integration', (q) => q.where('workspace_id', integration.workspace_id))
            .pluck<number>('machine_id');
        let machines = await Machine.query()
            .where('workspace_id', integration.workspace_id)
            .whereNull('hosted_by')
            .whereNotIn('id', linkedIds.length === 0 ? [0] : linkedIds)
            .get();

        let linked = 0;
        for (const row of unlinked) {
            const server = Server.fromArray(asRecord(row.details ?? {}));
            const matches = machines.filter((machine) => CloudServers.isAt(server, machine));
            if (matches.length !== 1) continue;
            const machine = matches[0];
            await row.forceFill({ machine_id: machine.id }).save();
            machines = machines.filter((m) => m.id !== machine.id);
            linked++;
        }

        return linked;
    }

    static isAt(server: Server, machine: Machine): boolean {
        for (const address of CloudServers.addresses(machine)) {
            if (server.ipv4 !== null && address === server.ipv4) return true;
            if (server.ipv6 !== null && address.includes(':') && checkIp(address, [server.ipv6.includes('/') ? server.ipv6 : server.ipv6 + '/64'])) return true;
        }
        return false;
    }

    static addresses(machine: Machine): string[] {
        const addresses: unknown[] = [machine.ip_address];
        for (const iface of asList(asRecord(machine.facts).interfaces ?? [])) {
            for (const address of asList(asRecord(iface).addresses ?? [])) {
                addresses.push(String(address).split('/')[0]);
            }
        }
        return [...new Set(addresses.filter((a): a is string => typeof a === 'string' && filterIp(a)))];
    }

    /**
     * Called when a machine's daemon says hello for the first time: a server made from
     * ServerOS becomes that machine, and so does an imported one.
     */
    async claim(enrolment: DaemonEnrolment, machine: Machine): Promise<void> {
        if (await IntegrationServer.query().where('machine_id', machine.id).exists()) return;

        const made = await IntegrationServer.query().where('daemon_enrolment_id', enrolment.id).whereNull('machine_id').first();
        if (made !== null) {
            await made.forceFill({ machine_id: machine.id }).save();
            const { ServerOperations } = await import('./ServerOperations');
            const operations = await IntegrationOperation.query()
                .where('integration_id', made.integration_id)
                .where('kind', ServerOperations.CREATE)
                .where('server_id', made.server_id)
                .whereIn('state', IntegrationOperation.ACTIVE)
                .get();
            for (const op of operations) await ServerOperations.finish(op, { machine_id: machine.id });
            // A cloud worker an app's scaling made joins the app's scaling machines and project network now.
            try {
                const { ElasticNodes } = await import('@/server/support/Deploys/ElasticNodes');
                await ElasticNodes.make().onMachineClaimed(made, machine);
            } catch (e) {
                report(e);
            }
            return;
        }

        for (const integration of await Integration.query().where('workspace_id', machine.workspace_id).get()) {
            await this.linkByAddress(integration);
        }
    }

    /** What the machine page shows about the server a machine is. */
    static async machineProps(machine: Machine): Promise<Record<string, unknown> | null> {
        const row = await IntegrationServer.query().where('machine_id', machine.id).with('integration').first();
        if (row === null) return null;
        const integration = await row.related<Integration>('integration');
        const manager = CloudServers.manager(integration);
        if (manager === null) return null;
        const provider = integration.integrationProvider();
        const server = Server.fromArray(asRecord(row.details ?? {}));
        const { ServerOperations } = await import('./ServerOperations');
        await ServerOperations.expireLost();
        const operation = await IntegrationOperation.query().where('machine_id', machine.id).latest('id').first();

        return {
            integration: {
                id: integration.id,
                provider: provider.key(),
                name: provider.name(),
                label: integration.label,
                status: integration.status,
            },
            server: server.toArray(),
            syncedAt: row.synced_at?.toIso8601String() ?? null,
            can: CloudServers.capabilities(integration, server).map((c) => c.value),
            rules: manager.rules().toArray(),
            operation: operation !== null && (operation.active() || (operation.finished_at?.gt(now().subMinutes(10)) ?? false)) ? await ServerOperations.props(operation) : null,
        };
    }

    static capabilities(integration: Integration, server: Server): Capability[] {
        const provider = integration.integrationProvider();
        return limitsServers(provider) ? provider.capabilitiesOf(server) : provider.capabilities();
    }

    /** A machine's server, if its provider can do this to it. */
    static async able(machine: Machine, capability: Capability): Promise<[IntegrationServer, ManagesServers] | null> {
        const linked = await CloudServers.of(machine);
        if (linked === null) return null;
        const integration = await linked[0].related<Integration>('integration');

        return CloudServers.capabilities(integration, Server.fromArray(asRecord(linked[0].details ?? {}))).includes(capability) ? linked : null;
    }

    static async of(machine: Machine): Promise<[IntegrationServer, ManagesServers] | null> {
        const row = await IntegrationServer.query().where('machine_id', machine.id).with('integration').first();
        if (row === null) return null;
        const manager = CloudServers.manager(await row.related<Integration>('integration'));
        return manager === null ? null : [row, manager];
    }
}
