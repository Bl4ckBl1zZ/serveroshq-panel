/**
 * App\Support\Deploys\LoadBalancing\CloudLoadBalancerDriver: a cloud provider's native load
 * balancer (Hetzner, DigitalOcean, Vultr, AWS). Any connected account whose provider manages
 * load balancers can create one, keep its targets in step and take it down again.
 */
import { createHash } from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { Integration } from '@/server/models/Integration';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { IntegrationProviders } from '@/server/support/Integrations/IntegrationProviders';
import { LoadBalancerLeftBehind } from '@/server/support/Integrations/LoadBalancers/LoadBalancerLeftBehind';
import { LoadBalancerSpec } from '@/server/support/Integrations/LoadBalancers/LoadBalancerSpec';
import { LoadBalancerTarget } from '@/server/support/Integrations/LoadBalancers/LoadBalancerTarget';
import { type ManagesLoadBalancers, managesLoadBalancers } from '@/server/support/Integrations/LoadBalancers/ManagesLoadBalancers';
import type { Provider } from '@/server/support/Integrations/Provider';
import { specDomains } from './ExternalLoadBalancerDriver';
import { type Bag, isRecord, t } from './helpers';
import { type DriverAvailability, LoadBalancerDriver } from './LoadBalancerDriver';
import type { LoadBalancerOrigin } from './LoadBalancerOrigin';
import { LoadBalancerSyncResult } from './LoadBalancerSyncResult';

export interface CloudLbAccount {
    id: number;
    provider: string;
    providerName: string;
    label: string;
    regions: { id: string; name: string }[];
}

const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';

export class CloudLoadBalancerDriver extends LoadBalancerDriver {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\CloudLoadBalancerDriver';
    static readonly KEY = 'cloud_lb';

    constructor(private readonly injected: IntegrationProviders | null = null) {
        super();
    }

    private get providers(): IntegrationProviders {
        return this.injected ?? IntegrationProviders.make();
    }

    key(): string {
        return CloudLoadBalancerDriver.KEY;
    }

    name(): string {
        return t('Cloud provider load balancer');
    }

    description(): string {
        return t('Creates and keeps a native load balancer on your connected Hetzner, DigitalOcean, Vultr or AWS account.');
    }

    override needsMultiEntry(): boolean {
        return true;
    }

    async available(entry: Machine): Promise<DriverAvailability> {
        const accounts = await this.accounts(entry.workspace_id);
        if (accounts.length === 0) {
            return {
                usable: false,
                reason: t('Connect a Hetzner, DigitalOcean, Vultr or AWS account in Integrations to use a cloud load balancer.'),
                details: { accounts: [] },
            };
        }

        return { usable: true, reason: null, details: { accounts } };
    }

