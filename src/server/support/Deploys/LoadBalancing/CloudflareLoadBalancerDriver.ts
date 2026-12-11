/**
 * App\Support\Deploys\LoadBalancing\CloudflareLoadBalancerDriver: Cloudflare load balancing for
 * scaled apps whose domain is in a connected Cloudflare account.
 *
 * - Full mode (`cloudflare_lb`): when the account and token have Cloudflare Load Balancing, an
 *   account monitor (the app's health check), a weighted origin pool (weights follow the copies
 *   on each machine; public IPs and Cloudflare Tunnel targets) and zone load balancers for the
 *   app's domains.
 * - Free fallback (`cloudflare_dns`): when Load Balancing isn't on for the account or the token
 *   only has DNS Edit, several proxied (orange-cloud) A/AAAA records, one per serving machine,
 *   with Cloudflare's automatic failover.
 *
 * Origin TLS is ACME DNS-01 through the connected token (the default), a pasted Origin CA
 * certificate and key, or Cloudflare Tunnel per machine.
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import type { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import type { CloudflareClient } from '@/server/support/Integrations/Cloudflare/CloudflareClient';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { CloudflareProvider, type Zone } from '@/server/support/Integrations/Cloudflare/CloudflareProvider';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { IntegrationProviders } from '@/server/support/Integrations/IntegrationProviders';
import { specDomains } from './ExternalLoadBalancerDriver';
import { type Bag, isRecord, t, valuesOf } from './helpers';
import { type DriverAvailability, LoadBalancerDriver } from './LoadBalancerDriver';
import type { LoadBalancerOrigin } from './LoadBalancerOrigin';
import { LoadBalancerSyncResult } from './LoadBalancerSyncResult';

const enc = encodeURIComponent;
const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';
/** (array) ($response['result'] ?? []) */
const resultOf = (response: Bag): Bag => (isRecord(response.result) ? response.result : {});

export class CloudflareLoadBalancerDriver extends LoadBalancerDriver {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\CloudflareLoadBalancerDriver';
    static readonly KEY = 'cloudflare';
    static readonly MODE_LB = 'cloudflare_lb';
    static readonly MODE_DNS = 'cloudflare_dns';
    static readonly STEERING_POLICIES: readonly string[] = ['off', 'dynamic_latency', 'geo'];
    static readonly SESSION_AFFINITIES: readonly string[] = ['none', 'cookie', 'ip_cookie'];
    static readonly TLS_MODES: readonly string[] = ['dns01', 'origin_ca', 'tunnel'];

    private static readonly DNS_COMMENT = 'Managed by ServerOS (load balanced)';
    private static readonly CAPABILITY_MINUTES = 10;

    constructor(private readonly injectedDns: CloudflareDns | null = null) {
        super();
    }

    private get dns(): CloudflareDns {
        return this.injectedDns ?? CloudflareDns.make();
    }

    key(): string {
        return CloudflareLoadBalancerDriver.KEY;
    }

    name(): string {
        return t('Cloudflare');
    }

    description(): string {
        return t('Uses Cloudflare Load Balancing with active health checks and weighted origins, or falls back to free proxied multi-origin DNS.');
    }

    override needsMultiEntry(): boolean {
        return true;
    }

