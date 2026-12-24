/**
 * App\Support\Deploys\LoadBalancing\AppLoadBalancing (app/Support/Deploys/LoadBalancing/AppLoadBalancing.php):
 * load balancing for a scaled app across every driver, built in (the entry proxy, Cloudflare load
 * balancing or free proxied multi-origin DNS, dedicated edge proxies, cloud provider load
 * balancers, an external one) or a package's.
 *
 * PHP's `$sent` (the proxy jobs the last sync sent) is per call here: syncNow() returns them.
 */
import { Feature } from '@/server/enums/Feature';
import { Cache, LockTimeoutException, type Lock } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { Rule, Validator, ValidationException } from '@/server/laravel/validation';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { AppRemote } from '@/server/models/AppRemote';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { CloudflareLoadBalancerDriver } from './CloudflareLoadBalancerDriver';
import { EntryProxyDriver } from './EntryProxyDriver';
import { specDomains } from './ExternalLoadBalancerDriver';
import { type Bag, intList, isRecord, mbCut, ownerOf } from './helpers';
import { LoadBalancerOrigin } from './LoadBalancerOrigin';
import { LoadBalancerProviders } from './LoadBalancerProviders';

export interface LoadBalancerSetting {
    driver: string;
    steering: string;
    sessionAffinity: string;
    tlsMode: string;
    edgeNodes: number[];
    integrationId: number | null;
    region: string | null;
    protocol: string;
    forceDnsFallback: boolean;
}

export interface OriginTlsPayload {
    job: Bag;
    secretEnv: Record<string, string>;
}

const workspaceOf = (machine: Machine): Promise<Workspace> => machine.related<Workspace>('workspace');

export class AppLoadBalancing {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\AppLoadBalancing';

    /** Remote copy states whose machine serves the app's domains itself. */
    private static readonly SERVING = ['serving', 'swapping', 'unrouting', 'retiring'];

    constructor(private readonly injected: LoadBalancerProviders | null = null) {}

    private get providers(): LoadBalancerProviders {
        return this.injected ?? LoadBalancerProviders.make();
    }

    /** app(AppLoadBalancing::class). */
    static make(): AppLoadBalancing {
        return app.make<AppLoadBalancing>(AppLoadBalancing.phpClass, () => new AppLoadBalancing());
    }

    /** Saved load balancer setting for an app (machines.app_settings[<app>].scaling.lb). */
    static setting(entry: Machine, appName: string): LoadBalancerSetting {
        const settings = isRecord(entry.app_settings) ? entry.app_settings : {};
        const appSettings = isRecord(settings[appName]) ? (settings[appName] as Bag) : {};
        const scaling = isRecord(appSettings.scaling) ? appSettings.scaling : {};
        const lb = isRecord(scaling.lb) ? scaling.lb : {};
        const driver = typeof lb.driver === 'string' && lb.driver !== '' ? lb.driver : EntryProxyDriver.KEY;
        const pick = (value: unknown, allowed: readonly string[], fallback: string) => (typeof value === 'string' && allowed.includes(value) ? value : fallback);

        return {
            driver,
            steering: pick(lb.steering, CloudflareLoadBalancerDriver.STEERING_POLICIES, 'off'),
            sessionAffinity: pick(lb.session_affinity, CloudflareLoadBalancerDriver.SESSION_AFFINITIES, 'none'),
            tlsMode: pick(lb.tls_mode, CloudflareLoadBalancerDriver.TLS_MODES, 'dns01'),
            edgeNodes: intList(lb.edge_nodes),
            integrationId: typeof lb.integration_id === 'number' && Number.isInteger(lb.integration_id) ? lb.integration_id : null,
            region: typeof lb.region === 'string' && lb.region.trim() !== '' ? lb.region.trim() : null,
            protocol: lb.protocol === 'http' || lb.protocol === 'tcp' ? lb.protocol : 'http',
            forceDnsFallback: Boolean(lb.force_dns_fallback ?? false),
        };
    }

