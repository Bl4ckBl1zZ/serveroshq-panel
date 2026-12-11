/**
 * App\Support\Deploys\ElasticNodes (app/Support/Deploys/ElasticNodes.php): cloud servers an
 * app's scaling starts for itself.
 *
 * When the machines an app already runs on have no memory left for more copies (or when a warm
 * standby pool is set with min_nodes), this makes cloud servers in the workspace's connected
 * Hetzner, DigitalOcean, Vultr or AWS account through ServerOperations, adds them to the app's
 * project network once their daemon connects, and drains and deletes them once they're idle.
 * Gated by the workspace's ElasticScaling feature.
 */
import { Gate } from '@/server/auth/gate';
import { Feature } from '@/server/enums/Feature';
import { Cache, LockTimeoutException } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { __, type Replace } from '@/server/laravel/translator';
import { Validator, ValidationException } from '@/server/laravel/validation';
import { isNumeric } from '@/server/laravel/validation/support';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import { AppRemote } from '@/server/models/AppRemote';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Integration } from '@/server/models/Integration';
import type { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { Capability } from '@/server/support/Integrations/Capability';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { type ManagesServers, managesServers } from '@/server/support/Integrations/Servers/ManagesServers';
import { NewServer } from '@/server/support/Integrations/Servers/NewServer';
import type { ServerImage } from '@/server/support/Integrations/Servers/ServerImage';
import type { ServerPlans } from '@/server/support/Integrations/Servers/ServerPlans';
import type { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import type { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import type { AppLoadBalancing } from './LoadBalancing/AppLoadBalancing';
import { AppNodes } from './AppNodes';
import { AppScaling } from './AppScaling';

type Bag = Record<string, unknown>;

function isRecord(value: unknown): value is Bag {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The app's `scaling.elastic` settings, or {}. */
function elasticOf(entry: Machine, appName: string): Bag {
    const settings = entry.app_settings?.[appName] as unknown;
    const scaling = isRecord(settings) ? settings.scaling : undefined;
    const elastic = isRecord(scaling) ? scaling.elastic : undefined;
    return isRecord(elastic) ? elastic : {};
}

const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** PHP round($value, 4). */
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** mb_substr($s, 0, $length). */
const mbCut = (s: string, length: number): string => Array.from(s).slice(0, length).join('');

/** number_format($value, 2). */
const numberFormat2 = (value: number): string => {
    const [whole, fraction] = Math.abs(value).toFixed(2).split('.');
    return (value < 0 ? '-' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + fraction;
};

const t = (text: string, replace: Replace = {}): string => __(text, replace);

export interface ElasticSetting {
    enabled: boolean;
    integrationId: number | null;
    location: string | null;
    serverType: string | null;
    image: string | null;
    minNodes: number;
    maxNodes: number;
    idleMinutes: number;
    hourlyCap: number | null;
}

export interface ElasticOutcome {
    node: AppElasticNode | null;
    created: boolean;
    reason: string | null;
}

export interface ElasticTotals {
    provisioned: number;
    ready: number;
    terminated: number;
}

export interface ElasticAccount {
    id: number;
    provider: string;
    providerName: string;
    label: string;
}

export class ElasticNodes {
    static readonly phpClass = 'App\\Support\\Deploys\\ElasticNodes';

    static readonly MAX_NODES = 20;
    static readonly DEFAULT_MAX_NODES = 3;
    static readonly DEFAULT_IDLE_MINUTES = 15;
    static readonly MIN_IDLE_MINUTES = 5;
    static readonly MAX_IDLE_MINUTES = 1440;
    static readonly PROVISION_TIMEOUT_MINUTES = 45;

    /** Why a worker is made when a person asked for it. */
    private static readonly BY_HAND = ['manual', 'mcp'];

    /** How many workers in a row may fail to come up before automatic ones stop. */
    static readonly FAILURES_BEFORE_PAUSE = 3;

    /** Whether the reconcile() pass under way gave up on a worker. */
    private cleanedUp = false;

    constructor(
        private readonly injectedOperations: ServerOperations | null = null,
        private readonly injectedNetwork: ProjectNetwork | null = null,
        private readonly injectedNodes: AppNodes | null = null,
        private readonly injectedLoadBalancing: AppLoadBalancing | null = null,
    ) {}

    /** app(ElasticNodes::class). */
    static make(): ElasticNodes {
        return app.make<ElasticNodes>(ElasticNodes.phpClass, () => new ElasticNodes());
    }

    // Resolved when first used (PHP's constructor injection), so importing this module pulls in
    // neither the cloud servers nor the load balancers, and the model hooks stay cycle free.
    private async operations(): Promise<ServerOperations> {
        if (this.injectedOperations !== null) return this.injectedOperations;
        const { ServerOperations } = await import('@/server/support/Integrations/Servers/ServerOperations');
        return ServerOperations.make();
    }

    private async network(): Promise<ProjectNetwork> {
        if (this.injectedNetwork !== null) return this.injectedNetwork;
        return AppNodes.network();
    }

    private nodes(): AppNodes {
        return this.injectedNodes ?? AppNodes.make();
    }

    private async loadBalancing(): Promise<AppLoadBalancing> {
        if (this.injectedLoadBalancing !== null) return this.injectedLoadBalancing;
        const { AppLoadBalancing } = await import('./LoadBalancing/AppLoadBalancing');
        return AppLoadBalancing.make();
    }

    /** Normalized cloud worker settings for an app. */
    static setting(entry: Machine, appName: string): ElasticSetting {
        const raw = elasticOf(entry, appName);
        const int = (value: unknown): value is number => Number.isInteger(value);

        const max = int(raw.max_nodes) ? Math.max(1, Math.min(ElasticNodes.MAX_NODES, raw.max_nodes)) : ElasticNodes.DEFAULT_MAX_NODES;
        const min = int(raw.min_nodes) ? Math.max(0, Math.min(max, raw.min_nodes)) : 0;
        const idle = int(raw.idle_minutes) ? Math.max(ElasticNodes.MIN_IDLE_MINUTES, Math.min(ElasticNodes.MAX_IDLE_MINUTES, raw.idle_minutes)) : ElasticNodes.DEFAULT_IDLE_MINUTES;

        return {
            enabled: Boolean(raw.enabled ?? false),
            integrationId: int(raw.integration_id) ? raw.integration_id : null,
            location: filled(raw.location),
            serverType: filled(raw.server_type),
            image: filled(raw.image),
            minNodes: min,
            maxNodes: max,
            idleMinutes: idle,
            hourlyCap: isNumeric(raw.hourly_cap) && Number(raw.hourly_cap) > 0 ? round4(Number(raw.hourly_cap)) : null,
        };
    }

    /**
     * Whether making workers automatically has stopped: the last FAILURES_BEFORE_PAUSE workers
     * that came to anything all failed, none of them ready, since someone last made one by hand
     * or saved the settings. Counted by worker, not by time: one that never joins only fails 45
     * minutes after it was made, so failures never bunch up.
     */
    static async paused(entry: Machine, appName: string): Promise<boolean> {
        const after = elasticOf(entry, appName).resumed_after;
        const settled = await AppElasticNode.query()
            .where('machine_id', entry.id)
            .where('service', appName)
            .when(Number.isInteger(after), (q) => q.where('id', '>', after))
            .where((q) => q.whereNotNull('failed_at').orWhereNotNull('ready_at'))
            .orderByDesc('id')
            .limit(ElasticNodes.FAILURES_BEFORE_PAUSE)
            .get();

        return settled.length >= ElasticNodes.FAILURES_BEFORE_PAUSE && settled.every((row) => row.ready_at === null);
    }

    /** Starts counting failures again (paused()): only workers after `after`, by id, count, so no clock is involved. */
    private static async resume(entry: Machine, appName: string, after: number): Promise<void> {
        await AppScaling.changeSettings(entry, appName, (settings) => {
            const scaling = settings.scaling;
            if (isRecord(scaling) && isRecord(scaling.elastic)) {
                scaling.elastic.resumed_after = after;
            }

            return settings;
        });
    }

    /** The newest worker of the app's, by id, or 0. */
    private static async lastWorkerId(entry: Machine, appName: string): Promise<number> {
        return Math.trunc(Number((await AppElasticNode.query().where('machine_id', entry.id).where('service', appName).max('id')) ?? 0)) || 0;
    }

    static async enabled(entry: Machine, appName: string): Promise<boolean> {
        const setting = ElasticNodes.setting(entry, appName);

        return (
            setting.enabled &&
            setting.integrationId !== null &&
            setting.location !== null &&
            setting.serverType !== null &&
            (await entry.related<Workspace>('workspace')).hasFeature(Feature.ElasticScaling)
        );
    }

    /** Whether a provider can make and delete servers, as cloud workers need. */
    private static makesAndDeletes(integration: Integration): ManagesServers | null {
        const provider = integration.integrationProvider();
        if (!managesServers(provider)) return null;
        const caps = provider.capabilities();
        return caps.includes(Capability.CreateServers) && caps.includes(Capability.DeleteServers) ? provider : null;
    }

    /** Connected cloud accounts in the workspace that can create and delete servers. */
    static async accounts(entry: Machine): Promise<ElasticAccount[]> {
        const out: ElasticAccount[] = [];
        const integrations = await Integration.query()
            .where('workspace_id', entry.workspace_id)
            .where('status', Integration.CONNECTED)
            .orderBy('label')
            .get();

        for (const integration of integrations) {
            if (ElasticNodes.makesAndDeletes(integration) === null) continue;
            const provider = integration.integrationProvider();
            out.push({ id: integration.id, provider: provider.key(), providerName: provider.name(), label: integration.label });
        }

        return out;
    }

    /**
     * Provider server options (locations, types with pricing, and OS images) for the cloud
     * worker form.
     *
     * @throws IntegrationFailed
     */
    async options(integration: Integration): Promise<Bag> {
        const manager = CloudServers.manager(integration);
        if (manager === null) throw new IntegrationFailed(t('This account can’t make servers.'));
        const plans = await manager.plans(integration);

        return {
            locations: plans.locations.map((l) => ({ name: l.name, city: l.city, country: l.country })),
            types: plans.types.map((type) => ({
                name: type.name,
                label: type.label,
                cores: type.cores,
                memoryGb: type.memoryGb,
                diskGb: type.diskGb,
                architecture: type.architecture,
                locations: type.locations,
                prices: type.prices,
            })),
            images: plans.images.map((i) => ({ id: i.id, name: i.label, architecture: i.architecture })),
            currency: plans.currency,
        };
    }

    /**
     * Validates and saves an app's cloud worker settings.
     *
     * @throws ValidationException
     */
    async save(entry: Machine, appName: string, input: Bag, user: User): Promise<ElasticSetting> {
        const workspace = await entry.related<Workspace>('workspace');
        if (!workspace.hasFeature(Feature.ElasticScaling)) {
            throw ValidationException.withMessages({ elastic: t('Elastic cloud scaling isn’t enabled on this workspace.') });
        }

        const data = (await Validator.make(input, {
            enabled: ['required', 'boolean'],
            integration_id: ['nullable', 'integer'],
            location: ['nullable', 'string', 'max:80'],
            server_type: ['nullable', 'string', 'max:80'],
            image: ['nullable', 'string', 'max:120'],
            min_nodes: ['sometimes', 'nullable', 'integer', `between:0,${ElasticNodes.MAX_NODES}`],
            max_nodes: ['sometimes', 'nullable', 'integer', `between:1,${ElasticNodes.MAX_NODES}`],
            idle_minutes: ['sometimes', 'nullable', 'integer', `between:${ElasticNodes.MIN_IDLE_MINUTES},${ElasticNodes.MAX_IDLE_MINUTES}`],
            hourly_cap: ['sometimes', 'nullable', 'numeric', 'min:0.001', 'max:10000'],
        }).validate()) as Bag;

        const isSet = (key: string): boolean => data[key] !== undefined && data[key] !== null;
        const enabled = Boolean(data.enabled) && data.enabled !== '0' && data.enabled !== 'false';
        const maxNodes = isSet('max_nodes') ? Math.trunc(Number(data.max_nodes)) : ElasticNodes.DEFAULT_MAX_NODES;
        const minNodes = isSet('min_nodes') ? Math.trunc(Number(data.min_nodes)) : 0;
        if (minNodes > maxNodes) {
            throw ValidationException.withMessages({ min_nodes: t('Minimum cloud workers can’t exceed the maximum.') });
        }
        const idleMinutes = isSet('idle_minutes') ? Math.trunc(Number(data.idle_minutes)) : ElasticNodes.DEFAULT_IDLE_MINUTES;
        const hourlyCap = isSet('hourly_cap') && data.hourly_cap !== '' ? round4(Number(data.hourly_cap)) : null;
        const integrationId = isSet('integration_id') ? Math.trunc(Number(data.integration_id)) : null;
        const location = filled(data.location);
        const serverType = filled(data.server_type);
        const image = filled(data.image);

        if (enabled) {
            if ((await AppScaling.setting(entry, appName)).mode === 'off') {
                throw ValidationException.withMessages({ elastic: t('Turn scaling on for :app first: cloud workers run its copies.', { app: appName }) });
            }
            if (!DaemonJobQueue.canScale(entry)) {
                throw ValidationException.withMessages({
                    elastic: t(':machine’s daemon can’t run copies on cloud workers yet. It updates itself, or run “sudo serverosd update” on the server.', { machine: entry.name }),
                });
            }
            if ((await AppNodes.project(entry, appName)) === null) {
                throw ValidationException.withMessages({ elastic: t('Cloud workers join the app’s project network. Add :app to a project first.', { app: appName }) });
            }
            if (!DaemonJobQueue.canRunElsewhere(entry)) {
                throw ValidationException.withMessages({ elastic: t(':machine’s daemon is too old to share :app’s requests with cloud workers.', { machine: entry.name, app: appName }) });
            }
            if (integrationId === null) {
                throw ValidationException.withMessages({ integration_id: t('Pick a connected cloud account.') });
            }
            const integration = await Integration.query().where('workspace_id', entry.workspace_id).where('status', Integration.CONNECTED).find(integrationId);
            if (integration === null) {
                throw ValidationException.withMessages({ integration_id: t('Pick a connected cloud account in this workspace.') });
            }
            if (ElasticNodes.makesAndDeletes(integration) === null) {
                throw ValidationException.withMessages({ integration_id: t('This cloud account doesn’t support creating and deleting servers.') });
            }
            if (location === null) {
                throw ValidationException.withMessages({ location: t('Pick a region for new cloud workers.') });
            }
            if (serverType === null) {
                throw ValidationException.withMessages({ server_type: t('Pick a server size for new cloud workers.') });
            }
            // As CloudServerController::store checks a server made by hand: a worker made later
            // would otherwise fail at the provider.
            const manager = CloudServers.manager(integration);
            let plans: ServerPlans | null = null;
            try {
                plans = manager === null ? null : await manager.plans(integration);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                throw ValidationException.withMessages({ integration_id: e.message });
            }
            if (plans !== null) {
                const type = plans.type(serverType);
                const chosenImage = image === null ? null : plans.image(image, type?.architecture ?? null);
                const errors: Record<string, string> = {};
                if (plans.location(location) === null) errors.location = t('Pick a location from the list.');
                if (type === null || !type.locations.includes(location)) errors.server_type = t('That server type can’t be made in this location. Pick another.');
                if (image !== null && (chosenImage === null || (type !== null && chosenImage.architecture !== type.architecture))) {
                    errors.image = t('That system doesn’t run on this server type. Pick another.');
                }
                if (Object.keys(errors).length > 0) throw ValidationException.withMessages(errors);
            }
        }

        const lock = AppScaling.lock(entry, appName);
        try {
            await lock.block(AppScaling.lockWait);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw ValidationException.withMessages({ elastic: t(':app is being updated. Try again in a moment.', { app: appName }) });
        }

        try {
            // Merged under the machine row's lock: load balancer saves write the same settings
            // under a lock of their own.
            const elastic = Object.fromEntries(
                Object.entries({
                    enabled,
                    integration_id: integrationId,
                    location,
                    server_type: serverType,
                    image,
                    min_nodes: minNodes,
                    max_nodes: maxNodes,
                    idle_minutes: idleMinutes,
                    hourly_cap: hourlyCap,
                    // Saving starts the failure count again (paused()).
                    resumed_after: await ElasticNodes.lastWorkerId(entry, appName),
                }).filter(([, v]) => v !== null),
            );
            await AppScaling.changeSettings(entry, appName, (settings) => {
                const scaling: Bag = isRecord(settings.scaling) ? settings.scaling : { mode: 'off' };
                scaling.elastic = elastic;
                settings.scaling = scaling;

                return settings;
            });
        } finally {
            await lock.release();
        }

        await Activity.record(workspace, 'app.elastic_scaling', appName, entry, user, {
            enabled,
            min_nodes: minNodes,
            max_nodes: maxNodes,
            location,
            server_type: serverType,
        });

        if (enabled && minNodes > 0) {
            await this.reconcile((await entry.fresh()) ?? entry, appName, user);
        }

        return ElasticNodes.setting((await entry.fresh()) ?? entry, appName);
    }

    /**
     * Called by the autoscaler when the machines it has can't fit more copies. Answers the
     * worker it made, one already on its way, or why none could be made.
     */
    async ensureCapacity(entry: Machine, appName: string, actor: User, why: string): Promise<ElasticOutcome> {
        if (!(await ElasticNodes.enabled(entry, appName))) {
            return { node: null, created: false, reason: null };
        }

        const inFlight = await AppElasticNode.query()
            .where('machine_id', entry.id)
            .where('service', appName)
            .whereIn('state', AppElasticNode.IN_FLIGHT)
            .latest('id')
            .first();

        if (inFlight !== null) {
            return { node: inFlight, created: false, reason: null };
        }

        return this.provision(entry, appName, actor, why);
    }

    /** Makes one new cloud worker for an app, within max_nodes and the hourly_cap. */
    async provision(entry: Machine, appName: string, actor: User, why = 'manual'): Promise<ElasticOutcome> {
        const refuse = (reason: string): ElasticOutcome => ({ node: null, created: false, reason });
        const lock = Cache.lock(`app-elastic:${entry.id}:${appName}`, 60);
        if (!(await lock.get())) {
            return refuse(t('Another cloud worker change is already running.'));
        }

        try {
            const fresh = (await entry.fresh()) ?? entry;
            const setting = ElasticNodes.setting(fresh, appName);
            const workspace = await fresh.related<Workspace>('workspace');
            if (!workspace.hasFeature(Feature.ElasticScaling)) {
                return refuse(t('Elastic cloud scaling isn’t enabled on this workspace.'));
            }
            if (setting.integrationId === null || setting.location === null || setting.serverType === null) {
                return refuse(t('Choose a cloud account, region, and server size first.'));
            }
            // A worker is only made for copies that can run on it: with cloud workers and
            // scaling on, and a daemon here that runs copies on other machines. Anything else
            // would bill for a server nothing uses.
            if (!setting.enabled) {
                return refuse(t('Turn cloud workers on for :app first.', { app: appName }));
            }
            if ((await AppScaling.setting(fresh, appName)).mode === 'off') {
                return refuse(t('Turn scaling on for :app first: cloud workers run its copies.', { app: appName }));
            }
            if (!DaemonJobQueue.canScale(fresh) || !DaemonJobQueue.canRunElsewhere(fresh)) {
                return refuse(t(':machine’s daemon can’t run copies on cloud workers yet. It updates itself, or run “sudo serverosd update” on the server.', { machine: fresh.name }));
            }
            if ((await AppNodes.project(fresh, appName)) === null) {
                return refuse(t('Add :app to a project so cloud workers can join its private network.', { app: appName }));
            }

            const active = await AppElasticNode.query().where('machine_id', fresh.id).where('service', appName).whereIn('state', AppElasticNode.ACTIVE).get();

            if (active.length >= setting.maxNodes) {
                return refuse(t('Already at the maximum of :max cloud workers.', { max: setting.maxNodes }));
            }

            const integration = await Integration.query().where('workspace_id', fresh.workspace_id).where('status', Integration.CONNECTED).find(setting.integrationId);
            const manager = integration === null ? null : CloudServers.manager(integration);
            if (integration === null || manager === null) {
                return refuse(t('The configured cloud account is no longer connected.'));
            }

            // A person asking for one (the button, the tool or the API) is the way out of a
            // pause, once the worker is made (below); the autoscaler and min_nodes wait.
            const byHand = ElasticNodes.BY_HAND.includes(why);
            const before = byHand ? await ElasticNodes.lastWorkerId(fresh, appName) : 0;
            if (!byHand && (await ElasticNodes.paused(fresh, appName))) {
                return refuse(t('New cloud workers are paused: the last :count failed to come up. Add one by hand or save the settings to try again.', { count: ElasticNodes.FAILURES_BEFORE_PAUSE }));
            }

            const [image, hourlyCost, currency] = await this.resolvePlanDetails(integration, manager, setting);

            if (setting.hourlyCap !== null) {
                // Fail closed: never bypass the spend cap when pricing is missing or currencies mix.
                if (hourlyCost === null) {
                    return refuse(t('Couldn’t verify the server price against your hourly spend cap right now.'));
                }
                for (const existing of active) {
                    if (existing.hourly_cost === null || (currency !== null && existing.currency !== null && existing.currency !== currency)) {
                        return refuse(t('Can’t enforce the hourly spend cap while an active worker has unknown pricing or a different currency.'));
                    }
                }
                const currentHourly = active.reduce((sum, n) => sum + Number(n.hourly_cost ?? 0), 0);
                if (currentHourly + hourlyCost > setting.hourlyCap + 0.00001) {
                    return refuse(t('Adding another cloud worker would exceed the :cap/hr spend cap.', { cap: numberFormat2(setting.hourlyCap) + ' ' + (currency ?? '') }));
                }
            }

            const slug = Str.slug(appName) || 'app';
            const name = `sos-${slug}`.slice(0, 28) + '-' + Str.random(6).toLowerCase();

            let operation: IntegrationOperation;
            try {
                operation = await (await this.operations()).create(integration, actor, new NewServer({ name, location: setting.location, type: setting.serverType, image }));
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                return refuse(e.message);
            }

            const node = await AppElasticNode.query().create({
                machine_id: fresh.id,
                service: appName,
                integration_id: integration.id,
                integration_operation_id: operation.id,
                server_id: String(operation.server_id ?? ''),
                name,
                location: setting.location,
                server_type: setting.serverType,
                hourly_cost: hourlyCost,
                currency,
                state: AppElasticNode.PROVISIONING,
            });
            // Only a click that made a worker lifts a pause: one the provider turned down leaves it on.
            if (byHand) {
                await ElasticNodes.resume(fresh, appName, before);
            }

            await Activity.record(workspace, 'app.elastic_node_provisioned', appName, fresh, actor, {
                name,
                provider: integration.integrationProvider().name(),
                location: setting.location,
                server_type: setting.serverType,
                why,
            });

            return { node, created: true, reason: null };
        } finally {
            await lock.release();
        }
    }

    /**
     * Hooked from CloudServers.claim() as soon as a new cloud server's daemon enrols: adds it to
     * the app's scaling machines and brings up its project network.
     */
    async onMachineClaimed(server: IntegrationServer, machine: Machine): Promise<void> {
        const row = await AppElasticNode.query()
            .where('integration_id', server.integration_id)
            .where('server_id', server.server_id)
            .where('state', AppElasticNode.PROVISIONING)
            .first();

        if (row === null) return;

        const entry = await row.related<Machine | null>('machine');
        if (entry === null) return;
        const actor = await this.actorFor(entry, row.service);
        if (actor === null) return;

        await this.attachMachine(row, entry, machine, actor);
    }

    /** Reconciles every app with active cloud workers or cloud workers turned on. */
    async reconcileAll(): Promise<ElasticTotals> {
        const totals: ElasticTotals = { provisioned: 0, ready: 0, terminated: 0 };
        const targets = new Map<string, [number, string]>();

        for (const row of await AppElasticNode.query().whereNotNull('machine_id').whereIn('state', AppElasticNode.ACTIVE).get()) {
            targets.set(`${row.machine_id}|${row.service}`, [row.machine_id as number, row.service]);
        }

        for await (const machine of Machine.query().whereNotNull('app_settings').select('id', 'app_settings').lazy(200)) {
            const settings = isRecord(machine.app_settings) ? machine.app_settings : {};
            for (const [appName, cfg] of Object.entries(settings)) {
                const scaling = isRecord(cfg) ? cfg.scaling : undefined;
                const elastic = isRecord(scaling) ? scaling.elastic : undefined;
                if (isRecord(elastic) && elastic.enabled === true) {
                    targets.set(`${machine.id}|${appName}`, [machine.id, appName]);
                }
            }
        }

        // Workers whose app's machine went while their server couldn't be deleted: the provider
        // is asked again until it's gone.
        for (const orphan of await AppElasticNode.query().whereNull('machine_id').whereIn('state', AppElasticNode.ACTIVE).with('integration', 'node').get()) {
            try {
                if (await this.deleteOrphan(orphan)) totals.terminated++;
            } catch (e) {
                report(e);
            }
        }

        for (const [machineId, appName] of targets.values()) {
            const entry = await Machine.query().with('workspace.owner').find(machineId);
            if (entry === null) continue;
            try {
                const done = await this.reconcile(entry, appName);
                totals.provisioned += done.provisioned;
                totals.ready += done.ready;
                totals.terminated += done.terminated;
            } catch (e) {
                report(e);
            }
        }

        return totals;
    }

    /** Moves provisioning, network joining, warm standby min_nodes, idle teardown and draining on for one app. */
    async reconcile(entry: Machine, appName: string, actor: User | null = null): Promise<ElasticTotals> {
        const done: ElasticTotals = { provisioned: 0, ready: 0, terminated: 0 };
        this.cleanedUp = false;
        actor ??= await this.actorFor(entry, appName);
        if (actor === null) return done;

        const setting = ElasticNodes.setting(entry, appName);
        const project = await AppNodes.project(entry, appName);
        let rows = await AppElasticNode.query()
            .where('machine_id', entry.id)
            .where('service', appName)
            .whereIn('state', AppElasticNode.ACTIVE)
            .with('operation', 'node', 'integration')
            .orderBy('id')
            .get();

        // 1. Move provisioning rows on; clean up failed or timed out servers instead of abandoning them.
        for (const row of rows.filter((r) => r.state === AppElasticNode.PROVISIONING)) {
            const op = await row.related<IntegrationOperation | null>('operation');
            if (op !== null && op.state === 'failed') {
                await this.scheduleCleanup(row, entry, appName, actor, op.error ?? t('Cloud server provisioning failed.'));
                continue;
            }
            const result = isRecord(op?.result) ? op.result : {};
            const machineId = Number.isInteger(result.machine_id)
                ? (result.machine_id as number)
                : await IntegrationServer.query().where('integration_id', row.integration_id).where('server_id', row.server_id).value<number>('machine_id');

            if (Number.isInteger(machineId)) {
                const node = await Machine.query().find(machineId as number);
                if (node !== null && node.workspace_id === entry.workspace_id) {
                    await this.attachMachine(row, entry, node, actor);
                    continue;
                }
            }

            if (row.created_at !== null && row.created_at.lt(now().subMinutes(ElasticNodes.PROVISION_TIMEOUT_MINUTES))) {
                await this.scheduleCleanup(row, entry, appName, actor, t('Timed out waiting for the cloud server to join ServerOS.'));
            }
        }

        // 2. Move joining_network rows on once WireGuard is up and the daemon reports.
        rows = await AppElasticNode.query()
            .where('machine_id', entry.id)
            .where('service', appName)
            .whereIn('state', AppElasticNode.ACTIVE)
            .with('node', 'integration')
            .orderBy('id')
            .get();

        for (const row of rows.filter((r) => r.state === AppElasticNode.JOINING_NETWORK)) {
            const node = await row.related<Machine | null>('node');
            if (node === null || node.workspace_id !== entry.workspace_id) {
                await this.scheduleCleanup(row, entry, appName, actor, t('The worker machine was removed.'));
                continue;
            }
            // Listed in scaling.nodes again, in case an earlier lock timed out.
            await this.addToScalingNodes(entry, appName, node.id);

            const member = project === null ? null : await ProjectMachine.query().where('project_id', project.id).where('machine_id', node.id).first();

            if (member !== null && member.state === 'up' && node.isReporting() && DaemonJobQueue.canRunElsewhere(node)) {
                await row.forceFill({ state: AppElasticNode.READY, ready_at: now(), error: null }).save();
                done.ready++;
                await (await this.loadBalancing()).syncIfActive(entry, appName, actor);
            } else if (row.updated_at !== null && row.updated_at.lt(now().subMinutes(20))) {
                await this.scheduleCleanup(row, entry, appName, actor, t('Timed out waiting for the cloud worker to join the project network.'));
            } else if (project !== null && member === null) {
                await (await this.network()).sync(project, actor);
            }
        }

        // 2b. Ask the provider again to delete cleanup_pending rows and interrupted terminations.
        for (const row of rows.filter((r) => r.state === AppElasticNode.CLEANUP_PENDING || r.state === AppElasticNode.TERMINATING)) {
            if (await this.deleteCloudServer(row, entry, appName, actor, row.error ?? 'cleanup')) done.terminated++;
        }

        // 3. Finish draining rows once all copies are gone (and retry stuck drains).
        for (const row of rows.filter((r) => r.state === AppElasticNode.DRAINING)) {
            if (await this.finishTerminationIfDrained(row, entry, appName, actor)) done.terminated++;
        }

        // 4. Keep the warm standby min_nodes while cloud workers are on, but not in the pass that
        // just gave up on a worker: the next one waits a minute, and the backoff counts the
        // failure first.
        const scalingMode = (await AppScaling.setting(entry, appName)).mode;
        if ((await ElasticNodes.enabled(entry, appName)) && scalingMode !== 'off' && setting.minNodes > 0 && !this.cleanedUp) {
            const usableCount = await AppElasticNode.query()
                .where('machine_id', entry.id)
                .where('service', appName)
                .whereIn('state', [AppElasticNode.PROVISIONING, AppElasticNode.JOINING_NETWORK, AppElasticNode.READY])
                .count();

            if (usableCount < setting.minNodes) {
                const created = await this.provision(entry, appName, actor, 'min_nodes');
                if (created.created) done.provisioned++;
            }
        }

        // 5. Track idle time on ready workers and pick the ones idle past idle_minutes, under the app lock.
        const toTerminate: [AppElasticNode, string][] = [];
        const scalingLock = AppScaling.lock(entry, appName);
        if (!(await scalingLock.get())) return done;
        try {
            const readyRows = await AppElasticNode.query()
                .where('machine_id', entry.id)
                .where('service', appName)
                .where('state', AppElasticNode.READY)
                .with('node', 'integration')
                .orderByDesc('id')
                .get();

            const keepReady = setting.enabled && scalingMode !== 'off' ? setting.minNodes : 0;
            let remaining = readyRows.length;

            for (const row of readyRows) {
                const node = await row.related<Machine | null>('node');
                if (node === null || node.workspace_id !== entry.workspace_id) {
                    toTerminate.push([row, 'Worker machine no longer exists.']);
                    remaining--;
                    continue;
                }

                // A ready worker stays listed in scaling.nodes while it's active.
                await this.ensureListedInScalingNodes(entry, appName, node.id);

                if (await this.isBusyOrShared(entry, appName, node)) {
                    if (row.idle_since !== null) await row.forceFill({ idle_since: null }).save();
                    continue;
                }

                if (remaining <= keepReady) {
                    // Kept warm for min_nodes: not counted down towards deletion.
                    if (row.idle_since !== null) await row.forceFill({ idle_since: null }).save();
                    continue;
                }

                if (row.idle_since === null) {
                    await row.forceFill({ idle_since: now() }).save();
                    continue;
                }

                if (row.idle_since.lte(now().subMinutes(setting.idleMinutes))) {
                    // Off scaling.nodes while the app lock is held, so the autoscaler can't place copies mid-teardown.
                    await this.unlistedFromScalingNodes(entry, appName, node.id);
                    toTerminate.push([row, `Idle for ${setting.idleMinutes} minutes.`]);
                    remaining--;
                }
            }
        } finally {
            await scalingLock.release();
        }

        for (const [row, reason] of toTerminate) {
            if (await this.terminate(row, actor, reason)) done.terminated++;
        }

        return done;
    }

    /**
     * Drains a cloud worker's copies and deletes its server. True when the server was deleted
     * now, false while it drains.
     */
    async terminate(row: AppElasticNode, actor: User, reason = 'manual'): Promise<boolean> {
        if (row.state === AppElasticNode.TERMINATED) return true;
        const entry = await row.related<Machine>('machine');
        const appName = row.service;

        // Off the app's scaling.nodes first, so no new copies are placed here.
        if (row.node_machine_id !== null) {
            await this.removeFromScalingNodes(entry, appName, row.node_machine_id);
        }

        const node = await row.related<Machine | null>('node');
        if (node !== null && node.workspace_id !== entry.workspace_id) {
            // The machine moved to another workspace: stop tracking it without touching that workspace's server.
            await row.forceFill({
                state: AppElasticNode.TERMINATED,
                node_machine_id: null,
                error: t('Worker moved to another workspace.'),
                terminated_at: now(),
            }).save();

            return true;
        }

        if (node !== null) {
            // Never delete a server that hosts other apps or project workloads.
            if (await this.hasOtherWorkloads(entry, appName, node)) {
                await row.forceFill({
                    state: AppElasticNode.TERMINATED,
                    node_machine_id: null,
                    error: t('Detached from elastic pool; server kept because it hosts other workloads.'),
                    terminated_at: now(),
                }).save();

                return true;
            }

            const remote = await AppRemote.query().where('machine_id', entry.id).where('service', appName).where('node_machine_id', node.id).first();

            if (remote !== null && (remote.replicas > 0 || remote.busy())) {
                await row.forceFill({ state: AppElasticNode.DRAINING, error: null }).save();
                if (!remote.busy()) {
                    try {
                        await this.nodes().setTarget(entry, appName, node, 0, actor);
                    } catch (e) {
                        await row.forceFill({ error: mbCut(e instanceof Error ? e.message : String(e), 500) }).save();
                    }
                }
                await Activity.record(entry.workspace_id, 'app.elastic_node_draining', appName, entry, actor, {
                    name: row.name,
                    provider: (await row.related<Integration>('integration')).integrationProvider().name(),
                    reason,
                });

                return false;
            }
        }

        return this.deleteCloudServer(row, entry, appName, actor, reason);
    }

    /**
     * Deletes the cloud server of a worker whose app's machine is gone. A worker that moved
     * workspace or now runs something else (another app deployed there while cleanup was
     * pending) keeps its server, as deleteCloudServer() does: only the tracking row ends.
     */
    private async deleteOrphan(row: AppElasticNode): Promise<boolean> {
        const integration = await row.related<Integration>('integration');
        const node = await row.related<Machine | null>('node');
        if (node !== null && (node.workspace_id !== integration.workspace_id || (await this.hasOtherWorkloads(null, null, node)))) {
            await row.forceFill({
                state: AppElasticNode.TERMINATED,
                node_machine_id: null,
                error: t('Server retained because it moved or hosts other workloads.'),
                terminated_at: now(),
            }).save();

            return true;
        }
        const manager = CloudServers.manager(integration);
        if (manager === null) return false;
        try {
            await manager.delete(integration, row.server_id);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if (e.reason !== IntegrationFailed.NOT_FOUND) {
                await row.forceFill({ state: AppElasticNode.CLEANUP_PENDING, error: mbCut(e.message, 500) }).save();

                return false;
            }
        }
        await IntegrationServer.query().where('integration_id', integration.id).where('server_id', row.server_id).delete();
        await node?.delete();
        await row.forceFill({ state: AppElasticNode.TERMINATED, node_machine_id: null, error: null, terminated_at: now() }).save();

        return true;
    }

    /**
     * Called when a machine is being deleted, so its apps' cloud servers are deleted instead of
     * left running. A server the provider won't delete now keeps its row as cleanup_pending: the
     * row outlives the machine (its machine_id goes null) and reconcileAll() asks again.
     */
    async machineDeleting(machine: Machine): Promise<void> {
        const workspace = await machine.related<Workspace | null>('workspace');
        const actor = workspace === null ? null : await workspace.related<User | null>('owner');
        if (actor === null) return;
        const rows = await AppElasticNode.query().where('machine_id', machine.id).whereIn('state', AppElasticNode.ACTIVE).with('machine', 'node', 'integration').get();
        for (const row of rows) {
            try {
                await this.deleteCloudServer(row, machine, row.service, actor, 'entry machine deleted');
            } catch (e) {
                report(e);
            }
        }
    }

    /** Props for the Scaling tab's cloud workers tray. */
    async props(entry: Machine, appName: string): Promise<Bag> {
        const setting = ElasticNodes.setting(entry, appName);
        const rows = await AppElasticNode.query()
            .where('machine_id', entry.id)
            .where('service', appName)
            .whereIn('state', [...AppElasticNode.ACTIVE, AppElasticNode.FAILED])
            .with('node', 'integration')
            .latest('id')
            .limit(30)
            .get();

        const remotes = new Map<number, AppRemote>();
        for (const remote of await AppNodes.rows(entry, appName)) remotes.set(remote.node_machine_id, remote);
        let activeHourly = 0;
        let currency: string | null = null;
        for (const row of rows) {
            if (row.active() && row.hourly_cost !== null) {
                activeHourly += Number(row.hourly_cost);
                currency ??= row.currency;
            }
        }

        const nodes: Bag[] = [];
        for (const row of rows) {
            const remote = row.node_machine_id !== null ? (remotes.get(row.node_machine_id) ?? null) : null;
            const node = await row.related<Machine | null>('node');
            nodes.push({
                id: row.id,
                name: node !== null ? node.name : row.name,
                serverId: row.server_id,
                machineId: row.node_machine_id,
                provider: (await row.related<Integration>('integration')).integrationProvider().name(),
                location: row.location,
                serverType: row.server_type,
                hourlyCost: row.hourly_cost,
                currency: row.currency,
                state: row.state,
                error: row.error,
                copies: remote === null || ['failed', 'lost'].includes(remote.state) ? 0 : Math.trunc(Number(remote.replicas)),
                address: node?.ip_address ?? null,
                idleSince: row.idle_since?.toIso8601String() ?? null,
                readyAt: row.ready_at?.toIso8601String() ?? null,
                createdAt: row.created_at?.toIso8601String() ?? null,
            });
        }

        return {
            enabled: (await entry.related<Workspace>('workspace')).hasFeature(Feature.ElasticScaling),
            inProject: (await AppNodes.project(entry, appName)) !== null,
            setting,
            paused: await ElasticNodes.paused(entry, appName),
            failuresBeforePause: ElasticNodes.FAILURES_BEFORE_PAUSE,
            accounts: await ElasticNodes.accounts(entry),
            activeHourly: activeHourly > 0 ? round4(activeHourly) : null,
            currency,
            nodes,
        };
    }

    /** Ties a newly enrolled machine to its worker row, adds it to `scaling.nodes`, and brings up the project's WireGuard network. */
    private async attachMachine(row: AppElasticNode, entry: Machine, node: Machine, actor: User): Promise<void> {
        await row.forceFill({ node_machine_id: node.id, state: AppElasticNode.JOINING_NETWORK, error: null }).save();
        row.setRelation('node', node);

        await this.addToScalingNodes(entry, row.service, node.id);

        const project = await AppNodes.project(entry, row.service);
        if (project !== null) {
            await (await this.network()).sync(project, actor);
        }
    }

    private async scheduleCleanup(row: AppElasticNode, entry: Machine, appName: string, actor: User, error: string): Promise<void> {
        await row.forceFill({ state: AppElasticNode.CLEANUP_PENDING, error: mbCut(error, 500), failed_at: now() }).save();
        this.cleanedUp = true;

        // Expire any pending enrolment so a server that boots late can't claim itself and go untracked.
        const enrolmentId = await IntegrationServer.query().where('integration_id', row.integration_id).where('server_id', row.server_id).value<number>('daemon_enrolment_id');
        if (Number.isInteger(enrolmentId)) {
            await DaemonEnrolment.query()
                .whereKey(enrolmentId)
                .whereNull('used_at')
                .update({ expires_at: now().subSecond() });
        }

        await this.deleteCloudServer(row, entry, appName, actor, error);
    }

    private async finishTerminationIfDrained(row: AppElasticNode, entry: Machine, appName: string, actor: User): Promise<boolean> {
        if (row.node_machine_id !== null) {
            const remote = await AppRemote.query().where('machine_id', entry.id).where('service', appName).where('node_machine_id', row.node_machine_id).first();
            if (remote !== null) {
                const lostOrFailed = ['lost', 'failed'].includes(remote.state);
                if (lostOrFailed && (remote.updated_at === null || remote.updated_at.lt(now().subMinutes(10)))) {
                    // A worker stuck lost or failed past the grace period: go on with the teardown.
                } else if (remote.replicas > 0 || remote.busy()) {
                    // Drain again if the copy was busy before and is now idle with copies left.
                    const node = await row.related<Machine | null>('node');
                    if (!remote.busy() && !lostOrFailed && node !== null) {
                        try {
                            await this.nodes().setTarget(entry, appName, node, 0, actor);
                        } catch (e) {
                            await row.forceFill({ error: mbCut(e instanceof Error ? e.message : String(e), 500) }).save();
                        }
                    }

                    return false;
                }
            }
        }

        return this.deleteCloudServer(row, entry, appName, actor, 'drained');
    }

    private async deleteCloudServer(row: AppElasticNode, entry: Machine, appName: string, actor: User, reason: string): Promise<boolean> {
        const integration = await row.related<Integration>('integration');
        // The workspace boundary is checked before any call to the provider.
        if (integration.workspace_id !== entry.workspace_id) {
            await row.forceFill({
                state: AppElasticNode.TERMINATED,
                node_machine_id: null,
                error: t('Cloud account no longer belongs to this workspace.'),
                terminated_at: now(),
            }).save();

            return true;
        }

        const node = await row.related<Machine | null>('node');
        if (node !== null && (node.workspace_id !== entry.workspace_id || (await this.hasOtherWorkloads(entry, appName, node)))) {
            await row.forceFill({
                state: AppElasticNode.TERMINATED,
                node_machine_id: null,
                error: t('Server retained because it moved or hosts other workloads.'),
                terminated_at: now(),
            }).save();

            return true;
        }

        await row.forceFill({ state: AppElasticNode.TERMINATING }).save();

        const manager = CloudServers.manager(integration);
        if (manager !== null) {
            try {
                await manager.delete(integration, row.server_id);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                // Already gone at the provider: still cleaned up here; otherwise reconcile() tries again.
                if (e.reason !== IntegrationFailed.NOT_FOUND) {
                    await row.forceFill({ state: AppElasticNode.CLEANUP_PENDING, error: mbCut(e.message, 500) }).save();

                    return false;
                }
            }
        }

        await IntegrationServer.query().where('integration_id', integration.id).where('server_id', row.server_id).delete();

        if (node !== null && node.id !== entry.id) {
            await this.removeFromScalingNodes(entry, appName, node.id);
            const project = await AppNodes.project(entry, appName);
            if (project !== null) {
                await ProjectMachine.query().where('project_id', project.id).where('machine_id', node.id).delete();
                await (await this.network()).sync(project, actor);
            }
            // Machine's deleting hook runs AppNodes.machineLeaving rather than raw-deleting AppRemote rows.
            await node.delete();
        }

        // A worker that failed keeps why, for the backoff and the list.
        await row.forceFill({
            state: AppElasticNode.TERMINATED,
            node_machine_id: null,
            error: row.failed_at !== null ? row.error : null,
            terminated_at: now(),
        }).save();

        await (await this.loadBalancing()).syncIfActive(entry, appName, actor);

        await Activity.record(entry.workspace_id, 'app.elastic_node_terminated', appName, entry, actor, {
            name: row.name,
            provider: integration.integrationProvider().name(),
            reason,
        });

        return true;
    }

    /** Whether a worker hosts any app or project workload other than `entry`/`appName`. With no entry (its machine is gone), any workload counts. */
    private async hasOtherWorkloads(entry: Machine | null, appName: string | null, node: Machine): Promise<boolean> {
        const otherRemotes = await AppRemote.query()
            .where('node_machine_id', node.id)
            .when(entry !== null, (q) => q.where((q2) => q2.where('machine_id', '!=', entry?.id).orWhere('service', '!=', appName)))
            // Copies never cross workspaces: rows of an app whose machine left the worker's
            // workspace are only waiting to be stopped.
            .whereHas('machine', (q) => q.where('workspace_id', node.workspace_id))
            .where((q) => q.where('replicas', '>', 0).orWhereIn('state', AppRemote.BUSY))
            .exists();
        if (otherRemotes) return true;
        if (await ProjectNode.query().where('machine_id', node.id).exists()) return true;
        const ownApps = Object.keys(isRecord(node.app_settings) ? node.app_settings : Array.isArray(node.app_settings) ? { ...(node.app_settings as unknown[]) } : {});

        return ownApps.length > 0;
    }

    /** Whether a worker runs copies of anything now, or hosts any other workload. */
    private async isBusyOrShared(entry: Machine, appName: string, node: Machine): Promise<boolean> {
        const hasCopies = await AppRemote.query()
            .where('node_machine_id', node.id)
            .where((q) => q.where('replicas', '>', 0).orWhereIn('state', AppRemote.BUSY))
            .exists();

        if (hasCopies) return true;

        return this.hasOtherWorkloads(entry, appName, node);
    }

    /** The caller already holds `AppScaling.lock(entry, app)`. */
    private async ensureListedInScalingNodes(entry: Machine, appName: string, nodeId: number): Promise<void> {
        await ElasticNodes.listNode(entry, appName, nodeId, true);
    }

    /** The caller already holds `AppScaling.lock(entry, app)`. */
    private async unlistedFromScalingNodes(entry: Machine, appName: string, nodeId: number): Promise<void> {
        await ElasticNodes.listNode(entry, appName, nodeId, false);
    }

    private async addToScalingNodes(entry: Machine, appName: string, nodeId: number): Promise<void> {
        await ElasticNodes.underLock(entry, appName, () => ElasticNodes.listNode(entry, appName, nodeId, true));
    }

    private async removeFromScalingNodes(entry: Machine, appName: string, nodeId: number): Promise<void> {
        await ElasticNodes.underLock(entry, appName, () => ElasticNodes.listNode(entry, appName, nodeId, false));
    }

    /** Runs `fn` holding the app's scaling lock, or not at all when it can't be had in time. */
    private static async underLock(entry: Machine, appName: string, fn: () => Promise<void>): Promise<void> {
        const lock = AppScaling.lock(entry, appName);
        try {
            await lock.block(AppScaling.lockWait);
        } catch (e) {
            if (e instanceof LockTimeoutException) return;
            throw e;
        }
        try {
            await fn();
        } finally {
            await lock.release();
        }
    }

    /** Adds a worker to, or takes it off, the app's `scaling.nodes`, merged under the machine row's lock so no other setting is written back stale. */
    private static async listNode(entry: Machine, appName: string, nodeId: number, listed: boolean): Promise<void> {
        await AppScaling.changeSettings(entry, appName, (settings) => {
            const scaling: Bag = isRecord(settings.scaling) ? settings.scaling : {};
            const raw = scaling.nodes;
            const isList = Array.isArray(raw) || isRecord(raw);
            let nodes = isList ? Object.values(raw as Bag).map((id) => Math.trunc(Number(id)) || 0) : [];
            if (listed) {
                if (nodes.includes(nodeId)) return settings;
                scaling.nodes = [...new Set([...nodes, nodeId])];
                settings.scaling = scaling;

                return settings;
            }
            if (!isList) return settings;
            nodes = nodes.filter((id) => id !== nodeId);
            if (nodes.length === 0) {
                delete scaling.nodes;
            } else {
                scaling.nodes = nodes;
            }
            settings.scaling = scaling;

            return settings;
        });
    }

    /** The OS image and estimated hourly cost of the configured plan. */
    private async resolvePlanDetails(integration: Integration, manager: ManagesServers, setting: ElasticSetting): Promise<[string, number | null, string | null]> {
        let image = setting.image;
        let hourly: number | null = null;
        let currency: string | null = null;

        try {
            const plans = await manager.plans(integration);
            currency = plans.currency;
            const type = setting.serverType !== null ? plans.type(setting.serverType) : null;
            if (type !== null && setting.location !== null) {
                const price = type.priceIn(setting.location);
                hourly = price !== null && price.hourly !== undefined && price.hourly !== null ? Number(price.hourly) : null;
            }
            if (image === null) {
                const arch = type?.architecture ?? null;
                const fits = (img: ServerImage) => arch === null || img.architecture === arch;
                const preferred =
                    plans.images.find((img) => fits(img) && img.recommended) ??
                    plans.images.find((img) => fits(img) && `${img.label} ${img.id}`.toLowerCase().includes('ubuntu')) ??
                    plans.images.find((img) => fits(img)) ??
                    plans.images[0] ??
                    null;
                image = preferred !== null ? preferred.id : 'ubuntu-24.04';
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            image ??= 'ubuntu-24.04';
        }

        return [image, hourly, currency];
    }

    private async actorFor(entry: Machine, appName: string): Promise<User | null> {
        const workspace = await entry.related<Workspace>('workspace');
        const userId = (await AppScaling.setting(entry, appName)).userId;
        if (userId !== null) {
            const user = await User.query().find(userId);
            if (user !== null && (await workspace.members().whereKey(user.id).exists()) && (await Gate.forUser(user).allows('manageMachines', workspace))) {
                return user;
            }
        }

        const owner = await workspace.related<User | null>('owner');

        return owner !== null && (await Gate.forUser(owner).allows('manageMachines', workspace)) ? owner : null;
    }
}
