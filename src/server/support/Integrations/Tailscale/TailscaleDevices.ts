/**
 * App\Support\Integrations\Tailscale\TailscaleDevices: a tailnet's devices as last seen,
 * and which of them are the workspace's machines: the device ServerOS put there, then
 * one with the machine's own Tailscale address, then one whose public endpoint is the
 * machine's IP, then one with the machine's hostname. A match has to be the only one.
 */
import { sql } from 'kysely';
import { Carbon } from '@/server/laravel/carbon';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { report } from '@/server/log';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { TailscaleChange } from '@/server/models/TailscaleChange';
import { TailscaleDevice } from '@/server/models/TailscaleDevice';
import type { Workspace } from '@/server/models/Workspace';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord, mbSubstr } from '../php';
import { rtrim } from '@/server/laravel/php';
import { TailnetChanges } from './TailnetChanges';
import { TailscaleInstall } from './TailscaleInstall';
import { TailscaleProvider } from './TailscaleProvider';

type Json = Record<string, unknown>;

function list(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return value !== null && typeof value === 'object' ? Object.values(value) : [];
}

export class TailscaleDevices {
    static readonly KEY = 'App\\Support\\Integrations\\Tailscale\\TailscaleDevices';

    static make(): TailscaleDevices {
        return app.bound(TailscaleDevices.KEY) ? app.make<TailscaleDevices>(TailscaleDevices.KEY) : new TailscaleDevices();
    }

    /** Lists the devices, keeps them, drops vanished ones and links new ones. @throws IntegrationFailed */
    async sync(integration: Integration): Promise<TailscaleDevice[]> {
        const provider = integration.integrationProvider();
        if (!(provider instanceof TailscaleProvider)) return [];
        const devices = await provider.client(integration).devices();
        const kept: number[] = [];

        for (const device of devices) {
            const id = TailscaleDevices.text(device.nodeId ?? null) ?? TailscaleDevices.text(device.id ?? null);
            if (id === null) continue;
            const row = await TailscaleDevice.query().firstOrNew({ integration_id: integration.id, device_id: mbSubstr(id, 0, 64) });
            row.fill({
                name: mbSubstr(rtrim(String(device.name ?? ''), '.'), 0, 255),
                hostname: mbSubstr(String(device.hostname ?? ''), 0, 255),
                addresses: TailscaleDevices.strings(device.addresses ?? []),
                tags: TailscaleDevices.strings(device.tags ?? []),
                os: TailscaleDevices.text(device.os ?? null, 40),
                client_version: TailscaleDevices.text(device.clientVersion ?? null, 80),
                authorized: (device.authorized ?? true) !== false,
                external: (device.isExternal ?? false) === true,
                connected: typeof device.connectedToControl === 'boolean' ? device.connectedToControl : null,
                endpoints: TailscaleDevices.strings(asRecord(device.clientConnectivity).endpoints ?? []).slice(0, 20),
                created_at_tailnet: TailscaleDevices.time(device.created ?? null),
                last_seen_at: TailscaleDevices.time(device.lastSeen ?? null),
                synced_at: now(),
            });
            await row.save();
            kept.push(row.id);
        }

        await TailscaleDevice.query()
            .where('integration_id', integration.id)
            .whereNotIn('id', kept.length === 0 ? [0] : kept)
            .delete();
        await this.link(integration);
        await integration
            .forceFill({
                meta: {
                    ...(integration.meta ?? {}),
                    devices: kept.length,
                    dns: TailscaleProvider.dnsName(devices) ?? integration.meta?.dns ?? null,
                },
            })
            .save();

        return this.rows(integration);
    }

    async rows(integration: Integration): Promise<TailscaleDevice[]> {
        return TailscaleDevice.query()
            .where('integration_id', integration.id)
            .with('machine')
            .orderByRaw(sql`machine_id is null`)
            .orderBy('hostname')
            .get();
    }

