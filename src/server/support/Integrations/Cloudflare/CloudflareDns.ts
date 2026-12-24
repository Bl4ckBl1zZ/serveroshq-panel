/**
 * App\Support\Integrations\Cloudflare\CloudflareDns: DNS on autopilot. An app's domains
 * whose zone is in a connected Cloudflare account point at its machine, and the records
 * ServerOS made go again when the app lets go of them. Records it didn't make are never
 * deleted.
 */
import { Cache, LockTimeoutException } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { Placement } from '@/server/support/Projects/Placement';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { IntegrationProviders } from '../IntegrationProviders';
import { asList, asRecord } from '../php';
import type { CloudflareClient } from './CloudflareClient';
import { CloudflareProvider, type Zone } from './CloudflareProvider';

export interface RecordProps {
    hostname: string;
    zone: string;
    type: string | null;
    content: string | null;
    proxied: boolean;
    forced: boolean;
    status: string;
    error: string | null;
    warning: string | null;
    created: boolean;
    here: boolean;
    app: string;
    machine: string | null;
    machineId: number;
    syncedAt: string | null;
}

export interface ZoneMatch {
    integration: Integration;
    zone: Zone;
}

export interface PurgeResult {
    hosts: string[];
    error: string | null;
}

export interface LastPurge extends PurgeResult {
    at: string;
    auto: boolean;
}

type Json = Record<string, unknown>;

const KINDS = ['A', 'AAAA', 'CNAME'];
const PURGE_CHUNK = 30;

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

function jobDomains(job: DaemonJob | null | undefined): unknown[] {
    return asList(asRecord(asRecord(job?.command).job).domains ?? []);
}

export class CloudflareDns {
    static readonly KEY = 'App\\Support\\Integrations\\Cloudflare\\CloudflareDns';
    static readonly PROVIDER = 'cloudflare';
    static readonly COMMENT = 'Managed by ServerOS';

    private readonly accountsOf = new Map<number, Integration[]>();
    private readonly zones = new Map<number, Zone[]>();

    /** A fresh one per call (it keeps each workspace's accounts), unless a test bound one. */
    static make(): CloudflareDns {
        return app.bound(CloudflareDns.KEY) ? app.make<CloudflareDns>(CloudflareDns.KEY) : new CloudflareDns();
    }

    async accounts(workspaceId: number): Promise<Integration[]> {
        let found = this.accountsOf.get(workspaceId);
        if (found === undefined) {
            found = await Integration.query().where('workspace_id', workspaceId).where('provider', CloudflareDns.PROVIDER).where('status', Integration.CONNECTED).orderBy('id').get();
            this.accountsOf.set(workspaceId, found);
        }

        return found;
    }

    async connected(workspaceId: number): Promise<boolean> {
        return (await this.accounts(workspaceId)).length > 0;
    }

    /** The connected zone a hostname is in, the longest name that matches across the workspace's accounts. *.example.com matches example.com. */
    async zoneFor(workspaceId: number, hostname: string): Promise<ZoneMatch | null> {
        const name = CloudflareDns.bare(hostname);
        let best: ZoneMatch | null = null;

        for (const integration of await this.accounts(workspaceId)) {
            for (const zone of await this.zonesOf(integration)) {
                if (zone.status !== 'active' || (name !== zone.name && !name.endsWith('.' + zone.name))) continue;
                if (best === null || Buffer.byteLength(zone.name) > Buffer.byteLength(best.zone.name)) {
                    best = { integration, zone };
                }
            }
        }

        return best;
    }

    /** Where an app's records point: the machine's public address, or its Cloudflare Tunnel (a CNAME that has to be proxied), or the tunnel a move is taking to or from it. [type, content, forced] */
    static async target(machine: Machine): Promise<[string, string, boolean] | null> {
        // A move taking a tunnel from one machine to another keeps both on it until it's over.
        // Imported here: MachineMoves imports this file.
        const { MachineMoves } = await import('@/server/support/Machines/MachineMoves');
        const moving = await MachineMoves.tunnelThrough(machine);
        if (moving !== null) return ['CNAME', `${moving}.cfargotunnel.com`, true];
        const tunnel = CloudflareTunnel.active(machine) ? CloudflareTunnel.target(machine) : null;
        if (tunnel !== null) return ['CNAME', tunnel, true];

        const ip = String(machine.ip_address ?? '');
        if (!filterIp(ip, { noPriv: true, noRes: true }) || checkIp(ip, ['100.64.0.0/10', 'fc00::/7', 'fe80::/10'])) return null;

        return [ip.includes(':') ? 'AAAA' : 'A', ip, false];
    }