    async available(entry: Machine, app: string): Promise<DriverAvailability> {
        if (!(await this.dns.connected(entry.workspace_id))) {
            return { usable: false, reason: t('Connect a Cloudflare account in Integrations to load balance through Cloudflare.'), details: {} };
        }

        const domains = await this.plainDomains(entry, app);
        if (domains.length === 0) {
            return { usable: false, reason: t('Add a non-wildcard domain to :app to load balance through Cloudflare.', { app }), details: {} };
        }

        const match = await this.dns.zoneFor(entry.workspace_id, domains[0]);
        if (match === null) {
            return { usable: false, reason: t(':domain isn’t in a connected Cloudflare zone.', { domain: domains[0] }), details: {} };
        }

        const { integration, zone } = match;
        let hasLb: boolean;
        try {
            const accountId = await this.accountId(integration, zone);
            hasLb = accountId !== null && (await this.supportsLoadBalancing(integration, accountId));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            // Cloudflare didn't answer: shown as it was last synced.
            const row = await AppLoadBalancer.query().where('machine_id', entry.id).where('service', app).first();
            hasLb = row?.mode === CloudflareLoadBalancerDriver.MODE_LB;
        }

        return {
            usable: true,
            reason: null,
            details: {
                integrationId: integration.id,
                account: integration.label,
                zone: zone.name,
                mode: hasLb ? CloudflareLoadBalancerDriver.MODE_LB : CloudflareLoadBalancerDriver.MODE_DNS,
                hasLoadBalancing: hasLb,
                fallbackReason: hasLb
                    ? null
                    : t('Cloudflare Load Balancing isn’t enabled on this token or account, so ServerOS will use free proxied multi-origin DNS with automatic failover.'),
            },
        };
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async sync(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[], user: User | null = null): Promise<LoadBalancerSyncResult> {
        const domains = await this.plainDomains(entry, app);
        if (domains.length === 0) {
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: CloudflareLoadBalancerDriver.MODE_DNS,
                error: t(':app has no plain domain to load balance at Cloudflare.', { app }),
                config: lb.config ?? {},
            });
        }