    /** Whether the app's configured load balancer requires secondary nodes to serve domains directly. */
    static usesMultiEntry(entry: Machine, appName: string): boolean {
        const driver = LoadBalancerProviders.make().get(AppLoadBalancing.setting(entry, appName).driver);

        return driver?.needsMultiEntry() ?? false;
    }

    /**
     * The app's live origins: its entry machine plus every serving remote machine, with
     * normalised replica weights, public IPs, Cloudflare Tunnel targets, and WireGuard addresses
     * and ports.
     */
    async origins(entry: Machine, appName: string): Promise<LoadBalancerOrigin[]> {
        const project = await AppNodes.project(entry, appName);
        const wgByMachine = new Map<number, string>();
        if (project !== null) {
            for (const member of await ProjectMachine.query().where('project_id', project.id).where('state', 'up').with('project').get()) {
                wgByMachine.set(member.machine_id, await member.address());
            }
        }

        const entryCopies = Math.max(0, await AppScaling.running(entry, appName));
        const remoteRows = (await AppNodes.rows(entry, appName)).filter((row) => row.replicas > 0 && !['failed', 'lost', 'removing', 'stopping', 'evicting'].includes(row.state));

        const totalReplicas = Math.max(1, entryCopies + remoteRows.reduce((sum, row) => sum + (Math.trunc(Number(row.replicas)) || 0), 0));
        const origins: LoadBalancerOrigin[] = [];

        if (entryCopies > 0) {
            origins.push(
                await this.makeOrigin(entry, entryCopies, totalReplicas, wgByMachine.get(entry.id) ?? null, await AppLoadBalancing.entryPorts(entry, appName), true, entry.isReporting()),
            );
        }

        for (const row of remoteRows) {
            const node = await row.related<Machine>('node');
            origins.push(await this.makeOrigin(node, Math.trunc(Number(row.replicas)), totalReplicas, wgByMachine.get(node.id) ?? null, row.serving(), false, node.isReporting()));
        }

        return origins;
    }

