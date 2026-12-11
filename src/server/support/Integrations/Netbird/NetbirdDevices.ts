/**
 * App\Support\Integrations\Netbird\NetbirdDevices (app/Support/Integrations/Netbird/NetbirdDevices.php):
 * a NetBird account's peers as last seen, and which of them are the workspace's machines:
 * every peer whose NetBird address is on a machine's interface, then every peer whose
 * connection IP is the machine's public IP, then every peer with the machine's hostname. A
 * match has to be the only one.
 */
import { sql } from 'kysely';
import { Carbon } from '@/server/laravel/carbon';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
import { __ } from '@/server/laravel/translator';
import { report } from '@/server/log';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { NetbirdPeer } from '@/server/models/NetbirdPeer';
import type { Workspace } from '@/server/models/Workspace';
import { isUniqueViolation } from '@/server/support/Auth/GoogleTeamAccess';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord, mbSubstr } from '../php';
import { NetbirdProvider } from './NetbirdProvider';

type Json = Record<string, unknown>;
type Test = (row: NetbirdPeer, machine: Machine) => boolean;

function list(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return value !== null && typeof value === 'object' ? Object.values(value) : [];
}

export class NetbirdDevices {
    static readonly KEY = 'App\\Support\\Integrations\\Netbird\\NetbirdDevices';

    static make(): NetbirdDevices {
        return app.bound(NetbirdDevices.KEY) ? app.make<NetbirdDevices>(NetbirdDevices.KEY) : new NetbirdDevices();
    }

    /** Lists the peers, keeps them, drops vanished ones and links new ones. @throws IntegrationFailed */
    async sync(integration: Integration): Promise<NetbirdPeer[]> {
        const provider = integration.integrationProvider();
        if (!(provider instanceof NetbirdProvider)) return [];
        const peers = await provider.client(integration).peers();
        const kept: number[] = [];

        for (const peer of peers) {
            const id = NetbirdDevices.peerId(peer.id ?? null);
            if (id === null) continue;
            let row = await NetbirdPeer.query().firstOrNew({ integration_id: integration.id, peer_id: id });
            const fields = {
                name: NetbirdDevices.text(peer.name ?? null) ?? NetbirdDevices.text(peer.hostname ?? null) ?? '',
                hostname: NetbirdDevices.text(peer.hostname ?? null) ?? '',
                ip: NetbirdDevices.ip(peer.ip ?? null),
                ipv6: NetbirdDevices.ip(peer.ipv6 ?? null),
                dns_label: NetbirdDevices.text(peer.dns_label ?? null),
                os: NetbirdDevices.text(peer.os ?? null, 40),
                version: NetbirdDevices.text(peer.version ?? null, 80),
                groups: NetbirdDevices.groups(peer.groups ?? null),
                connection_ip: NetbirdDevices.ip(peer.connection_ip ?? null),
                connected: typeof peer.connected === 'boolean' ? peer.connected : null,
                created_at_peer: NetbirdDevices.time(peer.created_at ?? null),
                last_seen_at: NetbirdDevices.time(peer.last_seen ?? null),
                synced_at: now(),
            };
            try {
                await row.fill(fields).save();
            } catch (e) {
                // A refresh running at the same moment inserted this peer between our lookup
                // and this insert; update that row.
                if (!isUniqueViolation(e)) throw e;
                row = await NetbirdPeer.query().firstOrNew({ integration_id: integration.id, peer_id: id });
                if (!row.exists) throw e;
                await row.fill(fields).save();
            }
            kept.push(row.id);
        }

        await NetbirdPeer.query()
            .where('integration_id', integration.id)
            .whereNotIn('id', kept.length === 0 ? [0] : kept)
            .delete();
        await this.link(integration);
        await integration.forceFill({ meta: { ...(integration.meta ?? {}), peers: kept.length } }).save();

        return this.rows(integration);
    }

    async rows(integration: Integration): Promise<NetbirdPeer[]> {
        return NetbirdPeer.query()
            .where('integration_id', integration.id)
            .with('machine')
            .orderByRaw(sql`machine_id is null`)
            .orderBy('hostname')
            .get();
    }