    async sync(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[], _user: User | null = null): Promise<LoadBalancerSyncResult> {
        let config: Bag = lb.config ?? {};
        const integrationId = typeof config.integration_id === 'number' && Number.isInteger(config.integration_id) ? config.integration_id : lb.integration_id;
        const integration =
            integrationId === null || integrationId === undefined
                ? null
                : await Integration.query().where('workspace_id', entry.workspace_id).where('status', Integration.CONNECTED).find(integrationId);

        if (integration === null) {
            return new LoadBalancerSyncResult({ state: AppLoadBalancer.FAILED, mode: CloudLoadBalancerDriver.KEY, error: t('Pick a connected cloud provider account for the load balancer.'), config });
        }

        const provider = this.providers.find(integration.provider);
        if (!managesLoadBalancers(provider)) {
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: integration.provider,
                integrationId: integration.id,
                error: t(':provider doesn’t support managed load balancers.', { provider: integration.provider }),
                config,
            });
        }

        const targets = await this.targets(integration, origins);
        if (targets.length === 0) {
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: integration.provider,
                integrationId: integration.id,
                error: t('None of the machines serving :app have a public address for the load balancer.', { app }),
                config,
            });
        }

        const region = await this.resolveRegion(integration, provider, entry, config);
        if (region === null) {
            return new LoadBalancerSyncResult({
                state: AppLoadBalancer.FAILED,
                mode: integration.provider,
                integrationId: integration.id,
                error: t('Choose a region for the :provider load balancer.', { provider: provider.name() }),
                config,
            });
        }

        const spec = await this.buildSpec(entry, app, region, targets, config);

        // If switching cloud accounts, regions or protocols (HTTP on 80 and TCP on 443 are different
        // listeners, and on AWS different kinds of load balancer), or if a create failed part way,
        // delete what's there first so it is never orphaned, then create it anew.
        const provisionedProtocol = typeof config.provisioned_protocol === 'string' ? config.provisioned_protocol : null;
        const sameResource =
            filled(lb.external_id) &&
            lb.integration_id === integration.id &&
            (lb.region === null || lb.region === '' || lb.region === region) &&
            (provisionedProtocol === null || provisionedProtocol === spec.protocol) &&
            !config.partial;
        if (!sameResource && CloudLoadBalancerDriver.holds(lb) && (await lb.related<Integration | null>('integration')) !== null) {
            await this.remove(lb, entry);
            await lb.forceFill({ external_id: null, pool_id: null, monitor_id: null }).save();
            const { partial: _p, provider_meta: _m, ...rest } = config;
            config = rest;
        }

        let provisioned;
        try {
            const providerMeta = isRecord(config.provider_meta) ? config.provider_meta : {};
            provisioned = sameResource
                ? await provider.syncLoadBalancer(integration, String(lb.external_id), spec, lb.pool_id, lb.monitor_id, providerMeta)
                : await provider.createLoadBalancer(integration, spec);
        } catch (e) {
            if (e instanceof LoadBalancerLeftBehind) {
                // Kept so the next sync, or its removal, deletes it.
                return new LoadBalancerSyncResult({
                    state: AppLoadBalancer.FAILED,
                    mode: integration.provider,
                    integrationId: integration.id,
                    externalId: e.left.id !== '' ? e.left.id : null,
                    poolId: e.left.poolId,
                    monitorId: e.left.monitorId,
                    region: e.left.region,
                    error: e.message,
                    config: { ...config, partial: true },
                });
            }
            if (e instanceof IntegrationFailed) {
                return new LoadBalancerSyncResult({
                    state: AppLoadBalancer.FAILED,
                    mode: integration.provider,
                    integrationId: sameResource ? lb.integration_id : null,
                    externalId: sameResource ? lb.external_id : null,
                    poolId: sameResource ? lb.pool_id : null,
                    monitorId: sameResource ? lb.monitor_id : null,
                    region,
                    error: e.message,
                    config,
                });
            }
            throw e;
        }

        const unlinked = targets.filter((target) => target.providerServerId === null);
        let degradedNote: string | null = null;
        if (unlinked.length > 0 && ['digitalocean', 'vultr'].includes(integration.provider)) {
            degradedNote = t('Some machines aren’t linked to this :provider account and were skipped: :names.', {
                provider: provider.name(),
                names: unlinked.map((target) => target.name).join(', '),
            });
        }

        return new LoadBalancerSyncResult({
            state: degradedNote !== null ? AppLoadBalancer.DEGRADED : AppLoadBalancer.ACTIVE,
            mode: integration.provider,
            integrationId: integration.id,
            externalId: provisioned.id,
            poolId: provisioned.poolId,
            monitorId: provisioned.monitorId,
            region: provisioned.region,
            hostname: spec.hostname,
            address: provisioned.address,
            error: degradedNote,
            config: {
                ...config,
                integration_id: integration.id,
                provider: integration.provider,
                region: provisioned.region,
                provider_meta: provisioned.meta,
                provisioned_protocol: spec.protocol,
                partial: null,
            },
        });
    }

    /** Whether the row names anything at the provider: a load balancer, or what a failed create left. */
    private static holds(lb: AppLoadBalancer): boolean {
        return filled(lb.external_id) || filled(lb.pool_id);
    }

    override async remove(lb: AppLoadBalancer, entry: Machine): Promise<void> {
        if (!CloudLoadBalancerDriver.holds(lb)) return;
        const integration = await lb.related<Integration | null>('integration');
        if (integration === null || integration.workspace_id !== entry.workspace_id) return;
        const provider = this.providers.find(integration.provider);
        if (!managesLoadBalancers(provider)) return;
        const config: Bag = lb.config ?? {};
        const region = String(lb.region ?? config.region ?? '');
        const providerMeta = isRecord(config.provider_meta) ? config.provider_meta : {};

        try {
            await provider.deleteLoadBalancer(integration, String(lb.external_id ?? ''), region, lb.pool_id, lb.monitor_id, providerMeta);
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

     
    override async props(lb: AppLoadBalancer): Promise<Bag> {
        const config: Bag = lb.config ?? {};

        return {
            integrationId: lb.integration_id,
            provider: lb.mode ?? config.provider ?? null,
            region: lb.region ?? config.region ?? null,
            externalId: lb.external_id,
            address: lb.address,
            protocol: config.protocol ?? 'http',
        };
    }

    async accounts(workspaceId: number): Promise<CloudLbAccount[]> {
        const supported: Record<string, Provider & ManagesLoadBalancers> = {};
        for (const [key, provider] of Object.entries(this.providers.all())) {
            if (managesLoadBalancers(provider)) supported[key] = provider;
        }
        if (Object.keys(supported).length === 0) return [];

        const out: CloudLbAccount[] = [];
        const rows = await Integration.query()
            .where('workspace_id', workspaceId)
            .whereIn('provider', Object.keys(supported))
            .where('status', Integration.CONNECTED)
            .orderBy('label')
            .get();

        for (const integration of rows) {
            const provider = supported[integration.provider];
            let regions: { id: string; name: string }[] = [];
            try {
                regions = await Cache.remember(`integrations:lb:regions:${integration.id}`, 600, () => provider.loadBalancerRegions(integration));
            } catch (e) {
                // Keep account selectable even if region listing transiently fails.
                if (!(e instanceof IntegrationFailed)) throw e;
            }
            out.push({ id: integration.id, provider: integration.provider, providerName: provider.name(), label: integration.label, regions });
        }

        return out;
    }

    private async targets(integration: Integration, origins: LoadBalancerOrigin[]): Promise<LoadBalancerTarget[]> {
        const machineIds = origins.map((o) => o.machineId);
        const linked: Record<string, unknown> = machineIds.length === 0 ? {} : ((await IntegrationServer.query().where('integration_id', integration.id).whereIn('machine_id', machineIds).pluck<unknown>('server_id', 'machine_id')) as unknown as Record<string, unknown>);

        const targets: LoadBalancerTarget[] = [];
        for (const origin of origins) {
            if (!origin.healthy || origin.replicas < 1 || origin.address === null || origin.address === '') continue;
            const externalServerId = linked[String(origin.machineId)];
            targets.push(
                new LoadBalancerTarget(origin.machineId, origin.machineName, origin.address, 80, typeof externalServerId === 'string' ? externalServerId : null, Math.max(1, origin.replicas)),
            );
        }

        return targets;
    }

    private async resolveRegion(integration: Integration, provider: ManagesLoadBalancers, entry: Machine, config: Bag): Promise<string | null> {
        if (typeof config.region === 'string' && config.region.trim() !== '') return config.region.trim();
        // Infer region from the entry machine's linked cloud server if it belongs to this integration.
        const linked = await IntegrationServer.query().where('integration_id', integration.id).where('machine_id', entry.id).first();
        const loc = isRecord(linked?.details) ? linked.details.location : null;
        if (typeof loc === 'string' && loc !== '') return loc;
        try {
            const regions = await provider.loadBalancerRegions(integration);

            return regions[0]?.id ?? null;
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return null;
        }
    }

    private async buildSpec(entry: Machine, app: string, region: string, targets: LoadBalancerTarget[], config: Bag): Promise<LoadBalancerSpec> {
        const { spec: deploy, domains } = await specDomains(entry, app);
        const health = isRecord(deploy.health) ? deploy.health : {};
        const healthPath = typeof health.path === 'string' && health.path !== '' ? health.path : '/';
        const protocol = config.protocol === 'http' || config.protocol === 'tcp' ? config.protocol : 'http';
        const safe = app.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'app';
        const hash = createHash('sha1').update(`${entry.id}:${app}`).digest('hex').slice(0, 6);
        const name = `sos-${entry.id}-${safe}`.slice(0, 25).replace(/-+$/, '') + '-' + hash;

        return new LoadBalancerSpec(
            name,
            region,
            targets,
            healthPath,
            80,
            protocol,
            protocol === 'tcp' ? 443 : 80,
            protocol === 'tcp' ? 443 : 80,
            domains[0] ?? null,
            typeof config.lb_type === 'string' && config.lb_type !== '' ? config.lb_type : null,
        );
    }
}