        const match = await this.dns.zoneFor(entry.workspace_id, domains[0]);
        if (match === null) {
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: CloudflareLoadBalancerDriver.MODE_DNS,
                error: t(':domain isn’t in a connected Cloudflare zone.', { domain: domains[0] }),
                config: lb.config ?? {},
            });
        }

        const { integration, zone } = match;
        const client = this.client(integration);

        const healthyOrigins = origins.filter((origin) => origin.healthy && origin.replicas > 0 && origin.publicTarget() !== null);
        if (healthyOrigins.length === 0) {
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: lb.mode ?? CloudflareLoadBalancerDriver.MODE_DNS,
                integrationId: integration.id,
                hostname: domains[0],
                error: t('None of the machines serving :app have a public address or Cloudflare Tunnel.', { app }),
                config: lb.config ?? {},
            });
        }

        const preferDns = Boolean((lb.config ?? {}).force_dns_fallback ?? false);
        // Only a definite "no" (a permission or entitlement refusal) moves it to DNS: a rate limit
        // or an outage while asking keeps what runs now.
        let accountId: string | null;
        let canLb: boolean;
        try {
            accountId = await this.accountId(integration, zone);
            canLb = !preferDns && accountId !== null && (await this.supportsLoadBalancing(integration, accountId));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: lb.mode ?? CloudflareLoadBalancerDriver.MODE_DNS,
                integrationId: integration.id,
                externalId: lb.external_id,
                poolId: lb.pool_id,
                monitorId: lb.monitor_id,
                hostname: domains[0],
                error: e.message,
                config: lb.config ?? {},
            });
        }

        if (canLb && accountId !== null) {
            try {
                return await this.syncLoadBalancer(lb, entry, app, integration, client, accountId, zone, domains, healthyOrigins);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                // Only fall back to free proxied multi-origin DNS on permission/entitlement errors, never 5xx/rate limits.
                if (e.reason === IntegrationFailed.PERMISSION) {
                    await this.rememberCapability(integration, accountId, false);
                    await this.cleanupZoneLoadBalancers(lb, client);

                    return this.syncMultiOriginDns(lb, entry, app, integration, client, zone, domains, healthyOrigins, e.message);
                }

                return new LoadBalancerSyncResult({
                    state: AppLoadBalancer.FAILED,
                    mode: CloudflareLoadBalancerDriver.MODE_LB,
                    integrationId: integration.id,
                    externalId: lb.external_id,
                    poolId: lb.pool_id,
                    monitorId: lb.monitor_id,
                    hostname: domains[0],
                    error: e.message,
                    config: lb.config ?? {},
                });
            }
        }

        // If switching back from Cloudflare LB to DNS mode, remove stale Zone LB/pool/monitor first so DNS records take effect.
        if (lb.mode === CloudflareLoadBalancerDriver.MODE_LB || lb.external_id != null || lb.pool_id != null || lb.monitor_id != null) {
            await this.cleanupZoneLoadBalancers(lb, client);
        }

        return this.syncMultiOriginDns(lb, entry, app, integration, client, zone, domains, healthyOrigins);
    }

    override async remove(lb: AppLoadBalancer, entry: Machine, app: string, user: User | null = null): Promise<void> {
        const integration = await lb.related<Integration | null>('integration');
        if (integration === null || integration.workspace_id !== entry.workspace_id) return;
        const client = this.client(integration);
        await this.cleanupZoneLoadBalancers(lb, client);
        const config: Bag = lb.config ?? {};
        const zoneId = typeof config.zone_id === 'string' ? config.zone_id : null;

        // 3. Delete any extra multi-origin DNS records created in fallback mode
        if (zoneId !== null) {
            for (const recordId of valuesOf(config.dns_records)) {
                if (filled(recordId)) await this.ignoreMissing(() => client.delete(`zones/${enc(zoneId)}/dns_records/${enc(recordId)}`));
            }
        }

        // Re-point the domain back to the single entry machine when the app still exists.
        const domains = await this.plainDomains(entry, app);
        if (domains.length > 0 && (await AppDeploys.spec(entry, app)) !== null) {
            await this.dns.point(entry, app, domains, null, user);
        }
    }

     
    override async props(lb: AppLoadBalancer): Promise<Bag> {
        const config: Bag = lb.config ?? {};

        return {
            mode: lb.mode ?? CloudflareLoadBalancerDriver.MODE_DNS,
            zone: config.zone_name ?? null,
            steering: config.steering ?? 'off',
            sessionAffinity: config.session_affinity ?? 'none',
            tlsMode: config.tls_mode ?? 'dns01',
            hasOriginCa: lb.hasOriginCa(),
            fallbackNotice: config.fallback_notice ?? null,
        };
    }

    /** Full Cloudflare Load Balancing: monitor, weighted origin pool and zone load balancers. */
    private async syncLoadBalancer(
        lb: AppLoadBalancer,
        entry: Machine,
        app: string,
        integration: Integration,
        client: CloudflareClient,
        accountId: string,
        zone: Zone,
        domains: string[],
        origins: LoadBalancerOrigin[],
    ): Promise<LoadBalancerSyncResult> {
        const config: Bag = lb.config ?? {};
        const spec = (await AppDeploys.spec(entry, app)) ?? {};
        const health = isRecord(spec.health) ? spec.health : {};
        const healthPath = typeof health.path === 'string' && health.path !== '' ? health.path : '/';
        const expected = typeof health.expected_status === 'number' && Number.isInteger(health.expected_status) && health.expected_status > 0 ? String(health.expected_status) : '2xx';
        const tlsMode = typeof config.tls_mode === 'string' && CloudflareLoadBalancerDriver.TLS_MODES.includes(config.tls_mode) ? config.tls_mode : 'dns01';

        // 1. Upsert Account Monitor
        const monitorPayload = {
            type: 'https',
            description: `ServerOS: ${app} (${entry.name})`,
            method: 'GET',
            path: healthPath,
            expected_codes: expected,
            interval: 60,
            retries: 2,
            timeout: 5,
            allow_insecure: tlsMode === 'origin_ca',
            header: { Host: [domains[0]] },
        };
        let monitorId: string | null = lb.monitor_id;
        if (filled(monitorId)) {
            try {
                await client.put(`accounts/${enc(accountId)}/load_balancers/monitors/${enc(monitorId)}`, monitorPayload);
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
                monitorId = null;
            }
        }
        // Where they're made, saved at once: a later step failing never loses them.
        await this.persist(lb, { integration_id: integration.id, mode: CloudflareLoadBalancerDriver.MODE_LB }, { zone_id: zone.id, zone_name: zone.name, account_id: accountId });
        if (!filled(monitorId)) {
            const made = resultOf(await client.post(`accounts/${enc(accountId)}/load_balancers/monitors`, monitorPayload));
            if (typeof made.id !== 'string') throw new IntegrationFailed(t('Cloudflare didn’t return a monitor ID.'));
            monitorId = made.id;
            await this.persist(lb, { monitor_id: monitorId });
        }

        // 2. Upsert Account Origin Pool (weights proportional to replicas on each machine)
        const poolOrigins = origins.map((origin) => ({
            name: origin.machineName.replace(/[^A-Za-z0-9_-]/g, '-') || `machine-${origin.machineId}`,
            address: String(origin.publicTarget() ?? ''),
            enabled: true,
            weight: Math.max(0.01, Math.min(1.0, Math.round(origin.weight * 100) / 100)),
            header: { Host: [domains[0]] },
        }));
        const poolPayload = {
            name: this.poolName(entry, app),
            description: `ServerOS pool for ${app}`,
            enabled: true,
            minimum_origins: 1,
            monitor: monitorId,
            origins: poolOrigins,
        };
        let poolId: string | null = lb.pool_id;
        if (filled(poolId)) {
            try {
                await client.put(`accounts/${enc(accountId)}/load_balancers/pools/${enc(poolId)}`, poolPayload);
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
                poolId = null;
            }
        }
        if (!filled(poolId)) {
            const made = resultOf(await client.post(`accounts/${enc(accountId)}/load_balancers/pools`, poolPayload));
            if (typeof made.id !== 'string') throw new IntegrationFailed(t('Cloudflare didn’t return a pool ID.'));
            poolId = made.id;
            await this.persist(lb, { pool_id: poolId });
        }

        // 3. Upsert Zone Load Balancer for each domain belonging to this zone before removing fallback DNS.
        const steering = typeof config.steering === 'string' && CloudflareLoadBalancerDriver.STEERING_POLICIES.includes(config.steering) ? config.steering : 'off';
        const affinity = typeof config.session_affinity === 'string' && CloudflareLoadBalancerDriver.SESSION_AFFINITIES.includes(config.session_affinity) ? config.session_affinity : 'none';
        const existingIds: Record<string, unknown> = isRecord(config.load_balancer_ids) ? config.load_balancer_ids : {};
        const activeIds: Record<string, string> = {};

        for (const hostname of domains) {
            const match = await this.dns.zoneFor(entry.workspace_id, hostname);
            if (match === null || match.zone.id !== zone.id) continue;

            const lbPayload = {
                name: hostname,
                description: `ServerOS load balancer for ${app}`,
                proxied: true,
                enabled: true,
                default_pools: [poolId],
                fallback_pool: poolId,
                steering_policy: steering,
                session_affinity: affinity,
            };
            const known = existingIds[hostname];
            const existing = typeof known === 'string' ? known : hostname === domains[0] ? lb.external_id : null;
            if (filled(existing)) {
                try {
                    await client.put(`zones/${enc(zone.id)}/load_balancers/${enc(existing)}`, lbPayload);
                    activeIds[hostname] = existing;
                    await this.clearConflictingManagedDns(entry, app, hostname, client);
                    continue;
                } catch (e) {
                    if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
                }
            }
            const made = resultOf(await client.post(`zones/${enc(zone.id)}/load_balancers`, lbPayload));
            if (typeof made.id !== 'string') throw new IntegrationFailed(t('Cloudflare didn’t return a load balancer ID.'));
            activeIds[hostname] = made.id;
            await this.persist(lb, hostname === domains[0] ? { external_id: activeIds[hostname] } : {}, { load_balancer_ids: { ...existingIds, ...activeIds } });
            await this.clearConflictingManagedDns(entry, app, hostname, client);
        }

        // Remove ServerOS-created multi-origin DNS fallback records only after Zone LBs are live.
        // Records Cloudflare wouldn't delete are kept to try again.
        const leftRecords = await this.cleanupFallbackDnsRecords(client, zone.id, config);

        // Remove stale Zone LBs for domains the app dropped; one that won't go stays listed.
        const kept: Record<string, unknown> = { ...activeIds };
        for (const [oldHost, oldId] of Object.entries(existingIds)) {
            if (!(oldHost in activeIds) && filled(oldId) && !(await this.deleted(() => client.delete(`zones/${enc(zone.id)}/load_balancers/${enc(oldId)}`)))) {
                kept[oldHost] = oldId;
            }
        }

        return new LoadBalancerSyncResult({
            state: AppLoadBalancer.ACTIVE,
            mode: CloudflareLoadBalancerDriver.MODE_LB,
            integrationId: integration.id,
            externalId: activeIds[domains[0]] ?? null,
            poolId,
            monitorId,
            hostname: domains[0],
            address: domains[0],
            config: {
                ...config,
                zone_id: zone.id,
                zone_name: zone.name,
                account_id: accountId,
                steering,
                session_affinity: affinity,
                tls_mode: tlsMode,
                load_balancer_ids: kept,
                dns_records: leftRecords,
                fallback_notice: null,
            },
        });
    }

    /**
     * Automatic free fallback: several proxied (orange-cloud) A/AAAA records, one per serving
     * machine, so Cloudflare does round-robin and failover with only the DNS Edit scope.
     */
    private async syncMultiOriginDns(
        lb: AppLoadBalancer,
        entry: Machine,
        app: string,
        integration: Integration,
        client: CloudflareClient,
        zone: Zone,
        domains: string[],
        origins: LoadBalancerOrigin[],
        fallbackNotice: string | null = null,
    ): Promise<LoadBalancerSyncResult> {
        const config: Bag = lb.config ?? {};
        const tlsMode = typeof config.tls_mode === 'string' && CloudflareLoadBalancerDriver.TLS_MODES.includes(config.tls_mode) ? config.tls_mode : 'dns01';
        const managed: string[] = [];

        try {
            for (const hostname of domains) {
                const match = await this.dns.zoneFor(entry.workspace_id, hostname);
                if (match === null || match.zone.id !== zone.id) continue;
                const existing = await client.all(`zones/${enc(zone.id)}/dns_records`, { 'name.exact': hostname });
                let want = new Map<string, { type: string; content: string }>();
                for (const origin of origins) {
                    const target = origin.publicTarget();
                    if (target === null) continue;
                    const type = origin.tunnelTarget !== null ? 'CNAME' : target.includes(':') ? 'AAAA' : 'A';
                    want.set(`${type}|${target}`, { type, content: target });
                }
                // CNAME cannot coexist with multiple records on the same hostname: keep first tunnel if mixed.
                const firstCname = [...want.values()].find((w) => w.type === 'CNAME');
                if (firstCname !== undefined) want = new Map([[`CNAME|${firstCname.content}`, firstCname]]);

                const kept = new Map<string, string>();
                for (const rec of existing) {
                    const recId = typeof rec.id === 'string' ? rec.id : null;
                    const recType = String(rec.type ?? '');
                    const recContent = String(rec.content ?? '');
                    const key = `${recType}|${recContent}`;
                    if (recId === null || !['A', 'AAAA', 'CNAME'].includes(recType)) continue;
                    if (want.has(key)) {
                        if (!rec.proxied) await client.patch(`zones/${enc(zone.id)}/dns_records/${enc(recId)}`, { proxied: true });
                        kept.set(key, recId);
                        if ((rec.comment ?? null) === CloudflareLoadBalancerDriver.DNS_COMMENT) managed.push(recId);
                    } else if ((rec.comment ?? null) === CloudflareLoadBalancerDriver.DNS_COMMENT || (rec.comment ?? null) === CloudflareDns.COMMENT) {
                        await client.delete(`zones/${enc(zone.id)}/dns_records/${enc(recId)}`);
                    }
                }

                for (const [key, spec] of want) {
                    if (kept.has(key)) continue;
                    const made = resultOf(
                        await client.post(`zones/${enc(zone.id)}/dns_records`, {
                            type: spec.type,
                            name: hostname,
                            content: spec.content,
                            ttl: 1,
                            proxied: true,
                            comment: CloudflareLoadBalancerDriver.DNS_COMMENT,
                        }),
                    );
                    if (typeof made.id === 'string') managed.push(made.id);
                }
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: CloudflareLoadBalancerDriver.MODE_DNS,
                integrationId: integration.id,
                hostname: domains[0],
                error: e.message,
                config,
            });
        }

        return new LoadBalancerSyncResult({
            state: AppLoadBalancer.ACTIVE,
            mode: CloudflareLoadBalancerDriver.MODE_DNS,
            integrationId: integration.id,
            hostname: domains[0],
            address: [...new Set(origins.map((o) => o.publicTarget()).filter((v): v is string => filled(v)))].join(', '),
            config: {
                ...config,
                zone_id: zone.id,
                zone_name: zone.name,
                account_id: zone.account_id ?? null,
                tls_mode: tlsMode,
                dns_records: [...new Set(managed)],
                fallback_notice: fallbackNotice ?? t('Using free Cloudflare proxied multi-origin DNS (Cloudflare Load Balancing isn’t enabled on this token or account).'),
            },
        });
    }

    /**
     * Whether this Cloudflare account and API token can manage load balancers. Cached briefly so
     * page loads don't hit Cloudflare on every poll. Throws IntegrationFailed when Cloudflare
     * couldn't say (rate limits, outages).
     */
    async supportsLoadBalancing(integration: Integration, accountId: string, fresh = false): Promise<boolean> {
        const key = `integrations:cloudflare:lb:${integration.id}:${accountId}`;
        if (fresh) await Cache.forget(key);
        const cached = await Cache.get<unknown>(key);
        if (typeof cached === 'boolean') return cached;
        try {
            await this.client(integration).get(`accounts/${enc(accountId)}/load_balancers/pools`, { per_page: 1 });
            await this.rememberCapability(integration, accountId, true);

            return true;
        } catch (e) {
            // Only a permission or entitlement refusal says it's unsupported; a rate limit or outage
            // says nothing, so it's thrown on.
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.PERMISSION) throw e;
            await this.rememberCapability(integration, accountId, false);

            return false;
        }
    }

    private async cleanupZoneLoadBalancers(lb: AppLoadBalancer, client: CloudflareClient): Promise<void> {
        const config: Bag = lb.config ?? {};
        const zoneId = typeof config.zone_id === 'string' ? config.zone_id : null;
        const accountId = typeof config.account_id === 'string' ? config.account_id : null;

        const lbIds = [...new Set([lb.external_id, ...valuesOf(config.load_balancer_ids)].filter((v): v is string => typeof v === 'string'))];
        if (zoneId !== null) {
            for (const id of lbIds) await this.ignoreMissing(() => client.delete(`zones/${enc(zoneId)}/load_balancers/${enc(id)}`));
        }
        if (accountId !== null) {
            const poolId = lb.pool_id;
            if (filled(poolId)) await this.ignoreMissing(() => client.delete(`accounts/${enc(accountId)}/load_balancers/pools/${enc(poolId)}`));
            const monitorId = lb.monitor_id;
            if (filled(monitorId)) await this.ignoreMissing(() => client.delete(`accounts/${enc(accountId)}/load_balancers/monitors/${enc(monitorId)}`));
        }
        // All of it is gone (any failure above was thrown): forget it.
        await this.persist(lb, { external_id: null, pool_id: null, monitor_id: null }, { load_balancer_ids: [] });
    }

    private async rememberCapability(integration: Integration, accountId: string, supported: boolean): Promise<void> {
        await Cache.put(`integrations:cloudflare:lb:${integration.id}:${accountId}`, supported, now().addMinutes(CloudflareLoadBalancerDriver.CAPABILITY_MINUTES));
    }

    private async accountId(integration: Integration, zone: Zone): Promise<string | null> {
        if (filled(zone.account_id)) return zone.account_id;
        try {
            const body = await this.client(integration).get('accounts', { per_page: 1 });
            const first = Array.isArray(body.result) ? body.result[0] : null;
            const id = isRecord(first) ? first.id : null;

            return filled(id) ? id : null;
        } catch (e) {
            // A token that may not list accounts can't use Load Balancing; anything else is thrown on.
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.PERMISSION) throw e;

            return null;
        }
    }

    private async plainDomains(entry: Machine, app: string): Promise<string[]> {
        return (await specDomains(entry, app)).domains;
    }

    private poolName(entry: Machine, app: string): string {
        const safe = app.toLowerCase().replace(/[^a-z0-9_-]/g, '-') || 'app';

        return `serveros-${entry.id}-${safe}`.slice(0, 63);
    }

    /** Returns the records still there. */
    private async cleanupFallbackDnsRecords(client: CloudflareClient, zoneId: string, config: Bag): Promise<string[]> {
        const left: string[] = [];
        for (const recordId of valuesOf(config.dns_records)) {
            if (filled(recordId) && !(await this.deleted(() => client.delete(`zones/${enc(zoneId)}/dns_records/${enc(recordId)}`)))) left.push(recordId);
        }

        return left;
    }

    private async clearConflictingManagedDns(entry: Machine, app: string, hostname: string, client: CloudflareClient): Promise<void> {
        const row = await IntegrationDnsRecord.query().where('machine_id', entry.id).where('service', app).where('hostname', hostname.toLowerCase()).first();
        if (row === null) return;
        // Kept (and tried again next sync) while Cloudflare won't delete it; the zone load balancer
        // takes precedence over it meanwhile.
        const recordId = row.record_id;
        if (row.created_record && recordId !== null && !(await this.deleted(() => client.delete(`zones/${enc(row.zone_id)}/dns_records/${enc(recordId)}`)))) return;
        await row.delete();
    }

    /**
     * Runs a deletion, where "not found" means it's gone already. Any other failure (permission,
     * rate limit, outage) is thrown on: the resource may still exist, so its ID must be kept.
     */
    private async ignoreMissing(work: () => Promise<unknown>): Promise<void> {
        try {
            await work();
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

    /** Deletes, and says whether it's gone (false: still there, kept for later). */
    private async deleted(work: () => Promise<unknown>): Promise<boolean> {
        try {
            await this.ignoreMissing(work);

            return true;
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            report(e);

            return false;
        }
    }

    /** Saves what a sync made as soon as it's made, so a failure later in the same sync never loses a billed resource's ID. */
    private async persist(lb: AppLoadBalancer, values: Bag, config: Bag = {}): Promise<void> {
        lb.forceFill({ ...values, config: { ...(lb.config ?? {}), ...config } });
        if (lb.exists) await lb.save();
    }

    private client(integration: Integration): CloudflareClient {
        const provider = IntegrationProviders.make().get(CloudflareDns.PROVIDER);
        if (!(provider instanceof CloudflareProvider)) throw new Error('The cloudflare provider is not a CloudflareProvider.');

        return provider.client(integration);
    }
}