    /** Points each hostname whose zone is in a connected account at the machine. Hostnames in no connected zone are left alone. */
    async point(machine: Machine, service: string, domains: unknown[], proxied: boolean | null = null, user: User | null = null): Promise<IntegrationDnsRecord[]> {
        const rows: IntegrationDnsRecord[] = [];
        for (const hostname of CloudflareDns.hostnames(domains)) {
            const match = await this.zoneFor(machine.workspace_id, hostname);
            if (match !== null) {
                const row = await this.locked(match.integration, hostname, () => this.pointOne(machine, service, hostname, match, proxied, user));
                if (row !== null) rows.push(row);
            }
        }

        return rows;
    }

    /** Lets go of the app's records for hostnames it no longer serves. */
    async prune(machine: Machine, service: string, keep: unknown[]): Promise<void> {
        const kept = CloudflareDns.hostnames(keep);
        for (const row of await this.rowsOf(machine, service)) {
            if (!kept.includes(row.hostname)) await this.remove(row);
        }
    }

    /** The app is gone: lets go of every record it had. */
    async forget(machine: Machine, service: string): Promise<void> {
        for (const row of await this.rowsOf(machine, service)) await this.remove(row);
    }

    /** A deploy or a removal finished on the machine: records follow what the app serves now, and a deploy that worked purges the cache when the app asks for it. */
    async jobFinished(job: DaemonJob): Promise<void> {
        const machine = await job.related<Machine>('machine');
        const service = job.service;
        if (typeof service !== 'string' || !(await this.connected(machine.workspace_id))) return;

        if (job.kind === 'service_remove') {
            if (job.state === 'succeeded') {
                await this.forgetRemovedApps((await machine.fresh()) ?? machine);
            }

            return;
        }
        if (job.kind !== 'deploy') return;

        const succeeded = job.state === 'succeeded';
        if (succeeded) await this.point(machine, service, jobDomains(job));
        await this.prune(machine, service, await this.liveDomains(machine, service));

        if (succeeded && CloudflareDns.purgesAfterDeploy(machine, service)) {
            const result = await this.purge(machine, service, jobDomains(job));
            await Cache.put(CloudflareDns.purgeKey(machine, service), { ...result, at: now().toIso8601String(), auto: true }, now().addDays(30));
        }
    }