    async link(integration: Integration): Promise<void> {
        const rows = await TailscaleDevice.query().where('integration_id', integration.id).get();
        const workspace = await integration.related<Workspace>('workspace');
        const machines = await workspace.machines().get();
        const machineIds = machines.map((m) => m.id);

        for (const row of rows) {
            if (row.machine_id !== null && !machineIds.includes(row.machine_id)) {
                await row.forceFill({ machine_id: null, linked_by: null }).save();
            }
        }

        const taken = rows.map((r) => r.machine_id).filter((id): id is number => id !== null && id !== 0);
        let free = machines.filter((machine) => !taken.includes(machine.id));

        // Count hostname candidates before linking rows, so row order can't turn multiple
        // possible devices into an apparently unique match.
        const hostnameMatches = new Map<number, number>();
        for (const candidate of rows.filter((c) => c.machine_id === null && !c.external)) {
            for (const machine of machines) {
                if (TailscaleDevices.byHostname(candidate, machine)) hostnameMatches.set(machine.id, (hostnameMatches.get(machine.id) ?? 0) + 1);
            }
        }

        const ways: [string, ((row: TailscaleDevice, machine: Machine) => boolean)[]][] = [
            [TailscaleDevice.ADDRESS, [TailscaleDevices.byAddress, TailscaleDevices.byEndpoint]],
            [TailscaleDevice.HOSTNAME, [TailscaleDevices.byHostname]],
        ];
        for (const row of rows.filter((r) => r.machine_id === null)) {
            if (row.external) continue;
            for (const [how, tests] of ways) {
                let match: Machine | null = null;
                for (const test of tests) {
                    const found = free.filter((machine) => test(row, machine));
                    if (found.length === 1) {
                        if (how === TailscaleDevice.HOSTNAME && (hostnameMatches.get(found[0].id) ?? 0) !== 1) continue;
                        match = found[0];
                        break;
                    }
                }
                if (match !== null) {
                    const linked = match;
                    await row.forceFill({ machine_id: linked.id, linked_by: how }).save();
                    free = free.filter((machine) => machine.id !== linked.id);
                    break;
                }
            }
        }
    }

    /** The machine's device on any of the workspace's tailnets. */
    static async of(machine: Machine): Promise<TailscaleDevice | null> {
        return TailscaleDevice.query()
            .where('machine_id', machine.id)
            .whereHas('integration', (query) => query.where('workspace_id', machine.workspace_id).where('provider', 'tailscale'))
            .with('integration')
            .latest('id')
            .first();
    }

    static deviceProps(device: TailscaleDevice): Json {
        return {
            id: device.id,
            deviceId: device.device_id,
            name: device.name,
            hostname: device.hostname,
            address: device.address(),
            addresses: device.addresses ?? [],
            tags: device.tags ?? [],
            os: device.os,
            version: device.client_version,
            online: device.online(),
            authorized: device.authorized,
            external: device.external,
            lastSeen: device.last_seen_at?.toIso8601String() ?? null,
            linkedBy: device.linked_by,
        };
    }

    /** What a machine's page shows: its device, the accounts it could join, and what's changing. */
    static async machineProps(machine: Machine): Promise<Json | null> {
        const workspace = await machine.related<Workspace>('workspace');
        const accounts = await workspace.integrations().where('provider', 'tailscale').orderBy('created_at').orderBy('id').get();
        const device = await TailscaleDevices.of(machine);
        if (accounts.length === 0 && device === null) return null;

        await TailnetChanges.expireLost();
        const change = await TailscaleChange.query()
            .where('machine_id', machine.id)
            .whereIn(
                'integration_id',
                accounts.map((a) => a.id),
            )
            .where((query) => query.where('state', TailscaleChange.RUNNING).orWhere('updated_at', '>', now().subMinutes(30)))
            .latest('id')
            .first();
        const deviceIntegration = device === null ? null : await device.related<Integration>('integration');

        return {
            accounts: accounts.map((integration) => ({
                id: integration.id,
                label: integration.label,
                tags: TailscaleProvider.tags(integration),
                failing: integration.status === 'failing',
            })),
            device:
                device === null
                    ? null
                    : {
                          ...TailscaleDevices.deviceProps(device),
                          integration: { id: deviceIntegration!.id, label: deviceIntegration!.label },
                      },
            change: change === null ? null : await TailnetChanges.props(change),
            blocked: await TailnetChanges.blocker(machine),
            installed: TailscaleInstall.container(machine) !== null ? 'serveros' : TailscaleInstall.native(machine) ? 'native' : null,
            hostname: TailscaleInstall.hostname(machine),
        };
    }