    /** Validates and saves the load balancer setting (with an optional encrypted Origin CA certificate and key), then syncs the chosen driver. */
    async save(entry: Machine, appName: string, input: Bag, user: User): Promise<AppLoadBalancer> {
        const workspace = await workspaceOf(entry);
        if (!workspace.hasFeature(Feature.LoadBalancing)) {
            throw ValidationException.withMessages({ lb: __('Load balancing isn’t enabled on this workspace.') });
        }

        const data = await Validator.make(input, {
            driver: ['required', 'string', Rule.in(this.providers.keys())],
            steering: ['sometimes', 'nullable', 'string', Rule.in([...CloudflareLoadBalancerDriver.STEERING_POLICIES])],
            session_affinity: ['sometimes', 'nullable', 'string', Rule.in([...CloudflareLoadBalancerDriver.SESSION_AFFINITIES])],
            tls_mode: ['sometimes', 'nullable', 'string', Rule.in([...CloudflareLoadBalancerDriver.TLS_MODES])],
            edge_nodes: ['sometimes', 'nullable', 'array', `max:${AppScaling.MAX}`],
            'edge_nodes.*': ['integer'],
            integration_id: ['sometimes', 'nullable', 'integer'],
            region: ['sometimes', 'nullable', 'string', 'max:80'],
            protocol: ['sometimes', 'nullable', 'string', Rule.in(['http', 'tcp'])],
            force_dns_fallback: ['sometimes', 'boolean'],
            origin_ca_cert: ['sometimes', 'nullable', 'string', 'max:32768'],
            origin_ca_key: ['sometimes', 'nullable', 'string', 'max:32768'],
            clear_origin_ca: ['sometimes', 'boolean'],
        }).validate();

        const driver = this.providers.get(String(data.driver));
        if (driver === null) throw ValidationException.withMessages({ driver: __('That load balancer isn’t available.') });

        const avail = await driver.available(entry, appName);
        if (!avail.usable) {
            throw ValidationException.withMessages({ driver: avail.reason ?? __('This load balancer can’t be used for this app right now.') });
        }

        // Validate Origin CA PEM format when provided.
        const cert = typeof data.origin_ca_cert === 'string' ? data.origin_ca_cert.trim() : null;
        const key = typeof data.origin_ca_key === 'string' ? data.origin_ca_key.trim() : null;
        const hasCert = cert !== null && cert !== '';
        const hasKey = key !== null && key !== '';
        if (hasCert !== hasKey) {
            throw ValidationException.withMessages({ origin_ca_cert: __('Provide both the Origin CA certificate and its private key.') });
        }
        if (hasCert && (!cert.includes('BEGIN CERTIFICATE') || !String(key).includes('BEGIN '))) {
            throw ValidationException.withMessages({ origin_ca_cert: __('Paste PEM-encoded certificate and private key blocks.') });
        }

        const has = (field: string) => Object.prototype.hasOwnProperty.call(data, field);
        let synced: AppLoadBalancer;
        try {
            synced = await AppLoadBalancing.lock(entry, appName).block(20, async () => {
                const existing = await AppLoadBalancer.query().where('machine_id', entry.id).where('service', appName).first();
                // The old driver's resources go first. While they can't, the row keeps pointing at
                // them and the switch waits: replacing it would forget a load balancer that's still billed.
                const leaving = existing !== null && (existing.driver !== driver.key() || existing.state === AppLoadBalancer.REMOVING);
                if (leaving && !(await this.teardownRow(existing, entry, appName, user))) {
                    throw ValidationException.withMessages({
                        driver: __('The current load balancer couldn’t be removed, so it wasn’t switched: :error', { error: existing.error ?? __('the provider didn’t answer.') }),
                    });
                }
                if (leaving && existing.state === AppLoadBalancer.REMOVING) {
                    await existing.forceFill({ state: AppLoadBalancer.IDLE }).save();
                }

                const before = AppLoadBalancing.setting(entry, appName);
                const raw: Bag = {
                    driver: driver.key(),
                    steering: has('steering') ? data.steering : before.steering,
                    session_affinity: has('session_affinity') ? data.session_affinity : before.sessionAffinity,
                    tls_mode: has('tls_mode') ? data.tls_mode : before.tlsMode,
                    edge_nodes: has('edge_nodes')
                        ? [...new Set((Array.isArray(data.edge_nodes) ? data.edge_nodes : isRecord(data.edge_nodes) ? Object.values(data.edge_nodes) : []).map((v) => Math.trunc(Number(v)) || 0))]
                        : before.edgeNodes,
                    integration_id: has('integration_id') ? (data.integration_id !== null ? Math.trunc(Number(data.integration_id)) : null) : before.integrationId,
                    region: has('region') ? (typeof data.region === 'string' && data.region.trim() !== '' ? data.region.trim() : null) : before.region,
                    protocol: has('protocol') ? data.protocol : before.protocol,
                    force_dns_fallback: has('force_dns_fallback') ? (truthy(data.force_dns_fallback) ? true : null) : before.forceDnsFallback ? true : null,
                };
                const lbSetting: Bag = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null && v !== undefined));

                await AppScaling.changeSettings(entry, appName, (settings) => {
                    const scaling = isRecord(settings.scaling) ? { ...settings.scaling } : {};
                    scaling.lb = lbSetting;
                    return { ...settings, scaling };
                });

                const row = await AppLoadBalancer.query().firstOrNew({ machine_id: entry.id, service: appName });
                const secrets: Record<string, string> = isRecord(row.secrets) ? { ...row.secrets } : {};
                if (truthy(data.clear_origin_ca)) {
                    delete secrets.origin_ca_cert;
                    delete secrets.origin_ca_key;
                } else if (hasCert && hasKey) {
                    secrets.origin_ca_cert = cert;
                    secrets.origin_ca_key = String(key);
                }
                await row
                    .forceFill({
                        driver: driver.key(),
                        config: { ...(isRecord(row.config) ? row.config : {}), ...lbSetting },
                        secrets: Object.keys(secrets).length === 0 ? null : secrets,
                    })
                    .save();

                return (await this.syncNow((await entry.fresh()) ?? entry, appName, user)).row;
            });
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw ValidationException.withMessages({ lb: __('Another load balancer update is already running. Try again in a moment.') });
        }

        await Activity.record(workspace, 'app.load_balancer', appName, entry, user, { driver: driver.key(), mode: synced.mode, state: synced.state });

        return synced;
    }

    /** Reconciles the app's load balancer with its current origins. Safe after any scale, rollout, eviction or recovery. */
    async sync(entry: Machine, appName: string, user: User | null = null): Promise<AppLoadBalancer> {
        try {
            return await AppLoadBalancing.lock(entry, appName).block(20, async () => (await this.syncNow(entry, appName, user)).row);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            return AppLoadBalancer.query().firstOrNew({ machine_id: entry.id, service: appName, driver: AppLoadBalancing.setting(entry, appName).driver });
        }
    }

    /** Whether the app has a non-default load balancer configured, or one still being taken down. */
    private static async active(entry: Machine, appName: string): Promise<boolean> {
        return AppLoadBalancing.setting(entry, appName).driver !== EntryProxyDriver.KEY || (await AppLoadBalancer.query().where('machine_id', entry.id).where('service', appName).exists());
    }

    /** Syncs only when the app has a non-default load balancer configured. */
    async syncIfActive(entry: Machine, appName: string, user: User | null = null): Promise<void> {
        if (!(await AppLoadBalancing.active(entry, appName))) return;
        try {
            await this.sync(entry, appName, user);
        } catch (e) {
            report(e);
        }
    }

    /**
     * A machine's copies switched to a new version: every proxy that sends to them directly (edge
     * proxies, machines serving the domains themselves) is told the new ports. Returns the jobs
     * sent, which the old version waits for before it goes; none when nothing else sends to it.
     */
    async routeRoll(entry: Machine, appName: string, user: User | null = null): Promise<string[]> {
        if (!(await AppLoadBalancing.active(entry, appName))) return [];
        try {
            return await AppLoadBalancing.lock(entry, appName).block(20, async () => (await this.syncNow(entry, appName, user)).sent);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) report(e);
            return [];
        }
    }

    /**
     * Whether a proxy job load balancing sent for the app (edge proxies, machines serving its
     * domains themselves) is still on its way. Only this app's proxies count: its synced edges,
     * edges it was taken off whose jobs are still on their way, and the machines its copies run
     * on. The app name alone would match unrelated apps of the same name elsewhere.
     */
    static async routing(entry: Machine, appName: string): Promise<boolean> {
        const lb = await AppLoadBalancer.query().where('machine_id', entry.id).where('service', appName).first();
        const config: Bag = lb?.config ?? {};
        const remotes = (await AppRemote.query().where('machine_id', entry.id).where('service', appName).pluck('node_machine_id')).map((id) => Math.trunc(Number(id)));
        const machines = [
            ...new Set([
                ...intList(config.synced_edge_nodes),
                // Edges dropped from the list keep routes, maybe to the old version, until their update or clear job lands.
                ...intList(config.leaving_edge_nodes),
                ...remotes,
            ]),
        ].filter((id) => id !== entry.id);
        if (machines.length === 0) return false;

        const jobs = await DaemonJob.query()
            .where('service', appName)
            .where('kind', 'upstreams')
            .whereIn('machine_id', machines)
            .whereIn('state', ['queued', 'running'])
            .where('created_at', '>=', now().subMinutes(30))
            .get();

        return jobs.some((job) => {
            const command = isRecord(job.command) ? job.command : {};
            return isRecord(command.job) && command.job.edge === true && !job.isStale();
        });
    }

    /**
     * The lock every change to an app's load balancer row takes: saves, syncs and removals.
     * Others that change what the row is for (turning scaling off clears the setting) hold it
     * too, so no sync runs between that change and the row's removal.
     */
    static lock(entry: Machine, appName: string): Lock {
        return Cache.lock(`app-lb:${entry.id}:${appName}`, 120);
    }

    /** Tears down external load balancer resources and removes the tracking row when confirmed. */
    async remove(entry: Machine, appName: string, user: User | null = null): Promise<void> {
        try {
            await AppLoadBalancing.lock(entry, appName).block(20, () => this.removeHeld(entry, appName, user));
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            // Another sync holds the lock: mark it so the next sync, or retryRemovals(), carries on taking it down.
            await AppLoadBalancer.query().where('machine_id', entry.id).where('service', appName).update({ state: AppLoadBalancer.REMOVING });
        }
    }

    /** remove(), for a caller that holds lock() already. */
    async removeHeld(entry: Machine, appName: string, user: User | null = null): Promise<void> {
        const row = await AppLoadBalancer.query().where('machine_id', entry.id).where('service', appName).first();
        if (row !== null) await this.removeRow(row, entry, appName, user);
    }

    /**
     * Machine::deleting: tears down external load balancers instead of orphaning them. One that
     * can't be removed now keeps its row (it outlives the machine, see retryRemovals()), so what
     * it still bills for is never forgotten.
     */
    async machineDeleting(machine: Machine): Promise<void> {
        const actor = await ownerOf(machine);
        for (const row of await AppLoadBalancer.query().where('machine_id', machine.id).get()) {
            await this.removeRow(row, machine, row.service, actor);
        }
    }

    /**
     * Carries on taking down load balancers whose removal failed: those of apps whose scaling was
     * turned off or removed, and those whose machine has gone since. Run every minute.
     */
    async retryRemovals(): Promise<number> {
        let done = 0;
        for (const row of await AppLoadBalancer.query().where('state', AppLoadBalancer.REMOVING).with('machine', 'workspace.owner').get()) {
            try {
                const machine = await row.related<Machine | null>('machine');
                if (machine !== null) {
                    await this.remove(machine, row.service, await ownerOf(machine));
                } else {
                    // Its machine is gone: a stand-in in its workspace is enough for the drivers to find and delete what's left.
                    const standIn = new Machine().forceFill({ workspace_id: row.workspace_id, name: row.service });
                    const workspace = await row.related<Workspace | null>('workspace');
                    await this.removeRow(row, standIn, row.service, workspace === null ? null : await workspace.related<User | null>('owner'));
                }
                done += (await AppLoadBalancer.query().whereKey(row.id).exists()) ? 0 : 1;
            } catch (e) {
                report(e);
            }
        }

        return done;
    }

    /** Takes a row's resources down, and the row with them once that's confirmed. */
    private async removeRow(row: AppLoadBalancer, entry: Machine, appName: string, user: User | null): Promise<boolean> {
        if (await this.teardownRow(row, entry, appName, user)) {
            await row.delete();
            return true;
        }
        await row.forceFill({ state: AppLoadBalancer.REMOVING, workspace_id: row.workspace_id ?? entry.workspace_id }).save();

        return false;
    }

    /** Transient TLS material for multi-entry and edge proxy daemon jobs. Secrets always go in `secretEnv`, never in daemon_jobs.command. */
    static async originTlsPayload(lb: AppLoadBalancer, entry: Machine, appName: string): Promise<OriginTlsPayload> {
        const config: Bag = lb.config ?? {};
        const tlsMode = typeof config.tls_mode === 'string' ? config.tls_mode : 'dns01';

        if (tlsMode === 'origin_ca' && lb.hasOriginCa()) {
            const secrets = lb.secrets ?? {};
            return {
                job: { tls_mode: 'origin_ca' },
                secretEnv: { SERVEROS_ORIGIN_CERT: String(secrets.origin_ca_cert ?? ''), SERVEROS_ORIGIN_KEY: String(secrets.origin_ca_key ?? '') },
            };
        }

        if (tlsMode === 'tunnel') return { job: { tls_mode: 'tunnel' }, secretEnv: {} };

        // Default: ACME DNS-01 using the workspace's connected Cloudflare Bearer token (if matched).
        const { domains } = await specDomains(entry, appName);
        if (domains.length > 0) {
            const match = await CloudflareDns.make().zoneFor(entry.workspace_id, domains[0]);
            if (match !== null) {
                const token = match.integration.credential('token');
                if (token !== '') return { job: { tls_mode: 'dns01', dns_provider: 'cloudflare' }, secretEnv: { CLOUDFLARE_API_TOKEN: token } };
            }
        }

        return { job: { tls_mode: 'auto' }, secretEnv: {} };
    }

    /** The Scaling tab's load balancing props: the state, every driver and whether it can be used, the live origins and the driver's own details (never secrets). */
    async props(entry: Machine, appName: string): Promise<Bag> {
        const setting = AppLoadBalancing.setting(entry, appName);
        const origins = await this.origins(entry, appName);
        const row = await AppLoadBalancer.query().where('machine_id', entry.id).where('service', appName).first();

        const enabled = (await workspaceOf(entry)).hasFeature(Feature.LoadBalancing);
        const drivers: Bag[] = [];
        for (const driver of Object.values(this.providers.all())) {
            const avail =
                enabled || driver.key() === EntryProxyDriver.KEY
                    ? await driver.available(entry, appName)
                    : { usable: false, reason: __('Load balancing isn’t enabled on this workspace.'), details: {} };
            drivers.push({
                key: driver.key(),
                name: driver.name(),
                description: driver.description(),
                needsMultiEntry: driver.needsMultiEntry(),
                usable: avail.usable,
                reason: avail.reason,
                details: avail.details,
            });
        }

        const activeDriver = this.providers.get(setting.driver);
        const activeRow = row ?? new AppLoadBalancer({ driver: setting.driver, config: {} });
        const extra = activeDriver !== null ? await activeDriver.props(activeRow, entry, appName, origins) : {};

        // Recommend Cloudflare automatically when its zone matches, otherwise entry_proxy.
        const cfAvailable = Boolean(drivers.find((d) => d.key === CloudflareLoadBalancerDriver.KEY)?.usable ?? false);

        return {
            enabled,
            recommended: cfAvailable ? CloudflareLoadBalancerDriver.KEY : EntryProxyDriver.KEY,
            setting,
            state: row !== null ? row.state : AppLoadBalancer.IDLE,
            mode: row?.mode ?? null,
            address: row?.address ?? null,
            hostname: row?.hostname ?? null,
            error: row?.error ?? null,
            syncedAt: row?.synced_at?.toIso8601String() ?? null,
            hasOriginCa: row?.hasOriginCa() ?? false,
            origins: origins.map((o) => o.toArray()),
            drivers,
            details: extra,
        };
    }

    private async syncNow(entry: Machine, appName: string, user: User | null): Promise<{ row: AppLoadBalancer; sent: string[] }> {
        let sent: string[] = [];
        // The caller's copy of the machine may be older than the lock: a save that ran while this
        // waited has changed the setting since. The driver is chosen from the setting as it is now.
        if (entry.exists) await entry.refresh();
        const setting = AppLoadBalancing.setting(entry, appName);
        const driver = this.providers.get(setting.driver) ?? new EntryProxyDriver();
        const origins = await this.origins(entry, appName);

        let row = await AppLoadBalancer.query().firstOrNew({ machine_id: entry.id, service: appName });

        // A removal that failed carries on before anything else: a normal sync would hand its
        // resources to whatever driver is set now.
        if (row.exists && row.state === AppLoadBalancer.REMOVING) {
            if (!(await this.removeRow(row, entry, appName, user))) return { row, sent };
            if (!(await AppLoadBalancing.active(entry, appName))) {
                return { row: new AppLoadBalancer({ machine_id: entry.id, service: appName, driver: driver.key() }), sent };
            }
            row = new AppLoadBalancer({ machine_id: entry.id, service: appName });
        }
        // The row still holds another driver's resources: the setting moved on without them being
        // taken down. They go first; handing the row to the new driver would forget a load
        // balancer that's still billed.
        if (row.exists && row.driver !== driver.key() && !(await this.teardownRow(row, entry, appName, user))) {
            await row.forceFill({ state: AppLoadBalancer.REMOVING, workspace_id: row.workspace_id ?? entry.workspace_id }).save();
            return { row, sent };
        }
        row.workspace_id ??= entry.workspace_id;

        // Enforce workspace entitlement on explicit and automatic syncs too (entry_proxy is always free).
        if (driver.key() !== EntryProxyDriver.KEY && !(await workspaceOf(entry)).hasFeature(Feature.LoadBalancing)) {
            await row.forceFill({ driver: driver.key(), state: AppLoadBalancer.FAILED, error: __('Load balancing isn’t enabled on this workspace.') }).save();
            return { row, sent };
        }

        await row
            .forceFill({
                driver: driver.key(),
                state: AppLoadBalancer.SYNCING,
                config: {
                    ...(isRecord(row.config) ? row.config : {}),
                    steering: setting.steering,
                    session_affinity: setting.sessionAffinity,
                    tls_mode: setting.tlsMode,
                    edge_nodes: setting.edgeNodes,
                    integration_id: setting.integrationId,
                    region: setting.region,
                    protocol: setting.protocol,
                    force_dns_fallback: setting.forceDnsFallback,
                },
            })
            .save();

        let result;
        try {
            // When a driver sends public traffic directly to secondary machines, their reverse
            // proxies serve the app's domains, TLS and site settings too.
            if (driver.needsMultiEntry()) sent = [...sent, ...(await this.syncMultiEntryNodes(row, entry, appName, user))];

            result = await driver.sync(row, entry, appName, origins, user);
            sent = [...sent, ...result.jobs];
        } catch (e) {
            report(e);
            await row
                .forceFill({ state: AppLoadBalancer.FAILED, error: mbCut(e instanceof Error ? e.message : String(e), 500), synced_at: now() })
                .save();
            return { row, sent };
        }

        // A failed sync proves nothing about what exists at the provider: the resources saved
        // before (and any made before it failed) are kept until a sync replaces them or a removal
        // confirms they're gone.
        const failed = result.state === AppLoadBalancer.FAILED;
        const keep = (next: string | null, old: string | null): string | null => (failed && (next === null || next === '') ? old : next);
        await row
            .forceFill({
                mode: failed ? (result.mode ?? row.mode) : result.mode,
                integration_id: failed ? (result.integrationId ?? row.integration_id) : result.integrationId,
                external_id: keep(result.externalId, row.external_id),
                pool_id: keep(result.poolId, row.pool_id),
                monitor_id: keep(result.monitorId, row.monitor_id),
                region: keep(result.region, row.region),
                hostname: result.hostname,
                address: keep(result.address, row.address),
                origins: origins.map((o) => o.toArray()),
                config: Object.keys(result.config).length > 0 ? result.config : row.config,
                state: result.state,
                error: result.error !== null ? mbCut(result.error, 500) : null,
                synced_at: now(),
            })
            .save();

        return { row, sent };
    }

    /**
     * Configures the other machines running copies of the app to serve its domains over HTTPS
     * themselves too (DNS-01, Origin CA or Tunnel TLS). Returns the jobs sent.
     */
    private async syncMultiEntryNodes(row: AppLoadBalancer, entry: Machine, appName: string, user: User | null): Promise<string[]> {
        const actor = user ?? (await ownerOf(entry));
        if (actor === null) return [];
        const { spec, domains } = await specDomains(entry, appName);
        if (domains.length === 0) return [];
        const sent: string[] = [];
        const tls = await AppLoadBalancing.originTlsPayload(row, entry, appName);
        const siteOptions = (SiteSwitches.job(appName, SiteSwitches.stored(entry, appName)) as Bag).options;
        const queue = DaemonJobQueue.make();

        for (const remote of await AppNodes.rows(entry, appName)) {
            const node = await remote.related<Machine>('node');
            // A machine switching versions serves the new one already.
            if (!AppLoadBalancing.SERVING.includes(remote.state) || remote.replicas < 1 || !node.isReporting() || !DaemonJobQueue.canRunMultiEntry(node)) continue;
            if ((await queue.unavailable(node, 'upstreams')) !== null) continue;
            const localUpstreams = remote.serving().map((port) => `127.0.0.1:${port}`);
            if (localUpstreams.length === 0) continue;
            try {
                const job = await queue.queue(
                    node,
                    actor,
                    'upstreams',
                    { type: 'upstreams', service: appName, edge: true, domains, remote: localUpstreams, health: spec.health ?? null, options: siteOptions, ...tls.job },
                    appName,
                    180,
                    { trigger: AppNodes.TRIGGER, audit: false, secretEnv: tls.secretEnv },
                );
                sent.push(job.id);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
            }
        }

        return sent;
    }

    /**
     * The local ports the entry's own copies answer on now: from its live deploy or rollback, or
     * from a scale of that release that finished after it (scales add and remove copies without
     * a new release).
     */
    static async entryPorts(entry: Machine, appName: string): Promise<number[]> {
        const live = await AppNodes.liveJob(entry, appName);
        if (live === null) return [];
        const liveAt = live.finished_at ?? live.created_at;
        let query = DaemonJob.query().where('machine_id', entry.id).where('service', appName).where('kind', 'scale').where('state', 'succeeded');
        if (liveAt !== null) query = query.where('finished_at', '>=', liveAt);
        const scales = await query.orderByDesc('finished_at').orderByDesc('created_at').limit(20).get();
        const scale = scales.find((job) => {
            const command = isRecord(job.command) ? job.command : {};
            return !(isRecord(command.job) && command.job.elsewhere) && isRecord(job.result);
        });
        const result = isRecord(scale?.result) ? scale.result : isRecord(live.result) ? live.result : {};

        return [...new Set(AppNodes.portsOf(result).filter((port) => port > 1023))];
    }

    private async teardownRow(row: AppLoadBalancer, entry: Machine, appName: string, user: User | null): Promise<boolean> {
        const driver = this.providers.get(row.driver);
        if (driver === null) return true;
        try {
            await driver.remove(row, entry, appName, user);
        } catch (e) {
            report(e);
            await row.forceFill({ error: mbCut(e instanceof Error ? e.message : String(e), 500) }).save();
            return false;
        }
        // Clear stale provider IDs so a subsequent driver never reuses an old driver's resource IDs.
        await row.forceFill({ mode: null, integration_id: null, external_id: null, pool_id: null, monitor_id: null, region: null, address: null, error: null }).save();

        return true;
    }

    private async makeOrigin(machine: Machine, replicas: number, totalReplicas: number, wireguardIp: string | null, ports: number[], isEntry: boolean, healthy: boolean): Promise<LoadBalancerOrigin> {
        const tunnel = CloudflareTunnel.active(machine) ? CloudflareTunnel.target(machine) : null;
        const target = await CloudflareDns.target(machine);
        const publicIp = target !== null && target[0] !== 'CNAME' ? target[1] : null;
        const weight = Math.round((replicas / Math.max(1, totalReplicas)) * 10000) / 10000;

        return new LoadBalancerOrigin(machine.id, machine.name, publicIp, 443, replicas, weight, tunnel, wireguardIp, ports, isEntry, healthy);
    }
}

/** PHP's `! empty($value)` for a validated boolean. */
function truthy(value: unknown): boolean {
    return value !== null && value !== undefined && value !== false && value !== 0 && value !== '0' && value !== '';
}