    /** A service went from the machine: apps with records here that have no container left (and no deploy on its way) let go of them. */
    async forgetRemovedApps(machine: Machine): Promise<void> {
        const services = (machine.inventory as Json | null)?.services;
        if (services === null || services === undefined || typeof services !== 'object') return;

        const apps = (await IntegrationDnsRecord.query().where('machine_id', machine.id).distinct().pluck('service')) as string[];
        for (const app of apps) {
            const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).whereIn('state', ['queued', 'running']).get();
            const deploying = jobs.some((job) => !job.isStale());
            if (!deploying && Placement.containers(machine, app).length === 0) {
                await this.forget(machine, app);
            }
        }
    }

    /** Turns Cloudflare's proxy on or off for one of ServerOS's records. @throws IntegrationFailed */
    async setProxied(row: IntegrationDnsRecord, proxied: boolean): Promise<void> {
        if (row.record_id === null || row.status === IntegrationDnsRecord.FAILED) {
            throw new IntegrationFailed(t('Point it here first, then choose whether it’s proxied.'));
        }
        if (!proxied && CloudflareDns.forced(row)) {
            throw new IntegrationFailed(t('Records for a Cloudflare Tunnel have to be proxied.'));
        }

        await this.client(await row.related<Integration>('integration')).patch(this.recordPath(row.zone_id, row.record_id), { proxied });
        await row.forceFill({ proxied, synced_at: now() }).save();
    }

    /** Purges the app's hostnames from Cloudflare's cache, zone by zone. Wildcards can't be purged by name, so only plain hostnames go. */
    async purge(machine: Machine, service: string, domains: unknown[]): Promise<PurgeResult> {
        const byZone = new Map<string, { integration: Integration; hosts: string[] }>();
        for (const hostname of DeployRequest.plainDomains(CloudflareDns.hostnames(domains))) {
            const match = await this.zoneFor(machine.workspace_id, hostname);
            if (match !== null) {
                if (!byZone.has(match.zone.id)) byZone.set(match.zone.id, { integration: match.integration, hosts: [] });
                byZone.get(match.zone.id)!.hosts.push(hostname);
            }
        }
        if (byZone.size === 0) {
            return { hosts: [], error: t('None of :app’s domains are in a connected Cloudflare account.', { app: service }) };
        }

        let purged: string[] = [];
        let error: string | null = null;
        for (const [zoneId, { integration, hosts }] of byZone) {
            try {
                for (let i = 0; i < hosts.length; i += PURGE_CHUNK) {
                    const chunk = hosts.slice(i, i + PURGE_CHUNK);
                    await this.client(integration).post('zones/' + rawurlencode(zoneId) + '/purge_cache', { hosts: chunk });
                    purged = [...purged, ...chunk];
                }
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                await this.failed(integration, e);
                error = e.message;
            }
        }

        return { hosts: purged, error };
    }

    static purgesAfterDeploy(machine: Machine, service: string): boolean {
        const settings = asRecord(asRecord(machine.app_settings)[service]);
        return Boolean(settings.purge_cloudflare ?? false);
    }

    static async lastPurge(machine: Machine, service: string): Promise<LastPurge | null> {
        const last = await Cache.get<unknown>(CloudflareDns.purgeKey(machine, service));
        if (last === null || typeof last !== 'object' || typeof (last as Json).at !== 'string') return null;
        const l = last as Json;

        return {
            hosts: asList(l.hosts ?? []).filter((h): h is string => typeof h === 'string'),
            error: typeof l.error === 'string' ? l.error : null,
            at: l.at as string,
            auto: Boolean(l.auto ?? false),
        };
    }

    static purgeKey(machine: Machine, service: string): string {
        return `cloudflare:purge:${machine.id}:${service}`;
    }

    /** What the domain check adds when the hostname's zone is in a connected account: whose zone it is, and the record ServerOS keeps there. */
    async checkInfo(machine: Machine, hostname: string): Promise<{ account: string; zone: string; canPoint: boolean; forced: boolean; record: RecordProps | null } | null> {
        if (!(await this.connected(machine.workspace_id))) return null;
        const match = await this.zoneFor(machine.workspace_id, hostname);
        if (match === null) return null;

        const row = await IntegrationDnsRecord.query().where('integration_id', match.integration.id).where('hostname', hostname.toLowerCase()).with('machine').first();
        const target = await CloudflareDns.target(machine);

        return {
            account: match.integration.label,
            zone: match.zone.name,
            canPoint: target !== null,
            forced: target !== null && target[2],
            record: row === null ? null : await CloudflareDns.props(row, machine),
        };
    }

    /** The app page's view of its domains at Cloudflare. */
    async appProps(machine: Machine, service: string, domains: unknown[]): Promise<Record<string, unknown> | null> {
        if (!(await this.connected(machine.workspace_id))) return null;
        const rows = new Map((await this.rowsOf(machine, service)).map((row) => [row.hostname, row]));
        const out: { hostname: string; account: string | null; zone: string | null; record: RecordProps | null }[] = [];
        for (const hostname of CloudflareDns.hostnames(domains)) {
            const match = await this.zoneFor(machine.workspace_id, hostname);
            let row = rows.get(hostname) ?? null;
            if (row === null && match !== null) {
                row = await IntegrationDnsRecord.query().where('integration_id', match.integration.id).where('hostname', hostname).with('machine').first();
            }
            out.push({
                hostname,
                account: match?.integration.label ?? null,
                zone: match?.zone.name ?? null,
                record: row === null ? null : await CloudflareDns.props(row, machine, service),
            });
        }
        const target = await CloudflareDns.target(machine);

        return {
            domains: out,
            canPurge: out.some((d) => d.zone !== null && !d.hostname.startsWith('*.')),
            purgeAfterDeploy: CloudflareDns.purgesAfterDeploy(machine, service),
            lastPurge: await CloudflareDns.lastPurge(machine, service),
            canPoint: target !== null,
            forced: target !== null && target[2],
        };
    }

    /** The account page: its zones with how many records ServerOS keeps in each, and those records. */
    async accountProps(integration: Integration, fresh = false): Promise<{ zones: { id: string; name: string; status: string; managed: number }[]; records: RecordProps[]; error: string | null }> {
        let error: string | null = null;
        let zones: Zone[];
        try {
            zones = await this.provider().zones(integration, fresh);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await this.failed(integration, e);
            error = e.message;
            zones = [];
        }
        const rows = await IntegrationDnsRecord.query().where('integration_id', integration.id).with('machine').orderBy('zone_name').orderBy('hostname').get();
        const counts = new Map<string, number>();
        for (const row of rows) counts.set(row.zone_id, (counts.get(row.zone_id) ?? 0) + 1);

        const records: RecordProps[] = [];
        for (const row of rows) records.push(await CloudflareDns.props(row));

        return {
            zones: zones.map((zone) => ({ id: zone.id, name: zone.name, status: zone.status, managed: counts.get(zone.id) ?? 0 })),
            records,
            error,
        };
    }

    static async props(row: IntegrationDnsRecord, machine: Machine | null = null, service: string | null = null): Promise<RecordProps> {
        const owner = await row.related<Machine | null>('machine');

        return {
            hostname: row.hostname,
            zone: row.zone_name,
            type: row.type,
            content: row.content,
            proxied: row.proxied,
            forced: CloudflareDns.forced(row),
            status: row.status,
            error: row.error,
            warning: row.warning,
            created: row.created_record,
            here: machine === null || (row.machine_id === machine.id && (service === null || row.service === service)),
            app: row.service,
            machine: owner?.name ?? null,
            machineId: row.machine_id,
            syncedAt: row.synced_at?.toIso8601String() ?? null,
        };
    }

    async rowsOf(machine: Machine, service: string): Promise<IntegrationDnsRecord[]> {
        const ids = (await this.accounts(machine.workspace_id)).map((i) => i.id);
        return IntegrationDnsRecord.query().where('machine_id', machine.id).where('service', service).whereIn('integration_id', ids).with('integration', 'machine').orderBy('hostname').get();
    }

    private async pointOne(machine: Machine, service: string, hostname: string, match: ZoneMatch, proxied: boolean | null, user: User | null): Promise<IntegrationDnsRecord> {
        const { integration, zone } = match;
        const row = await IntegrationDnsRecord.query().firstOrNew({ integration_id: integration.id, hostname });
        row.forceFill({ machine_id: machine.id, service, zone_id: zone.id, zone_name: zone.name });

        const target = await CloudflareDns.target(machine);
        if (target === null) {
            await row.forceFill({ status: IntegrationDnsRecord.FAILED, error: t('ServerOS doesn’t know a public address for :machine to point :host at.', { machine: machine.name, host: hostname }), synced_at: now() }).save();

            return row;
        }
        const [type, content, forced] = target;
        const choice = forced ? true : proxied;

        if (row.exists && row.status === IntegrationDnsRecord.ACTIVE && row.record_id !== null && row.type === type && row.content === content && (choice === null || choice === row.proxied)) {
            await row.save();

            return row;
        }

        let changed: string | null;
        try {
            const client = this.client(integration);
            const records = (await client.all('zones/' + rawurlencode(zone.id) + '/dns_records', { 'name.exact': hostname })).filter(
                (r) => KINDS.includes(r.type as string) && String(r.name ?? '').toLowerCase() === hostname,
            );
            changed = await this.upsert(client, row, records, type, content, choice);
            await row
                .forceFill({
                    type,
                    content,
                    status: IntegrationDnsRecord.ACTIVE,
                    error: null,
                    warning: CloudflareDns.strayWarning(records, row, type, hostname),
                    synced_at: now(),
                })
                .save();
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            await this.failed(integration, e);
            await row.forceFill({ status: IntegrationDnsRecord.FAILED, error: e.message, synced_at: now() }).save();

            return row;
        }

        if (changed !== null) {
            const meta = { domain: hostname, type, content, proxied: row.proxied, provider: 'Cloudflare', change: changed };
            if (user === null) await Activity.system(machine.workspace_id, 'app.dns_point', service, machine, meta);
            else await Activity.record(machine.workspace_id, 'app.dns_point', service, machine, user, meta);
        }

        return row;
    }

    /** Makes the record right at Cloudflare. Returns what changed there (created, updated, took_over), or null when it already was. */
    private async upsert(client: CloudflareClient, row: IntegrationDnsRecord, records: Json[], type: string, content: string, choice: boolean | null): Promise<string | null> {
        let ours = row.record_id === null ? null : (records.find((r) => r.id === row.record_id) ?? null);

        if (ours !== null && (ours.type ?? null) !== type) {
            if (!row.created_record) {
                throw new IntegrationFailed(
                    t('The :type record for :host at Cloudflare needs to be a :want record now. Delete it there, then try again.', { type: String(ours.type), host: row.hostname, want: type }),
                    IntegrationFailed.CONFLICT,
                );
            }
            await client.delete(this.recordPath(row.zone_id, String(ours.id)));
            const gone = ours.id;
            records = records.filter((r) => (r.id ?? null) !== gone);
            ours = null;
            row.record_id = null;
        }

        if (ours !== null) {
            const proxied = choice ?? row.proxied;
            if ((ours.content ?? null) === content && Boolean(ours.proxied ?? false) === proxied) {
                row.proxied = proxied;

                return null;
            }
            await client.patch(this.recordPath(row.zone_id, String(ours.id)), { content, proxied });
            row.proxied = proxied;

            return 'updated';
        }

        const clash = records.filter((r) => (type === 'CNAME' ? r.type !== 'CNAME' : r.type === 'CNAME'));
        if (clash.length > 0) {
            throw new IntegrationFailed(t('There’s already a :type record for :host at Cloudflare. Delete it there, then try again.', { type: String(clash[0].type), host: row.hostname }), IntegrationFailed.CONFLICT);
        }

        const same = records.filter((r) => r.type === type);
        if (same.length === 0) {
            const proxied = choice ?? (row.exists ? row.proxied : false);
            const made = asRecord(
                (
                    await client.post('zones/' + rawurlencode(row.zone_id) + '/dns_records', {
                        type,
                        name: row.hostname,
                        content,
                        ttl: 1,
                        proxied,
                        comment: CloudflareDns.COMMENT,
                    })
                ).result ?? [],
            );
            if (typeof made.id !== 'string') {
                throw new IntegrationFailed(t('Cloudflare didn’t say which record it made. Check the zone in Cloudflare before trying again.'));
            }
            row.forceFill({ record_id: made.id, created_record: true, proxied });

            return 'created';
        }

        const already = same.find((r) => r.content === content) ?? null;
        if (already !== null) {
            const proxied = choice ?? Boolean(already.proxied ?? false);
            row.forceFill({ record_id: String(already.id), created_record: false, proxied });
            if (Boolean(already.proxied ?? false) === proxied) return null;
            await client.patch(this.recordPath(row.zone_id, String(already.id)), { proxied });

            return 'updated';
        }
        if (same.length > 1) {
            throw new IntegrationFailed(t('There are :count :type records for :host at Cloudflare. Keep one there, then try again.', { count: same.length, type, host: row.hostname }), IntegrationFailed.CONFLICT);
        }

        const proxied = choice ?? (row.exists ? row.proxied : false);
        await client.patch(this.recordPath(row.zone_id, String(same[0].id)), { content, proxied });
        row.forceFill({ record_id: String(same[0].id), created_record: false, proxied });

        return 'took_over';
    }

    private async remove(row: IntegrationDnsRecord): Promise<void> {
        const machine = await row.related<Machine | null>('machine');
        const integration = await row.related<Integration>('integration');
        if (row.created_record && row.record_id !== null) {
            try {
                await this.client(integration).delete(this.recordPath(row.zone_id, row.record_id));
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.reason !== IntegrationFailed.NOT_FOUND) {
                    await this.failed(integration, e);
                    await row.forceFill({ status: IntegrationDnsRecord.FAILED, error: t('Couldn’t remove it from Cloudflare: :reason', { reason: e.message }), synced_at: now() }).save();

                    return;
                }
            }
        }

        if (row.record_id !== null) {
            await Activity.system(integration.workspace_id, 'app.dns_remove', row.service, machine, { domain: row.hostname, provider: 'Cloudflare', deleted: row.created_record });
        }
        await row.delete();
    }

    /** Hostnames the app serves now: its last deploy that worked, and any deploy still on its way, so a quicker one doesn't drop a slower one's. */
    private async liveDomains(machine: Machine, service: string): Promise<string[]> {
        const deploys = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', service).whereIn('state', ['queued', 'running', 'succeeded']).latest().limit(20).get();
        const live = deploys.find((d) => d.state === 'succeeded') ?? null;
        let domains: unknown[] = jobDomains(live);
        for (const active of deploys.filter((d) => d.state === 'queued' || d.state === 'running')) {
            if (!active.isStale()) domains = [...domains, ...jobDomains(active)];
        }

        return CloudflareDns.hostnames(domains);
    }

    /** A record of the other address family still pointing somewhere else: visitors (and the certificate check) over it would miss the machine. */
    private static strayWarning(records: Json[], row: IntegrationDnsRecord, type: string, hostname: string): string | null {
        if (type === 'CNAME') return null;
        const other = type === 'A' ? 'AAAA' : 'A';
        const stray = records.find((r) => r.type === other && (r.id ?? null) !== row.record_id) ?? null;

        return stray === null ? null : t('An :type record for :host still points to :address. Delete it at Cloudflare unless that’s this machine too.', { type: other, host: hostname, address: String(stray.content ?? '') });
    }

    private static forced(row: IntegrationDnsRecord): boolean {
        return row.type === 'CNAME' && String(row.content ?? '').endsWith('.cfargotunnel.com');
    }

    /** Null when the hostname stayed busy: whoever holds it is pointing it already, and doing it unlocked could make a second record. */
    private async locked<T>(integration: Integration, hostname: string, work: () => Promise<T>): Promise<T | null> {
        try {
            return await Cache.lock(`cloudflare:dns:${integration.id}:${hostname}`, 60).block(20, work);
        } catch (e) {
            if (e instanceof LockTimeoutException) return null;
            throw e;
        }
    }

    private async zonesOf(integration: Integration): Promise<Zone[]> {
        let zones = this.zones.get(integration.id);
        if (zones === undefined) {
            try {
                zones = await this.provider().zones(integration);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                await this.failed(integration, e);
                zones = [];
            }
            this.zones.set(integration.id, zones);
        }

        return zones;
    }

    private async failed(integration: Integration, e: IntegrationFailed): Promise<void> {
        if (e.refusedCredentials()) {
            await integration.forceFill({ status: Integration.FAILING, last_checked_at: now(), last_error: e.message }).save();
            this.accountsOf.delete(integration.workspace_id);
        }
    }

    private recordPath(zoneId: string, recordId: string): string {
        return 'zones/' + rawurlencode(zoneId) + '/dns_records/' + rawurlencode(recordId);
    }

    private client(integration: Integration): CloudflareClient {
        return this.provider().client(integration);
    }

    private provider(): CloudflareProvider {
        const provider = IntegrationProviders.make().get(CloudflareDns.PROVIDER);
        if (!(provider instanceof CloudflareProvider)) throw new Error('The cloudflare provider is not a CloudflareProvider.');

        return provider;
    }

    private static hostnames(domains: unknown[]): string[] {
        const out: string[] = [];
        for (const d of domains) {
            if (typeof d !== 'string' || d.trim() === '') continue;
            const name = d.trim().toLowerCase();
            if (!out.includes(name)) out.push(name);
        }

        return out;
    }

    private static bare(hostname: string): string {
        hostname = hostname.trim().toLowerCase();

        return hostname.startsWith('*.') ? hostname.slice(2) : hostname;
    }
}