    /** The account page's Devices tray: every device, which are machines, and the machines that could still join. */
    async accountProps(integration: Integration): Promise<Json> {
        let error: string | null = null;
        let rows: TailscaleDevice[];
        try {
            rows = await this.sync(integration);
        } catch (e) {
            if (e instanceof IntegrationFailed) {
                error = e.message;
            } else {
                report(e);
                error = __('The device list couldn’t be loaded. Try again in a minute.');
            }
            rows = await this.rows(integration);
        }
        await TailnetChanges.expireLost();
        const all = await TailscaleChange.query()
            .where('integration_id', integration.id)
            .where((query) => query.where('state', TailscaleChange.RUNNING).orWhere('updated_at', '>', now().subMinutes(10)))
            .with('machine')
            .latest('id')
            .get();
        const seen = new Set<number>();
        const changes = all.filter((change) => {
            if (seen.has(change.machine_id)) return false;
            seen.add(change.machine_id);
            return true;
        });
        const on = [...rows.map((r) => r.machine_id).filter((id): id is number => id !== null && id !== 0), ...changes.filter((c) => c.active()).map((c) => c.machine_id)];
        const workspace = await integration.related<Workspace>('workspace');
        const machines = await workspace.machines().orderBy('name').get();

        const devices: Json[] = [];
        for (const row of rows) {
            const machine = await row.related<Machine | null>('machine');
            devices.push({
                ...TailscaleDevices.deviceProps(row),
                machine: machine === null ? null : { id: machine.id, name: machine.name, href: '/machines/' + machine.id },
            });
        }
        const free: Json[] = [];
        for (const machine of machines.filter((m) => !on.includes(m.id))) {
            free.push({
                id: machine.id,
                name: machine.name,
                provider: machine.provider,
                blocked: await TailnetChanges.blocker(machine),
                installed: TailscaleInstall.native(machine) ? 'native' : null,
            });
        }
        const changeProps: Json[] = [];
        for (const change of changes) {
            const machine = await change.related<Machine>('machine');
            changeProps.push({ ...(await TailnetChanges.props(change)), machine: { id: machine.id, name: machine.name } });
        }

        return {
            tailnet: String(integration.meta?.dns ?? integration.meta?.tailnet ?? ''),
            tags: TailscaleProvider.tags(integration),
            devices,
            machines: free,
            changes: changeProps,
            error,
        };
    }

    private static byAddress(row: TailscaleDevice, machine: Machine): boolean {
        const own: string[] = [];
        for (const iface of list((machine.facts as Json | null)?.interfaces)) {
            for (const address of list(asRecord(iface).addresses ?? [])) {
                own.push(String(address).split('/')[0].toLowerCase());
            }
        }

        return (row.addresses ?? []).some((a) => own.includes(String(a).toLowerCase()));
    }

    private static byEndpoint(row: TailscaleDevice, machine: Machine): boolean {
        const ip = String(machine.ip_address ?? '');
        if (machine.ip_address === '') return false;
        for (const endpoint of row.endpoints ?? []) {
            const m = /^\[(.+)\]:\d+$/.exec(endpoint);
            const host = m !== null ? m[1] : endpoint.replace(/:\d+$/, '');
            if (host.toLowerCase() === ip.toLowerCase()) return true;
        }

        return false;
    }

    private static byHostname(row: TailscaleDevice, machine: Machine): boolean {
        const name = String(row.hostname ?? '').toLowerCase();
        if (name === '') return false;
        const hostname = String((machine.facts as Json | null)?.hostname ?? '').toLowerCase();

        return name === hostname || name === machine.name.toLowerCase() || name === TailscaleInstall.hostname(machine);
    }

    private static text(value: unknown, max = 255): string | null {
        return typeof value === 'string' && value !== '' ? mbSubstr(value, 0, max) : null;
    }

    private static strings(values: unknown): string[] {
        return values !== null && typeof values === 'object' ? Object.values(values as Json).filter((v): v is string => typeof v === 'string' && v !== '') : [];
    }

    private static time(value: unknown): Carbon | null {
        if (typeof value !== 'string' || value === '' || value.startsWith('0001-')) return null;
        try {
            return Carbon.parse(value);
        } catch {
            return null;
        }
    }
}