    async link(integration: Integration): Promise<void> {
        const rows = await NetbirdPeer.query().where('integration_id', integration.id).get();
        const workspace = await integration.related<Workspace>('workspace');
        const machines = await workspace.machines().get();

        let free = [...machines];
        const matched = new Map<number, { machine_id: number; linked_by: string }>();

        // A public IP that more than one peer connects from says nothing about which of them
        // is a machine behind it, so no peer that shares one is matched by it, whether it
        // already has a machine or not.
        const connections = new Map<string, number>();
        for (const row of rows) {
            const ip = String(row.connection_ip ?? '').toLowerCase();
            if (ip !== '') connections.set(ip, (connections.get(ip) ?? 0) + 1);
        }
        const byOwnConnection: Test = (row, machine) => (connections.get(String(row.connection_ip ?? '').toLowerCase()) ?? 0) <= 1 && NetbirdDevices.byConnection(row, machine);

        // A step at a time over every peer and machine: address first, then connection IP,
        // then hostname. Within a step, pair everything before assigning anything, so a peer
        // or machine with two possible matches waits for the next step instead of being
        // claimed by row order. That is what keeps two peers behind one NAT from stealing
        // each other.
        const steps: [string, Test][] = [
            [NetbirdPeer.ADDRESS, NetbirdDevices.byAddress],
            [NetbirdPeer.CONNECTION, byOwnConnection],
            [NetbirdPeer.HOSTNAME, NetbirdDevices.byHostname],
        ];
        for (const [how, test] of steps) {
            const pairs = new Map<number, number[]>();
            const claims = new Map<number, number>();
            for (const row of rows.filter((r) => !matched.has(r.id))) {
                for (const machine of free) {
                    if (test(row, machine)) {
                        pairs.set(row.id, [...(pairs.get(row.id) ?? []), machine.id]);
                        claims.set(machine.id, (claims.get(machine.id) ?? 0) + 1);
                    }
                }
            }

            for (const [rowId, machineIds] of pairs) {
                if (machineIds.length !== 1 || claims.get(machineIds[0]) !== 1) continue;
                matched.set(rowId, { machine_id: machineIds[0], linked_by: how });
                free = free.filter((machine) => machine.id !== machineIds[0]);
            }
        }

        // Only save the rows whose link changed, so a refresh that finds the same links never
        // clears one on its way to setting it again.
        for (const row of rows) {
            const link = matched.get(row.id) ?? { machine_id: null, linked_by: null };
            if (row.machine_id !== link.machine_id || row.linked_by !== link.linked_by) {
                await row.forceFill(link).save();
            }
        }
    }

    static peerProps(peer: NetbirdPeer): Json {
        return {
            id: peer.id,
            peerId: peer.peer_id,
            name: peer.name,
            hostname: peer.hostname,
            address: peer.address(),
            dnsLabel: peer.dns_label,
            os: peer.os,
            version: peer.version,
            online: peer.online(),
            lastSeen: peer.last_seen_at?.toIso8601String() ?? null,
            linkedBy: peer.linked_by,
        };
    }

    /** The account page's peer list: every peer and which are machines. */
    async accountProps(integration: Integration): Promise<Json> {
        let error: string | null = null;
        let rows: NetbirdPeer[];
        try {
            rows = await this.sync(integration);
        } catch (e) {
            if (e instanceof IntegrationFailed) {
                error = e.message;
            } else {
                report(e);
                error = __('The peer list couldn’t be loaded. Try again in a minute.');
            }
            rows = await this.rows(integration);
        }

        const peers: Json[] = [];
        for (const row of rows) {
            const machine = await row.related<Machine | null>('machine');
            peers.push({
                ...NetbirdDevices.peerProps(row),
                machine: machine === null ? null : { id: machine.id, name: machine.name, href: '/machines/' + machine.id },
            });
        }

        return { peers, error };
    }

    private static byAddress(row: NetbirdPeer, machine: Machine): boolean {
        const own: string[] = [];
        for (const iface of list((machine.facts as Json | null)?.interfaces)) {
            for (const address of list(asRecord(iface).addresses ?? [])) {
                own.push(String(address).split('/')[0].toLowerCase());
            }
        }

        return [String(row.ip ?? '').toLowerCase(), String(row.ipv6 ?? '').toLowerCase()].filter((a) => a !== '').some((a) => own.includes(a));
    }

    private static byConnection(row: NetbirdPeer, machine: Machine): boolean {
        return row.connection_ip !== null && machine.ip_address !== '' && row.connection_ip.toLowerCase() === String(machine.ip_address ?? '').toLowerCase();
    }

    private static byHostname(row: NetbirdPeer, machine: Machine): boolean {
        const name = String(row.hostname ?? '').toLowerCase();
        if (name === '') return false;
        const hostname = String((machine.facts as Json | null)?.hostname ?? '').toLowerCase();

        return name === hostname || name === machine.name.toLowerCase();
    }

    /** A peer's id as it's kept, or null when the reply didn't give a usable one. */
    static peerId(id: unknown): string | null {
        return typeof id === 'string' && id !== '' && [...id].length <= 64 ? id : null;
    }

    private static text(value: unknown, max = 255): string | null {
        return typeof value === 'string' && value !== '' ? mbSubstr(value, 0, max) : null;
    }

    private static groups(values: unknown): string[] {
        if (values === null || typeof values !== 'object') return [];

        return list(values)
            .map((group) => (group !== null && typeof group === 'object' ? NetbirdDevices.text((group as Json).id ?? null, 64) : NetbirdDevices.text(group, 64)))
            .filter((group): group is string => group !== null && group !== '' && group !== '0');
    }

    private static ip(value: unknown): string | null {
        return typeof value === 'string' && filterIp(value) ? value : null;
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
